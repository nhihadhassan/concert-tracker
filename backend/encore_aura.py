"""Aura points, and the like, comment and share counts they are earned from.

Aura is counted from what exists right now rather than kept as a running total, so
unliking or deleting a comment takes the point back and nothing can be earned twice.
"""

from __future__ import annotations

from uuid import UUID

POINTS = {"invites": 25, "reviews": 5, "likes": 1, "comments": 1, "shares": 1}

# Each query returns how many times one thing has happened to one member. A like, comment
# or share counts once per person per post, for the person doing it and for the post's
# owner. Nothing done on your own post counts.
_COUNTS = {
    "invites": """
        select count(*) from public.encore_invite_links l
        where l.created_by = %(m)s
          and exists (select 1 from public.auth_identities i where i.member_id = l.member_id)
    """,
    "reviews": """
        select (
            select count(*) from public.concert_reviews r
            join public.concerts c on c.id = r.concert_id and c.deleted_at is null
                and c.status <> 'Cancelled'
            join public.concert_attendees a on a.concert_id = c.id
                and a.user_id = r.reviewer_user_id and a.attendance_status = 'Attended'
                and a.deleted_at is null
            where r.reviewer_user_id = %(m)s and r.deleted_at is null
              and (coalesce(r.enjoyment_score, r.stage_score, r.setlist_score, r.seat_score,
                            r.performance_score, r.rating_override) is not null
                   or nullif(btrim(r.review_notes), '') is not null)
        ) + (
            select count(*) from public.album_reviews
            where reviewer_user_id = %(m)s and status = 'published' and deleted_at is null
        )
    """,
    **{
        kind: f"""
            select count(*) from (
                select distinct post_id, member_id from public.encore_post_{kind}
                where member_id <> post_author and (member_id = %(m)s or post_author = %(m)s)
            ) earned
        """
        for kind in ("likes", "comments", "shares")
    },
}

# Reactions from someone either side has blocked are not shown to the viewer.
VISIBLE_REACTOR = """
    not exists (
        select 1 from public.friend_controls b where b.blocked
        and least(b.member_id, b.other_member) = least(x.member_id, %(member)s::uuid)
        and greatest(b.member_id, b.other_member) = greatest(x.member_id, %(member)s::uuid)
    )
"""


def aura(connection, member_id: UUID) -> dict:
    columns = ", ".join(f"({query}) as {name}" for name, query in _COUNTS.items())
    counts = connection.execute(f"select {columns}", {"m": member_id}).fetchone()
    return {
        "total": sum(counts[name] * points for name, points in POINTS.items()),
        "breakdown": [
            {"kind": name, "count": counts[name], "each": points}
            for name, points in POINTS.items()
        ],
    }


def with_reactions(connection, member_id: UUID, entries: list) -> list:
    """Add like and comment counts to Activity posts. Private journal rows get none."""
    ids = [entry["id"] for entry in entries if entry["audience"] != "private"]
    if not ids:
        return entries
    rows = connection.execute(
        f"""
        select post.id,
            (select count(*) from public.encore_post_likes x
                where x.post_id = post.id and {VISIBLE_REACTOR}) as like_count,
            (select count(*) from public.encore_post_comments x
                where x.post_id = post.id and {VISIBLE_REACTOR}) as comment_count,
            exists (select 1 from public.encore_post_likes x
                where x.post_id = post.id and x.member_id = %(member)s) as liked
        from unnest(%(ids)s::uuid[]) as post(id)
        """,
        {"member": member_id, "ids": ids},
    ).fetchall()
    found = {row["id"]: row for row in rows}
    return [{**entry, **found.get(entry["id"], {})} for entry in entries]
