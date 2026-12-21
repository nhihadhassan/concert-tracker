"""Shared upcoming release metadata. Member artist names stay in Encore."""

from __future__ import annotations

import logging
import os
import unicodedata
from datetime import date, datetime, timedelta, timezone
from uuid import UUID, uuid4

import httpx
from psycopg.types.json import Jsonb

logger = logging.getLogger(__name__)
CATALOG_DAYS = 90
PROVIDER = "listenbrainz"


def artist_key(name: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", name).casefold().split())


def member_artists(connection, rest, imported_artists):
    rows = connection.execute(
        """
        with member_albums as (
            select album_id from public.encore_album_listens where member_id = %(member)s
            union select album_id from public.encore_album_favorites where member_id = %(member)s
            union select t.album_id from public.encore_track_favorites f
                  join public.album_tracks t on t.id = f.track_id and t.deleted_at is null
                  where f.member_id = %(member)s
            union select album_id from public.album_reviews
                  where reviewer_user_id = %(member)s and deleted_at is null
                    and status = 'published'
        ), member_concerts as (
            select concert_id from public.concert_attendees
            where user_id = %(member)s and deleted_at is null and attendance_status = 'Attended'
            union select concert_id from public.encore_show_favorites where member_id = %(member)s
        )
        select unnest(favorite_artists) as artist, false as hidden
        from public.encore_preferences where member_id = %(member)s
        union
        select split_part(provider_id, '|', 2), state = 'hidden'
        from public.encore_discovery_preferences
        where member_id = %(member)s and provider_id like 'artist:%%'
        union
        select a.artist, false from member_albums s
        join public.albums a on a.id = s.album_id and a.deleted_at is null
        join public.library_albums l on l.album_id = a.id and l.library_id = %(library)s
        union
        select c.artist, false from member_concerts s
        join public.concerts c on c.id = s.concert_id and c.deleted_at is null
        join public.library_concerts l on l.concert_id = c.id and l.library_id = %(library)s
        """,
        {"member": rest.member.user_id, "library": rest.library_id},
    ).fetchall()
    followed = {artist_key(name) for name in imported_artists}
    followed.update(artist_key(row["artist"]) for row in rows if not row["hidden"])
    hidden = {artist_key(row["artist"]) for row in rows if row["hidden"]}
    return followed - hidden - {""}


def _read_catalog(today):
    response = httpx.get(
        "https://api.listenbrainz.org/1/explore/fresh-releases/",
        params={
            "release_date": today.isoformat(),
            "days": CATALOG_DAYS,
            "past": "false",
            "future": "true",
        },
        headers={"User-Agent": "Encore/1.0 (https://encore.nhihadhassan.ca/)"},
        timeout=12.0,
    )
    response.raise_for_status()
    records = {}
    end = today + timedelta(days=CATALOG_DAYS)
    for item in response.json()["payload"]["releases"]:
        if item.get("release_group_primary_type") not in {"Album", "EP"}:
            continue
        if item.get("release_group_secondary_type") in {"Compilation", "Live", "Remix"}:
            continue
        announced = item.get("release_date") or ""
        artist = item.get("artist_credit_name")
        title = item.get("release_name")
        if not artist or not title or len(announced) != 10:
            continue
        if not today <= date.fromisoformat(announced) <= end:
            continue
        release_id = str(UUID(item["release_group_mbid"]))
        records[release_id] = {
            "id": release_id,
            "artist": artist,
            "title": title,
            "date": announced,
        }
    return list(records.values())


def _refresh(rest, refresh_id, today):
    try:
        records = _read_catalog(today)
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        logger.warning("Upcoming release catalog refresh failed", exc_info=True)
        records = None
    with rest._connect() as connection:
        if records is None:
            connection.execute(
                """
                update public.encore_release_catalog
                set refresh_id = null, next_attempt_at = now() + interval '30 minutes'
                where provider = %s and refresh_id = %s
                """,
                (PROVIDER, refresh_id),
            )
            return
        connection.execute(
            """
            update public.encore_release_catalog
            set releases = %s, checked_at = now(), refresh_id = null,
                next_attempt_at = now() + interval '1 day'
            where provider = %s and refresh_id = %s
            """,
            (Jsonb(records), PROVIDER, refresh_id),
        )


def personalized_releases(rest, background, today, imported_artists):
    if os.environ.get("ENCORE_AUTOMATIC_RELEASES", "1") == "0":
        return [], "unavailable"
    with rest._connection() as connection:
        followed = member_artists(connection, rest, imported_artists)
        if not followed:
            return [], "no_artists"
        catalog = connection.execute(
            """
            select releases, checked_at, refresh_id, next_attempt_at <= now() as refresh_due
            from public.encore_release_catalog where provider = %s
            """,
            (PROVIDER,),
        ).fetchone()
    lease = None
    if catalog is None or catalog["refresh_due"]:
        refresh_id = uuid4()
        # Commit the shared lease before starting the background task.
        with rest._connect() as connection:
            lease = connection.execute(
                """
                insert into public.encore_release_catalog (provider, refresh_id, next_attempt_at)
                values (%s, %s, now() + interval '5 minutes')
                on conflict (provider) do update set refresh_id = excluded.refresh_id,
                    next_attempt_at = excluded.next_attempt_at
                where encore_release_catalog.next_attempt_at <= now()
                returning refresh_id
                """,
                (PROVIDER, refresh_id),
            ).fetchone()
        if lease:
            background.add_task(_refresh, rest, refresh_id, today)
        if not catalog or not catalog["checked_at"]:
            return [], "refreshing"
    checked = catalog["checked_at"]
    age = datetime.now(timezone.utc) - checked if checked else timedelta.max
    if age > timedelta(days=7):
        return [], "refreshing" if catalog["refresh_id"] or lease else "unavailable"
    records = []
    for item in catalog["releases"]:
        if item["date"] < today.isoformat():
            continue
        if artist_key(item["artist"]) not in followed:
            continue
        records.append(
            {
                "id": item["id"],
                "title": item["title"],
                "artist": item["artist"],
                "date": item["date"],
                "source": "MusicBrainz via ListenBrainz",
                "source_url": f"https://musicbrainz.org/release-group/{item['id']}",
                "last_checked": checked,
                "editable": False,
                "album_id": None,
                "image_url": None,
            }
        )
    if age < timedelta(days=1):
        return records, "current"
    return records, "refreshing" if catalog["refresh_id"] or lease else "stale"
