"""The Friends screen: who is waiting, who you are friends with, and who you might add.

A handle is made for members who never chose one, so nobody has to type one to add a friend.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import re
import secrets
import unicodedata
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends

from backend.account_data import AccountData
from backend.encore_activity import commercial_account
from backend.encore_groups import chat_enabled, chat_summaries
from backend.encore_shared_shows import ATTENDED, inviter_shows

router = APIRouter(prefix="/v1/encore/social", tags=["friends"])

_BLOCKED = """
    exists (
        select 1 from public.friend_controls b where b.blocked and (
            (b.member_id = %(member)s and b.other_member = {other})
            or (b.member_id = {other} and b.other_member = %(member)s)
        )
    )
"""


def ensure_profile(connection: Any, member: UUID) -> None:
    """Give a member a handle if they have none. Choosing one first is not required."""
    if connection.execute(
        "select 1 from public.social_profiles where member_id = %s", (member,)
    ).fetchone():
        return
    name = connection.execute(
        "select display_name from public.app_members where user_id = %s", (member,)
    ).fetchone()["display_name"]
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]", "", plain)[:16] or "friend"
    for _ in range(5):
        written = connection.execute(
            "insert into public.social_profiles (member_id, handle) values (%s, %s) "
            "on conflict do nothing returning handle",
            (member, f"{base}_{secrets.token_hex(3)}"),
        ).fetchone()
        if written:
            return


def connect_inviter(connection: Any, member: UUID) -> None:
    """Someone who joins from a member's invite link starts out as their friend."""
    link = connection.execute(
        """
        select l.created_by from public.encore_invite_links l
        join public.app_members m on m.user_id = l.created_by
        where l.member_id = %s and l.created_by <> l.member_id
            and m.is_active and m.deleted_at is null
        """,
        (member,),
    ).fetchone()
    if not link:
        return
    inviter = link["created_by"]
    ensure_profile(connection, member)
    ensure_profile(connection, inviter)
    first, second = sorted((member, inviter))
    connection.execute(
        "insert into public.friendships (first_member, second_member, requester, accepted_at) "
        "values (%s, %s, %s, now()) on conflict (first_member, second_member) "
        "do update set accepted_at = coalesce(friendships.accepted_at, now())",
        (first, second, inviter),
    )


def _relations(connection, member) -> list[dict[str, Any]]:
    return connection.execute(
        """
        with related as (
            select case when first_member = %(member)s then second_member
                        else first_member end as other,
                   case when accepted_at is not null then 'accepted'
                        when requester = %(member)s then 'requested'
                        else 'received' end as relationship
            from public.friendships where %(member)s in (first_member, second_member)
            union all
            select other_member, 'blocked' from public.friend_controls
            where member_id = %(member)s and blocked
        )
        select r.other, s.handle, r.relationship, coalesce(c.muted, false) as muted,
               -- A name stays private until both sides have agreed to connect.
               case when r.relationship in ('accepted', 'received') then m.display_name
                    else s.handle end as display_name
        from related r
        join public.social_profiles s on s.member_id = r.other
        join public.app_members m on m.user_id = r.other
            and m.is_active and m.deleted_at is null
        left join public.friend_controls c on c.member_id = %(member)s
            and c.other_member = r.other
        order by display_name, s.handle
        """,
        {"member": member},
    ).fetchall()


def _suggestions(connection, member) -> list[dict[str, Any]]:
    """Friends of your friends only. Nobody else's name is offered."""
    return connection.execute(
        f"""
        with mine as (
            select case when first_member = %(member)s then second_member
                        else first_member end as friend
            from public.friendships
            where %(member)s in (first_member, second_member) and accepted_at is not null
        ), theirs as (
            select case when f.first_member = mine.friend then f.second_member
                        else f.first_member end as other, mine.friend
            from mine join public.friendships f
                on mine.friend in (f.first_member, f.second_member) and f.accepted_at is not null
        )
        select s.handle, m.display_name, min(v.display_name) as via
        from theirs t
        join public.social_profiles s on s.member_id = t.other
        join public.app_members m on m.user_id = t.other and m.is_active and m.deleted_at is null
        join public.app_members v on v.user_id = t.friend and v.is_active and v.deleted_at is null
        where t.other <> %(member)s
          and not exists (
              select 1 from public.friendships f
              where f.first_member = least(t.other, %(member)s::uuid)
                and f.second_member = greatest(t.other, %(member)s::uuid)
          )
          and not {_BLOCKED.format(other="t.other")}
        group by s.handle, m.display_name
        order by m.display_name, s.handle limit 20
        """,
        {"member": member},
    ).fetchall()


def _attended(connection, library, member) -> set[tuple[str, Any]]:
    rows = connection.execute(ATTENDED, {"library": library, "member": member}).fetchall()
    return {(row["artist"].casefold(), row["concert_date"]) for row in rows}


def _together(connection, rest: AccountData, relations) -> dict[UUID, int]:
    """Shows both friends logged. Someone only asking is matched against your own notes."""
    member = rest.member.user_id
    counts: dict[UUID, int] = {}
    mine = _attended(connection, rest.library_id, member)
    named = None
    for row in relations:
        if row["relationship"] == "accepted":
            library = connection.execute(
                "select library_id from public.library_memberships where member_id = %s limit 1",
                (row["other"],),
            ).fetchone()
            shown = connection.execute(
                "select show_concerts from public.encore_preferences where member_id = %s",
                (row["other"],),
            ).fetchone()
            if library and (shown is None or shown["show_concerts"]):
                theirs = _attended(connection, library["library_id"], row["other"])
                counts[row["other"]] = len(mine & theirs)
        elif row["relationship"] == "received":
            if named is None:
                named = [
                    {guest.casefold() for guest in show["with"]}
                    for show in inviter_shows(connection, rest.library_id, member)
                ]
            name = row["display_name"].casefold()
            names = {name, name.split()[0]} if name.split() else {name}
            counts[row["other"]] = sum(1 for guests in named if guests & names)
    return counts


def _requests_waiting(connection, member) -> int:
    return connection.execute(
        f"""
        select count(*) as total from public.friendships f
        join public.app_members m on m.user_id = f.requester and m.is_active
            and m.deleted_at is null
        where %(member)s in (f.first_member, f.second_member) and f.accepted_at is null
            and f.requester <> %(member)s and not {_BLOCKED.format(other="f.requester")}
        """,
        {"member": member},
    ).fetchone()["total"]


@router.get("/people")
def people(rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        ensure_profile(connection, member)
        relations = _relations(connection, member)
        together = _together(connection, rest, relations)
        suggestions = _suggestions(connection, member)
        handle = connection.execute(
            "select handle from public.social_profiles where member_id = %s", (member,)
        ).fetchone()["handle"]

    def listed(relationship):
        return [
            {
                "handle": row["handle"],
                "display_name": row["display_name"],
                "muted": row["muted"],
                "together": together.get(row["other"], 0),
            }
            for row in relations
            if row["relationship"] == relationship
        ]

    return {
        "chat": chat_enabled(),
        "handle": handle,
        "requests": listed("received"),
        "friends": listed("accepted"),
        "sent": listed("requested"),
        "blocked": listed("blocked"),
        "suggestions": suggestions,
    }


@router.get("/badges")
def badges(rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        unread = 0
        if chat_enabled():
            unread = sum(1 for chat in chat_summaries(connection, member) if chat["unread"])
        return {"requests": _requests_waiting(connection, member), "unread": unread}
