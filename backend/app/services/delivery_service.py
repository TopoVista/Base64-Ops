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
from app.services.github_service import github_api
from app.services.policy_authority_service import PolicyAuthorityService
from app.services.redaction_service import RedactionService
from app.services.workspace_service import WorkspaceService
from app.utils.datetime import utc_now
from app.utils.ids import new_id

RISK_ORDER = {"low": 0, "medium": 1, "high": 2, "critical": 3}
DELIVERY_EXECUTION_PHASES = (
    "prepare_branch", "apply_patch", "validate", "commit_local", "push_remote",
    "create_pr", "record_result", "complete",
)


class DeliveryCheckpointUnavailable(RuntimeError):
    """Do not perform another side effect when durable progress is uncertain."""


async def unresolved_delivery_approval(
    db, *, user_id: str, session_id: str, plan_id: str, metadata_only: bool = False
) -> dict[str, Any] | None:
    """Find a same-plan execution whose outcome still requires human review."""
    return await db.approvals.find_one({
        "user_id": user_id, "session_id": session_id, "delivery_plan_id": plan_id,
        "action_type": "create_draft_pull_request",
        "$or": [
            {"status": "executing"},
            {"status": "failed", "execution_checkpoint.phase": {"$in": ["push_remote", "create_pr", "record_result"]}},
        ],
    }, **({"projection": {"_id": 0, "delivery_plan_id": 1}} if metadata_only else {}))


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
    def _execution_scope(approval: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": approval["id"],
            "user_id": approval["user_id"],
            "session_id": approval["session_id"],
            "delivery_plan_id": approval["delivery_plan_id"],
            "repository_id": approval["repository_id"],
            "approval_hash": approval["approval_hash"],
        }

    async def _checkpoint(
        self, approval: dict[str, Any], phase: str, *, commit_sha: str | None = None,
        push_reported_success: bool = False, pr_number: int | None = None, complete: bool = False,
    ) -> dict[str, Any]:
        prior = approval["execution_checkpoint"]
        if (
            phase not in DELIVERY_EXECUTION_PHASES
            or prior["phase"] not in DELIVERY_EXECUTION_PHASES
            or DELIVERY_EXECUTION_PHASES.index(phase) != DELIVERY_EXECUTION_PHASES.index(prior["phase"]) + 1
            or complete != (phase == "complete")
        ):
            raise DeliveryCheckpointUnavailable("Invalid execution phase transition")
        # Replace a single bounded metadata record. No copy of a patch, log,
        # credential, provider URL, or raw error is added to the durable store.
        next_record = {
            "phase": phase,
            "updated_at": utc_now(),
            "branch": prior["branch"],
        }
        if prior.get("local_commit_sha") or commit_sha:
            next_record["local_commit_sha"] = commit_sha or prior["local_commit_sha"]
        if prior.get("push_reported_success") is True or push_reported_success:
            next_record["push_reported_success"] = True
        if prior.get("pr_number") or pr_number:
            next_record["pr_number"] = pr_number or prior["pr_number"]
        values = {"execution_checkpoint": next_record}
        if complete:
            values.update({"status": "executed", "executed_at": utc_now()})
        try:
            updated = await get_db().approvals.find_one_and_update(
                {
                    **self._execution_scope(approval),
                    "status": "executing",
                    "execution_checkpoint.phase": prior["phase"],
                },
                {"$set": values}, return_document=ReturnDocument.AFTER,
            )
        except Exception as exc:
            raise DeliveryCheckpointUnavailable("Execution checkpoint unavailable") from exc
        if not updated:
            raise DeliveryCheckpointUnavailable("Execution checkpoint changed")
        return updated

    @staticmethod
    def _interrupted() -> dict[str, Any]:
        return {
            "status": "partial",
            "reason": (
                "Execution progress could not be durably confirmed. No further action was taken; "
                "earlier local or remote effects may exist. Review the persisted checkpoint before any new attempt."
            ),
        }

    async def execute(self, *, user_id: str, approval_id: str, repo_path: Path, repo_url: str) -> dict[str, Any]:
        db = get_db()
        approval = await db.approvals.find_one({"id": approval_id, "user_id": user_id})
        if not approval:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval not found")
        if approval.get("status") != "approved":
            return {"status": "already_processed", "reason": "Approval was already processed or is not approved."}
        plan = await db.delivery_plans.find_one({
            "id": approval["delivery_plan_id"], "user_id": user_id,
            "session_id": approval["session_id"], "repository_id": approval["repository_id"],
        })
        if not plan:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Delivery plan not found")
        if await unresolved_delivery_approval(
            db, user_id=user_id, session_id=approval["session_id"], plan_id=approval["delivery_plan_id"]
        ):
            return self._interrupted()
        reason = self.validate_binding(approval, plan, repo_path)
        if reason:
            await db.approvals.update_one(
                {**self._execution_scope(approval), "status": "approved"}, {"$set": {"status": "invalidated"}}
            )
            return {"status": "invalidated", "reason": reason}
        await PolicyAuthorityService().assert_execution_authorized(
            approval=approval, plan=DeliveryPlan.model_validate(plan)
        )

        typed_plan = DeliveryPlan.model_validate(plan)
        branch = f"base64/{typed_plan.id[4:16]}"
        try:
            locked = await db.approvals.find_one_and_update(
                {**self._execution_scope(approval), "status": "approved"},
                {"$set": {"status": "executing", "execution_checkpoint": {
                    "phase": "prepare_branch", "updated_at": utc_now(), "branch": branch,
                }}},
                return_document=ReturnDocument.AFTER,
            )
        except Exception:
            return self._interrupted()
        if not locked:
            return {"status": "already_processed", "reason": "Approval was already executed or is not approved."}

        try:
            branch_result = await self.workspace.ensure_branch(repo_path, branch)
            if not branch_result["success"]:
                return await self._fail(locked, typed_plan, "branch", branch_result["output"])

            # Verify current source file hashes against approved original_hash before mutation
            for change in typed_plan.files:
                current_file = repo_path / change.path
                if change.change_type == "modify":
                    if not current_file.exists():
                        return await self._fail(
                            locked,
                            typed_plan,
                            "patch",
                            "The source file changed after the remediation was generated. "
                            "Proposal must be regenerated against the current repository state.",
                        )
                    current_text = current_file.read_text(encoding="utf-8", errors="strict")
                    if content_hash(current_text) != change.original_hash:
                        return await self._fail(
                            locked,
                            typed_plan,
                            "patch",
                            "The source file changed after the remediation was generated. "
                            "Proposal must be regenerated against the current repository state.",
                        )

            locked = await self._checkpoint(locked, "apply_patch")
            # Apply exact approved bytes
            for change in typed_plan.files:
                if change.change_type == "delete":
                    target = repo_path / change.path
                    if target.exists():
                        target.unlink()
                else:
                    self.workspace.write_file(repo_path, change.path, change.proposed_content or "")
                    applied = self.workspace.read_file(repo_path, change.path)
                    if content_hash(applied) != change.proposed_hash:
                        return await self._fail(
                            locked, typed_plan, "patch", "Resulting file hash did not match approved patch"
                        )

            locked = await self._checkpoint(locked, "validate")
            validation = self.validate_plan(typed_plan)
            if any(item.status == "failed" for item in validation):
                return await self._fail(locked, typed_plan, "validation", "Post-patch validation failed", validation)

            locked = await self._checkpoint(locked, "commit_local")
            commit = self.workspace.commit_all(repo_path, f"base64: {typed_plan.title}")
            if not commit["success"]:
                return await self._fail(locked, typed_plan, "commit", commit["output"], validation)

            commit_sha = self.workspace.head_commit(repo_path)
            if not commit_sha or not re.fullmatch(r"[0-9a-f]{40}", commit_sha):
                return self._interrupted()
            locked = await self._checkpoint(locked, "push_remote", commit_sha=commit_sha)
            pushed = self.workspace.push_branch(repo_path, branch)
            if not pushed["success"]:
                return self._interrupted()

            locked = await self._checkpoint(locked, "create_pr", push_reported_success=True)
            owner, repo = self._owner_repo(repo_url)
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

            pr_number = pr.get("number") if isinstance(pr, dict) else None
            if not isinstance(pr_number, int) or isinstance(pr_number, bool) or pr_number <= 0:
                return self._interrupted()
            locked = await self._checkpoint(locked, "record_result", pr_number=pr_number)
            result = DeliveryResult(
                id=new_id("dlr_"),
                delivery_plan_id=typed_plan.id,
                approval_id=approval_id,
                repository_id=typed_plan.repository_id,
                branch_name=branch,
                commit_sha=commit_sha,
                pull_request_number=pr_number,
                pull_request_url=pr.get("html_url"),
                validation_results=validation,
                status="success",
                created_at=utc_now(),
            )
            document = result.model_dump()
            document["_id"] = result.id
            document["user_id"] = user_id
            # A success result must include its signed receipt; a signer or
            # database outage leaves the observed PR in the checkpoint for review.
            ledger_receipt = await AssuranceLedgerService().record_delivery_receipt(
                plan=typed_plan, approval=locked, result=result
            )
            document["ledgerReceiptId"] = ledger_receipt["id"]
            document["ledgerManifestHash"] = ledger_receipt["manifestHash"]
            await db.delivery_results.insert_one(document)
            await self._checkpoint(locked, "complete", complete=True)
            return {"status": "success", "result": document}
        except DeliveryCheckpointUnavailable:
            return self._interrupted()
        except Exception as exc:
            # A remote request can succeed before a transport error is raised.
            # Never automatically retry or record a contradictory failure after
            # the PR was observed or result persistence was attempted.
            if locked["execution_checkpoint"]["phase"] in {"push_remote", "create_pr", "record_result"}:
                return self._interrupted()
            return await self._fail(locked, typed_plan, "external", str(exc))

    async def _fail(
        self,
        approval: dict[str, Any],
        plan: DeliveryPlan,
        stage: str,
        detail: str,
        validation: list[ValidationResult] | None = None,
    ) -> dict[str, Any]:
        # A failure record is attempted once. Any uncertain write, signer
        # outage or failed CAS leaves the execution fenced for review.
        try:
            reason = self.redactor.redact(detail)
            if approval.get("execution_checkpoint"):
                reason += " Earlier local or remote effects may exist; review the checkpoint before a new attempt."
            result = DeliveryResult(
                id=new_id("dlr_"),
                delivery_plan_id=plan.id,
                approval_id=approval["id"],
                repository_id=plan.repository_id,
                validation_results=validation or [],
                status="failed",
                failure_stage=stage,
                created_at=utc_now(),
            )
            document = result.model_dump()
            document["_id"] = result.id
            document["user_id"] = approval["user_id"]
            db = get_db()
            await db.delivery_results.insert_one(document)
            ledger_receipt = await AssuranceLedgerService().record_delivery_receipt(
                plan=plan, approval=approval, result=result
            )
            persisted = await db.delivery_results.update_one(
                {"_id": result.id, "user_id": approval["user_id"]},
                {"$set": {
                    "ledgerReceiptId": ledger_receipt["id"],
                    "ledgerManifestHash": ledger_receipt["manifestHash"],
                }},
            )
            if persisted.matched_count != 1:
                return self._interrupted()
            document["ledgerReceiptId"] = ledger_receipt["id"]
            document["ledgerManifestHash"] = ledger_receipt["manifestHash"]
            finished = await db.approvals.find_one_and_update(
                {
                    **self._execution_scope(approval), "status": "executing",
                    "execution_checkpoint.phase": approval["execution_checkpoint"]["phase"],
                },
                {"$set": {"status": "failed", "executed_at": utc_now()}},
                return_document=ReturnDocument.AFTER,
            )
            if not finished:
                return self._interrupted()
            return {"status": "failed", "failure_stage": stage, "reason": reason, "result": document}
        except Exception:
            return self._interrupted()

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
