"""Audience-scoped snapshots shared through Encore Activity."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.album_routes import _find_album
from backend.encore_aura import VISIBLE_REACTOR, aura, with_reactions
from backend.encore_request_limits import limit_requests
from backend.friends_routes import _needs_profile, account
from backend.settings import commercial_enabled

router = APIRouter(prefix="/v1/encore", tags=["encore"])
Audience = Literal["friends", "followers"]
Relationship = Literal["all", "friends", "following", "me", "recent"]
ActivityKind = Literal["all", "concert", "album"]

BLOCKED = """
    exists (
        select 1 from public.friend_controls b where b.blocked
        and least(b.member_id, b.other_member) = least(p.author_id, %(member)s::uuid)
        and greatest(b.member_id, b.other_member) = greatest(p.author_id, %(member)s::uuid)
    )
"""
RELATED = (
    """
    with posts as (
        select p.id, p.author_id, p.event_id as subject_id, p.concert_id as journal_id,
               'concert' as category, p.kind, p.published_at, p.audience,
               p.score, p.review_text, e.artist, e.venue as title, e.local_date,
               -- The show's own picture when there is no catalog one, and only from public
               -- music catalogs: any other link could be someone's private photo.
               coalesce(catalog.artwork_url, case when c.image_url ~
                   '^https://([a-z0-9-]+[.])*(mzstatic[.]com|ticketm[.]net|scdn[.]co)/'
                   then c.image_url end) as artwork_url
        from public.friend_posts p
        join public.social_events e on e.id = p.event_id
        join public.concerts c on c.id = p.concert_id and c.deleted_at is null
        left join public.encore_performance_journals j on j.concert_id = c.id
        left join public.encore_performances catalog on catalog.id = j.performance_id
        join public.concert_attendees a on a.concert_id = c.id and a.user_id = p.author_id
            and a.deleted_at is null
        where p.withdrawn_at is null and c.status <> 'Cancelled' and (
            (p.kind = 'going' and a.attendance_status = 'Planned'
                and c.concert_date = e.local_date and c.artist = e.artist and c.venue = e.venue
                and e.local_date >= (now() at time zone e.venue_zone)::date)
            or (p.kind = 'review' and a.attendance_status = 'Attended'
                and (p.review_id is null or exists (
                    select 1 from public.concert_reviews r where r.id = p.review_id
                    and r.reviewer_user_id = p.author_id and r.deleted_at is null
                )))
        )
        union all
        select p.id, p.author_id, p.album_id, p.album_id, 'album', 'review',
               p.published_at, p.audience, p.score, p.review_text,
               a.artist, a.title, null::date,
               case when a.image_url like 'https://i.scdn.co/image/%%' then a.image_url end
        from public.encore_album_activity p
        join public.albums a on a.id = p.album_id and a.deleted_at is null
        join public.album_reviews r on r.id = p.review_id and r.deleted_at is null
            and r.reviewer_user_id = p.author_id and r.album_id = p.album_id
        where p.withdrawn_at is null
    ), related as (
        select p.*, s.handle, coalesce(e.profile_name, m.display_name) as display_name, p.author_id
            = %(member)s::uuid as is_mine,
            exists (
                select 1 from public.friendships f
                where f.first_member = least(p.author_id, %(member)s::uuid)
                  and f.second_member = greatest(p.author_id, %(member)s::uuid)
                  and f.accepted_at is not null
            ) as is_friend,
            exists (
                select 1 from public.encore_follows f
                where f.author_id = p.author_id and f.follower_id = %(member)s
                  and f.approved_at is not null
            ) as is_following,
            exists (
                select 1 from public.friend_controls f
                where f.member_id = %(member)s and f.other_member = p.author_id and f.muted
            ) as is_muted
        from posts p
        join public.app_members m on m.user_id = p.author_id and m.is_active
            and m.deleted_at is null
        join public.social_profiles s on s.member_id = p.author_id
        left join public.encore_preferences e on e.member_id = p.author_id
        where not ("""
    + BLOCKED
    + """)
          and not exists (
              select 1 from public.encore_moderation_decisions d
              where d.subject_kind = 'activity' and d.subject_id = p.id and d.decision = 'remove'
          )
    )
"""
)
VISIBLE = """
    is_mine or (audience = 'friends' and is_friend)
        or (audience = 'followers' and is_following)
"""
FIELDS = """
    id, subject_id, case when is_mine then journal_id end as journal_id, category,
    kind, published_at, audience, score, review_text, artist, title, local_date,
    handle, display_name, is_mine, artwork_url
"""


def commercial_account(rest: AccountData = Depends(account)) -> AccountData:
    if not commercial_enabled():
        raise HTTPException(404, "This Encore preview is unavailable")
    return rest


@router.get("/activity")
def activity(
    relationship: Relationship = "all",
    category: ActivityKind = "all",
    before: Optional[datetime] = None,
    before_id: Optional[UUID] = None,
    limit: int = Query(24, ge=1, le=50),
    include_journal: bool = False,
    rest: AccountData = Depends(commercial_account),
):
    if bool(before) != bool(before_id) or (before and before.tzinfo is None):
        raise HTTPException(422, "Use both values from the Activity cursor")
    query = (
        RELATED
        + f"""
        , feed as (
            select {FIELDS} from related where ({VISIBLE}) and not is_muted
                and (%(category)s = 'all' or category = %(category)s)
                and (%(relationship)s = 'all'
                    or (%(relationship)s = 'me' and is_mine)
                    or (%(relationship)s = 'recent' and (is_mine or is_friend))
                    or (%(relationship)s = 'friends' and is_friend)
                    or (%(relationship)s = 'following' and is_following))
            union all
            select r.id, c.id, c.id, 'concert', 'review', r.updated_at,
                   'private', null, null, c.artist, c.venue, c.concert_date,
                   '', m.display_name, true, c.image_url
            from public.concert_reviews r
            join public.app_members m on m.user_id = r.reviewer_user_id
            join public.concerts c on c.id = r.concert_id and c.deleted_at is null
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %(library)s
            join public.concert_attendees a on a.concert_id = c.id
                 and a.user_id = r.reviewer_user_id
                 and a.attendance_status = 'Attended' and a.deleted_at is null
            where %(include_journal)s and %(relationship)s in ('all', 'me', 'recent')
              and %(category)s in ('all', 'concert')
              and r.reviewer_user_id = %(member)s and r.deleted_at is null
              and c.status <> 'Cancelled'
              and (coalesce(r.enjoyment_score, r.stage_score, r.setlist_score, r.seat_score,
                            r.performance_score, r.rating_override) is not null
                   or nullif(btrim(r.review_notes), '') is not null)
              and not exists (
                  select 1 from related p where p.is_mine and p.journal_id = c.id
                    and p.category = 'concert' and p.kind = 'review'
              )
        )
        select * from feed
        where (%(before)s::timestamptz is null or (published_at, id) < (%(before)s, %(before_id)s))
        order by published_at desc, id desc limit %(limit)s
    """
    )
    with rest._connection() as connection:
        # Imported here: that module depends on this one.
        from backend.encore_review_posts import share_network_reviews

        share_network_reviews(connection, rest.member.user_id)
        rows = connection.execute(
            query,
            {
                "member": rest.member.user_id,
                "library": rest.library_id,
                "include_journal": include_journal,
                "category": category,
                "relationship": relationship,
                "before": before,
                "before_id": before_id,
                "limit": limit + 1,
            },
        ).fetchall()
        entries = with_reactions(connection, rest.member.user_id, rows[:limit])
    cursor = (
        {"before": entries[-1]["published_at"], "before_id": entries[-1]["id"]}
        if (len(rows) > limit)
        else None
    )
    return {"entries": entries, "cursor": cursor}


def visible_post(connection, member_id, post_id):
    row = connection.execute(
        RELATED + f"select {FIELDS} from related where ({VISIBLE}) and id = %(post)s",
        {"member": member_id, "post": post_id},
    ).fetchone()
    if not row:
        raise HTTPException(404, "Post not found")
    return row


@router.get("/activity/{post_id}")
def activity_post(post_id: UUID, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        return with_reactions(connection, member, [visible_post(connection, member, post_id)])[0]


@router.delete("/activity/{post_id}")
def withdraw_activity(post_id: UUID, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        member = rest.member.user_id
        for table in ("encore_album_activity", "friend_posts"):
            owned = connection.execute(
                f"""update public.{table} set withdrawn_at = coalesce(withdrawn_at, now())
                    where id = %s and author_id = %s returning id""",
                (post_id, member),
            ).fetchone()
            if owned:
                return {"ok": True}
    raise HTTPException(404, "Post not found")


class Report(StrictAlbumInput):
    reason: str = Field(min_length=1, max_length=500)


@router.put("/activity/{post_id}/report", dependencies=[Depends(limit_requests("report"))])
def report_activity(
    post_id: UUID, payload: Report, rest: AccountData = Depends(commercial_account)
):
    if not payload.reason.strip():
        raise HTTPException(422, "Enter a report reason")
    member = rest.member.user_id
    with rest._connection() as connection:
        row = visible_post(connection, member, post_id)
        if row["is_mine"]:
            raise HTTPException(422, "Your own post can be withdrawn")
        connection.execute(
            """
            insert into public.encore_activity_reports (reporter_id, post_id, reason)
            values (%s, %s, %s) on conflict (reporter_id, post_id) do update
            set reason = excluded.reason
            """,
            (member, post_id, payload.reason.strip()),
        )
    return {"ok": True}


def post_author(connection, member_id, post_id) -> UUID:
    """The author of a post this member can see. Every reaction starts here."""
    row = connection.execute(
        RELATED + f"select author_id from related where ({VISIBLE}) and id = %(post)s",
        {"member": member_id, "post": post_id},
    ).fetchone()
    if not row:
        raise HTTPException(404, "Post not found")
    return row["author_id"]


def _react(connection, table, member_id, post_id):
    connection.execute(
        f"""insert into public.{table} (post_id, member_id, post_author)
            values (%s, %s, %s) on conflict do nothing""",
        (post_id, member_id, post_author(connection, member_id, post_id)),
    )


@router.put("/activity/{post_id}/like", dependencies=[Depends(limit_requests("social"))])
def like_post(
    post_id: UUID, liked: bool = True, rest: AccountData = Depends(commercial_account)
):
    member = rest.member.user_id
    with rest._connection() as connection:
        if liked:
            _react(connection, "encore_post_likes", member, post_id)
        else:
            connection.execute(
                "delete from public.encore_post_likes where post_id = %s and member_id = %s",
                (post_id, member),
            )
    return {"ok": True}


@router.put("/activity/{post_id}/share", dependencies=[Depends(limit_requests("social"))])
def share_post(post_id: UUID, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        _react(connection, "encore_post_shares", rest.member.user_id, post_id)
    return {"ok": True}


class CommentWrite(StrictAlbumInput):
    body: str = Field(min_length=1, max_length=500)


@router.get("/activity/{post_id}/comments")
def comments(post_id: UUID, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        author = post_author(connection, member, post_id)
        return connection.execute(
            f"""
            select x.id, x.body, x.created_at, s.handle,
                coalesce(e.profile_name, m.display_name) as display_name,
                x.member_id = %(member)s as is_mine,
                x.member_id = %(member)s or %(author)s = %(member)s as can_delete
            from public.encore_post_comments x
            join public.app_members m on m.user_id = x.member_id and m.is_active
                and m.deleted_at is null
            left join public.social_profiles s on s.member_id = x.member_id
            left join public.encore_preferences e on e.member_id = x.member_id
            where x.post_id = %(post)s and {VISIBLE_REACTOR}
            order by x.created_at, x.id limit 200
            """,
            {"member": member, "post": post_id, "author": author},
        ).fetchall()


@router.post("/activity/{post_id}/comments", dependencies=[Depends(limit_requests("social"))])
def add_comment(
    post_id: UUID, payload: CommentWrite, rest: AccountData = Depends(commercial_account)
):
    body = payload.body.strip()
    if not body:
        raise HTTPException(422, "Write a comment first")
    member = rest.member.user_id
    with rest._connection() as connection:
        _needs_profile(connection, member)
        connection.execute(
            """insert into public.encore_post_comments (post_id, member_id, post_author, body)
               values (%s, %s, %s, %s)""",
            (post_id, member, post_author(connection, member, post_id), body),
        )
    return {"ok": True}


@router.delete("/comments/{comment_id}")
def delete_comment(comment_id: UUID, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        removed = connection.execute(
            """delete from public.encore_post_comments
               where id = %s and (member_id = %s or post_author = %s) returning id""",
            (comment_id, member, member),
        ).fetchone()
    if not removed:
        raise HTTPException(404, "Comment not found")
    return {"ok": True}


@router.get("/aura")
def my_aura(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return aura(connection, rest.member.user_id)


@router.get("/albums/{album_id}/activity")
def album_activity(album_id: UUID, rest: AccountData = Depends(commercial_account)):
    if not _find_album(rest, album_id):
        raise HTTPException(404, "Album not found")
    with rest._connection() as connection:
        return connection.execute(
            """
            select id, audience, score, review_text
            from public.encore_album_activity
            where author_id = %s and album_id = %s and withdrawn_at is null
            """,
            (rest.member.user_id, album_id),
        ).fetchone()


class AlbumShare(StrictAlbumInput):
    audience: Audience
    share_rating: bool = False
    share_review: bool = False


@router.put("/albums/{album_id}/activity")
def share_album(
    album_id: UUID, payload: AlbumShare, rest: AccountData = Depends(commercial_account)
):
    if not _find_album(rest, album_id):
        raise HTTPException(404, "Album not found")
    member = rest.member.user_id
    with rest._connection() as connection:
        _needs_profile(connection, member)
        review = connection.execute(
            """
            select r.id, r.overall_score, r.review_markdown
            from public.album_reviews r
            join public.library_album_reviews l on l.album_review_id = r.id
            where l.library_id = %s and r.album_id = %s and r.reviewer_user_id = %s
                and r.status = 'published' and r.deleted_at is null
            for share of r
            """,
            (rest.library_id, album_id, member),
        ).fetchone()
        if not review:
            raise HTTPException(422, "Publish your album review in the journal first")
        score = review["overall_score"] if payload.share_rating else None
        review_text = (review["review_markdown"] or "").strip() if payload.share_review else None
        if review_text and len(review_text) > 1000:
            raise HTTPException(422, "Activity reviews can contain up to 1,000 characters")
        if score is None and not review_text:
            raise HTTPException(422, "Choose a published rating or review to share")
        return connection.execute(
            """
            insert into public.encore_album_activity
                (author_id, album_id, review_id, audience, score, review_text)
            values (%s, %s, %s, %s, %s, %s)
            on conflict (author_id, album_id) do update
            set review_id = excluded.review_id, audience = excluded.audience,
                score = excluded.score, review_text = excluded.review_text,
                published_at = case when encore_album_activity.withdrawn_at is null
                    then encore_album_activity.published_at else now() end, withdrawn_at = null
            returning id, audience, score, review_text
            """,
            (member, album_id, review["id"], payload.audience, score, review_text),
        ).fetchone()


@router.get("/friends-going")
def friends_going(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return connection.execute(
            RELATED
            + f"""
            select {FIELDS} from related
            where ({VISIBLE}) and not is_muted and is_friend and kind = 'going'
            order by local_date, published_at desc limit 12
            """,
            {"member": rest.member.user_id},
        ).fetchall()


@router.get("/popular")
def popular(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return connection.execute(
            RELATED
            + """
            select subject_id, artist, title, local_date, count(distinct author_id) as members
            from related
            where audience = 'friends' and is_friend and not is_muted and kind = 'going'
                and published_at >= now() - interval '7 days'
            group by subject_id, artist, title, local_date
            having count(distinct author_id) >= 3
            order by members desc, local_date, subject_id limit 8
            """,
            {"member": rest.member.user_id},
        ).fetchall()
