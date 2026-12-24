"""Suggests the album behind a show: before it, right after it, and in Up next on Albums.

What the outside world says about an artist, an album or a tour is looked up once in the
background and shared. What a member says about it stays theirs. Suggestions are worked out from
the member's shows and reviews each time, so deleting one removes its effect.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import logging
from datetime import date, timedelta
from time import monotonic
from typing import Annotated, Any, Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from psycopg.types.json import Jsonb
from pydantic import Field

from backend import encore_album_sources as sources
from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import commercial_account
from backend.encore_album_sources import SourceUnavailable, name_key, title_key
from backend.encore_request_limits import limit_requests
from backend.library_routes import _review_result
from backend.local_time import local_today

router = APIRouter(prefix="/v1/encore/show-albums", tags=["encore"])
logger = logging.getLogger(__name__)

UP_NEXT = 6
BEFORE_DAYS = 31
PROMPT_DAYS = 90
GOOD_SCORE = 7  # Worth a card on Home.
LOW_SCORE = 6  # Below this, the album waits quietly in the show's details.
MAX_WALK = 40
MAX_CLAIMED = 4
MAX_WORKERS = 2
WORK_SECONDS = 25
SOLID = ("tour", "setlist")

SHOWS = """
    select c.id, c.artist, c.tour_name, c.concert_date, c.venue, c.genre, c.concert_type,
           c.status, r.enjoyment_score, r.stage_score, r.setlist_score, r.seat_score,
           r.performance_score, r.rating_override, r.rating_override_reason,
           greatest(c.created_at, r.updated_at) as noted_at
    from public.concerts c
    join public.library_concerts l on l.concert_id = c.id and l.library_id = %(library)s
    left join public.concert_reviews r on r.concert_id = c.id and r.deleted_at is null
        and r.reviewer_user_id = %(member)s
    where c.deleted_at is null and c.status in ('Attended', 'Want to Go') and not exists (
        select 1 from public.concert_attendees a
        where a.concert_id = c.id and a.user_id = %(member)s and a.deleted_at is null
          and a.attendance_status = 'Did Not Attend'
    )
"""


class AnswerWrite(StrictAlbumInput):
    album_id: int
    # Set when the member picked this album instead of the one Encore suggested.
    corrected: bool = False
    answer: Optional[Literal["seen", "saved", "known", "dismissed"]] = None
    # Which act this is about, at a festival.
    artist_key: Optional[str] = Field(default=None, max_length=160)


# --- Reading ---


def _felt(row: dict, rating) -> Optional[float]:
    """How much they liked the artist that night. A bad seat or a dull stage is not held against
    them."""
    parts = [row[name] for name in ("enjoyment_score", "performance_score", "setlist_score")]
    given = [float(part) for part in parts if part is not None]
    if given:
        return sum(given) / len(given)
    return float(rating) if rating is not None else None


def _shows(connection, rest: AccountData, concert_id: Optional[UUID] = None) -> list[dict]:
    """The member's shows. A festival counts once for each act they said they saw."""
    values = {"library": rest.library_id, "member": rest.member.user_id, "concert": concert_id}
    only = " and c.id = %(concert)s" if concert_id else ""
    rows = connection.execute(SHOWS + only, values).fetchall()
    acts = {
        row["concert_id"]: row["acts"]
        for row in connection.execute(
            "select concert_id, acts from public.encore_festival_acts where member_id = %s",
            (rest.member.user_id,),
        ).fetchall()
    }
    shows = []
    for row in rows:
        kind = f"{row['concert_type'] or ''} {row['genre'] or ''}"
        billing = f"{row['artist']} {row['tour_name'] or ''}"
        rating = _review_result(row).final_rating
        festival = bool(sources.FESTIVAL.search(str(row["concert_type"] or "")))
        for artist in (acts.get(row["id"]) or [None]) if festival else [row["artist"]]:
            shows.append(
                {
                    "id": row["id"],
                    "artist": artist or row["artist"],
                    "artist_key": name_key(artist or row["artist"]),
                    "festival": row["artist"] if festival else None,
                    "needs_acts": festival and artist is None,
                    "felt": _felt(row, rating),
                    "noted_at": row["noted_at"],
                    "tour": row["tour_name"],
                    "day": row["concert_date"],
                    "venue": row["venue"],
                    "attended": row["status"] == "Attended",
                    "score": float(rating) if rating is not None else None,
                    "has_album": not (
                        sources.NO_ALBUM.search(kind) or sources.NOT_THE_ARTIST.search(billing)
                    ),
                    "has_tour": not sources.NO_TOUR.search(str(row["concert_type"] or "")),
                }
            )
    return shows


def _album_shows(shows: list[dict]) -> list[dict]:
    return [show for show in shows if show["has_album"] and not show["needs_acts"]]


def _known(connection, rest: AccountData, shows: list[dict]) -> dict[str, Any]:
    """Everything already worked out or answered for these shows."""
    member = rest.member.user_id
    keys = [show["artist_key"] for show in shows]
    days = [show["day"] for show in shows]
    matches = connection.execute(
        """
        select artist_key, show_date, s.album_id, s.source, s.source_name, s.source_url,
               s.played, s.refresh_id, s.next_attempt_at <= now() as due
        from public.encore_show_albums s
        join (select distinct * from unnest(%s::text[], %s::date[]) as w(artist_key, show_date)) w
            using (artist_key, show_date)
        """,
        (keys, days),
    ).fetchall()
    # A correction counts for everyone at that show once a second member makes the same one.
    agreed = connection.execute(
        """
        select distinct on (artist_key, show_date) artist_key, show_date, album_id
        from public.encore_show_album_answers a
        join public.app_members m on m.user_id = a.member_id and m.is_active
            and m.deleted_at is null
        where a.corrected and a.artist_key = any(%s)
        group by artist_key, show_date, album_id
        having count(distinct a.member_id) > 1
        order by artist_key, show_date, count(distinct a.member_id) desc, album_id
        """,
        (keys,),
    ).fetchall()
    answers = connection.execute(
        "select * from public.encore_show_album_answers where member_id = %s", (member,)
    ).fetchall()
    ids = {row["album_id"] for row in (*matches, *agreed, *answers) if row["album_id"]}
    albums = connection.execute(
        """
        select distinct on (album_id) album_id, title_key, title, artist, released,
               artwork_url, store_url
        from public.encore_catalog_albums where album_id = any(%s) order by album_id, artist_id
        """,
        (list(ids),),
    ).fetchall()
    journal = connection.execute(
        """
        select a.id, a.title, a.artist, r.overall_score,
               r.updated_at as reviewed_at, r.status,
               coalesce(r.status = 'published' or r.overall_score is not null, false) as reviewed
        from public.albums a
        join public.library_albums l on l.album_id = a.id and l.library_id = %(library)s
        left join public.album_reviews r on r.album_id = a.id and r.deleted_at is null
            and r.reviewer_user_id = %(member)s
        where a.deleted_at is null order by reviewed desc, a.created_at
        """,
        {"library": rest.library_id, "member": member},
    ).fetchall()
    return {
        "matches": {(row["artist_key"], row["show_date"]): row for row in matches},
        "agreed": {(row["artist_key"], row["show_date"]): row["album_id"] for row in agreed},
        "answers": {(row["concert_id"], row["artist_key"]): row for row in answers},
        "dismissed": {
            row["album_id"] for row in answers if row["answer"] in ("dismissed", "known")
        },
        "albums": {row["album_id"]: row for row in albums},
        "journal": journal,
    }


def _in_journal(journal: list[dict], album: dict) -> Optional[dict]:
    """The member's own copy of this album, matched across editions."""
    first = name_key(album["artist"])
    for row in journal:
        credit = name_key(row["artist"])
        if title_key(row["title"]) == album["title_key"] and (first in credit or credit in first):
            return row
    return None


def _entry(show: dict, known: dict[str, Any], today: date) -> Optional[dict[str, Any]]:
    """What to say about one show, or None when there is no album yet."""
    key = (show["artist_key"], show["day"])
    match = known["matches"].get(key) or {}
    answer = known["answers"].get((show["id"], show["artist_key"]))
    if answer and answer["show_date"] != show["day"]:
        answer = None  # The show was edited since.
    if answer and answer["corrected"]:
        album_id, source = answer["album_id"], "you"
    elif key in known["agreed"]:
        album_id, source = known["agreed"][key], "members"
    else:
        album_id, source = match.get("album_id"), match.get("source")
        if answer and answer["album_id"] != album_id:
            answer = None  # It was about a different album.
    album = known["albums"].get(album_id)
    if not album:
        return None
    mine = _in_journal(known["journal"], album)
    from_tour = source == "tour"
    return {
        "concert_id": show["id"],
        "artist": show["artist"],
        "artist_key": show["artist_key"],
        "festival": show["festival"],
        "tour": show["tour"],
        "date": show["day"],
        "venue": show["venue"],
        "when": "before" if show["day"] >= today and not show["attended"] else "after",
        "show_score": show["score"],
        "album": {
            "id": album["album_id"],
            "title": album["title"],
            "artist": album["artist"],
            "released": album["released"],
            "artwork_url": album["artwork_url"],
            "store_url": album["store_url"],
        },
        "source": source,
        "source_name": match.get("source_name") if from_tour else None,
        "source_url": match.get("source_url") if from_tour else None,
        "guess": source in ("recent", "known"),
        "answer": answer["answer"] if answer else None,
        "journal_album_id": mine["id"] if mine else None,
        "reviewed": bool(mine and mine["reviewed"]),
        "album_score": float(mine["overall_score"])
        if mine and mine["overall_score"] is not None
        else None,
    }


def _waiting(show: dict, known: dict[str, Any]) -> bool:
    match = known["matches"].get((show["artist_key"], show["day"]))
    return match is None or match["due"] or match["refresh_id"] is not None


def _in_order(shows: list[dict], today: date) -> list[dict]:
    """Coming up soon first, then shows they loved, then the rest. Newest first within each."""
    soon = [
        show
        for show in shows
        if not show["attended"] and today <= show["day"] <= today + timedelta(days=BEFORE_DAYS)
    ]
    went = [
        show
        for show in shows
        if show["attended"] and (show["score"] is None or show["score"] >= LOW_SCORE)
    ]
    went.sort(key=lambda show: (show["day"], str(show["id"])), reverse=True)
    went.sort(key=lambda show: (show["score"] or 0) < GOOD_SCORE)
    return sorted(soon, key=lambda show: (show["day"], str(show["id"]))) + went


@router.get("")
def up_next(background: BackgroundTasks, rest: AccountData = Depends(commercial_account)):
    """Up to six albums, one per artist, and the one worth a card on Home."""
    today = local_today()
    with rest._connection() as connection:
        shows = _shows(connection, rest)
        known = _known(connection, rest, _album_shows(shows))
    entries, waiting = show_entries(shows, known, today)
    look_up(rest, background, waiting, today)
    prompt = card(entries, today)
    return {
        "entries": entries,
        "prompt": prompt["concert_id"] if prompt else None,
        "looking": bool(waiting),
    }


def card(entries: list[dict[str, Any]], today: date) -> Optional[dict[str, Any]]:
    return next((entry for entry in entries if _worth_a_card(entry, today)), None)


def show_entries(
    shows: list[dict], known: dict[str, Any], today: date
) -> tuple[list[dict[str, Any]], list[dict]]:
    """Albums from their shows, and the shows whose album is still to be looked up."""
    entries: list[dict[str, Any]] = []
    waiting: list[dict] = []
    seen_artists: set[str] = set()
    seen_albums: set[int] = set()
    seen_festivals: set[UUID] = set()
    walk = _in_order(_album_shows(shows), today)
    saved = {concert for concert, answer in known["answers"].items() if answer["answer"] == "saved"}
    walk.sort(key=lambda show: (show["id"], show["artist_key"]) not in saved)
    for show in walk[:MAX_WALK]:
        if len(entries) + len(waiting) >= UP_NEXT:
            break
        if show["artist_key"] in seen_artists or show["id"] in seen_festivals:
            continue  # A festival suggests one album at a time.
        entry = _entry(show, known, today)
        if entry is None:
            if _waiting(show, known):
                waiting.append(show)
                seen_artists.add(show["artist_key"])
            continue
        album_id = entry["album"]["id"]
        if entry["reviewed"] or album_id in known["dismissed"] or album_id in seen_albums:
            continue
        seen_albums.add(album_id)
        seen_artists.add(show["artist_key"])
        if show["festival"]:
            seen_festivals.add(show["id"])
        entries.append(entry)
    return entries, waiting


def _worth_a_card(entry: dict[str, Any], today: date) -> bool:
    if entry["answer"] is not None:
        return False
    if entry["when"] == "before":
        return True
    return (entry["show_score"] or 0) >= GOOD_SCORE and entry["date"] >= today - timedelta(
        days=PROMPT_DAYS
    )


def _at(connection, rest: AccountData, concert_id: UUID) -> list[dict]:
    shows = _shows(connection, rest, concert_id)
    if not shows:
        raise HTTPException(404, "Concert not found")
    return shows


def _one(connection, rest: AccountData, concert_id: UUID, artist: Optional[str] = None) -> dict:
    shows = _at(connection, rest, concert_id)
    return next((show for show in shows if show["artist_key"] == artist), shows[0])


def _page(shows: list[dict], known: dict[str, Any], today: date) -> dict[str, Any]:
    """One show. For a festival, the first act whose album has no answer yet."""
    ready = _album_shows(shows)
    entries = [(show, _entry(show, known, today)) for show in ready]
    entry = next(
        (entry for _, entry in entries if entry and not entry["answer"] and not entry["reviewed"]),
        next((entry for _, entry in entries if entry), None),
    )
    missing = [show for show, found in entries if found is None and _waiting(show, known)]
    first = shows[0]
    return {
        "entry": entry,
        "looking": entry is None and bool(missing),
        "has_album": first["has_album"],
        "festival": first["festival"],
        "acts": [show["artist"] for show in ready] if first["festival"] else [],
    }


@router.get("/{concert_id}")
def show_album(
    concert_id: UUID,
    background: BackgroundTasks,
    rest: AccountData = Depends(commercial_account),
):
    today = local_today()
    with rest._connection() as connection:
        shows = _at(connection, rest, concert_id)
        if connection.execute(
            "select 1 from public.encore_taste_settings where member_id = %s and not suggestions",
            (rest.member.user_id,),
        ).fetchone():
            return {
                "entry": None,
                "looking": False,
                "has_album": False,
                "festival": None,
                "acts": [],
            }
        known = _known(connection, rest, shows)
    look_up(rest, background, [s for s in _album_shows(shows) if _waiting(s, known)], today)
    return _page(shows, known, today)


class ActsWrite(StrictAlbumInput):
    acts: list[Annotated[str, Field(min_length=1, max_length=160)]] = Field(max_length=30)


@router.put("/{concert_id}/acts")
def set_acts(
    concert_id: UUID,
    payload: ActsWrite,
    background: BackgroundTasks,
    rest: AccountData = Depends(commercial_account),
):
    """Who they saw at a festival, so each act can have its own album."""
    today = local_today()
    acts = list({name_key(act): act.strip() for act in payload.acts if act.strip()}.values())
    with rest._connection() as connection:
        if not _one(connection, rest, concert_id)["festival"]:
            raise HTTPException(422, "Only a festival has a list of acts")
        if acts:
            connection.execute(
                "insert into public.encore_festival_acts (member_id, concert_id, acts) "
                "values (%s, %s, %s) on conflict (member_id, concert_id) "
                "do update set acts = excluded.acts",
                (rest.member.user_id, concert_id, acts),
            )
        else:
            connection.execute(
                "delete from public.encore_festival_acts where member_id = %s and concert_id = %s",
                (rest.member.user_id, concert_id),
            )
        shows = _at(connection, rest, concert_id)
        known = _known(connection, rest, shows)
    look_up(rest, background, [s for s in _album_shows(shows) if _waiting(s, known)], today)
    return _page(shows, known, today)


# --- Answers and corrections ---


def _album_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["album_id"],
        "title": row["title"],
        "artist": row["artist"],
        "released": row["released"],
        "artwork_url": row["artwork_url"],
        "store_url": row["store_url"],
    }


@router.get("/{concert_id}/choices")
def choices(concert_id: UUID, artist: str = "", rest: AccountData = Depends(commercial_account)):
    """The artist's own albums, newest first, for putting a wrong match right."""
    with rest._connection() as connection:
        show = _one(connection, rest, concert_id, artist)
        rows = connection.execute(
            """
            select a.* from public.encore_catalog_albums a
            join public.encore_artists n on n.artist_id = a.artist_id
            where n.name_key = %s
            order by a.kind = 'other', a.released desc nulls last, a.title_key
            """,
            (show["artist_key"],),
        ).fetchall()
    return {"albums": [_album_row(row) for row in rows]}


@router.get("/{concert_id}/search", dependencies=[Depends(limit_requests("discovery"))])
def search(
    concert_id: UUID,
    q: str = Query(min_length=2, max_length=160),
    rest: AccountData = Depends(commercial_account),
):
    """Any album, for when the artist's own list is missing it or is the wrong artist."""
    with rest._connection() as connection:
        _one(connection, rest, concert_id)
    try:
        found = sources.search_albums(q.strip())
    except SourceUnavailable as error:
        raise HTTPException(502, "Album search is temporarily unavailable") from error
    with rest._connect() as connection:
        rows = [_store_album(connection, album) for album in found]
    return {"albums": [_album_row(row) for row in rows]}


@router.put("/{concert_id}")
def answer(
    concert_id: UUID,
    payload: AnswerWrite,
    rest: AccountData = Depends(commercial_account),
):
    today = local_today()
    with rest._connection() as connection:
        show = _one(connection, rest, concert_id, payload.artist_key)
        if not connection.execute(
            "select 1 from public.encore_catalog_albums where album_id = %s limit 1",
            (payload.album_id,),
        ).fetchone():
            raise HTTPException(422, "Choose an album from the list")
        connection.execute(
            """
            insert into public.encore_show_album_answers as mine
                (member_id, concert_id, artist_key, show_date, album_id, corrected, answer)
            values (%(member)s, %(concert)s, %(artist)s, %(day)s, %(album)s,
                    %(corrected)s, %(answer)s)
            on conflict (member_id, concert_id, artist_key) do update set
                -- Answering about an album they picked keeps it picked.
                corrected = excluded.corrected or (mine.corrected
                    and mine.album_id = excluded.album_id
                    and mine.show_date = excluded.show_date),
                show_date = excluded.show_date,
                album_id = excluded.album_id, answer = excluded.answer, updated_at = now()
            """,
            {
                "member": rest.member.user_id,
                "concert": concert_id,
                "artist": show["artist_key"],
                "day": show["day"],
                "album": payload.album_id,
                "corrected": payload.corrected,
                "answer": payload.answer,
            },
        )
        shows = _at(connection, rest, concert_id)
        known = _known(connection, rest, shows)
    return _page(shows, known, today)


# --- Looking things up, in the background ---


def look_up(rest: AccountData, background: BackgroundTasks, shows: list[dict], today: date):
    """Claim a few shows so only one request looks each of them up, then answer straight away."""
    if not shows:
        return
    refresh_id = uuid4()
    claimed = []
    # Committed before the background task starts, and seen by every other request.
    with rest._connect() as connection, connection.transaction():
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended('encore-show-albums', 0))"
        )
        busy = connection.execute(
            "select count(distinct refresh_id) as workers from public.encore_show_albums "
            "where refresh_id is not null and next_attempt_at > now()"
        ).fetchone()["workers"]
        if busy >= MAX_WORKERS:
            return
        for show in shows:
            if len(claimed) == MAX_CLAIMED:
                break
            if connection.execute(
                """
                insert into public.encore_show_albums as s
                    (artist_key, show_date, refresh_id, next_attempt_at)
                values (%s, %s, %s, now() + interval '3 minutes')
                on conflict (artist_key, show_date) do update set
                    refresh_id = excluded.refresh_id, next_attempt_at = excluded.next_attempt_at
                where s.next_attempt_at <= now()
                returning 1
                """,
                (show["artist_key"], show["day"], refresh_id),
            ).fetchone():
                claimed.append(show)
    if claimed:
        background.add_task(_work, rest, refresh_id, claimed, today)


def _work(rest: AccountData, refresh_id: UUID, shows: list[dict], today: date) -> None:
    started = monotonic()
    for show in shows:
        if monotonic() - started > WORK_SECONDS:
            _finish(rest, refresh_id, show, None, "now()")  # The next request carries on.
            continue
        try:
            match = _match(rest, show, today)
        except SourceUnavailable as error:
            logger.warning("Show album lookup stopped: %s did not answer", error)
            _finish(rest, refresh_id, show, None, "now() + interval '30 minutes'")
            continue
        except Exception:
            logger.warning("Show album lookup failed", exc_info=True)
            _finish(rest, refresh_id, show, None, "now() + interval '1 day'")
            continue
        if show["day"] >= today:
            again = "now() + interval '14 days'"
        elif match["source"] in SOLID:
            again = "'infinity'"
        elif show["day"] >= today - timedelta(days=14):
            again = "now() + interval '2 days'"  # Its setlist may still turn up.
        else:
            again = "now() + interval '60 days'"
        _finish(rest, refresh_id, show, match, again)


def _finish(rest, refresh_id, show, match: Optional[dict[str, Any]], again: str) -> None:
    found = (
        ", album_id = %(album_id)s, source = %(source)s, source_name = %(source_name)s, "
        "source_url = %(source_url)s, played = %(played)s, checked_at = now()"
        if match
        else ""
    )
    with rest._connect() as connection:
        connection.execute(
            f"""
            update public.encore_show_albums set refresh_id = null, next_attempt_at = {again}{found}
            where artist_key = %(artist_key)s and show_date = %(day)s and refresh_id = %(refresh)s
            """,
            {
                "artist_key": show["artist_key"],
                "day": show["day"],
                "refresh": refresh_id,
                "played": None,
                **(match or {}),
            },
        )


def _match(rest: AccountData, show: dict, today: date) -> dict[str, Any]:
    nothing = {"album_id": None, "source": None, "source_name": None, "source_url": None}
    artist, albums = _artist(rest, show["artist"], show["artist_key"])
    if not artist or not albums:
        return nothing

    def songs_of(album):
        if album.get("songs") is None:
            album["songs"] = sources.album_songs(album["album_id"])
            with rest._connect() as connection:
                connection.execute(
                    "update public.encore_catalog_albums set songs = %s where album_id = %s",
                    (Jsonb(album["songs"]), album["album_id"]),
                )
        return album["songs"]

    return sources.match_show(
        artist,
        albums,
        day=show["day"],
        today=today,
        tour_name=show["tour"],
        has_tour=show["has_tour"],
        songs_of=songs_of,
    )


ALBUMS_OF = """
    select album_id, title_key, title, artist, released, kind, artwork_url, store_url, songs
    from public.encore_catalog_albums where artist_id = %s
    order by released desc nulls last, title_key
"""


def _artist(rest: AccountData, name: str, key: str) -> tuple[Optional[dict], list[dict]]:
    """An artist and their albums, from storage when they were checked in the last two weeks."""
    with rest._connect() as connection:
        row = connection.execute(
            "select artist_id, name from public.encore_artists "
            "where name_key = %s and refresh_after > now()",
            (key,),
        ).fetchone()
        if row:
            if row["artist_id"] is None:
                return None, []
            artist = {"id": row["artist_id"], "name": row["name"]}
            return artist, connection.execute(ALBUMS_OF, (artist["id"],)).fetchall()
    artist = sources.find_artist(name)
    found = sources.artist_albums(artist) if artist else []
    with rest._connect() as connection:
        for album in found:
            _store_album(connection, album)
        connection.execute(
            """
            insert into public.encore_artists (name_key, artist_id, name, refresh_after)
            values (%s, %s, %s, now() + interval '14 days')
            on conflict (name_key) do update set artist_id = excluded.artist_id,
                name = excluded.name, refresh_after = excluded.refresh_after
            """,
            (key, artist["id"] if artist else None, artist["name"] if artist else None),
        )
        albums = connection.execute(ALBUMS_OF, (artist["id"],)).fetchall() if artist else []
    return artist, albums


def _store_album(connection, album: dict[str, Any]) -> dict[str, Any]:
    """Keep the id an album was first saved under, so answers about it still point to it."""
    return connection.execute(
        """
        insert into public.encore_catalog_albums
            (artist_id, title_key, album_id, title, artist, released, kind, artwork_url, store_url)
        values (%(artist_id)s, %(title_key)s, %(album_id)s, %(title)s, %(artist)s, %(released)s,
                %(kind)s, %(artwork_url)s, %(store_url)s)
        on conflict (artist_id, title_key) do update set
            released = least(encore_catalog_albums.released, excluded.released),
            artwork_url = coalesce(excluded.artwork_url, encore_catalog_albums.artwork_url),
            store_url = coalesce(excluded.store_url, encore_catalog_albums.store_url)
        returning *
        """,
        album,
    ).fetchone()
