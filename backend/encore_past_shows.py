"""Recent shows at Toronto's large venues, and one-step "I was there".

Ticketmaster drops an event once it has happened, so past shows come from setlist.fm.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta
from functools import lru_cache
from time import monotonic, sleep
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.discovery_routes import SETLISTFM_SEARCH_URL, _fetch, _venue_label
from backend.encore_activity import commercial_account
from backend.encore_request_limits import limit_requests
from backend.library_models import ConcertCreate
from backend.library_routes import _follow_status_change, create_concert
from backend.settings import get_settings

router = APIRouter(prefix="/v1/encore", tags=["encore"])
logger = logging.getLogger(__name__)

# Arenas, stadiums and the amphitheatre. Clubs and theatres are left out on purpose.
VENUES = (
    "Scotiabank Arena",
    "Rogers Centre",
    "Rogers Stadium",
    "RBC Amphitheatre",
    "Coca-Cola Coliseum",
)
DAYS = 30
MAX_PAGES = 3


def _today() -> date:
    return datetime.now(ZoneInfo("America/Toronto")).date()


def _event_date(entry) -> date | None:
    try:
        return datetime.strptime(str(entry.get("eventDate")), "%d-%m-%Y").date()
    except ValueError:
        return None


@lru_cache(maxsize=64)
def venue_setlists(venue: str, since: str, time_bucket: int) -> tuple:
    """One venue's setlists back to `since`, newest first, shared by every account for hours."""
    headers = {"x-api-key": get_settings().setlistfm_api_key, "Accept": "application/json"}
    rows: list = []
    for page in range(1, MAX_PAGES + 1):
        query = {"venueName": venue, "cityName": "Toronto", "p": page}
        try:
            payload = _fetch(SETLISTFM_SEARCH_URL, query, headers=headers, empty_on_404=True)
        except HTTPException as error:
            if error.status_code != 429:
                raise
            sleep(1.5)
            payload = _fetch(SETLISTFM_SEARCH_URL, query, headers=headers, empty_on_404=True)
        found = payload.get("setlist") or []
        rows.extend(found)
        sleep(0.6)  # setlist.fm allows two requests a second.
        dates = [day for day in map(_event_date, found) if day]
        if len(found) < 20 or not dates or min(dates).isoformat() < since:
            break
    return tuple(rows)


def _songs(entry) -> int:
    return sum(len(part.get("song") or []) for part in (entry.get("sets") or {}).get("set") or [])


def group_nights(rows, venue: str, since: date, before: date) -> list[dict]:
    """One entry per night. The act with the longest setlist leads.

    With no songs logged nothing says who headlined, so `headliner_known` is false.
    """
    nights: dict[date, dict[str, int]] = {}
    for entry in rows:
        day = _event_date(entry)
        artist = str((entry.get("artist") or {}).get("name") or "").strip()
        # venueName matches loosely, so keep only this venue.
        name = str((entry.get("venue") or {}).get("name") or "")
        if (
            not day
            or not artist
            or not since <= day < before
            or venue.casefold() != name.casefold()
        ):
            continue
        acts = nights.setdefault(day, {})
        acts[artist] = max(acts.get(artist, 0), _songs(entry))
    result = []
    for day, acts in nights.items():
        ranked = sorted(acts, key=lambda artist: -acts[artist])
        known = len(ranked) == 1 or acts[ranked[0]] > acts[ranked[1]]
        result.append(
            {
                "id": f"{venue}|{day.isoformat()}",
                "artists": ranked,
                "headliner_known": known,
                "venue": venue,
                "date": day.isoformat(),
            }
        )
    return result


@router.get("/past-shows", dependencies=[Depends(limit_requests("discovery"))])
def past_shows(rest: AccountData = Depends(commercial_account)):
    if not get_settings().setlistfm_api_key:
        return {"configured": False, "entries": []}
    today = _today()
    since = today - timedelta(days=DAYS)
    entries: list[dict] = []
    failed = 0
    for venue in VENUES:
        try:
            rows = venue_setlists(venue, since.isoformat(), int(monotonic() // 21600))
        except HTTPException:
            logger.warning("Past shows unavailable for %s", venue)
            failed += 1
            continue
        entries.extend(group_nights(rows, venue, since, today))
    if failed == len(VENUES):
        raise HTTPException(502, "Past shows are unavailable right now")
    with rest._connection() as connection:
        logged = connection.execute(
            """
            select c.id, c.artist, c.concert_date, a.attendance_status
            from public.concerts c
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
            left join public.concert_attendees a
                on a.concert_id = c.id and a.user_id = %s and a.deleted_at is null
            where c.deleted_at is null and c.concert_date >= %s
            """,
            (rest.library_id, rest.member.user_id, since),
        ).fetchall()
    mine = {(row["artist"].casefold(), str(row["concert_date"])): row for row in logged}
    for entry in entries:
        row = next(
            (
                mine[key]
                for artist in entry["artists"]
                if (key := (artist.casefold(), entry["date"])) in mine
            ),
            None,
        )
        entry["concert_id"] = str(row["id"]) if row else None
        entry["attended"] = bool(row and row["attendance_status"] == "Attended")
    entries.sort(key=lambda entry: (entry["date"], entry["venue"]), reverse=True)
    return {"configured": True, "entries": entries}


class PastAttendance(StrictAlbumInput):
    artist: str = Field(min_length=1, max_length=200)
    venue: str = Field(min_length=1, max_length=120)
    date: date
    image: str | None = Field(default=None, max_length=600, pattern=r"^https://")


@router.post("/past-shows/attended", dependencies=[Depends(limit_requests("discovery"))])
def attended_past_show(payload: PastAttendance, rest: AccountData = Depends(commercial_account)):
    """Add the show as attended, or mark the matching one in the library. No review needed."""
    today = _today()
    if payload.venue not in VENUES or not today - timedelta(days=DAYS) <= payload.date < today:
        raise HTTPException(422, "Choose a show from the past 30 days")
    member = rest.member.user_id
    with rest._connection() as connection:
        # Two taps must not make two entries.
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"past-show:{rest.library_id}:{payload.date}:{payload.artist.casefold()}",),
        )
        existing = connection.execute(
            """
            select c.id, c.status from public.concerts c
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
            where c.deleted_at is null and c.concert_date = %s and lower(c.artist) = lower(%s)
            limit 1
            """,
            (rest.library_id, payload.date, payload.artist),
        ).fetchone()
        if not existing:
            concert_id = uuid4()
            create_concert(
                ConcertCreate(
                    id=concert_id,
                    artist=payload.artist,
                    venue=_venue_label(payload.venue, "Toronto"),
                    date=payload.date,
                    status="Attended",
                    image=payload.image,
                ),
                idempotency_key=uuid4(),
                user=rest.member,
                rest=rest,
            )
            return {"concert_id": str(concert_id)}
        concert_id = existing["id"]
        mutation = uuid4()
        if existing["status"] != "Attended":
            rest.update(
                "concerts",
                {"status": "Attended", "last_mutation_id": str(mutation)},
                params={"id": f"eq.{concert_id}"},
            )
        _follow_status_change(rest, concert_id, str(member), "Want to Go", "Attended", mutation)
        mine = rest.select(
            "concert_attendees",
            params={
                "concert_id": f"eq.{concert_id}",
                "user_id": f"eq.{member}",
                "deleted_at": "is.null",
            },
        )
        if not mine:
            rest.insert(
                "concert_attendees",
                {
                    "concert_id": str(concert_id),
                    "user_id": str(member),
                    "attendance_status": "Attended",
                    "created_by": str(member),
                    "last_mutation_id": str(mutation),
                },
            )
        # _follow_status_change respects an earlier "Did Not Attend"; this tap overrides it.
        rest.update(
            "concert_attendees",
            {"attendance_status": "Attended", "last_mutation_id": str(mutation)},
            params={"concert_id": f"eq.{concert_id}", "user_id": f"eq.{member}"},
        )
    return {"concert_id": str(concert_id)}
