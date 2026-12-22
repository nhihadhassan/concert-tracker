"""Per-account and deployment request allowances shared across Encore processes."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import contextmanager
from typing import Literal

from fastapi import HTTPException, Request

from backend.friends_routes import account
from backend.identity import current_user
from backend.settings import commercial_enabled, legacy_auth_enabled
from backend.supabase_rest import get_rest_client

Operation = Literal["upload", "download", "message", "report", "discovery", "social"]
REQUESTS_PER_MINUTE: dict[Operation, int] = {
    "upload": 20,  # Room for a full recap picked at once.
    "download": 60,
    "message": 15,
    "report": 8,
    "social": 40,  # Likes, comments and shares.
    "discovery": 40,  # Shared by Discover and every search that asks an outside service.
}
DEPLOYMENT_MEDIA_REQUESTS_PER_MINUTE: dict[Operation, int] = {"upload": 40, "download": 240}


def _reserve_media_transfer(connection, operation: Operation) -> int | None:
    limit = DEPLOYMENT_MEDIA_REQUESTS_PER_MINUTE.get(operation)
    if limit is None:
        return None
    allowed = connection.execute(
        """
        insert into public.encore_media_transfer_request_limits as rates
            (operation, window_start, requests)
        values (%s, statement_timestamp(), 1)
        on conflict (operation) do update
        set window_start = case
                when rates.window_start + interval '1 minute' <= excluded.window_start
                then excluded.window_start else rates.window_start end,
            requests = case
                when rates.window_start + interval '1 minute' <= excluded.window_start
                then 1 else rates.requests + 1 end
        where rates.window_start + interval '1 minute' <= excluded.window_start
            or rates.requests < %s
        returning 1
        """,
        (operation, limit),
    ).fetchone()
    if allowed is not None:
        return None
    return connection.execute(
        """
        select greatest(1, ceil(extract(epoch from (
            window_start + interval '1 minute' - clock_timestamp()
        )))::int) as seconds
        from public.encore_media_transfer_request_limits where operation = %s
        """,
        (operation,),
    ).fetchone()["seconds"]


def reserve_request(request: Request, operation: Operation) -> None:
    if not commercial_enabled():
        raise HTTPException(404, "This Encore preview is unavailable")
    user = current_user(request)
    # Commit this attempt separately so malformed uploads and denied reads still count.
    with contextmanager(get_rest_client)(user) as data:
        rest = account(data)
        with rest._connection() as connection:
            allowed = connection.execute(
                """
                insert into public.encore_request_limits as rates
                    (member_id, operation, window_start, requests)
                values (%s, %s, statement_timestamp(), 1)
                on conflict (member_id, operation) do update
                set window_start = case
                        when rates.window_start + interval '1 minute' <= excluded.window_start
                        then excluded.window_start else rates.window_start end,
                    requests = case
                        when rates.window_start + interval '1 minute' <= excluded.window_start
                        then 1 else rates.requests + 1 end
                where rates.window_start + interval '1 minute' <= excluded.window_start
                    or rates.requests < %s
                returning 1
                """,
                (user.user_id, operation, REQUESTS_PER_MINUTE[operation]),
            ).fetchone()
            if allowed is not None:
                retry = _reserve_media_transfer(connection, operation)
                if retry is None:
                    return
            else:
                retry = connection.execute(
                    """
                    select greatest(1, ceil(extract(epoch from (
                        window_start + interval '1 minute' - clock_timestamp()
                    )))::int) as seconds
                    from public.encore_request_limits
                    where member_id = %s and operation = %s
                    """,
                    (user.user_id, operation),
                ).fetchone()["seconds"]
    raise HTTPException(
        429,
        "Too many requests. Try again shortly.",
        headers={"Retry-After": str(retry)},
    )


def limit_requests(operation: Operation) -> Callable[[Request], None]:
    def guard(request: Request) -> None:
        reserve_request(request, operation)

    return guard


def limit_lookups(request: Request) -> None:
    """Keep one account from using up the outside search services everyone shares."""
    if commercial_enabled() and not legacy_auth_enabled():
        reserve_request(request, "discovery")
