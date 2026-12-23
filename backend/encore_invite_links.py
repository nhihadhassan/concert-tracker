"""One-time links: a member makes one, and the person who opens it enters their own email.

Opening a link never signs anyone in. Clerk emails the invitation to the address entered,
so only someone who can read that inbox can finish joining.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import hashlib
import logging
import re
import secrets
import unicodedata
from typing import Any, Optional
from uuid import UUID, uuid4

import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field, field_validator

from backend import db_pool
from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import commercial_account
from backend.encore_operations import is_moderator
from backend.encore_request_limits import limit_requests
from backend.encore_shared_shows import inviter_shows
from backend.settings import Settings, commercial_enabled, get_settings

logger = logging.getLogger(__name__)
CLAIM_PATH = "/v1/invite-links/claim"
MAX_OPEN_LINKS = 5  # unused links one member can have out at once
MAX_OPEN_LINKS_OWNER = 20
MAX_ATTEMPTS = 5
# No 0/o or 1/l/i, so a code can be read aloud. Ten of these is about 800 trillion codes.
CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
CODE_LENGTH = 10
INVALID = "This invite link is no longer valid"
EMAIL_REFUSED = "That email can't be used here. Try another, or sign in if you already have Encore."

router = APIRouter(prefix="/v1/encore/invite-links", tags=["encore-invites"])
public_router = APIRouter(tags=["encore-invites"])

_JOINED = "exists (select 1 from public.auth_identities i where i.member_id = l.member_id)"


class InviteLinkWrite(StrictAlbumInput):
    display_name: str = Field(max_length=80)
    concert_ids: list[UUID] = Field(default_factory=list, max_length=100)

    @field_validator("display_name")
    @classmethod
    def named(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Enter a name")
        return value


class InviteClaim(StrictAlbumInput):
    token: str = Field(min_length=12, max_length=100)
    email: str = Field(max_length=254)

    @field_validator("email")
    @classmethod
    def address(cls, value: str) -> str:
        value = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("Enter a valid email address")
        return value


def _new_token(display_name: str) -> str:
    """Their first name, so the link is recognisable, then the part that keeps it secret."""
    plain = unicodedata.normalize("NFKD", display_name).encode("ascii", "ignore").decode()
    words = re.findall(r"[a-z0-9]+", plain.lower())
    name = words[0][:20] if words else "friend"
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    return f"{name}-{code}"


def _clerk(settings: Settings, path: str, body: Optional[dict[str, Any]] = None) -> httpx.Response:
    return httpx.post(
        f"https://api.clerk.com/v1/{path}",
        headers={"Authorization": f"Bearer {settings.clerk_secret_key}"},
        json=body or {},
        timeout=12,
    )


def _cancel_clerk(settings: Settings, invitation_id: Optional[str]) -> None:
    """Best effort. Encore refuses the old invitation whether or not Clerk answers."""
    if not invitation_id:
        return
    try:
        _clerk(settings, f"invitations/{invitation_id}/revoke")
    except httpx.HTTPError:
        logger.warning("Clerk did not confirm that an invitation was cancelled")


def _joined(connection, member_id: Optional[UUID]) -> bool:
    if member_id is None:
        return False
    # Wait for anyone finishing this invitation right now before deciding.
    connection.execute(
        "select id from public.auth_enrollments where member_id = %s for update", (member_id,)
    ).fetchall()
    return (
        connection.execute(
            "select 1 from public.auth_identities where member_id = %s", (member_id,)
        ).fetchone()
        is not None
    )


def _discard(connection, link: dict[str, Any]) -> None:
    """Remove a link and the empty account it reserved. Never call this for someone who joined."""
    member = link["member_id"]
    if member is not None:
        connection.execute("delete from public.auth_enrollments where member_id = %s", (member,))
        libraries = connection.execute(
            "delete from public.library_memberships where member_id = %s returning library_id",
            (member,),
        ).fetchall()
        for row in libraries:
            connection.execute("delete from public.libraries where id = %s", (row["library_id"],))
        connection.execute("delete from public.app_members where user_id = %s", (member,))
    connection.execute("delete from public.encore_invite_links where id = %s", (link["id"],))


@router.get("")
def invite_links(rest: AccountData = Depends(commercial_account)):
    """Each member sees the links they made. The person who runs Encore sees them all."""
    member = rest.member.user_id
    with rest._connection() as connection:
        return connection.execute(
            f"""
            select l.id, l.display_name, m.email::text as email, l.expires_at,
                case when l.created_by <> %(member)s then c.display_name end as invited_by,
                case when {_JOINED} then 'joined'
                     when l.expires_at <= now() then 'expired'
                     when l.member_id is not null then 'emailed'
                     else 'waiting' end as status
            from public.encore_invite_links l
            left join public.app_members m on m.user_id = l.member_id
            join public.app_members c on c.user_id = l.created_by
            where %(all)s or l.created_by = %(member)s
            order by l.created_at desc, l.id limit 50
            """,
            {"member": member, "all": is_moderator(member)},
        ).fetchall()


@router.get("/shows")
def shows_to_suggest(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return inviter_shows(connection, rest.library_id, rest.member.user_id)


@router.post("", dependencies=[Depends(limit_requests("social"))])
def create_invite_link(payload: InviteLinkWrite, rest: AccountData = Depends(commercial_account)):
    settings = get_settings()
    member = rest.member.user_id
    allowed = MAX_OPEN_LINKS_OWNER if is_moderator(member) else MAX_OPEN_LINKS
    token = _new_token(payload.display_name)
    with rest._connection() as connection:
        # Two taps at once must not slip past the limit.
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"invite-links:{member}",)
        )
        waiting = connection.execute(
            f"""
            select count(*) as total from public.encore_invite_links l
            where l.created_by = %s and l.expires_at > now() and not {_JOINED}
            """,
            (member,),
        ).fetchone()["total"]
        if waiting >= allowed:
            raise HTTPException(409, "Cancel an unused invite link before making another")
        connection.execute(
            """
            insert into public.encore_invite_links
                (token_hash, created_by, display_name, concert_ids)
            select %s, %s, %s, coalesce(array_agg(concert_id), '{}')
            from public.library_concerts where library_id = %s and concert_id = any(%s)
            """,
            (
                _hash(token),
                rest.member.user_id,
                payload.display_name,
                rest.library_id,
                payload.concert_ids,
            ),
        )
    # After the # so the secret never reaches a server log.
    return {"url": f"{settings.clerk_app_origin}/#invite={token}"}


@router.delete("/{link_id}")
def cancel_invite_link(link_id: UUID, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        link = connection.execute(
            """
            select id, member_id, clerk_invitation_id from public.encore_invite_links
            where id = %s and (%s or created_by = %s) for update
            """,
            (link_id, is_moderator(rest.member.user_id), rest.member.user_id),
        ).fetchone()
        if not link:
            raise HTTPException(404, "Invite link not found")
        if _joined(connection, link["member_id"]):
            raise HTTPException(409, "This person has already joined")
        _discard(connection, link)
    _cancel_clerk(get_settings(), link["clerk_invitation_id"])
    return {"ok": True}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _reserve_attempt(connection, token: str) -> None:
    """Saved on its own, so a failed try still counts."""
    link = connection.execute(
        """
        update public.encore_invite_links set attempts = attempts + 1
        where token_hash = %s and expires_at > now() returning attempts
        """,
        (_hash(token),),
    ).fetchone()
    if not link:
        raise HTTPException(404, INVALID)


def _member_for(connection, settings: Settings, link: dict[str, Any], email: str) -> UUID:
    """Give the link an empty private account under this email, or move the one it has."""
    held = connection.execute(
        "select user_id from public.app_members where email = %s", (email,)
    ).fetchone()
    if held and held["user_id"] != link["member_id"]:
        # An earlier link that ran out may still hold this address for someone who never joined.
        stale = connection.execute(
            """
            select id, member_id, clerk_invitation_id from public.encore_invite_links
            where member_id = %s and expires_at <= now() for update
            """,
            (held["user_id"],),
        ).fetchone()
        if not stale or _joined(connection, held["user_id"]):
            raise HTTPException(409, EMAIL_REFUSED)
        _discard(connection, stale)
        _cancel_clerk(settings, stale["clerk_invitation_id"])
    if link["member_id"] is not None:
        connection.execute(
            "update public.app_members set email = %s where user_id = %s",
            (email, link["member_id"]),
        )
        return link["member_id"]
    member_id, library_id = uuid4(), uuid4()
    connection.execute(
        "insert into public.app_members (user_id, email, display_name) values (%s, %s, %s)",
        (member_id, email, link["display_name"]),
    )
    connection.execute(
        "insert into public.libraries (id, name) values (%s, %s)",
        (library_id, f"{link['display_name']}'s library"),
    )
    connection.execute(
        "insert into public.library_memberships (library_id, member_id, role) "
        "values (%s, %s, 'owner')",
        (library_id, member_id),
    )
    return member_id


def _claim(connection, settings: Settings, payload: InviteClaim) -> None:
    link = connection.execute(
        """
        select id, display_name, member_id, clerk_invitation_id, attempts
        from public.encore_invite_links
        where token_hash = %s and expires_at > now() for update
        """,
        (_hash(payload.token),),
    ).fetchone()
    if not link or _joined(connection, link["member_id"]):
        raise HTTPException(404, INVALID)
    if link["attempts"] > MAX_ATTEMPTS:
        raise HTTPException(429, "This link has been tried too many times. Ask for a new one.")
    member_id = _member_for(connection, settings, link, payload.email)
    # Only the newest email can finish joining.
    connection.execute("delete from public.auth_enrollments where member_id = %s", (member_id,))
    enrollment = connection.execute(
        """
        insert into public.auth_enrollments (member_id, expires_at)
        values (%s, now() + interval '2 days') returning id
        """,
        (member_id,),
    ).fetchone()["id"]
    _cancel_clerk(settings, link["clerk_invitation_id"])
    try:
        response = _clerk(
            settings,
            "invitations",
            {
                "email_address": payload.email,
                "expires_in_days": 2,
                "notify": True,
                # An earlier invitation to this address, even an expired one, would otherwise
                # refuse the new one. Who may join is still decided by our own enrollment.
                "ignore_existing": True,
                "redirect_url": f"{settings.clerk_app_origin}/?join={enrollment}",
                "public_metadata": {"encore_enrollment": str(enrollment)},
            },
        )
        if response.status_code in {400, 422}:
            raise HTTPException(409, EMAIL_REFUSED)
        response.raise_for_status()
        invitation_id = str(response.json()["id"])
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(503, "The email could not be sent. Try again shortly.") from exc
    connection.execute(
        "update public.encore_invite_links set member_id = %s, clerk_invitation_id = %s "
        "where id = %s",
        (member_id, invitation_id, link["id"]),
    )


@public_router.post(CLAIM_PATH)
def claim_invite_link(payload: InviteClaim):
    """The one signed-out address that can change anything. The link's secret is the permission."""
    settings = get_settings()
    if (
        not commercial_enabled()
        or settings.auth_mode != "clerk"
        or settings.data_provider != "neon"
        or not (settings.database_url and settings.clerk_secret_key and settings.clerk_app_origin)
    ):
        raise HTTPException(404, INVALID)
    try:
        with db_pool.connection(settings.database_url, connect_timeout=5) as connection:
            with connection.transaction():
                _reserve_attempt(connection, payload.token)
            with connection.transaction():
                _claim(connection, settings, payload)
    except psycopg.errors.UniqueViolation as exc:
        raise HTTPException(409, EMAIL_REFUSED) from exc
    except psycopg.Error as exc:
        raise HTTPException(503, "Encore is unavailable. Try again shortly.") from exc
    return {"ok": True}
