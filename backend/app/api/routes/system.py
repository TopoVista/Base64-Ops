from typing import Any

from fastapi import APIRouter, Response

from app.core.config import get_settings
from app.execution.docker_runtime import DockerSandboxRuntime
from app.services.delivery_contract import DELIVERY_CONTRACT
from app.services.github_service import github_app_is_configured, github_incident_reporting_is_configured
from app.services.patch_delivery_mode import patch_delivery_mode

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/capabilities")
async def get_system_capabilities(response: Response = None) -> dict[str, Any]:
    if response is not None:
        response.headers["Cache-Control"] = "no-store"
    settings = get_settings()
    docker_ok = DockerSandboxRuntime.is_available()
    mode = settings.execution_mode.lower()

    if docker_ok and mode == "docker-sandbox":
        active_runtime = "docker-sandbox"
        net_isolation = True
        active_validation = True
        unavailable_reason = None
    elif mode == "restricted-local" and not settings.is_production:
        active_runtime = "restricted-local"
        net_isolation = False
        active_validation = True
        unavailable_reason = None
    else:
        active_runtime = "unavailable"
        net_isolation = False
        active_validation = False
        unavailable_reason = "No authorized isolated execution provider is configured."

    app_verification_configured = github_app_is_configured()
    github_check_reporting_configured = github_incident_reporting_is_configured()
    delivery_mode = patch_delivery_mode()
    candidate_dispatch_enabled = app_verification_configured and delivery_mode == "enabled"
    if delivery_mode != "enabled":
        candidate_unavailable_reason = "Approved candidate verification dispatch is temporarily paused."
    elif not app_verification_configured:
        candidate_unavailable_reason = (
            "Targeted candidate verification requires a configured GitHub App "
            "and a reviewed repository-owned workflow."
        )
    else:
        candidate_unavailable_reason = None
    return {
        "delivery_contract": {"version": DELIVERY_CONTRACT, "partial_is_success": False},
        "patch_delivery": {
            "mode": delivery_mode,
            "enabled": delivery_mode == "enabled",
            "scope": "approved_patch_delivery_and_candidate_verification",
        },
        "github": {
            "actions_metadata": {
                "implemented": True,
                "configured": bool(settings.github_client_id and settings.github_client_secret),
                "accessible": None,
            },
            "actions_logs": {
                "implemented": True,
                "configured": bool(settings.github_client_id and settings.github_client_secret),
                "accessible": None,
            },
            "candidate_verification": {
                "implemented": True,
                "mode": "github_app_dispatch" if candidate_dispatch_enabled else "static_only",
                "configured": app_verification_configured,
                # Accessibility is repository/installation-specific and is
                # only proven when a tenant saves its reviewed workflow binding.
                "accessible": None if candidate_dispatch_enabled else False,
                "unavailable_reason": candidate_unavailable_reason,
            },
            "incident_check_reporting": {
                "implemented": True,
                "mode": "github_check" if github_check_reporting_configured else "disabled",
                "configured": github_check_reporting_configured,
                # A particular repository is only accessible after its
                # existing App installation binding is verified server-side.
                "accessible": None if github_check_reporting_configured else False,
                "unavailable_reason": None
                if github_check_reporting_configured
                else "GitHub Check reporting requires an enabled GitHub App and Checks: write permission.",
            },
        },
        "execution": {
            "runtime": active_runtime,
            "docker_available": docker_ok,
            "network_isolation": net_isolation,
            "resource_limits": True,
            "active_validation": active_validation,
            "unavailable_reason": unavailable_reason,
            "environment_sanitizing": True,
            "workspace_integrity_checks": True,
        }
    }
