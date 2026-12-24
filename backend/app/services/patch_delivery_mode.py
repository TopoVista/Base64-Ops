"""Server-owned operational pause for the approved patch workflow."""
from __future__ import annotations

import os

from fastapi import HTTPException, status

from app.core.config import get_settings


def resolve_patch_delivery_mode(configured: str | None, environment: str, *, hosted: bool = False) -> str:
    """Only explicit known settings can enable hosted/production delivery."""
    environment = environment.strip().lower()
    local_env = environment in {"development", "dev", "local", "test", "testing"}
    if configured is None:
        return "enabled" if local_env and not hosted else "read-only"
    if configured == "enabled" and (environment == "production" or (local_env and not hosted)):
        return "enabled"
    return "read-only"


def patch_delivery_mode() -> str:
    settings = get_settings()
    hosted = bool(os.getenv("RENDER") or os.getenv("RENDER_SERVICE_ID"))
    return resolve_patch_delivery_mode(settings.patch_delivery_mode, settings.environment, hosted=hosted)


def require_patch_delivery() -> None:
    """Reject before approval state changes, branch mutations or provider actions."""
    if patch_delivery_mode() != "enabled":
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Approved patch delivery and candidate verification are temporarily paused. "
                "No branch, draft pull request, or workflow dispatch was initiated by this request."
            ),
            headers={"Cache-Control": "no-store"},
        )
