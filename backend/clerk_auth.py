from __future__ import annotations

import re
from functools import lru_cache
from typing import Any
from urllib.parse import urlparse
from uuid import UUID

import httpx
import jwt
import psycopg
from fastapi import HTTPException, Request

from backend import db_pool
from backend.settings import Settings, commercial_enabled

_CLERK_USER_ID = re.compile(r"user_[a-zA-Z0-9]+")
_CLERK_SESSION_ID = re.compile(r"sess_[a-zA-Z0-9]+")


@lru_cache(maxsize=4)
def _keys(issuer: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(f"{issuer}/.well-known/jwks.json", timeout=5)


def _provider_record(settings: Settings, resource: str) -> dict[str, Any]:
    try:
        result = httpx.get(
            f"https://api.clerk.com/v1/{resource}",
            headers={"Authorization": f"Bearer {settings.clerk_secret_key}"},
            timeout=5,
        )
        if result.status_code == 404:
            raise HTTPException(401, "Sign in again")
        result.raise_for_status()
        return result.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Sign-in service is unavailable") from exc


def _verified_session(request: Request, settings: Settings) -> str:
    issuer = urlparse(settings.clerk_issuer)
    if (
        issuer.scheme != "https"
        or not issuer.hostname
        or issuer.username
        or issuer.path
        or issuer.query
        or issuer.fragment
        or not settings.clerk_app_origin
        or not settings.clerk_secret_key
        or settings.data_provider != "neon"
        or not settings.database_url
    ):
        raise HTTPException(503, "Account sign-in is not configured")

    auth_header = request.headers.get("authorization")
    if auth_header is not None:
        scheme, _, token = auth_header.partition(" ")
        if scheme.lower() != "bearer":
            raise HTTPException(401, "Sign in to Encore")
    else:
        token = request.cookies.get("__session", "")
        if token and request.method not in {"GET", "HEAD"}:
            if request.headers.get("origin") != settings.clerk_app_origin:
                raise HTTPException(403, "Request origin is not allowed")
    if not token:
        raise HTTPException(401, "Sign in to Encore")

    try:
        key = _keys(settings.clerk_issuer).get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            key,
            algorithms=["RS256"],
            issuer=settings.clerk_issuer,
            options={"require": ["iss", "sub", "exp", "iat", "nbf", "sid", "azp"]},
            leeway=5,
        )
    except jwt.PyJWKClientConnectionError as exc:
        raise HTTPException(503, "Sign-in service is unavailable") from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(401, "Sign in again") from exc

    subject, session_id = claims["sub"], claims["sid"]
    if (
        not isinstance(subject, str)
        or not _CLERK_USER_ID.fullmatch(subject)
        or not isinstance(session_id, str)
        or not _CLERK_SESSION_ID.fullmatch(session_id)
        or claims["azp"] != settings.clerk_app_origin
        or claims.get("sts") not in (None, "active")
        or "act" in claims
    ):
        raise HTTPException(401, "Sign in again")
    session = _provider_record(settings, f"sessions/{session_id}")
    if session.get("status") != "active" or session.get("user_id") != subject:
        raise HTTPException(401, "Sign in again")
    return subject


def _enroll(
    cursor: psycopg.Cursor, settings: Settings, subject: str, invitation_proof: str | None
) -> None:
    profile = _provider_record(settings, f"users/{subject}")
    metadata = profile.get("public_metadata") or {}
    try:
        enrollment_id = UUID(invitation_proof or str(metadata.get("encore_enrollment")))
    except ValueError as exc:
        raise HTTPException(403, "Accept your Encore invitation first") from exc
    email = next(
        (
            entry.get("email_address")
            for entry in profile.get("email_addresses", [])
            if entry.get("id") == profile.get("primary_email_address_id")
            and (entry.get("verification") or {}).get("status") == "verified"
        ),
        None,
    )
    if not email or profile.get("id") != subject:
        raise HTTPException(403, "Verify the email address used for your invitation")

    cursor.execute(
        """
        select e.member_id
        from public.auth_enrollments e
        join public.app_members m on m.user_id = e.member_id
        where e.id = %s and e.used_at is null and e.expires_at > now()
          and m.is_active and m.deleted_at is null and m.email = %s
        for update of e
        """,
        (enrollment_id, email),
    )
    enrollment = cursor.fetchone()
    if enrollment is None:
        # An overlapping request may have completed this same enrollment.
        if _membership(cursor, settings.clerk_issuer, subject):
            return
        raise HTTPException(403, "This Encore invitation is no longer valid")
    cursor.execute(
        """
        insert into public.auth_identities (issuer, subject, member_id)
        values (%s, %s, %s) on conflict do nothing returning member_id
        """,
        (settings.clerk_issuer, subject, enrollment["member_id"]),
    )
    if cursor.fetchone() is None:
        raise HTTPException(403, "This Encore account already has a sign-in")
    cursor.execute(
        "update public.auth_enrollments set used_at = now() where id = %s", (enrollment_id,)
    )
    if commercial_enabled():
        # Imported here: the social module sits above sign-in in the import order.
        from backend.encore_social import connect_inviter

        connect_inviter(cursor, enrollment["member_id"])


def _membership(cursor: psycopg.Cursor, issuer: str, subject: str) -> dict[str, Any] | None:
    cursor.execute(
        """
        select m.user_id, m.email::text, m.display_name, l.library_id, l.role
        from public.auth_identities a
        join public.app_members m on m.user_id = a.member_id
        left join public.library_memberships l on l.member_id = m.user_id
        where a.issuer = %s and a.subject = %s and m.is_active and m.deleted_at is null
        order by l.library_id limit 2
        """,
        (issuer, subject),
    )
    rows = cursor.fetchall()
    if not rows:
        return None
    if len(rows) != 1 or rows[0]["library_id"] is None:
        raise HTTPException(403, "This account needs an Encore library")
    return rows[0]


def resolve_clerk_member(request: Request, settings: Settings) -> dict[str, Any]:
    subject = _verified_session(request, settings)
    try:
        with (
            db_pool.connection(settings.database_url, connect_timeout=5) as connection,
            connection.transaction(),
            connection.cursor() as cursor,
        ):
            member = _membership(cursor, settings.clerk_issuer, subject)
            if member is None:
                _enroll(cursor, settings, subject, request.headers.get("X-Encore-Enrollment"))
                member = _membership(cursor, settings.clerk_issuer, subject)
            if member is None:
                raise HTTPException(403, "This Encore account is unavailable")
            return member
    except psycopg.Error as exc:
        raise HTTPException(503, "Account data is unavailable") from exc
