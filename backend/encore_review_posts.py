"""Puts a member's reviews in their friends' Activity without them posting each one.

Posts are dated to the show, so old reviews do not arrive as news. A post the member withdraws or
rewrites stays as they left it.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

from typing import Any
from uuid import UUID

from backend.encore_shared_shows import ATTENDED
from backend.encore_social import ensure_profile
from backend.library_routes import _review_result


def shares_reviews(connection: Any, member: UUID) -> bool:
    row = connection.execute(
        "select show_reviews from public.encore_preferences where member_id = %s", (member,)
    ).fetchone()
    return row["show_reviews"] if row else True


def reviewed_shows(connection: Any, member: UUID) -> list[dict[str, Any]]:
    """Every attended show this member rated or wrote about, newest first."""
    library = connection.execute(
        "select library_id from public.library_memberships where member_id = %s limit 1",
        (member,),
    ).fetchone()
    if not library:
        return []
    shows = {
        row["id"]: row
        for row in connection.execute(
            ATTENDED, {"library": library["library_id"], "member": member}
        ).fetchall()
    }
    written = connection.execute(
        "select * from public.concert_reviews where reviewer_user_id = %s "
        "and deleted_at is null and concert_id = any(%s)",
        (member, list(shows)),
    ).fetchall()
    found = []
    for row in written:
        score = _review_result(row).final_rating
        text = (row["review_notes"] or "").strip() or None
        if score is None and text is None:
            continue
        found.append(
            {"review_id": row["id"], "score": score, "text": text, "show": shows[row["concert_id"]]}
        )
    found.sort(key=lambda item: (item["show"]["concert_date"], item["review_id"]), reverse=True)
    return found


def _event(connection: Any, show: dict[str, Any]) -> UUID:
    linked = connection.execute(
        "select event_id from public.social_event_concerts where concert_id = %s", (show["id"],)
    ).fetchone()
    if linked:
        return linked["event_id"]
    event = connection.execute(
        "insert into public.social_events (artist, venue, local_date, venue_zone) "
        "values (%s, %s, %s, 'America/Toronto') returning id",
        (show["artist"], show["venue"], show["concert_date"]),
    ).fetchone()["id"]
    connection.execute(
        "insert into public.social_event_concerts values (%s, %s) on conflict do nothing",
        (show["id"], event),
    )
    return event


def share_reviews(connection: Any, member: UUID) -> None:
    if not shares_reviews(connection, member):
        return
    ensure_profile(connection, member)
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"auto-posts:{member}",)
    )
    posts = {
        row["concert_id"]: row
        for row in connection.execute(
            """
            select p.id, p.concert_id, p.score, p.review_text, a.post_id is not null as automatic,
                   a.paused, a.score as written_score, a.review_text as written_text
            from public.friend_posts p
            left join public.encore_auto_posts a on a.post_id = p.id
            where p.author_id = %s and p.kind = 'review'
            """,
            (member,),
        ).fetchall()
    }
    # Activity only shows a review from someone recorded as having attended.
    present = {
        row["concert_id"]
        for row in connection.execute(
            "select concert_id from public.concert_attendees where user_id = %s "
            "and attendance_status = 'Attended' and deleted_at is null",
            (member,),
        ).fetchall()
    }
    for item in reviewed_shows(connection, member):
        show = item["show"]
        if show["id"] not in present:
            continue
        text = item["text"][:1000] if item["text"] else None
        score = None if item["score"] is None else round(item["score"], 2)
        post = posts.get(show["id"])
        if post is None:
            created = connection.execute(
                """
                insert into public.friend_posts (author_id, concert_id, event_id, kind, score,
                    review_text, review_id, audience, published_at)
                values (%s, %s, %s, 'review', %s, %s, %s, 'friends',
                        least(%s::date + interval '12 hours', now()))
                on conflict (author_id, concert_id, kind) do nothing returning id
                """,
                (
                    member,
                    show["id"],
                    _event(connection, show),
                    score,
                    text,
                    item["review_id"],
                    show["concert_date"],
                ),
            ).fetchone()
            if created:
                connection.execute(
                    "insert into public.encore_auto_posts (post_id, score, review_text) "
                    "values (%s, %s, %s)",
                    (created["id"], score, text),
                )
            continue
        untouched = post["automatic"] and (
            post["score"] == post["written_score"] and post["review_text"] == post["written_text"]
        )
        if untouched and (post["paused"] or (post["score"], post["review_text"]) != (score, text)):
            connection.execute(
                "update public.friend_posts set score = %s, review_text = %s, "
                "withdrawn_at = case when %s then null else withdrawn_at end where id = %s",
                (score, text, post["paused"], post["id"]),
            )
            connection.execute(
                "update public.encore_auto_posts set score = %s, review_text = %s, "
                "paused = false where post_id = %s",
                (score, text, post["id"]),
            )


def unshare_reviews(connection: Any, member: UUID) -> None:
    """Take down the posts made for this member. Ones they posted themselves stay."""
    connection.execute(
        """
        with down as (
            update public.friend_posts p set withdrawn_at = now()
            from public.encore_auto_posts a
            where a.post_id = p.id and p.author_id = %s and p.withdrawn_at is null
            returning p.id
        )
        update public.encore_auto_posts a set paused = true from down where a.post_id = down.id
        """,
        (member,),
    )


def share_network_reviews(connection: Any, member: UUID) -> None:
    """Bring Activity up to date for a member and their friends."""
    friends = connection.execute(
        "select case when first_member = %(member)s then second_member else first_member end "
        "as other from public.friendships "
        "where %(member)s in (first_member, second_member) and accepted_at is not null",
        {"member": member},
    ).fetchall()
    for person in sorted([member, *(row["other"] for row in friends)]):
        share_reviews(connection, person)
