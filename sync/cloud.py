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


def _snapshot(rest, config: BackupConfig) -> dict[str, Any]:
    library = build_library(rest, config.public_user_id)
    if not any(
        str(member.user_id) == config.public_user_id
        and member.email.lower() == config.owner_email.lower()
        for member in library.members
    ):
        raise RuntimeError("The configured backup owner is not an active app member")
    payload = library.model_dump(mode="json")
    payload["albums"] = build_album_library(rest).model_dump(mode="json")["albums"]
    return payload


def fetch_library(config: BackupConfig) -> dict[str, Any]:
    if config.library_id:
        from backend.account_data import AccountData
        from backend.identity import PublicUser

        owner = PublicUser(
            user_id=UUID(config.public_user_id),
            email=config.owner_email,
            display_name="Backup",
            library_id=UUID(config.library_id),
            role="owner",
        )
        with AccountData(config.database_url, owner).account_transaction(backup=True) as reader:
            return _snapshot(reader, config)
    if config.data_provider == "neon":
        import psycopg

        with psycopg.connect(config.database_url, connect_timeout=5) as connection:
            has_identity_table = connection.execute(
                "select to_regclass('public.auth_identities') is not null"
            ).fetchone()[0]
            if (
                has_identity_table
                and connection.execute(
                    "select exists (select 1 from public.auth_identities)"
                ).fetchone()[0]
            ):
                raise RuntimeError("Set the Encore backup library before backing up this database")
    rest = _rest_client(config)
    source = rest.read_snapshot() if isinstance(rest, NeonRestClient) else nullcontext(rest)
    with source as reader:
        return _snapshot(reader, config)
