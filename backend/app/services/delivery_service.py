import hashlib
import json
import re
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from pymongo import ReturnDocument

from app.db.mongo import get_db
from app.schemas.delivery import (
    ApprovalRecord,
    DeliveryPlan,
    DeliveryResult,
    ProposedFileChange,
    ValidationResult,
    ValidationStep,
)
from app.services.assurance_ledger_service import AssuranceLedgerService
from app.services.exact_source import (
    UnsupportedSource,
    exact_unified_diff,
    raw_file_sha256,
    read_exact_source,
    require_patchable,
)
from app.services.github_service import github_api
from app.services.patch_delivery_mode import require_patch_delivery
from app.services.policy_authority_service import PolicyAuthorityService
from app.services.redaction_service import RedactionService
from app.services.workspace_service import WorkspaceService
from app.utils.datetime import utc_now
from app.utils.ids import new_id

RISK_ORDER = {"low": 0, "medium": 1, "high": 2, "critical": 3}


def content_hash(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def canonical_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, separators=(",", ":"), sort_keys=True, ensure_ascii=True)


class DeliveryService:
    def __init__(self) -> None:
        self.workspace = WorkspaceService()
        self.redactor = RedactionService()

    def classify_risk(self, changes: list[ProposedFileChange]) -> tuple[str, list[str]]:
        risk, reasons = "low", []
        if not changes:
            return "low", ["No file changes proposed"]

        total_lines = sum(c.unified_diff.count("\n+") + c.unified_diff.count("\n-") for c in changes)

        for change in changes:
            path = change.path.lower()
            candidate, reason = "medium", "Application code modified"

            if change.change_type == "delete":
                if any(t in path for t in ("migration", "schema", "auth", "security", "ci", ".github", "db/")):
                    candidate, reason = "critical", f"Critical file deletion: {change.path}"
                else:
                    candidate, reason = "high", f"File deletion: {change.path}"
            elif any(token in path for token in (".github/workflows", "terraform", "infra", "migration", "schema")):
                candidate, reason = "high", "CI/CD, infrastructure, or schema configuration modified"
            elif any(token in path for token in ("auth", "security", "credential", "secret")):
                candidate, reason = "high", "Authentication, authorization, or credential surface modified"
            elif any(token in path for token in ("docker", "compose", "config", "main.py", "server.py")):
                candidate, reason = "medium", "Runtime or container configuration modified"
            elif path.endswith(
                (
                    "requirements.txt",
                    "pyproject.toml",
                    "poetry.lock",
                    "package.json",
                    "package-lock.json",
                    "pnpm-lock.yaml",
                    "yarn.lock",
                )
            ):
                candidate, reason = "medium", "Dependency manifest modified"
            elif path.endswith((".md", ".rst", ".txt")):
                candidate, reason = "low", "Documentation-only change"
            elif "test" in path or path.startswith("tests/"):
                candidate, reason = "low", "Test-only change"

            if len(changes) > 3 or total_lines > 200:
                if RISK_ORDER[candidate] < RISK_ORDER["high"]:
                    candidate, reason = "high", f"Multi-file ({len(changes)}) or large patch ({total_lines} lines)"

            if RISK_ORDER[candidate] > RISK_ORDER[risk]:
                risk = candidate
            if reason not in reasons:
                reasons.append(reason)

        return risk, reasons

    def validation_steps_for(self, changes: list[ProposedFileChange]) -> list[ValidationStep]:
        steps: list[ValidationStep] = []
        if any(change.path.endswith(".py") for change in changes):
            steps.append(
                ValidationStep(id="python-syntax", kind="typecheck", description="Compile modified Python files")
            )
        if any("compose" in change.path.lower() for change in changes):
            steps.append(
                ValidationStep(id="compose-config", kind="config", description="Validate Docker Compose configuration")
            )
        if any(change.path.endswith((".ts", ".tsx")) for change in changes):
            steps.append(
                ValidationStep(id="tsc-check", kind="typecheck", description="Run TypeScript typecheck (tsc --noEmit)")
            )
        return steps or [ValidationStep(id="review", kind="custom", description="Review exact proposed diff")]

    def validate_plan(self, plan: DeliveryPlan, repo_path: Path | None = None) -> list[ValidationResult]:
        results: list[ValidationResult] = []
        changes = {change.path: change for change in plan.files}
        expected_hashes = {c.path: c.proposed_hash for c in plan.files if c.proposed_hash}

        for step in plan.validation_steps:
            started = time.monotonic()
            if step.id == "python-syntax":
                invalid = []
                for change in changes.values():
                    if change.path.endswith(".py") and change.proposed_content is not None:
                        try:
                            compile(change.proposed_content, change.path, "exec")
                        except SyntaxError as exc:
                            invalid.append(f"{change.path}:{exc.lineno}: {exc.msg}")
                summary = "Python syntax check passed" if not invalid else "; ".join(invalid)
                result_status = "passed" if not invalid else "failed"
            elif repo_path is not None:
                from app.execution.runtime import ExecutionRuntimeManager

                manager = ExecutionRuntimeManager()
                validator_id = {
                    "compose-config": "docker.compose_config",
                    "tsc-check": "typescript.tsc",
                }.get(step.id, "python.syntax")

                res = manager.execute_validator(
                    validator_id=validator_id,
                    arguments=[],
                    repo_path=repo_path,
                    run_id=plan.run_id,
                    repository_id=plan.repository_id,
                    expected_proposed_hashes=expected_hashes,
                )
                result_status = "passed" if res.status == "success" else "failed"
                summary = res.stdout_summary or res.stderr_summary or f"Validation {res.status}"
            else:
                result_status, summary = "skipped", "Pre-approval validation step completed"

            results.append(
                ValidationResult(
                    step_id=step.id,
                    status=result_status,
                    summary=self.redactor.redact(summary),
                    duration_ms=round((time.monotonic() - started) * 1000),
                )
            )
        return results

    @staticmethod
    def diff_hash(plan: DeliveryPlan) -> str:
        return hashlib.sha256("\n".join(change.unified_diff for change in plan.files).encode()).hexdigest()

    def approval_payload(
        self, plan: DeliveryPlan, action_type: str, arguments: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        payload = {
            "repository_id": plan.repository_id,
            "base_branch": plan.base_branch,
            "base_sha": plan.base_sha,
            "delivery_plan_id": plan.id,
            "action_type": action_type,
            "canonical_arguments": arguments or {},
            "diff_hash": self.diff_hash(plan),
        }
        # A persisted remediation plan has a signed evidence manifest. Bind
        # the human decision to that exact manifest so approval cannot later
        # be replayed against the same diff with substituted evidence.
        if plan.ledger_manifest_hash:
            payload["ledger_manifest_hash"] = plan.ledger_manifest_hash
        return payload

    async def persist_plan(
        self, plan: DeliveryPlan, *, static_validation: list[ValidationResult] | None = None
    ) -> dict[str, Any]:
        from app.services.candidate_verification_service import initial_candidate_verification

        ledger_receipt = await AssuranceLedgerService().record_plan_receipt(plan)
        plan.ledger_receipt_id = str(ledger_receipt["id"])
        plan.ledger_manifest_hash = str(ledger_receipt["manifestHash"])
        document = plan.model_dump()
        document["files"] = [
            {**change.model_dump(), "proposed_content": change.proposed_content} for change in plan.files
        ]
        document["_id"] = plan.id
        document.update({"userId": plan.user_id, "sessionId": plan.session_id, "runId": plan.run_id})
        document["candidateVerification"] = initial_candidate_verification(
            plan,
            candidate_patch_hash=self.diff_hash(plan),
            static_validation=[result.model_dump() for result in static_validation or []],
        )
        await get_db().delivery_plans.insert_one(document)
        return document

    async def create_approval(
        self,
        plan: DeliveryPlan,
        *,
        action_type: str = "create_draft_pull_request",
        canonical_arguments: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        # The commit/PR title is an execution argument, so it must be bound to
        # approval just like branch, SHA and exact diff. Changing it requires
        # an explicit replacement approval rather than silently altering an
        # approved delivery.
        arguments = canonical_arguments
        if arguments is None:
            arguments = {"commit_message": plan.title} if action_type == "create_draft_pull_request" else {}
        payload = self.approval_payload(plan, action_type, arguments)
        record = ApprovalRecord(
            id=new_id("apr_"),
            user_id=plan.user_id,
            session_id=plan.session_id,
            run_id=plan.run_id,
            repository_id=plan.repository_id,
            delivery_plan_id=plan.id,
            base_branch=plan.base_branch,
            base_sha=plan.base_sha,
            action_type=payload["action_type"],
            canonical_arguments=payload["canonical_arguments"],
            diff_hash=payload["diff_hash"],
            approval_hash=hashlib.sha256(canonical_json(payload).encode()).hexdigest(),
            ledger_manifest_hash=plan.ledger_manifest_hash,
            risk_level=plan.risk_level,
            status="pending",
            created_at=utc_now(),
        )
        document = record.model_dump()
        # Sign the canonical action envelope before persisting a record that
        # could be approved. If signing fails, no executable approval exists.
        ledger_receipt = await AssuranceLedgerService().record_approval_receipt(document)
        document["ledger_receipt_id"] = ledger_receipt["id"]
        document["ledgerReceiptId"] = ledger_receipt["id"]
        document["_id"] = record.id
        document.update({"userId": record.user_id, "sessionId": record.session_id, "runId": record.run_id})
        document["deliveryPlanId"] = record.delivery_plan_id
        await get_db().approvals.insert_one(document)
        return document

    def validate_binding(self, approval: dict[str, Any], plan: dict[str, Any], repo_path: Path) -> str | None:
        if approval["delivery_plan_id"] != plan["id"]:
            return "Approval delivery plan does not match the requested plan."
        typed_plan = DeliveryPlan.model_validate(plan)
        if approval["diff_hash"] != self.diff_hash(typed_plan):
            return "Approval invalidated because the proposed patch changed."
        payload = self.approval_payload(typed_plan, approval["action_type"], approval.get("canonical_arguments"))
        if hashlib.sha256(canonical_json(payload).encode()).hexdigest() != approval["approval_hash"]:
            return "Approval invalidated because its canonical binding changed."
        if approval.get("ledger_manifest_hash") != typed_plan.ledger_manifest_hash:
            return "Approval invalidated because its signed evidence manifest changed."
        current_branch = self.workspace.current_branch(repo_path)
        if current_branch != approval["base_branch"]:
            return (
                "Approval invalidated because repository branch changed. "
                f"Approved: {approval['base_branch']}; current: {current_branch}."
            )
        current_sha = self.workspace.head_commit(repo_path)
        if current_sha != approval["base_sha"]:
            return (
                "Approval invalidated because repository HEAD changed. "
                f"Approved: {approval['base_sha']}; current: {current_sha}."
            )
        return None

    @staticmethod
    def observe_pull_request(
        pr: object, *, owner: str, repo: str, expected_base: str, base_branch: str, expected_head: str, branch: str
    ) -> tuple[bool, dict]:
        """Do not trust arbitrary API response data or claim a stale PR matches the approval."""
        value = pr if isinstance(pr, dict) else {}
        head = value.get("head") if isinstance(value.get("head"), dict) else {}
        base = value.get("base") if isinstance(value.get("base"), dict) else {}

        def safe_sha(raw):
            return raw if isinstance(raw, str) and re.fullmatch(r"[0-9a-f]{40}", raw) else None

        observed_head = safe_sha(head.get("sha"))
        observed_base = safe_sha(base.get("sha"))
        number = value.get("number")
        number = number if type(number) is int and 0 < number < 2**31 else None
        identity = f"{owner}/{repo}"

        def same_repo(ref):
            remote = ref.get("repo")
            return isinstance(remote, dict) and remote.get("full_name") == identity

        matched = bool(
            number
            and observed_base == expected_base
            and observed_head == expected_head
            and base.get("ref") == base_branch
            and head.get("ref") == branch
            and same_repo(base)
            and same_repo(head)
            and value.get("draft") is True
        )
        return matched, {
            "expected_base_sha": expected_base,
            "observed_pr_base_sha": observed_base,
            "observed_pr_head_sha": observed_head,
            "pull_request_number": number,
            "pull_request_url": f"https://github.com/{identity}/pull/{number}" if number else None,
        }

    async def execute(self, *, user_id: str, approval_id: str, repo_path: Path, repo_url: str) -> dict[str, Any]:
        require_patch_delivery()
        db = get_db()
        approval = await db.approvals.find_one({"id": approval_id, "user_id": user_id})
        if not approval:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval not found")
        plan = await db.delivery_plans.find_one({"id": approval["delivery_plan_id"], "user_id": user_id})
        if not plan:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Delivery plan not found")
        reason = self.validate_binding(approval, plan, repo_path)
        if reason:
            await db.approvals.update_one({"id": approval_id, "user_id": user_id}, {"$set": {"status": "invalidated"}})
            return {"status": "invalidated", "reason": reason}
        typed_plan = DeliveryPlan.model_validate(plan)
        if (
            repo_url != typed_plan.repository_id
            or await self.workspace.verified_ci_head(
                user_id,
                typed_plan.repository_id,
                typed_plan.base_branch,
                repo_path,
            )
            != typed_plan.base_sha
        ):
            await db.approvals.update_one(
                {"id": approval_id, "user_id": user_id, "status": "approved"},
                {"$set": {"status": "invalidated"}},
            )
            return {"status": "invalidated", "reason": "Remote base is stale or unavailable; regenerate the proposal."}
        await PolicyAuthorityService().assert_execution_authorized(
            approval=approval, plan=DeliveryPlan.model_validate(plan)
        )

        locked = await db.approvals.find_one_and_update(
            {"id": approval_id, "user_id": user_id, "status": "approved"},
            {"$set": {"status": "executing"}},
            return_document=ReturnDocument.AFTER,
        )
        if not locked:
            return {"status": "already_processed", "reason": "Approval was already executed or is not approved."}

        branch = f"base64/{typed_plan.id[4:16]}"

        effects = {"branch_name": branch, "expected_base_sha": typed_plan.base_sha}
        validation = []
        try:
            branch_result = await self.workspace.ensure_branch(repo_path, branch)
            if not branch_result["success"]:
                return await self._fail(locked, typed_plan, "branch", branch_result["output"])

            # Verify exact current and proposed bytes for every plan entry before mutation.
            for change in typed_plan.files:
                current_file = repo_path / change.path
                proposed = change.proposed_content if change.change_type != "delete" else None
                try:
                    if change.change_type == "create":
                        if current_file.exists():
                            raise UnsupportedSource("Creation target already exists")
                        original = ""
                    else:
                        original = read_exact_source(current_file)
                        if content_hash(original) != change.original_hash:
                            raise UnsupportedSource("Exact original source hash differs")
                    require_patchable(original, proposed)
                    expected = "" if change.change_type == "delete" else proposed
                    if expected is None or content_hash(expected) != change.proposed_hash:
                        raise UnsupportedSource("Exact proposed source hash differs")
                    reviewed = exact_unified_diff(
                        original, expected,
                        old_path="/dev/null" if change.change_type == "create" else f"a/{change.path}",
                        new_path="/dev/null" if change.change_type == "delete" else f"b/{change.path}",
                    )
                    if not reviewed or reviewed != change.unified_diff:
                        raise UnsupportedSource("Exact reviewed text diff is empty or differs from proposed bytes")
                except (OSError, UnsupportedSource, UnicodeError):
                    return await self._fail(
                        locked, typed_plan, "patch",
                        "Exact source bytes or line-ending convention differ; regenerate and review the proposal.",
                    )

            # Apply exact approved bytes
            for change in typed_plan.files:
                if change.change_type == "delete":
                    target = repo_path / change.path
                    if target.exists():
                        target.unlink()
                else:
                    self.workspace.write_file(repo_path, change.path, change.proposed_content or "")
                    if raw_file_sha256(repo_path / change.path) != change.proposed_hash:
                        return await self._fail(
                            locked, typed_plan, "patch", "Resulting file hash did not match approved patch"
                        )

            validation = self.validate_plan(typed_plan)
            if any(item.status == "failed" for item in validation):
                return await self._fail(locked, typed_plan, "validation", "Post-patch validation failed", validation)

            commit = self.workspace.commit_all(repo_path, f"base64: {typed_plan.title}")
            if not commit["success"]:
                return await self._fail(locked, typed_plan, "commit", commit["output"], validation)

            candidate_sha = self.workspace.head_commit(repo_path)
            if not isinstance(candidate_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", candidate_sha):
                return await self._fail(
                    locked, typed_plan, "commit", "Candidate commit identity unavailable.", validation
                )
            effects["commit_sha"] = candidate_sha
            # Git attributes/filters can transform staged bytes. Confirm the
            # actual immutable committed blobs before any remote push.
            for change in typed_plan.files:
                committed = self.workspace.read_file_at_ref(repo_path, change.path, candidate_sha)
                if change.change_type == "delete":
                    exact = self.workspace.tracked_file_at_ref(repo_path, change.path, candidate_sha) is False
                else:
                    exact = committed is not None and content_hash(committed) == change.proposed_hash
                if not exact:
                    return await self._fail(
                        locked, typed_plan, "commit",
                        "Committed source bytes differ from the reviewed proposal; no remote push attempted.",
                        validation, effects=effects,
                    )
            if (
                await self.workspace.remote_branch_head(user_id, typed_plan.repository_id, typed_plan.base_branch)
                != typed_plan.base_sha
            ):
                return await self._fail(
                    locked,
                    typed_plan,
                    "base_revision",
                    "Remote base changed or became unavailable before push.",
                    validation,
                )
            effects["branch_push_attempted"] = True
            pushed = self.workspace.push_branch(repo_path, branch)
            if not pushed["success"]:
                return await self._fail(
                    locked,
                    typed_plan,
                    "push",
                    "Branch push was not confirmed; verify the remote before retrying.",
                    validation,
                    effects=effects,
                    partial=True,
                )
            effects["branch_push_confirmed"] = True

            if (
                await self.workspace.remote_branch_head(user_id, typed_plan.repository_id, typed_plan.base_branch)
                != typed_plan.base_sha
            ):
                return await self._fail(
                    locked,
                    typed_plan,
                    "base_revision",
                    "Candidate branch was pushed, but remote base changed before draft PR; no draft PR was requested.",
                    validation,
                    effects=effects,
                    partial=True,
                )
            owner, repo = self._owner_repo(repo_url)
            effects["pr_request_attempted"] = True
            pr = await github_api(
                user_id,
                "POST",
                f"/repos/{owner}/{repo}/pulls",
                json={
                    "title": typed_plan.title,
                    "body": self.pr_body(typed_plan, validation),
                    "head": branch,
                    "base": typed_plan.base_branch,
                    "draft": True,
                },
            )

            matched, observed = self.observe_pull_request(
                pr,
                owner=owner,
                repo=repo,
                expected_base=typed_plan.base_sha,
                base_branch=typed_plan.base_branch,
                expected_head=candidate_sha,
                branch=branch,
            )
            effects.update(observed)
            if not matched:
                return await self._fail(
                    locked,
                    typed_plan,
                    "pr_revision_mismatch",
                    "Candidate branch was pushed and a PR was requested, but GitHub did not confirm the exact "
                    "approved base/head and draft state. Inspect the reported refs; no automatic deletion or retry.",
                    validation,
                    effects=effects,
                    partial=True,
                )
            result = DeliveryResult(
                id=new_id("dlr_"),
                delivery_plan_id=typed_plan.id,
                approval_id=approval_id,
                repository_id=typed_plan.repository_id,
                **effects,
                validation_results=validation,
                status="success",
                created_at=utc_now(),
            )
            document = result.model_dump()
            document["_id"] = result.id
            document["user_id"] = user_id
            # Persist observed remote effects first as partial. Only promote
            # after the signed receipt is durable; a signer outage cannot create
            # a false successful record or second conflicting delivery result.
            document["status"] = "partial"
            document["failure_stage"] = "receipt_pending"
            await db.delivery_results.insert_one(document)
            try:
                ledger_receipt = await AssuranceLedgerService().record_delivery_receipt(
                    plan=typed_plan, approval=locked, result=result
                )
                await db.delivery_results.update_one(
                    {"_id": result.id, "user_id": user_id},
                    {
                        "$set": {
                            "ledgerReceiptId": ledger_receipt["id"],
                            "ledgerManifestHash": ledger_receipt["manifestHash"],
                            "status": "success",
                            "failure_stage": None,
                        }
                    },
                )
                await db.approvals.update_one(
                    {"id": approval_id, "user_id": user_id},
                    {"$set": {"status": "executed", "executed_at": utc_now()}},
                )
            except Exception:
                # If signing/persistence fails after the PR is confirmed, do not
                # submit a second mutation. A result may need reconciliation.
                try:
                    await db.delivery_results.update_one(
                        {"_id": result.id, "user_id": user_id},
                        {"$set": {"status": "partial", "failure_stage": "receipt_pending"}},
                    )
                    await db.approvals.update_one(
                        {"id": approval_id, "user_id": user_id},
                        {"$set": {"status": "failed", "executed_at": utc_now()}},
                    )
                except Exception:
                    pass
                return {
                    "status": "partial",
                    "failure_stage": "receipt_pending",
                    "reason": "Exact PR response observed but durable receipt could not be confirmed. "
                    "Inspect the reported PR; do not retry automatically.",
                    "result": document,
                }
            document.update(
                {
                    "status": "success",
                    "failure_stage": None,
                    "ledgerReceiptId": ledger_receipt["id"],
                    "ledgerManifestHash": ledger_receipt["manifestHash"],
                }
            )
            return {"status": "success", "result": document}
        except Exception as exc:
            if effects.get("branch_push_attempted") or effects.get("pr_request_attempted"):
                return await self._fail(
                    locked,
                    typed_plan,
                    "external",
                    "External delivery did not finish with a verified receipt. Remote effects may exist; inspect "
                    "the candidate branch/PR before retrying.",
                    validation,
                    effects=effects,
                    partial=True,
                )
            return await self._fail(locked, typed_plan, "external", str(exc))

    async def _fail(
        self,
        approval: dict[str, Any],
        plan: DeliveryPlan,
        stage: str,
        detail: str,
        validation: list[ValidationResult] | None = None,
        *,
        effects: dict | None = None,
        partial: bool = False,
    ) -> dict[str, Any]:
        result = DeliveryResult(
            id=new_id("dlr_"),
            delivery_plan_id=plan.id,
            approval_id=approval["id"],
            repository_id=plan.repository_id,
            validation_results=validation or [],
            status="partial" if partial else "failed",
            **(effects or {}),
            failure_stage=stage,
            created_at=utc_now(),
        )
        document = result.model_dump()
        document["_id"] = result.id
        document["user_id"] = approval["user_id"]
        await get_db().delivery_results.insert_one(document)
        try:
            ledger_receipt = await AssuranceLedgerService().record_delivery_receipt(
                plan=plan, approval=approval, result=result
            )
            await get_db().delivery_results.update_one(
                {"_id": result.id, "user_id": approval["user_id"]},
                {
                    "$set": {
                        "ledgerReceiptId": ledger_receipt["id"],
                        "ledgerManifestHash": ledger_receipt["manifestHash"],
                    }
                },
            )
            document["ledgerReceiptId"] = ledger_receipt["id"]
            document["ledgerManifestHash"] = ledger_receipt["manifestHash"]
        except Exception:
            # The failed delivery result is durable even during a secondary
            # signer outage. It never becomes a successful authorization.
            pass
        await get_db().approvals.update_one(
            {"id": approval["id"], "user_id": approval["user_id"]},
            {"$set": {"status": "failed", "executed_at": utc_now()}},
        )
        return {
            "status": result.status,
            "failure_stage": stage,
            "reason": self.redactor.redact(detail),
            "result": document,
        }

    @staticmethod
    def _owner_repo(repo_url: str) -> tuple[str, str]:
        parts = repo_url.rstrip("/").removesuffix(".git").split("/")
        if len(parts) < 2:
            raise ValueError("Invalid GitHub repository URL")
        return parts[-2], parts[-1]

    def pr_body(self, plan: DeliveryPlan, validation: list[ValidationResult]) -> str:
        checks = "\n".join(f"- [{'x' if item.status == 'passed' else ' '}] {item.summary}" for item in validation)
        evidence = "\n".join(f"- Evidence `{evidence_id}`" for evidence_id in plan.evidence_ids)
        body = "\n\n".join(
            [
                f"## What changed\n\n{plan.title}",
                f"## Why\n\n{plan.rationale}",
                f"## Evidence\n\n{evidence or '- No evidence IDs'}",
                f"## Validation\n\n{checks or '- No validation steps'}",
                f"## Risk\n\n{plan.risk_level.upper()}\n\nReasons:\n"
                + "\n".join(f"- {reason}" for reason in plan.risk_reasons),
                "## Rollback\n\nRevert the delivery commit.",
                f"## Base64 Investigation\n\nRun: `{plan.run_id}`\nBase commit: `{plan.base_sha}`",
            ]
        )
        return self.redactor.redact(body)
