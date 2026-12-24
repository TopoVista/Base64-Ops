"""Authenticated streaming diagnostics and approval-bound patch execution."""

from fastapi import APIRouter, Depends, Header
from fastapi.responses import StreamingResponse

from app.api.deps import get_current_user
from app.billing.usage_service import UsageService
from app.core.agent_run_guard import AgentRunGuard
from app.schemas.session import ApplyApprovedPatchRequest, ApprovalDecisionRequest, DiagnosticStreamRequest
from app.services.delivery_contract import DELIVERY_HEADER, require_delivery_contract
from app.services.diagnostic_stream_service import stream_diagnostic
from app.services.session_service import decide_approval

router = APIRouter()
usage_service = UsageService()
agent_run_guard = AgentRunGuard()


@router.post("/stream-diagnostic")
async def stream(payload: DiagnosticStreamRequest, user: dict = Depends(get_current_user)) -> StreamingResponse:
    if not payload.generateFix:
        return StreamingResponse(
            stream_diagnostic(user["_id"], payload),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
        )

    lease = await agent_run_guard.acquire(str(user["_id"]))
    try:
        await usage_service.consume_agent_run(user, request_id=payload.clientRequestId)
    except Exception:
        await agent_run_guard.release(lease)
        raise

    async def guarded_stream():
        try:
            async for event in stream_diagnostic(user["_id"], payload):
                yield event
        finally:
            await agent_run_guard.release(lease)

    return StreamingResponse(
        guarded_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/apply-patch")
async def apply_approved_patch(
    payload: ApplyApprovedPatchRequest,
    user: dict = Depends(get_current_user),
    delivery_contract: str | None = Header(default=None, alias=DELIVERY_HEADER),
) -> dict:
    """Compatibility action: executes only a pre-existing exact approval record."""
    require_delivery_contract(delivery_contract)
    return await decide_approval(
        user["_id"],
        payload.slugId,
        payload.approvalId,
        ApprovalDecisionRequest(decision="approve", note="Approved from diagnostic dashboard"),
        delivery_contract=delivery_contract, require_exact_delivery=True,
    )
