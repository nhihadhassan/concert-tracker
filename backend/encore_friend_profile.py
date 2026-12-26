"""What a friend sees on another member's profile.

Only an accepted friend gets anything. Shows carry public facts only: never price, seat, notes,
or companions. Ratings and written reviews are sent unless the member switched that off, apart
from ones they posted to friends themselves. Withdrawn and moderated posts stay hidden.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import RELATED, commercial_account
from backend.encore_aura import aura
from backend.encore_review_posts import (
    reviewed_shows,
    share_reviews,
    unshare_reviews,
)
from backend.encore_shared_shows import ATTENDED, public_image

router = APIRouter(prefix="/v1/encore/social", tags=["friends"])

_FRIEND = """
    select s.member_id, s.handle,
           coalesce(e.profile_name, m.display_name) as display_name,
           case when e.show_profile then e.metro end as metro,
           coalesce(e.show_concerts, true) as show_concerts,
           coalesce(e.show_reviews, true) as show_reviews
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
            "image": public_image(row["image_url"]),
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
            "image": public_image(row["image"]),
        }
        for row in rows
    ]


def _all_reviews(connection: Any, member: UUID, friend: UUID) -> list[dict[str, Any]]:
    """Every reviewed show, except where the friend's Activity post says otherwise.

    A withdrawn or moderated post hides its show, and a post they wrote themselves stands in
    for the private review.
    """
    posts = {
        row["concert_id"]: row
        for row in connection.execute(
            """
            select p.concert_id, p.score, p.review_text, p.audience,
                   p.withdrawn_at is not null and not coalesce(a.paused, false) as withdrawn,
                   a.post_id is not null
                       and p.score is not distinct from a.score
                       and p.review_text is not distinct from a.review_text as automatic,
                   exists (
                       select 1 from public.encore_moderation_decisions d
                       where d.subject_kind = 'activity' and d.subject_id = p.id
                           and d.decision = 'remove'
                   ) as removed,
                   exists (
                       select 1 from public.encore_follows f
                       where f.author_id = p.author_id and f.follower_id = %(member)s
                           and f.approved_at is not null
                   ) as following
            from public.friend_posts p
            left join public.encore_auto_posts a on a.post_id = p.id
            where p.author_id = %(friend)s and p.kind = 'review'
            """,
            {"member": member, "friend": friend},
        ).fetchall()
    }
    reviews = []
    for item in reviewed_shows(connection, friend):
        show, score, text = item["show"], item["score"], item["text"]
        post = posts.get(show["id"])
        if post:
            if post["withdrawn"] or post["removed"]:
                continue
            if post["audience"] == "followers" and not post["following"]:
                continue
            if not post["automatic"]:
                score, text = post["score"], post["review_text"]
        reviews.append(
            {
                "id": str(item["review_id"]),
                "artist": show["artist"],
                "venue": show["venue"],
                "date": str(show["concert_date"]),
                "score": None if score is None else float(score),
                "text": text,
                "image": public_image(show["image_url"]),
            }
        )
    return reviews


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
            "reviews": _all_reviews(connection, member, other)
            if friend["show_reviews"]
            else _reviews(connection, member, other),
        }


class Sharing(StrictAlbumInput):
    # A switch that is left out keeps its saved value.
    show_concerts: Optional[bool] = None
    show_reviews: Optional[bool] = None


def _sharing(connection: Any, member: UUID) -> dict[str, bool]:
    row = connection.execute(
        "select show_concerts, show_reviews from public.encore_preferences where member_id = %s",
        (member,),
    ).fetchone()
    return dict(row) if row else {"show_concerts": True, "show_reviews": True}


@router.get("/sharing")
def sharing(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return _sharing(connection, rest.member.user_id)


@router.put("/sharing")
def store_sharing(payload: Sharing, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            "insert into public.encore_preferences (member_id, show_concerts, show_reviews) "
            "values (%(member)s, coalesce(%(concerts)s, true), coalesce(%(reviews)s, true)) "
            "on conflict (member_id) do update set "
            "show_concerts = coalesce(%(concerts)s, encore_preferences.show_concerts), "
            "show_reviews = coalesce(%(reviews)s, encore_preferences.show_reviews)",
            {
                "member": rest.member.user_id,
                "concerts": payload.show_concerts,
                "reviews": payload.show_reviews,
            },
        )
        if payload.show_reviews is False:
            unshare_reviews(connection, rest.member.user_id)
        elif payload.show_reviews:
            share_reviews(connection, rest.member.user_id)
        return _sharing(connection, rest.member.user_id)
