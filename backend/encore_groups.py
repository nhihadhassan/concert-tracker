"""Private concert and album planning rooms for accepted Encore friends."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, HttpUrl

from backend.account_data import AccountData
from backend.encore_request_limits import limit_requests
from backend.encore_shared_shows import public_image
from backend.friends_routes import _show_posts, account
from backend.identity import PublicUser, current_user
from backend.library_routes import _find_concert

router = APIRouter(prefix="/v1/encore/groups", tags=["groups"])


class RoomCreate(BaseModel):
    kind: Literal["concert", "album"]
    concert_id: Optional[UUID] = None
    album_id: Optional[UUID] = None
    title: Optional[str] = Field(default=None, max_length=120)


class InviteWrite(BaseModel):
    handle: str = Field(min_length=3, max_length=24)


class RsvpWrite(BaseModel):
    status: Literal["interested", "going", "pass"]


class MeetupWrite(BaseModel):
    details: str = Field(default="", max_length=1000)


class PollWrite(BaseModel):
    question: str = Field(min_length=1, max_length=200)
    options: list[str] = Field(min_length=2, max_length=8)


class VoteWrite(BaseModel):
    option_index: int = Field(ge=0, le=7)


class ScheduleConfirm(BaseModel):
    revision: int = Field(ge=1)


class ListeningWrite(BaseModel):
    links: list[HttpUrl] = Field(max_length=5)
    scheduled_local: Optional[datetime] = None
    timezone: Optional[str] = Field(default=None, max_length=80)


class BallotWrite(BaseModel):
    track_id: UUID
    rank: Optional[int] = Field(default=None, ge=1, le=100)


class MessageWrite(BaseModel):
    body: str = Field(default="", max_length=2000)
    show_id: Optional[UUID] = None  # a concert from the sender's own library
    link_kind: Optional[Literal["concert", "album"]] = None
    link_id: Optional[UUID] = None


class ScoreWrite(BaseModel):
    score: float = Field(ge=0, le=10)


class ReportWrite(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class ChatCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    handles: list[str] = Field(min_length=1, max_length=20)


SHARED_SHOW = "Shared a show"


def chat_enabled() -> bool:
    return os.getenv("ENCORE_GROUP_CHAT_ENABLED", "").strip().lower() == "true"


def _chat_enabled():
    if not chat_enabled():
        raise HTTPException(404, "Chat is unavailable")


def _authorized_link(
    connection: Any,
    rest: AccountData,
    kind: Optional[str],
    target: Optional[UUID],
    recipients: list[UUID],
    viewer: UUID,
) -> Optional[str]:
    if not kind or not target:
        return None
    if kind == "concert":
        for member_id in recipients:
            if not _show_posts(rest, member_id, target):
                return None
        return f"/?show={target}"
    if kind == "album":
        accessible = connection.execute(
            """select count(distinct lm.member_id) as count
               from public.library_memberships lm
               join public.library_albums la on la.library_id=lm.library_id
               join public.albums a on a.id=la.album_id and a.deleted_at is null
               where la.album_id=%s and lm.member_id=any(%s)""",
            (target, recipients),
        ).fetchone()["count"]
        if accessible != len(set(recipients)):
            return None
        if not rest.select(
            "albums", params={"id": f"eq.{target}", "deleted_at": "is.null", "limit": 1}
        ):
            return None
        return f"/?album={target}"
    return None


_OPEN_TO_MEMBER = """
          and (%(allow_blocked)s
               or (c.kind = 'group' and c.creator_id = %(member)s) or not exists (
              select 1 from public.encore_chat_members other
              where other.chat_id = c.id and other.member_id <> %(member)s
                and other.left_at is null and other.removed_at is null
                and (
                    (c.kind = 'direct' and not exists (
                        select 1 from public.friendships f
                        where f.first_member = least(%(member)s::uuid, other.member_id)
                          and f.second_member = greatest(%(member)s::uuid, other.member_id)
                          and f.accepted_at is not null
                    ))
                    or exists (
                        select 1 from public.friend_controls b where b.blocked and (
                            (b.member_id = %(member)s and b.other_member = other.member_id)
                            or (b.member_id = other.member_id and b.other_member = %(member)s)
                        )
                    )
                )
          ))
"""


def _chat_access(connection: Any, chat_id: UUID, member_id: UUID, *, allow_blocked=False):
    row = connection.execute(
        """
        select c.*, m.muted from public.encore_chats c
        join public.encore_chat_members m on m.chat_id = c.id
        where c.id = %(chat)s and m.member_id = %(member)s
          and m.left_at is null and m.removed_at is null
"""
        + _OPEN_TO_MEMBER,
        {"chat": chat_id, "member": member_id, "allow_blocked": allow_blocked},
    ).fetchone()
    if not row:
        raise HTTPException(404, "Chat not found")
    return row


def unread_chats(connection: Any, member_id: UUID) -> int:
    return connection.execute(
        """
        select count(*) as total from public.encore_chats c
        join public.encore_chat_members m on m.chat_id = c.id
        join lateral (
            select x.member_id, x.created_at from public.encore_chat_messages x
            where x.chat_id = c.id order by x.created_at desc, x.id desc limit 1
        ) last on true
        where m.member_id = %(member)s and m.left_at is null and m.removed_at is null
          and not m.muted and last.member_id <> %(member)s
          and last.created_at > coalesce(m.last_read_at, m.joined_at)
        """
        + _OPEN_TO_MEMBER,
        {"member": member_id, "allow_blocked": False},
    ).fetchone()["total"]


def chat_summaries(connection: Any, member_id: UUID) -> list[dict[str, Any]]:
    """A member's chats, newest talk first, with whether anything in each is unread."""
    ids = connection.execute(
        """select c.id from public.encore_chats c
      join public.encore_chat_members m on m.chat_id=c.id
      where m.member_id=%s and m.left_at is null and m.removed_at is null
      order by coalesce((select max(x.created_at) from public.encore_chat_messages x
          where x.chat_id=c.id), c.created_at) desc limit 100""",
        (member_id,),
    ).fetchall()
    result = []
    for item in ids:
        try:
            chat = _chat_access(connection, item["id"], member_id)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        others = connection.execute(
            """select a.display_name from public.encore_chat_members m
          join public.app_members a on a.user_id=m.member_id
          where m.chat_id=%s and m.member_id<>%s and m.left_at is null and m.removed_at is null
          order by m.joined_at""",
            (chat["id"], member_id),
        ).fetchall()
        last = connection.execute(
            """select x.body, x.created_at, x.member_id=%s as mine, a.display_name,
              x.created_at > coalesce(m.last_read_at, m.joined_at) as fresh
          from public.encore_chat_messages x
          join public.encore_chat_members m on m.chat_id=x.chat_id and m.member_id=%s
          join public.app_members a on a.user_id=x.member_id
          where x.chat_id=%s order by x.created_at desc, x.id desc limit 1""",
            (member_id, member_id, chat["id"]),
        ).fetchone()
        result.append(
            {
                "id": chat["id"],
                "kind": chat["kind"],
                "name": chat["name"],
                "title": chat["name"] or (others[0]["display_name"] if others else "Chat"),
                "muted": chat["muted"],
                "unread": bool(last and last["fresh"] and not last["mine"] and not chat["muted"]),
                "last": None
                if not last or chat["muted"]
                else {
                    "body": last["body"],
                    "created_at": last["created_at"],
                    "mine": last["mine"],
                    "display_name": last["display_name"],
                },
            }
        )
    return result


@router.get("/chats")
def chats(user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)):
    _chat_enabled()
    with rest._connection() as connection:
        return chat_summaries(connection, user.user_id)


@router.post("/chats", dependencies=[Depends(limit_requests("social"))])
def create_chat(
    payload: ChatCreate,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    name = payload.name.strip()
    if not name:
        raise HTTPException(422, "Enter a chat name")
    with rest._connection() as connection:
        unique_handles = list(dict.fromkeys(handle.strip().lower() for handle in payload.handles))
        members = []
        for handle in unique_handles:
            profile = connection.execute(
                "select member_id from public.social_profiles where handle=%s", (handle,)
            ).fetchone()
            if (
                not profile
                or profile["member_id"] == user.user_id
                or not _friend(connection, user.user_id, profile["member_id"])
            ):
                raise HTTPException(404, "Every chat member must be an accepted friend")
            members.append(profile["member_id"])
        chat = connection.execute(
            "insert into public.encore_chats(kind,name,creator_id) values('group',%s,%s) "
            "returning id",
            (name, user.user_id),
        ).fetchone()
        connection.execute(
            """
            insert into public.encore_chat_members (chat_id, member_id)
            select %s, unnest(%s::uuid[])
            """,
            (chat["id"], [user.user_id, *members]),
        )
    return {"id": chat["id"]}


@router.post("/chats/direct/{handle}", dependencies=[Depends(limit_requests("social"))])
def direct_chat(
    handle: str, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    _chat_enabled()
    with rest._connection() as connection:
        profile = connection.execute(
            "select member_id from public.social_profiles where handle=%s", (handle.lower(),)
        ).fetchone()
        if (
            not profile
            or profile["member_id"] == user.user_id
            or not _friend(connection, user.user_id, profile["member_id"])
        ):
            raise HTTPException(404, "Accepted friend not found")
        other_id = profile["member_id"]
        low, high = sorted((str(user.user_id), str(other_id)))
        direct_key = f"{low}:{high}"
        chat = connection.execute(
            """insert into public.encore_chats(kind,creator_id,direct_key)
          values('direct',%s,%s) on conflict(direct_key) do update
              set direct_key=excluded.direct_key
          returning id""",
            (user.user_id, direct_key),
        ).fetchone()
        connection.execute(
            """
            insert into public.encore_chat_members (chat_id, member_id) values (%s, %s), (%s, %s)
            on conflict (chat_id, member_id) do update set left_at = null
              where encore_chat_members.member_id = %s
            """,
            (chat["id"], user.user_id, chat["id"], other_id, user.user_id),
        )
    return {"id": chat["id"]}


def _page_messages(connection, kind, item_id, before, before_id):
    if (before is None) != (before_id is None):
        raise HTTPException(422, "Use both values from the message cursor")
    if before is not None and before.utcoffset() is None:
        raise HTTPException(422, "Message cursor timestamps need a time zone")
    table, relationship = {
        "room": ("encore_room_messages", "room_id"),
        "chat": ("encore_chat_messages", "chat_id"),
    }[kind]
    rows = connection.execute(
        sql.SQL(
            """
            select id, member_id, body, link_kind, link_id, created_at, {}
            from public.{} where {} = %s
                and (%s::timestamptz is null or (created_at, id) < (%s, %s))
            order by created_at desc, id desc limit 101
            """
        ).format(
            sql.Identifier("show") if kind == "chat" else sql.SQL("null as show"),
            sql.Identifier(table),
            sql.Identifier(relationship),
        ),
        (item_id, before, before, before_id),
    ).fetchall()
    older = None
    if len(rows) > 100:
        rows = rows[:100]
        older = {"before": rows[-1]["created_at"], "before_id": rows[-1]["id"]}
    rows.reverse()
    return rows, older


@router.get("/chats/{chat_id}")
def get_chat(
    chat_id: UUID,
    before: Optional[datetime] = None,
    before_id: Optional[UUID] = None,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    with rest._connection() as connection:
        chat = _chat_access(connection, chat_id, user.user_id)
        members = connection.execute(
            """select m.member_id,p.handle,a.display_name,m.muted,
          (m.member_id=%s) as is_me from public.encore_chat_members m
          join public.social_profiles p on p.member_id=m.member_id
          join public.app_members a on a.user_id=m.member_id
          where m.chat_id=%s and m.left_at is null and m.removed_at is null order by m.joined_at""",
            (user.user_id, chat_id),
        ).fetchall()
        member_ids = [item["member_id"] for item in members]
        if before is None:
            connection.execute(
                "update public.encore_chat_members set last_read_at=now() "
                "where chat_id=%s and member_id=%s",
                (chat_id, user.user_id),
            )
        messages, older = (
            ([], None)
            if chat["muted"]
            else _page_messages(connection, "chat", chat_id, before, before_id)
        )
        rows = [
            {
                "id": row["id"],
                "member_id": row["member_id"],
                "body": row["body"],
                "created_at": row["created_at"],
                "show": row["show"],
                "link_href": _authorized_link(
                    connection, rest, row["link_kind"], row["link_id"], member_ids, user.user_id
                ),
            }
            for row in messages
        ]
    return {
        "chat": {
            "id": chat["id"],
            "kind": chat["kind"],
            "name": chat["name"],
            "muted": chat["muted"],
        },
        "members": members,
        "messages": rows,
        "older_messages": older,
    }


@router.post("/chats/{chat_id}/members", dependencies=[Depends(limit_requests("social"))])
def add_chat_member(
    chat_id: UUID,
    payload: InviteWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    with rest._connection() as connection:
        chat = _chat_access(connection, chat_id, user.user_id)
        if chat["kind"] != "group" or chat["creator_id"] != user.user_id:
            raise HTTPException(403, "Only the group creator can add members")
        profile = connection.execute(
            "select member_id from public.social_profiles where handle=%s",
            (payload.handle.lower(),),
        ).fetchone()
        if not profile or not _friend(connection, user.user_id, profile["member_id"]):
            raise HTTPException(404, "Accepted friend not found")
        connection.execute(
            """insert into public.encore_chat_members(chat_id,member_id) values(%s,%s)
          on conflict(chat_id,member_id) do update set left_at=null,removed_at=null""",
            (chat_id, profile["member_id"]),
        )
    return {"ok": True}


@router.post("/chats/{chat_id}/members/{member_id}/{action}")
def chat_member_action(
    chat_id: UUID,
    member_id: UUID,
    action: Literal["leave", "remove", "mute", "unmute"],
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    with rest._connection() as connection:
        chat = _chat_access(
            connection, chat_id, user.user_id, allow_blocked=action in {"leave", "remove"}
        )
        if action in {"mute", "unmute"}:
            if member_id != user.user_id:
                raise HTTPException(403, "You can only update your own mute setting")
            connection.execute(
                "update public.encore_chat_members set muted=%s where chat_id=%s and member_id=%s",
                (action == "mute", chat_id, user.user_id),
            )
        elif action == "leave":
            if member_id != user.user_id:
                raise HTTPException(403, "You can only leave as yourself")
            connection.execute(
                "update public.encore_chat_members set left_at=now() where chat_id=%s "
                "and member_id=%s",
                (chat_id, user.user_id),
            )
        else:
            if (
                chat["kind"] != "group"
                or chat["creator_id"] != user.user_id
                or member_id == user.user_id
            ):
                raise HTTPException(403, "Only the group creator can remove members")
            connection.execute(
                "update public.encore_chat_members set removed_at=now() where chat_id=%s "
                "and member_id=%s",
                (chat_id, member_id),
            )
    return {"ok": True}


@router.post("/chats/{chat_id}/messages", dependencies=[Depends(limit_requests("message"))])
def chat_message(
    chat_id: UUID,
    payload: MessageWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    body = payload.body.strip() or (SHARED_SHOW if payload.show_id else "")
    if not body or ((payload.link_kind is None) != (payload.link_id is None)):
        raise HTTPException(422, "Enter a message and provide both link fields when linking")
    with rest._connection() as connection:
        _chat_access(connection, chat_id, user.user_id)
        show = None
        if payload.show_id:
            concert = _find_concert(rest, payload.show_id)
            if not concert:
                raise HTTPException(404, "Show not found")
            image = concert.get("image_url") or ""
            # Only the public facts travel: never price, seat, notes or ratings.
            show = {
                "artist": concert["artist"],
                "venue": concert["venue"],
                "date": str(concert["concert_date"]),
                "image": public_image(image),
            }
        members = [
            row["member_id"]
            for row in connection.execute(
                "select member_id from public.encore_chat_members where chat_id=%s "
                "and left_at is null and removed_at is null",
                (chat_id,),
            ).fetchall()
        ]
        href = _authorized_link(
            connection, rest, payload.link_kind, payload.link_id, members, user.user_id
        )
        if payload.link_kind and href is None:
            raise HTTPException(404, "That link is not available to every chat member")
        row = connection.execute(
            """insert into public.encore_chat_messages
              (chat_id,member_id,body,link_kind,link_id,show)
          values(%s,%s,%s,%s,%s,%s) returning id,member_id,body,created_at,show""",
            (
                chat_id,
                user.user_id,
                body,
                payload.link_kind,
                payload.link_id,
                Jsonb(show) if show else None,
            ),
        ).fetchone()
    return {**row, "link_href": href}


@router.delete("/chats/{chat_id}/messages/{message_id}")
def delete_chat_message(
    chat_id: UUID,
    message_id: UUID,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    with rest._connection() as connection:
        _chat_access(connection, chat_id, user.user_id)
        row = connection.execute(
            "delete from public.encore_chat_messages where chat_id=%s and id=%s and member_id=%s "
            "returning id",
            (chat_id, message_id, user.user_id),
        ).fetchone()
    if not row:
        raise HTTPException(404, "Message not found")
    return {"ok": True}


@router.post(
    "/chats/{chat_id}/messages/{message_id}/report",
    dependencies=[Depends(limit_requests("report"))],
)
def report_chat_message(
    chat_id: UUID,
    message_id: UUID,
    payload: ReportWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    _chat_enabled()
    reason = payload.reason.strip()
    if not reason:
        raise HTTPException(422, "Enter a reason")
    with rest._connection() as connection:
        _chat_access(connection, chat_id, user.user_id)
        found = connection.execute(
            "select 1 from public.encore_chat_messages where chat_id=%s and id=%s "
            "and member_id<>%s",
            (chat_id, message_id, user.user_id),
        ).fetchone()
        if not found:
            raise HTTPException(404, "Message not found")
        connection.execute(
            "insert into public.encore_chat_message_reports(reporter_id,message_id,reason) "
            "values(%s,%s,%s) on conflict do nothing",
            (user.user_id, message_id, reason),
        )
    return {"ok": True}


CONCERT_SCHEDULE_STATE = """
    case when r.kind <> 'concert' then null
         when c.id is null or c.deleted_at is not null or c.status = 'Cancelled' then 'cancelled'
         when c.concert_date is distinct from r.local_date
           or c.artist is distinct from r.artist
           or c.venue is distinct from r.venue then 'changed'
         else 'current' end
"""


def _host_concert(connection, library_id, concert_id, *, lock=False):
    return connection.execute(
        """
        select c.artist, c.venue, c.concert_date, c.status, c.row_version as revision
        from public.concerts c
        join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
        where c.id = %s and c.deleted_at is null
        """
        + (" for share of c" if lock else ""),
        (library_id, concert_id),
    ).fetchone()


def _require_current_schedule(room) -> None:
    if room["schedule_status"] in {"changed", "cancelled"}:
        raise HTTPException(409, "This concert room needs an updated schedule")


def _room_access(
    connection: Any,
    room_id: UUID,
    member_id: UUID,
    *,
    lock: bool = False,
    allow_blocked: bool = False,
):
    row = connection.execute(
        f"""
        select r.*, m.muted, {CONCERT_SCHEDULE_STATE} as schedule_status
        from public.encore_rooms r
        join public.encore_room_members m on m.room_id = r.id
        left join public.concerts c on c.id = r.concert_id
        where r.id = %s and m.member_id = %s and m.left_at is null and m.removed_at is null
            and (%s or r.host_id = %s or not exists (
            select 1 from public.encore_room_members other
            join public.friend_controls b on b.blocked and (
                (b.member_id = %s and b.other_member = other.member_id) or
                (b.member_id = other.member_id and b.other_member = %s)
            )
            where other.room_id = r.id and other.member_id <> %s
              and other.left_at is null and other.removed_at is null
          ))
        """
        + (" for update of r, m" if lock else ""),
        (room_id, member_id, allow_blocked, member_id, member_id, member_id, member_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Room not found")
    return row


def _friend(connection: Any, member_id: UUID, other_id: UUID) -> bool:
    return bool(
        connection.execute(
            """
        select 1 from public.friendships f
        where f.first_member = least(%s::uuid, %s::uuid)
          and f.second_member = greatest(%s::uuid, %s::uuid) and f.accepted_at is not null
          and not exists (
            select 1 from public.friend_controls b where b.blocked and (
              (b.member_id = %s and b.other_member = %s) or
              (b.member_id = %s and b.other_member = %s)
            )
          )
        """,
            (member_id, other_id, member_id, other_id, member_id, other_id, other_id, member_id),
        ).fetchone()
    )


@router.get("")
def list_rooms(user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)):
    with rest._connection() as connection:
        return connection.execute(
            f"""
            select r.id, r.kind, r.title, r.artist, r.subject, r.venue, r.local_date,
                   r.venue_zone, r.host_id, r.created_at, r.closed_at, m.muted,
                   case when ({CONCERT_SCHEDULE_STATE}) in ('changed', 'cancelled')
                        and m.rsvp <> 'pass' then null else m.rsvp end as rsvp,
                   {CONCERT_SCHEDULE_STATE} as schedule_status
            from public.encore_rooms r join public.encore_room_members m on m.room_id = r.id
            left join public.concerts c on c.id = r.concert_id
            where m.member_id = %s and m.left_at is null and m.removed_at is null
              and not exists (
                select 1 from public.encore_room_members x
                join public.friend_controls b on b.blocked and (
                    (b.member_id = %s and b.other_member = x.member_id) or
                    (b.member_id = x.member_id and b.other_member = %s)
                )
                where x.room_id = r.id and x.member_id <> %s
                  and x.left_at is null and x.removed_at is null
              )
            order by r.created_at desc limit 100
            """,
            (user.user_id, user.user_id, user.user_id, user.user_id),
        ).fetchall()


@router.post("", dependencies=[Depends(limit_requests("social"))])
def create_room(
    payload: RoomCreate,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        if not connection.execute(
            "select 1 from public.social_profiles where member_id=%s", (user.user_id,)
        ).fetchone():
            raise HTTPException(409, "Set a Friends handle first")
        if payload.kind == "concert":
            if payload.concert_id is None or payload.album_id is not None:
                raise HTTPException(422, "Choose a concert for this room")
            concert = _find_concert(rest, payload.concert_id)
            if not concert:
                raise HTTPException(404, "Concert not found")
            if concert["status"] == "Cancelled":
                raise HTTPException(409, "A cancelled concert cannot start a room")
            artist = concert["artist"]
            subject = concert["concert_date"]
            venue = concert["venue"]
            day = subject
            zone = "America/Toronto"
            title = payload.title or f"{artist} at {venue}"[:120].rstrip()
            concert_id, album_id = payload.concert_id, None
        else:
            if payload.album_id is None or payload.concert_id is not None:
                raise HTTPException(422, "Choose an album for this room")
            album = rest.select(
                "albums",
                params={"id": f"eq.{payload.album_id}", "deleted_at": "is.null", "limit": 1},
            )
            if not album:
                raise HTTPException(404, "Album not found")
            artist, subject = album[0]["artist"], album[0]["title"]
            venue, day, zone = None, None, None
            title = payload.title or f"{subject} listening party"
            concert_id, album_id = None, payload.album_id
        room = connection.execute(
            """insert into public.encore_rooms
               (kind, host_id, concert_id, album_id, title, artist, subject, venue, local_date,
                   venue_zone)
               values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
            (
                payload.kind,
                user.user_id,
                concert_id,
                album_id,
                title.strip(),
                artist,
                subject,
                venue,
                day,
                zone,
            ),
        ).fetchone()
        connection.execute(
            "insert into public.encore_room_members (room_id, member_id) values (%s,%s)",
            (room["id"], user.user_id),
        )
        connection.execute(
            "insert into public.encore_room_details (room_id) values (%s)", (room["id"],)
        )
    return {"id": room["id"]}


@router.get("/{room_id}")
def get_room(
    room_id: UUID,
    before: Optional[datetime] = None,
    before_id: Optional[UUID] = None,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id)
        members = connection.execute(
            """select m.member_id, s.handle, a.display_name, m.rsvp, m.muted,
                      (m.member_id = %s) as is_me
               from public.encore_room_members m join public.social_profiles s
                   on s.member_id=m.member_id
               join public.app_members a on a.user_id=m.member_id
               where m.room_id=%s and m.left_at is null and m.removed_at is null
               order by m.joined_at""",
            (user.user_id, room_id),
        ).fetchall()
        details = connection.execute(
            "select meetup_note, listening_links, listening_start, listening_timezone "
            "from public.encore_room_details where room_id=%s",
            (room_id,),
        ).fetchone()
        poll = connection.execute(
            "select question, options, updated_by from public.encore_room_polls where room_id=%s",
            (room_id,),
        ).fetchone()
        vote = connection.execute(
            "select option_index from public.encore_room_votes where room_id=%s and member_id=%s",
            (room_id, user.user_id),
        ).fetchone()
        if poll:
            counts = connection.execute(
                """
                select v.option_index, count(*) as votes from public.encore_room_votes v
                join public.encore_room_members m on m.room_id = v.room_id
                    and m.member_id = v.member_id and m.left_at is null and m.removed_at is null
                where v.room_id = %s group by v.option_index
                """,
                (room_id,),
            ).fetchall()
            tallies = {row["option_index"]: row["votes"] for row in counts}
            poll["tallies"] = [tallies.get(i, 0) for i in range(len(poll["options"]))]
        reveal = connection.execute(
            "select 1 from public.encore_room_reveals where room_id=%s", (room_id,)
        ).fetchone()
        my_score = connection.execute(
            "select score from public.encore_room_album_scores where room_id=%s and member_id=%s",
            (room_id, user.user_id),
        ).fetchone()
        ballot_visible = bool(reveal or my_score)
        ballot = connection.execute(
            """select b.member_id, b.track_id, t.title as track, b.rank
               from public.encore_room_ballots b join public.album_tracks t on t.id=b.track_id
               where b.room_id=%s and (%s or b.member_id=%s)
                   order by b.member_id, b.rank nulls last, t.track_number""",
            (room_id, ballot_visible, user.user_id),
        ).fetchall()
        scores = connection.execute(
            """select member_id, score, submitted_at from public.encore_room_album_scores
               where room_id=%s and (%s or member_id=%s) order by submitted_at""",
            (room_id, ballot_visible, user.user_id),
        ).fetchall()
        tracks = []
        if room["kind"] == "album":
            tracks = connection.execute(
                """select id, title, disc_number, track_number from public.album_tracks
                   where album_id = %s and deleted_at is null order by disc_number, track_number""",
                (room["album_id"],),
            ).fetchall()
        messages, older = (
            ([], None)
            if room["muted"]
            else _page_messages(connection, "room", room_id, before, before_id)
        )
        schedule_update = None
        if room["schedule_status"] == "changed" and room["host_id"] == user.user_id:
            source = _host_concert(connection, rest.library_id, room["concert_id"])
            if source and source["status"] != "Cancelled":
                schedule_update = {key: value for key, value in source.items() if key != "status"}
        recipients = [member["member_id"] for member in members]
        safe_messages = [
            {
                "id": item["id"],
                "member_id": item["member_id"],
                "body": item["body"],
                "created_at": item["created_at"],
                "link_href": _authorized_link(
                    connection, rest, item["link_kind"], item["link_id"], recipients, user.user_id
                ),
            }
            for item in messages
        ]
    if room["schedule_status"] in {"changed", "cancelled"}:
        for member in members:
            if member["rsvp"] != "pass":
                member["rsvp"] = None
        details["meetup_note"] = None
        poll = vote = None
    room_summary = {
        key: value for key, value in room.items() if key not in {"concert_id", "album_id"}
    }
    return {
        "room": room_summary,
        "schedule_update": schedule_update,
        "members": members,
        "details": details,
        "poll": poll,
        "my_vote": vote["option_index"] if vote else None,
        "tracks": tracks,
        "ballot": ballot,
        "scores": scores,
        "my_score": float(my_score["score"]) if my_score else None,
        "ballot_revealed": ballot_visible,
        "messages": safe_messages,
        "older_messages": older,
    }


@router.post("/{room_id}/members", dependencies=[Depends(limit_requests("social"))])
def invite(
    room_id: UUID,
    payload: InviteWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if room["host_id"] != user.user_id:
            raise HTTPException(403, "Only the host can invite members")
        other = connection.execute(
            "select member_id from public.social_profiles where handle=%s",
            (payload.handle.lower(),),
        ).fetchone()
        if not other or not _friend(connection, user.user_id, other["member_id"]):
            raise HTTPException(404, "Accepted friend not found")
        connection.execute(
            """insert into public.encore_room_members(room_id,member_id)
            values(%s,%s) on conflict(room_id,member_id) do update
            set left_at=null,removed_at=null,joined_at=now()""",
            (room_id, other["member_id"]),
        )
    return {"ok": True}


@router.post("/{room_id}/members/{member_id}/{action}")
def member_action(
    room_id: UUID,
    member_id: UUID,
    action: Literal["leave", "remove", "mute", "unmute"],
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(
            connection,
            room_id,
            user.user_id,
            lock=True,
            allow_blocked=action in {"leave", "remove"},
        )
        if action == "leave":
            if member_id != user.user_id or member_id == room["host_id"]:
                raise HTTPException(403, "The host cannot leave this room")
            connection.execute(
                "update public.encore_room_members set left_at=now() where room_id=%s "
                "and member_id=%s",
                (room_id, member_id),
            )
        elif action in {"mute", "unmute"}:
            if member_id != user.user_id:
                raise HTTPException(403, "You can only change your own mute setting")
            connection.execute(
                "update public.encore_room_members set muted=%s where room_id=%s and member_id=%s",
                (action == "mute", room_id, user.user_id),
            )
        else:
            if room["host_id"] != user.user_id or member_id == user.user_id:
                raise HTTPException(403, "Only the host can remove another member")
            connection.execute(
                "update public.encore_room_members set removed_at=now() where room_id=%s "
                "and member_id=%s",
                (room_id, member_id),
            )
    return {"ok": True}


@router.post("/{room_id}/schedule/confirm")
def confirm_concert_schedule(
    room_id: UUID,
    payload: ScheduleConfirm,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if room["kind"] != "concert" or room["host_id"] != user.user_id:
            raise HTTPException(403, "Only the concert room host can share a new schedule")
        concert = _host_concert(connection, rest.library_id, room["concert_id"], lock=True)
        if concert is None or concert["status"] == "Cancelled":
            raise HTTPException(409, "A cancelled or removed concert cannot be rescheduled here")
        if (
            str(concert["concert_date"]) == str(room["local_date"])
            and concert["artist"] == room["artist"]
            and concert["venue"] == room["venue"]
        ):
            return {"ok": True}
        if concert["revision"] != payload.revision:
            raise HTTPException(409, "The schedule changed again. Refresh this room.")
        connection.execute(
            """
            update public.encore_rooms
            set artist = %(artist)s, venue = %(venue)s, subject = %(date)s::text,
                local_date = %(date)s,
                title = case when title = rtrim(left(artist || ' at ' || venue, 120))
                    then rtrim(left(%(artist)s || ' at ' || %(venue)s, 120)) else title end
            where id = %(id)s
            """,
            {
                "id": room_id,
                "artist": concert["artist"],
                "venue": concert["venue"],
                "date": concert["concert_date"],
            },
        )
        connection.execute(
            "update public.encore_room_members set rsvp = null where room_id = %s", (room_id,)
        )
        connection.execute("delete from public.encore_room_votes where room_id = %s", (room_id,))
        connection.execute("delete from public.encore_room_polls where room_id = %s", (room_id,))
        connection.execute(
            "update public.encore_room_details set meetup_note = null, updated_at = now() "
            "where room_id = %s",
            (room_id,),
        )
    return {"ok": True}


@router.put("/{room_id}/rsvp")
def rsvp(
    room_id: UUID,
    payload: RsvpWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if payload.status != "pass":
            _require_current_schedule(room)
        connection.execute(
            "update public.encore_room_members set rsvp=%s where room_id=%s and member_id=%s",
            (payload.status, room_id, user.user_id),
        )
    return {"ok": True}


@router.put("/{room_id}/meetup")
def meetup(
    room_id: UUID,
    payload: MeetupWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        _require_current_schedule(room)
        connection.execute(
            "update public.encore_room_details set meetup_note=%s,updated_at=now() "
            "where room_id=%s",
            (payload.details.strip() or None, room_id),
        )
    return {"ok": True}


@router.put("/{room_id}/poll")
def poll(
    room_id: UUID,
    payload: PollWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    question = payload.question.strip()
    if not question:
        raise HTTPException(422, "Enter a poll question")
    options = [item.strip() for item in payload.options]
    if any(not item or len(item) > 120 for item in options) or len(set(options)) != len(options):
        raise HTTPException(422, "Poll options must be unique and 1 to 120 characters")
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if room["host_id"] != user.user_id:
            raise HTTPException(403, "Only the host can edit the poll")
        _require_current_schedule(room)
        existing = connection.execute(
            "select question, options from public.encore_room_polls where room_id = %s",
            (room_id,),
        ).fetchone()
        if existing and existing["question"] == question and existing["options"] == options:
            return {"ok": True}
        connection.execute(
            """insert into public.encore_room_polls(room_id,question,options,updated_by)
            values(%s,%s,%s,%s) on conflict(room_id) do update set question=excluded.question,
            options=excluded.options,updated_by=excluded.updated_by,updated_at=now()""",
            (room_id, question, Jsonb(options), user.user_id),
        )
        connection.execute("delete from public.encore_room_votes where room_id=%s", (room_id,))
    return {"ok": True}


@router.post("/{room_id}/poll/vote")
def vote(
    room_id: UUID,
    payload: VoteWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        _require_current_schedule(room)
        poll_row = connection.execute(
            "select options from public.encore_room_polls where room_id=%s", (room_id,)
        ).fetchone()
        if not poll_row or payload.option_index >= len(poll_row["options"]):
            raise HTTPException(422, "Choose an available poll option")
        connection.execute(
            """insert into public.encore_room_votes(room_id,member_id,option_index)
          values(%s,%s,%s) on conflict(room_id,member_id) do update
              set option_index=excluded.option_index,updated_at=now()""",
            (room_id, user.user_id, payload.option_index),
        )
    return {"ok": True}


@router.put("/{room_id}/listening")
def listening(
    room_id: UUID,
    payload: ListeningWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    urls = [str(url) for url in payload.links]
    if any(url.split(":", 1)[0] not in {"https"} for url in urls):
        raise HTTPException(422, "Listening links must use HTTPS")
    scheduled_local, timezone_name = payload.scheduled_local, payload.timezone
    if (scheduled_local is None) != (timezone_name is None):
        raise HTTPException(422, "Choose both a listening time and time zone")
    scheduled_at = None
    if scheduled_local is not None:
        if scheduled_local.utcoffset() is not None:
            raise HTTPException(422, "Enter a local listening time without an offset")
        try:
            zone = ZoneInfo(timezone_name)
        except (TypeError, ValueError, ZoneInfoNotFoundError) as exc:
            raise HTTPException(422, "Enter a valid IANA time zone") from exc
        candidates = [scheduled_local.replace(tzinfo=zone, fold=fold) for fold in (0, 1)]
        valid = [
            candidate
            for candidate in candidates
            if candidate.astimezone(timezone.utc).astimezone(zone).replace(tzinfo=None)
            == scheduled_local
        ]
        offsets = {candidate.utcoffset() for candidate in valid}
        if not valid:
            raise HTTPException(422, "That local time does not exist in this time zone")
        if len(offsets) > 1:
            raise HTTPException(422, "That local time is ambiguous in this time zone")
        scheduled_at = valid[0].astimezone(timezone.utc)
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id)
        if room["kind"] != "album":
            raise HTTPException(409, "Listening links are for album rooms")
        if room["host_id"] != user.user_id:
            raise HTTPException(403, "Only the host can edit listening links")
        connection.execute(
            """update public.encore_room_details set listening_links=%s,
            listening_start=%s,listening_timezone=%s,updated_at=now() where room_id=%s""",
            (Jsonb(urls), scheduled_at, timezone_name, room_id),
        )
    return {"ok": True}


@router.post("/{room_id}/ballot")
def ballot(
    room_id: UUID,
    payload: BallotWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if (
            room["kind"] != "album"
            or room["closed_at"]
            or connection.execute(
                "select 1 from public.encore_room_reveals where room_id=%s", (room_id,)
            ).fetchone()
        ):
            raise HTTPException(409, "This album ballot is closed")
        track = connection.execute(
            "select 1 from public.album_tracks where id = %s and album_id = %s "
            "and deleted_at is null",
            (payload.track_id, room["album_id"]),
        ).fetchone()
        if not track:
            raise HTTPException(404, "Track not found")
        connection.execute(
            """insert into public.encore_room_ballots(room_id,member_id,track_id,rank)
          values(%s,%s,%s,%s) on conflict(room_id,member_id,track_id) do update
              set rank=excluded.rank""",
            (room_id, user.user_id, payload.track_id, payload.rank),
        )
    return {"ok": True}


@router.post("/{room_id}/score")
def submit_album_score(
    room_id: UUID,
    payload: ScoreWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if (
            room["kind"] != "album"
            or room["closed_at"]
            or connection.execute(
                "select 1 from public.encore_room_reveals where room_id=%s", (room_id,)
            ).fetchone()
        ):
            raise HTTPException(409, "This album ballot is closed")
        saved = connection.execute(
            """insert into public.encore_room_album_scores(room_id,member_id,score)
            values(%s,%s,%s) on conflict(room_id,member_id) do nothing returning room_id""",
            (room_id, user.user_id, payload.score),
        ).fetchone()
        if not saved:
            raise HTTPException(409, "Your score is already submitted")
    return {"ok": True}


@router.post("/{room_id}/reveal")
def reveal(
    room_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id, lock=True)
        if room["kind"] != "album":
            raise HTTPException(409, "Only album rooms have a ballot reveal")
        if room["host_id"] != user.user_id:
            raise HTTPException(403, "Only the host can close the ballot")
        connection.execute(
            "insert into public.encore_room_reveals(room_id,revealed_by) values(%s,%s) on conflict "
            "do nothing",
            (room_id, user.user_id),
        )
        connection.execute(
            "update public.encore_rooms set closed_at=coalesce(closed_at,now()) where id=%s",
            (room_id,),
        )
    return {"ok": True}


@router.get("/{room_id}/messages")
def messages(
    room_id: UUID, user: PublicUser = Depends(current_user), rest: AccountData = Depends(account)
):
    with rest._connection() as connection:
        room = _room_access(connection, room_id, user.user_id)
        if room["muted"]:
            return []
        return connection.execute(
            """select id,member_id,body,created_at from public.encore_room_messages
           where room_id=%s order by created_at desc,id desc limit 100""",
            (room_id,),
        ).fetchall()


@router.post("/{room_id}/messages", dependencies=[Depends(limit_requests("message"))])
def send_message(
    room_id: UUID,
    payload: MessageWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    body = payload.body.strip()
    if not body:
        raise HTTPException(422, "Enter a message")
    if (payload.link_kind is None) != (payload.link_id is None):
        raise HTTPException(422, "Choose both a link type and target")
    with rest._connection() as connection:
        _room_access(connection, room_id, user.user_id)
        recipients = [
            row["member_id"]
            for row in connection.execute(
                "select member_id from public.encore_room_members where room_id=%s "
                "and left_at is null and removed_at is null",
                (room_id,),
            ).fetchall()
        ]
        href = _authorized_link(
            connection, rest, payload.link_kind, payload.link_id, recipients, user.user_id
        )
        if payload.link_kind and href is None:
            raise HTTPException(404, "That link is not available to every room member")
        row = connection.execute(
            """insert into public.encore_room_messages
            (room_id,member_id,body,link_kind,link_id) values(%s,%s,%s,%s,%s)
            returning id,member_id,body,created_at""",
            (room_id, user.user_id, body, payload.link_kind, payload.link_id),
        ).fetchone()
        return {**row, "link_href": href}


@router.delete("/{room_id}/messages/{message_id}")
def delete_room_message(
    room_id: UUID,
    message_id: UUID,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    with rest._connection() as connection:
        _room_access(connection, room_id, user.user_id)
        deleted = connection.execute(
            "delete from public.encore_room_messages where room_id=%s and id=%s and member_id=%s "
            "returning id",
            (room_id, message_id, user.user_id),
        ).fetchone()
    if not deleted:
        raise HTTPException(404, "Message not found")
    return {"ok": True}


@router.post(
    "/{room_id}/messages/{message_id}/report", dependencies=[Depends(limit_requests("report"))]
)
def report_room_message(
    room_id: UUID,
    message_id: UUID,
    payload: ReportWrite,
    user: PublicUser = Depends(current_user),
    rest: AccountData = Depends(account),
):
    reason = payload.reason.strip()
    if not reason:
        raise HTTPException(422, "Enter a reason")
    with rest._connection() as connection:
        _room_access(connection, room_id, user.user_id)
        exists = connection.execute(
            "select 1 from public.encore_room_messages where room_id=%s and id=%s "
            "and member_id<>%s",
            (room_id, message_id, user.user_id),
        ).fetchone()
        if not exists:
            raise HTTPException(404, "Message not found")
        connection.execute(
            """insert into public.encore_room_message_reports(reporter_id,message_id,reason)
            values(%s,%s,%s) on conflict do nothing""",
            (user.user_id, message_id, reason),
        )
    return {"ok": True}
