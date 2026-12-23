"""What a friend sees on another member's profile.

Only an accepted friend gets anything. Shows carry public facts only: never price, seat, notes,
private ratings or companions. Reviews are limited to the ones the author shared with friends.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import RELATED, commercial_account
from backend.encore_aura import aura
from backend.encore_shared_shows import ATTENDED

router = APIRouter(prefix="/v1/encore/social", tags=["friends"])

_FRIEND = """
    select s.member_id, s.handle,
           coalesce(e.profile_name, m.display_name) as display_name,
           case when e.show_profile then e.metro end as metro,
           coalesce(e.show_concerts, true) as show_concerts
    from public.social_profiles s
    join public.app_members m on m.user_id = s.member_id and m.is_active and m.deleted_at is null
    join public.friendships f on f.first_member = least(s.member_id, %(member)s::uuid)
        and f.second_member = greatest(s.member_id, %(member)s::uuid)
        and f.accepted_at is not null
    left join public.encore_preferences e on e.member_id = s.member_id
    where s.handle = %(handle)s and s.member_id <> %(member)s and not exists (
        select 1 from public.friend_controls b where b.blocked and (
            (b.member_id = %(member)s and b.other_member = s.member_id)
            or (b.member_id = s.member_id and b.other_member = %(member)s)
        )
    )
"""


def _image(value: Any) -> Any:
    """Only public links travel between accounts; uploads stay with their owner."""
    return value if value and value.startswith("https://") else None


def _shows(connection: Any, rest: AccountData, friend: UUID) -> list[dict[str, Any]]:
    theirs = connection.execute(
        "select library_id from public.library_memberships where member_id = %s limit 1",
        (friend,),
    ).fetchone()
    if not theirs:
        return []
    rows = connection.execute(
        ATTENDED + " order by c.concert_date desc, c.id",
        {"library": theirs["library_id"], "member": friend},
    ).fetchall()
    mine = {
        (row["artist"].casefold(), row["concert_date"]): str(row["id"])
        for row in connection.execute(
            ATTENDED, {"library": rest.library_id, "member": rest.member.user_id}
        ).fetchall()
    }
    favorites = {
        row["concert_id"]
        for row in connection.execute(
            "select concert_id from public.encore_show_favorites where member_id = %s", (friend,)
        ).fetchall()
    }
    return [
        {
            "id": str(row["id"]),
            "artist": row["artist"],
            "date": str(row["concert_date"]),
            "venue": row["venue"],
            "image": _image(row["image_url"]),
            "favorite": row["id"] in favorites,
            # The viewer's own entry for the same night, if they have one.
            "yours": mine.get((row["artist"].casefold(), row["concert_date"])),
        }
        for row in rows
    ]


def _reviews(connection: Any, member: UUID, friend: UUID) -> list[dict[str, Any]]:
    rows = connection.execute(
        RELATED
        + """
        select r.id, r.artist, r.title as venue, r.local_date, r.score, r.review_text,
               coalesce(c.image_url, r.artwork_url) as image
        from related r
        left join public.concerts c on c.id = r.journal_id
        where r.author_id = %(friend)s and r.category = 'concert' and r.kind = 'review'
            and r.audience = 'friends' and r.is_friend
        order by r.published_at desc, r.id limit 20
        """,
        {"member": member, "friend": friend},
    ).fetchall()
    return [
        {
            "id": str(row["id"]),
            "artist": row["artist"],
            "venue": row["venue"],
            "date": str(row["local_date"]),
            "score": None if row["score"] is None else float(row["score"]),
            "text": row["review_text"],
            "image": _image(row["image"]),
        }
        for row in rows
    ]


@router.get("/friends/{handle}")
def friend_profile(handle: str, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        friend = connection.execute(
            _FRIEND, {"member": member, "handle": handle.strip().lower()}
        ).fetchone()
        if not friend:
            raise HTTPException(404, "Friend not found")
        other = friend["member_id"]
        shows = _shows(connection, rest, other) if friend["show_concerts"] else None
        return {
            "handle": friend["handle"],
            "display_name": friend["display_name"],
            "metro": friend["metro"],
            "aura": aura(connection, other)["total"],
            "shows": shows,
            "reviews": _reviews(connection, member, other),
        }


class Sharing(StrictAlbumInput):
    show_concerts: bool


@router.get("/sharing")
def sharing(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        row = connection.execute(
            "select show_concerts from public.encore_preferences where member_id = %s",
            (rest.member.user_id,),
        ).fetchone()
    return {"show_concerts": row["show_concerts"] if row else True}


@router.put("/sharing")
def store_sharing(payload: Sharing, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            "insert into public.encore_preferences (member_id, show_concerts) values (%s, %s) "
            "on conflict (member_id) do update set show_concerts = excluded.show_concerts",
            (rest.member.user_id, payload.show_concerts),
        )
    return {"show_concerts": payload.show_concerts}
