"""Attach the reviewed legacy snapshot to one library without updating journal rows."""

from collections.abc import Sequence
from uuid import UUID

import psycopg


def backfill_legacy_library(
    connection: psycopg.Connection,
    *,
    library_id: UUID,
    owner_id: UUID,
    partner_id: UUID,
    concert_ids: Sequence[UUID],
    album_ids: Sequence[UUID],
    album_review_ids: Sequence[UUID],
) -> None:
    """Use IDs from the reviewed cutover manifest, with application writes paused."""
    library_name = "Shared concert library"
    if owner_id == partner_id:
        raise ValueError("The owner and partner must be separate existing members")

    expected_members = {owner_id: "owner", partner_id: "editor"}
    members = list(expected_members)
    concerts = sorted(set(concert_ids))
    albums = sorted(set(album_ids))
    album_reviews = sorted(set(album_review_ids))

    with connection.transaction(), connection.cursor() as cursor:
        cursor.execute(
            """
            select user_id from public.app_members
            where user_id = any(%s) and is_active and deleted_at is null
            for share
            """,
            (members,),
        )
        if {row[0] for row in cursor} != set(members):
            raise ValueError("Both legacy members must be active")

        cursor.execute(
            "insert into public.libraries (id, name) values (%s, %s) on conflict do nothing",
            (library_id, library_name),
        )
        cursor.execute(
            "select name from public.libraries where id = %s for update",
            (library_id,),
        )
        if cursor.fetchone() != (library_name,):
            raise ValueError("The selected library differs from the legacy library")

        cursor.executemany(
            """
            insert into public.library_memberships (library_id, member_id, role)
            values (%s, %s, %s) on conflict do nothing
            """,
            [(library_id, member, role) for member, role in expected_members.items()],
        )
        cursor.execute(
            "select member_id, role from public.library_memberships where library_id = %s",
            (library_id,),
        )
        if dict(cursor.fetchall()) != expected_members:
            raise ValueError("The selected library does not have the expected two memberships")

        cursor.execute(
            """
            select exists (
                select 1 from public.concert_attendees
                where concert_id = any(%s) and not (user_id = any(%s))
                union all
                select 1 from public.concert_reviews
                where concert_id = any(%s) and not (reviewer_user_id = any(%s))
            )
            """,
            (concerts, members, concerts, members),
        )
        if cursor.fetchone() == (True,):
            raise ValueError("A legacy concert has contributions from another member")

        cursor.execute(
            """
            insert into public.library_concerts (concert_id, library_id)
            select unnest(%s::uuid[]), %s on conflict do nothing
            """,
            (concerts, library_id),
        )
        cursor.execute(
            """
            select concert_id, library_id from public.library_concerts
            where concert_id = any(%s)
            """,
            (concerts,),
        )
        if dict(cursor.fetchall()) != dict.fromkeys(concerts, library_id):
            raise ValueError("A legacy concert already belongs to another library")

        cursor.execute(
            """
            insert into public.library_albums (library_id, album_id)
            select %s, unnest(%s::uuid[]) on conflict do nothing
            """,
            (library_id, albums),
        )
        cursor.execute(
            """
            insert into public.library_album_reviews (album_review_id, library_id, album_id)
            select id, %s, album_id from public.album_reviews
            where id = any(%s) and album_id = any(%s) and reviewer_user_id = any(%s)
            on conflict do nothing
            """,
            (library_id, album_reviews, albums, members),
        )
        cursor.execute(
            """
            select mapping.album_review_id
            from public.library_album_reviews mapping
            join public.album_reviews review on review.id = mapping.album_review_id
            where mapping.library_id = %s and review.id = any(%s)
              and review.album_id = any(%s) and review.reviewer_user_id = any(%s)
            """,
            (library_id, album_reviews, albums, members),
        )
        if {row[0] for row in cursor} != set(album_reviews):
            raise ValueError("A legacy album review is missing or belongs outside this library")
