from typing import Literal, Optional
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from backend.album_routes import router as album_router
from backend.artwork_routes import router as artwork_router
from backend.backup_routes import router as backup_router
from backend.calculation_routes import router as calculation_router
from backend.discovery_routes import router as discovery_router
from backend.encore_activity import commercial_account
from backend.encore_activity import router as encore_activity_router
from backend.encore_clips import router as encore_clips_router
from backend.encore_curation import router as encore_curation_router
from backend.encore_discover import router as encore_discover_router
from backend.encore_friend_profile import router as encore_friend_profile_router
from backend.encore_groups import router as encore_groups_router
from backend.encore_import import router as encore_import_router
from backend.encore_invite_links import CLAIM_PATH
from backend.encore_invite_links import public_router as encore_invite_claim_router
from backend.encore_invite_links import router as encore_invite_links_router
from backend.encore_media import router as encore_media_router
from backend.encore_operations import router as encore_operations_router
from backend.encore_past_shows import router as encore_past_shows_router
from backend.encore_shared_shows import router as encore_shared_shows_router
from backend.encore_show_albums import router as encore_show_albums_router
from backend.encore_social import router as encore_social_router
from backend.encore_taste_routes import router as encore_taste_router
from backend.friends_routes import router as friends_router
from backend.genius_routes import router as genius_router
from backend.help_routes import router as help_router
from backend.identity import PublicUser, current_user
from backend.library_routes import router as library_router
from backend.not_found_page import NOT_FOUND_PAGE
from backend.settings import SettingsError, commercial_enabled, get_settings, legacy_auth_enabled
from backend.spotify_routes import router as spotify_router


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    data_mode: Literal["fixtures", "staging"]


class SessionResponse(BaseModel):
    user_id: str
    email: str
    display_name: str
    data_mode: Literal["staging"] = "staging"
    library_id: Optional[UUID] = None
    role: Optional[str] = None
    friends_enabled: bool = False
    commercial_enabled: bool = False


class ServicePrefixMiddleware:
    """Accept requests that retain the API prefix at the service boundary."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        if scope["type"] == "http" and path.startswith("/api/"):
            scope = {**scope, "path": path[4:]}
            raw_path = scope.get("raw_path")
            if raw_path and raw_path.startswith(b"/api/"):
                scope["raw_path"] = raw_path[4:]
        await self.app(scope, receive, send)


app = FastAPI(
    title="Concert Tracker API",
    version="0.3.0",
    docs_url="/v1/docs",
    openapi_url="/v1/openapi.json",
)


# vercel.json sends every unknown web path to this service, path unchanged.
@app.middleware("http")
async def verify_account_request(request: Request, call_next):
    # The API lives under /v1, so any other page request is a wrong address.
    if request.method in ("GET", "HEAD") and "/v1/" not in request.scope["path"]:
        return HTMLResponse(NOT_FOUND_PAGE, status_code=404)
    if legacy_auth_enabled():
        return await call_next(request)
    path = request.url.path.rstrip("/")
    if path.endswith("/v1/health") and request.method == "GET":
        return await call_next(request)
    if path == CLAIM_PATH and request.method == "POST":
        return await call_next(request)
    try:
        member = await run_in_threadpool(current_user, request)
        expected_member = request.headers.get("x-encore-member")
        expected_library = request.headers.get("x-encore-library")
        if (expected_member and expected_member != str(member.user_id)) or (
            expected_library and expected_library != str(member.library_id)
        ):
            raise HTTPException(403, "This change belongs to a different Encore library")
        request.state.encore_member = member
    except HTTPException as exc:
        return JSONResponse(
            {"detail": exc.detail},
            status_code=exc.status_code,
            headers={"Cache-Control": "private, no-store", **(exc.headers or {})},
        )
    response = await call_next(request)
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.middleware("http")
async def protect_private_api_responses(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    if request.url.path.startswith("/v1/encore/"):
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
        response.headers["Cache-Control"] = "private, no-store"
    return response


app.add_middleware(ServicePrefixMiddleware)

app.include_router(calculation_router)
app.include_router(library_router)
app.include_router(album_router)
app.include_router(artwork_router)
app.include_router(backup_router)
app.include_router(spotify_router)
app.include_router(genius_router)
app.include_router(help_router)
app.include_router(discovery_router)
app.include_router(friends_router)
app.include_router(encore_activity_router)
app.include_router(encore_curation_router)
app.include_router(encore_discover_router)
app.include_router(encore_past_shows_router)
app.include_router(encore_shared_shows_router)
app.include_router(encore_friend_profile_router)
app.include_router(encore_social_router)
app.include_router(encore_show_albums_router)
app.include_router(encore_taste_router)
app.include_router(encore_operations_router)
for preview_router in (
    encore_groups_router,
    encore_import_router,
    encore_clips_router,
    encore_media_router,
    encore_invite_links_router,
):
    app.include_router(preview_router, dependencies=[Depends(commercial_account)])


app.include_router(encore_invite_claim_router)


@app.get("/v1/health", response_model=HealthResponse, tags=["system"])
def health() -> HealthResponse:
    try:
        get_settings()
        data_mode = "staging"
    except SettingsError:
        data_mode = "fixtures"
    return HealthResponse(
        status="ok",
        service="concert-tracker-api",
        version=app.version,
        data_mode=data_mode,
    )


@app.get("/v1/session", response_model=SessionResponse, tags=["system"])
def session(user: PublicUser = Depends(current_user)) -> SessionResponse:
    return SessionResponse(
        user_id=str(user.user_id),
        email=user.email,
        display_name=user.display_name,
        library_id=user.library_id,
        role=user.role,
        friends_enabled=bool(user.library_id and get_settings().friends_enabled),
        commercial_enabled=bool(
            user.library_id and get_settings().friends_enabled and commercial_enabled()
        ),
    )
