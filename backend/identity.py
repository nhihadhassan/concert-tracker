from __future__ import annotations

from typing import Optional
from uuid import UUID

from fastapi import HTTPException, Request, status
from pydantic import BaseModel

from backend.settings import SettingsError, get_settings


class PublicUser(BaseModel):
    """The single identity every request runs as, now that sign-in is gone."""

    user_id: UUID
    email: str
    display_name: str
    library_id: Optional[UUID] = None
    role: Optional[str] = None


def current_user(request: Request) -> PublicUser:
    member = getattr(request.state, "encore_member", None)
    if member is not None:
        return member
    try:
        settings = get_settings()
    except SettingsError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    if settings.auth_mode == "clerk":
        from backend.clerk_auth import resolve_clerk_member

        return PublicUser.model_validate(resolve_clerk_member(request, settings))
    if settings.auth_mode != "legacy":
        raise HTTPException(503, "Account sign-in is not configured")
    return PublicUser(
        user_id=settings.public_user_id,
        email=settings.public_user_email,
        display_name=settings.public_user_display_name,
    )
