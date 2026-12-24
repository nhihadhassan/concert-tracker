"""What is left of the Spotify account connection.

Encore no longer reads anyone's Spotify account: a member can add a summary of their own
listening export instead (``encore_taste_routes.py``). Nobody can connect any more. These two
routes let a member see that an old connection is still saved, and remove it.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend.identity import PublicUser, current_user
from backend.supabase_rest import (
    SupabaseRestClient,
    SupabaseRestError,
    get_rest_client,
)

router = APIRouter(prefix="/v1/spotify", tags=["spotify"])


class StatusResponse(BaseModel):
    connected: bool


@router.get("/status", response_model=StatusResponse)
def spotify_status(
    rest: SupabaseRestClient = Depends(get_rest_client, scope="function"),
) -> StatusResponse:
    try:
        rows = rest.select("spotify_accounts", params={"select": "user_id", "limit": "1"})
    except SupabaseRestError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return StatusResponse(connected=len(rows) > 0)


@router.post("/disconnect", response_model=StatusResponse)
def spotify_disconnect(
    user: PublicUser = Depends(current_user),
    rest: SupabaseRestClient = Depends(get_rest_client, scope="function"),
) -> StatusResponse:
    try:
        rest.request(
            "DELETE",
            "spotify_accounts",
            params={"user_id": f"eq.{user.user_id}"},
            prefer="return=minimal",
        )
    except SupabaseRestError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return StatusResponse(connected=False)
