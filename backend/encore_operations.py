"""Private account export and opt-in moderation for the Encore preview."""

from __future__ import annotations

import os
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import commercial_account

router = APIRouter(prefix="/v1/encore", tags=["encore-operations"])
SubjectKind = Literal["activity", "photo", "room_message", "chat_message"]

OWN_DATA = {
    "account_closure": ("encore_account_closure_requests", "member_id", "requested_at"),
    "preferences": ("encore_preferences", "member_id", "*"),
    "album_listens": ("encore_album_listens", "member_id", "album_id, listened_on"),
    "favorite_albums": ("encore_album_favorites", "member_id", "album_id"),
    "favorite_tracks": ("encore_track_favorites", "member_id", "track_id"),
    "favorite_shows": ("encore_show_favorites", "member_id", "concert_id"),
    "release_watch": ("encore_release_watch", "member_id", "*"),
    "discovery_choices": ("encore_discovery_preferences", "member_id", "provider_id, state"),
    "show_album_answers": (
        "encore_show_album_answers",
        "member_id",
        "concert_id, album_id, corrected, answer, updated_at",
    ),
    "festival_acts": ("encore_festival_acts", "member_id", "concert_id, acts"),
    "taste_settings": ("encore_taste_settings", "member_id", "*"),
    "suggestions": ("encore_suggestions", "member_id", "*"),
    "listening_summary": ("encore_listening", "member_id", "*"),
    "follows": ("encore_follows", "follower_id", "author_id"),
    "concert_posts": (
        "friend_posts",
        "author_id",
        "id, concert_id, kind, audience, score, review_text, published_at, withdrawn_at",
    ),
    "album_posts": (
        "encore_album_activity",
        "author_id",
        "id, album_id, audience, score, review_text, published_at, withdrawn_at",
    ),
    "likes": ("encore_post_likes", "member_id", "post_id, created_at"),
    "comments": ("encore_post_comments", "member_id", "id, post_id, body, created_at"),
    "shares": ("encore_post_shares", "member_id", "post_id, created_at"),
    "media_metadata": (
        "encore_media",
        "owner_id",
        "id, concert_id, kind, audience, caption, mime_type, size_bytes, status, created_at",
    ),
    "room_memberships": (
        "encore_room_members",
        "member_id",
        "room_id, joined_at, left_at, removed_at, muted, rsvp",
    ),
    "room_messages": ("encore_room_messages", "member_id", "id, room_id, body, created_at"),
    "chat_memberships": (
        "encore_chat_members",
        "member_id",
        "chat_id, joined_at, left_at, removed_at, muted",
    ),
    "chat_messages": ("encore_chat_messages", "member_id", "id, chat_id, body, created_at"),
    "party_scores": ("encore_room_album_scores", "member_id", "room_id, score, submitted_at"),
    "feedback": ("encore_feedback", "member_id", "kind, message, page, created_at"),
    "supporter_interest": (
        "encore_supporter_interest",
        "member_id",
        "feature, billing_period, updated_at",
    ),
}
REPORT_TABLES = {
    "activity": ("encore_activity_reports", "post_id"),
    "photo": ("encore_media_reports", "media_id"),
    "room_message": ("encore_room_message_reports", "message_id"),
    "chat_message": ("encore_chat_message_reports", "message_id"),
}


@router.get("/account-export")
def account_export(rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        data = {
            name: connection.execute(
                f"select {columns} from public.{table} where {owner} = %s", (member,)
            ).fetchall()
            for name, (table, owner, columns) in OWN_DATA.items()
        }
        for name, query in OWN_JOURNAL.items():
            data[name] = connection.execute(
                query, {"member": member, "library": rest.library_id}
            ).fetchall()
        return data


# The journal itself: the shows and albums in the member's library, and what they wrote.
OWN_JOURNAL = {
    "concerts": """
        select c.id, c.artist, c.tour_name, c.concert_date, c.venue, c.price, c.genre, c.seat,
               c.status, c.concert_type, c.notes, c.companions
        from public.concerts c join public.library_concerts l on l.concert_id = c.id
        where l.library_id = %(library)s and c.deleted_at is null
    """,
    "concert_attendance": """
        select a.concert_id, a.attendance_status
        from public.concert_attendees a
        join public.library_concerts l on l.concert_id = a.concert_id
        where l.library_id = %(library)s and a.user_id = %(member)s and a.deleted_at is null
    """,
    "concert_reviews": """
        select r.concert_id, r.enjoyment_score, r.stage_score, r.setlist_score, r.seat_score,
               r.performance_score, r.rating_override, r.rating_override_reason, r.review_notes
        from public.concert_reviews r
        join public.library_concerts l on l.concert_id = r.concert_id
        where l.library_id = %(library)s and r.reviewer_user_id = %(member)s
          and r.deleted_at is null
    """,
    "album_reviews": """
        select a.id as album_id, a.title, a.artist, r.id as review_id, r.overall_score,
               r.review_markdown, r.status
        from public.album_reviews r
        join public.library_album_reviews l on l.album_review_id = r.id
        join public.albums a on a.id = r.album_id
        where l.library_id = %(library)s and r.reviewer_user_id = %(member)s
          and r.deleted_at is null
    """,
    "album_track_reviews": """
        select t.album_review_id, k.title, t.personal_rank, t.score, t.notes
        from public.album_track_reviews t
        join public.album_reviews r on r.id = t.album_review_id
        join public.library_album_reviews l on l.album_review_id = r.id
        join public.album_tracks k on k.id = t.album_track_id
        where l.library_id = %(library)s and r.reviewer_user_id = %(member)s
          and t.deleted_at is null
    """,
}


class AccountClosureWrite(StrictAlbumInput):
    confirmation: Literal["Close my account"]


@router.get("/account-closure")
def account_closure_state(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        row = connection.execute(
            "select requested_at from public.encore_account_closure_requests where member_id = %s",
            (rest.member.user_id,),
        ).fetchone()
    return {"requested_at": row["requested_at"] if row else None}


@router.post("/account-closure")
def request_account_closure(
    _payload: AccountClosureWrite,
    rest: AccountData = Depends(commercial_account),
):
    with rest._connection() as connection:
        row = connection.execute(
            """
            insert into public.encore_account_closure_requests (member_id) values (%s)
            on conflict (member_id) do update set requested_at =
                public.encore_account_closure_requests.requested_at
            returning requested_at
            """,
            (rest.member.user_id,),
        ).fetchone()
    return {"requested_at": row["requested_at"]}


@router.delete("/account-closure")
def cancel_account_closure(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            "delete from public.encore_account_closure_requests where member_id = %s",
            (rest.member.user_id,),
        )
    return {"requested_at": None}


def is_moderator(member_id: UUID) -> bool:
    moderators = {item.strip() for item in os.getenv("ENCORE_MODERATOR_IDS", "").split(",")}
    return str(member_id) in moderators


@router.get("/moderation/access")
def moderation_access(rest: AccountData = Depends(commercial_account)):
    return {"allowed": is_moderator(rest.member.user_id)}


def moderator_account(rest: AccountData = Depends(commercial_account)):
    if not is_moderator(rest.member.user_id):
        raise HTTPException(404, "Moderation is unavailable")
    return rest


@router.get("/moderation/account-closures")
def account_closure_queue(rest: AccountData = Depends(moderator_account)):
    with rest._connection() as connection:
        return connection.execute(
            "select member_id, requested_at from public.encore_account_closure_requests "
            "order by requested_at, member_id limit 100"
        ).fetchall()


@router.get("/moderation")
def moderation_queue(rest: AccountData = Depends(moderator_account)):
    reports = """
        select 'activity' as subject_kind, post_id as subject_id, reason, created_at
        from public.encore_activity_reports
        union all
        select 'photo', media_id, reason, created_at from public.encore_media_reports
        union all
        select 'room_message', message_id, reason, created_at
        from public.encore_room_message_reports
        union all
        select 'chat_message', message_id, reason, created_at
        from public.encore_chat_message_reports
    """
    with rest._connection() as connection:
        return connection.execute(
            f"""
            select r.subject_kind, r.subject_id,
                array_agg(r.reason order by r.created_at) as reasons,
                min(r.created_at) as reported_at
            from ({reports}) r
            where not exists (
                select 1 from public.encore_moderation_decisions d
                where d.subject_kind = r.subject_kind and d.subject_id = r.subject_id
            )
            group by r.subject_kind, r.subject_id
            order by reported_at, r.subject_id limit 50
            """
        ).fetchall()


@router.put("/moderation/{kind}/{subject_id}")
def decide_report(
    kind: SubjectKind,
    subject_id: UUID,
    decision: Literal["dismiss", "remove"],
    rest: AccountData = Depends(moderator_account),
):
    table, key = REPORT_TABLES[kind]
    with rest._connection() as connection:
        reported = connection.execute(
            f"select 1 from public.{table} where {key} = %s limit 1", (subject_id,)
        ).fetchone()
        if not reported:
            raise HTTPException(404, "Report not found")
        result = connection.execute(
            """
            insert into public.encore_moderation_decisions
                (subject_kind, subject_id, moderator_id, decision)
            values (%s, %s, %s, %s)
            on conflict (subject_kind, subject_id) do nothing
            returning subject_id
            """,
            (kind, subject_id, rest.member.user_id, decision),
        ).fetchone()
        if not result:
            raise HTTPException(409, "This report was already resolved")
        if decision == "remove":
            remove_content(connection, kind, subject_id)
    return {"ok": True}


def remove_content(connection, kind, subject_id):
    if kind == "activity":
        for table in ("encore_album_activity", "friend_posts"):
            connection.execute(
                f"update public.{table} set withdrawn_at = now() where id = %s",
                (subject_id,),
            )
    elif kind == "photo":
        connection.execute(
            "update public.encore_media set status = 'rejected' where id = %s",
            (subject_id,),
        )
    else:
        table = "encore_room_messages" if kind == "room_message" else "encore_chat_messages"
        connection.execute(f"delete from public.{table} where id = %s", (subject_id,))


@router.get("/pilot-summary")
def pilot_summary(rest: AccountData = Depends(moderator_account)):
    """Report aggregate signals from existing actions without logging private content."""
    with rest._connection() as connection:
        return connection.execute(
            """
            with concert_pairs as (
                select distinct r.id, r.local_date, a.member_id as first_member,
                       b.member_id as second_member
                from public.encore_rooms r
                join public.encore_room_members a on a.room_id = r.id and a.rsvp = 'going'
                    and a.left_at is null and a.removed_at is null
                join public.encore_room_members b on b.room_id = r.id and b.rsvp = 'going'
                    and b.left_at is null and b.removed_at is null and b.member_id > a.member_id
                where r.kind = 'concert' and r.local_date is not null
            ), returning_pairs as (
                select first_member, second_member from concert_pairs
                group by first_member, second_member
                having count(distinct date_trunc('week', local_date::timestamp)) > 1
            )
            select
                (select count(*) from public.auth_enrollments
                    where used_at is not null) as invites_used,
                (select count(*) from public.history_imports where status = 'imported') as imports,
                (select count(*) from public.encore_album_activity
                    where withdrawn_at is null) as album_posts,
                (select count(*) from public.friend_posts where withdrawn_at is null) as show_posts,
                (select count(*) from public.encore_room_members where rsvp = 'going'
                    and left_at is null and removed_at is null) as going_rsvps,
                (select count(*) from public.encore_room_album_scores) as party_submissions,
                (select count(*) from returning_pairs) as pairs_planning_across_weeks,
                (select count(*) from public.encore_album_activity
                    where withdrawn_at is not null) as withdrawn_album_posts,
                (select count(*) from public.friend_posts
                    where withdrawn_at is not null) as withdrawn_show_posts,
                (select count(*) from public.encore_media
                    where kind = 'recap_photo' and status = 'available'
                    and deleted_at is null) as active_recap_photos,
                (select count(*) from public.encore_media_reports) as media_reports,
                (select count(*) from public.encore_account_closure_requests) as closure_requests
            """
        ).fetchone()
