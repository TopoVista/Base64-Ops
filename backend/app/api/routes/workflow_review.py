"""Owner-authenticated, no-write workflow scenario and preview endpoints."""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_current_user
from app.services.compose_projection import infrastructure
from app.services.indexed_kubernetes_review import project_indexed_kubernetes
from app.services.pinned_workflow_simulation import Outcome, Scenario
from app.services.session_workflow_review import preview_indexed_node_workflow, simulate_indexed_workflow

router = APIRouter()
_JOB = r"^[A-Za-z_][A-Za-z0-9_-]{0,79}$"
_SHA = r"^[a-f0-9]{40}$"
_WORKFLOW = r"^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.ya?ml$"


class WorkflowIdentityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sha: str = Field(pattern=_SHA, min_length=40, max_length=40)
    branch: str = Field(min_length=1, max_length=250, pattern=r"^[^\x00-\x1f\x7f]+$")
    path: str = Field(pattern=_WORKFLOW, max_length=130)
    blob: str = Field(pattern=_SHA, min_length=40, max_length=40)


class JobOutcomeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(pattern=_JOB, max_length=80)
    outcome: Outcome


class AddedDependency(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=False)
    upstream: str = Field(alias="from", pattern=_JOB, max_length=80)
    downstream: str = Field(alias="to", pattern=_JOB, max_length=80)


class SimulationRequest(WorkflowIdentityRequest):
    outcomes: list[JobOutcomeInput] = Field(default_factory=list, max_length=40)
    addDependency: AddedDependency | None = None


class ProposalRequest(WorkflowIdentityRequest):
    job: str = Field(pattern=_JOB, max_length=80)


@router.post("/{slug_id}/code/workflow-simulation")
async def workflow_simulation(
    slug_id: str, payload: SimulationRequest, user: dict = Depends(get_current_user),
) -> JSONResponse:
    scenario = Scenario(
        tuple((item.job, item.outcome) for item in payload.outcomes),
        (payload.addDependency.upstream, payload.addDependency.downstream) if payload.addDependency else None,
    )
    result = await simulate_indexed_workflow(
        user_id=user["_id"], slug_id=slug_id, sha=payload.sha,
        branch=payload.branch, path=payload.path, blob=payload.blob, scenario=scenario,
    )
    return JSONResponse({**result, "accountId": user.get("clerkId")}, headers={"Cache-Control": "no-store"})


@router.post("/{slug_id}/code/workflow-node-proposal")
async def workflow_node_proposal(
    slug_id: str, payload: ProposalRequest, user: dict = Depends(get_current_user),
) -> JSONResponse:
    result = await preview_indexed_node_workflow(
        user_id=user["_id"], slug_id=slug_id, sha=payload.sha, branch=payload.branch,
        path=payload.path, blob=payload.blob, job=payload.job,
    )
    return JSONResponse({**result, "accountId": user.get("clerkId")}, headers={"Cache-Control": "no-store"})


class InfrastructureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    sessionId: str = Field(min_length=1, max_length=128)
    repository: str = Field(min_length=3, max_length=200)
    sha: str | None = Field(default=None, pattern=_SHA, min_length=40, max_length=40)
    branch: str | None = Field(default=None, min_length=1, max_length=250, pattern=r"^[^\x00-\x1f\x7f]+$")


@router.post("/{slug_id}/code/infrastructure")
async def infrastructure_view(
    slug_id: str, request: Request, user: dict = Depends(get_current_user),
) -> JSONResponse:
    # FastAPI's default validation detail can echo an unexpected input, including source text.
    try:
        payload = InfrastructureRequest.model_validate_json(await request.body())
    except ValueError:
        return JSONResponse({"detail": "Invalid infrastructure request"}, status_code=422,
                            headers={"Cache-Control": "no-store"})
    result = await infrastructure(
        user["_id"], slug_id, payload.sessionId, payload.repository, payload.sha, payload.branch,
    )
    return JSONResponse({**result, "accountId": user.get("clerkId")}, headers={"Cache-Control": "no-store"})


@router.post("/{slug_id}/code/kubernetes-infrastructure")
async def kubernetes_infrastructure(
    slug_id: str, request: Request, user: dict = Depends(get_current_user),
) -> JSONResponse:
    try:
        payload = InfrastructureRequest.model_validate_json(await request.body())
        if payload.sha is None or payload.branch is None:
            raise ValueError()
    except ValueError:
        return JSONResponse({"detail": "Invalid Kubernetes request"}, status_code=422,
                            headers={"Cache-Control": "no-store"})
    try:
        result = await project_indexed_kubernetes(
            user_id=user["_id"], slug_id=slug_id,
            expected=(payload.sessionId, payload.repository, payload.sha, payload.branch),
        )
    except Exception:
        # Do not reveal source, database details, or foreign session existence.
        return JSONResponse({"detail": "Kubernetes declaration unavailable"}, status_code=409,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse({**result, "accountId": user.get("clerkId"), "sessionOwnerId": user["_id"],
                         "slugId": slug_id, "sessionId": payload.sessionId},
                        headers={"Cache-Control": "no-store"})
