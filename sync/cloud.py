from __future__ import annotations

from contextlib import nullcontext
from typing import Any
from uuid import UUID

from backend.album_routes import build_album_library
from backend.library_routes import build_library
from backend.neon_rest import NeonRestClient
from backend.supabase_rest import SupabaseRestClient
from sync.config import BackupConfig


def _rest_client(config: BackupConfig) -> SupabaseRestClient | NeonRestClient:
    """Builds the same kind of client the deployed backend uses for the
    configured provider (see backend/supabase_rest.py's get_rest_client()).

    No per-user sign-in: the app itself has had no auth since Stage 8 --
    production reads with a single configured credential (the Supabase
    secret key, or a direct Neon connection string) rather than a per-user
    session, so there is nothing to authenticate as here either.
    """
    if config.data_provider == "neon":
        return NeonRestClient(config.database_url, UUID(config.public_user_id))
    return SupabaseRestClient(
        config.supabase_url,
        config.supabase_secret_key or config.publishable_key,
    )


def fetch_library(config: BackupConfig) -> dict[str, Any]:
    rest = _rest_client(config)
    source = rest.read_snapshot() if isinstance(rest, NeonRestClient) else nullcontext(rest)
    with source as reader:
        library = build_library(reader, config.public_user_id)
        if not any(
            str(member.user_id) == config.public_user_id
            and member.email.lower() == config.owner_email.lower()
            for member in library.members
        ):
            raise RuntimeError("The configured backup owner is not the Neon/Supabase app user")
        payload = library.model_dump(mode="json")
        payload["albums"] = build_album_library(reader).model_dump(mode="json")["albums"]
    return payload
