"""Version negotiation only; authentication and exact approval remain separate."""

import re

from fastapi import HTTPException

DELIVERY_CONTRACT = "base64.delivery.v1"
DELIVERY_HEADER = "X-Base64-Delivery-Contract"


def require_delivery_contract(version: str | None) -> None:
    if version != DELIVERY_CONTRACT:
        raise HTTPException(
            status_code=409,
            detail=(
                "Delivery client is incompatible or unknown. Reload the matched Base64 client; "
                "no approval or remote action was initiated."
            ),
            headers={"Cache-Control": "no-store"},
        )


DELIVERY_ACTIONS = {"create_draft_pull_request", "dispatch_candidate_verification"}


def approval_delivery_kind(record: dict) -> str | None:
    """Classify only the authoritative persisted approval, never browser arguments.

    Ordinary legacy agent interrupts have no plan or action_type. A malformed
    plan/action binding must not fall through to the generic graph resume.
    """
    plan = record.get("deliveryPlanId")
    alias = record.get("delivery_plan_id")
    action = record.get("action_type")
    if plan is None and alias is None and action is None:
        label = record.get("action")
        if (
            isinstance(label, str)
            and label.strip()
            and not re.search(
                r"reviewable (?:fix|code edit)|draft (?:pull request|pr)\b|candidate verification",
                re.sub(r"[_-]+", " ", label),
                re.I,
            )
        ):
            return None
    if (
        not isinstance(plan, str)
        or not plan.strip()
        or (alias is not None and alias != plan)
        or not isinstance(action, str)
        or action not in DELIVERY_ACTIONS
    ):
        raise HTTPException(
            status_code=409,
            detail="Approval action binding is invalid or unknown. Refresh the approval; no action was initiated.",
            headers={"Cache-Control": "no-store"},
        )
    return action


def _canonical_pr_url(value: object) -> bool:
    if not isinstance(value, str):
        return False
    pattern = (
        r"https://github\.com/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9._-]{1,100}/pull/[1-9][0-9]*/?"
    )
    return bool(re.fullmatch(pattern, value)) and value.split("/")[4] not in {".", ".."}


def delivery_display_record(value: object, expected_plan_id: object) -> dict | None:
    """Bound persisted receipt metadata for display only; never signature verification.

    Historical data may be a direct delivery row or an old execution envelope.
    Do not paint green from its status alone or hide observed partial effects.
    """
    if not isinstance(value, dict) or not value:
        return None
    # An absent result field is the canonical historical flat row. An
    # explicitly present malformed nested field is never a fallback to flat.
    envelope = "result" in value
    nested = value.get("result")
    valid_envelope = not envelope or isinstance(nested, dict) and bool(nested)
    row = dict(nested) if envelope and valid_envelope else dict(value) if not envelope else {}
    status = value.get("status") if valid_envelope else "unconfirmed"

    def present(item: object) -> bool:
        return isinstance(item, str) and bool(item.strip())

    bound = bool(
        status == "success"
        and row.get("status") == "success"
        and present(expected_plan_id)
        and row.get("delivery_plan_id") == expected_plan_id
        and present(row.get("approval_id"))
        and present(row.get("ledgerReceiptId"))
        and isinstance(row.get("ledgerManifestHash"), str)
        and re.fullmatch(r"[0-9a-fA-F]{64}", row["ledgerManifestHash"])
        and _canonical_pr_url(row.get("pull_request_url"))
    )
    row["receipt_metadata_bound"] = bound
    if not present(expected_plan_id) or row.get("delivery_plan_id") != expected_plan_id:
        # Do not show a different plan's remote identifiers as this result.
        for key in ("pull_request_url", "pull_request_number", "commit_sha", "branch_name"):
            row.pop(key, None)
    if not _canonical_pr_url(row.get("pull_request_url")):
        row.pop("pull_request_url", None)
    if not valid_envelope:
        row["status"] = "unconfirmed"
        row["reason"] = "Malformed delivery result envelope. Inspect before retrying."
    elif status == "success" and not bound:
        row["status"] = "unconfirmed"
        row["reason"] = "Delivery receipt metadata is missing or unbound. Inspect before retrying."
        row.pop("ciVerification", None)
    elif status != "success":
        row["status"] = status if present(status) else "unconfirmed"
        if present(value.get("reason")):
            row["reason"] = value["reason"]
        row.pop("ciVerification", None)
    elif isinstance(value.get("ciVerification"), dict):
        row["ciVerification"] = value["ciVerification"]
    return row
