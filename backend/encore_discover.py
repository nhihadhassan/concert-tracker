"""Local event browsing and explicit preference-based recommendations."""

from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
from time import monotonic
from typing import Literal
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.discovery_routes import (
    TICKETMASTER_EVENTS_URL,
    _artist_relevance,
    _fetch,
    _haversine_km,
    _ticketmaster_suggestion,
    _venue_label,
)
from backend.encore_activity import RELATED, VISIBLE, commercial_account
from backend.encore_curation import METROS, preferences
from backend.encore_request_limits import limit_requests
from backend.library_models import ConcertCreate
from backend.library_routes import create_concert
from backend.local_time import local_today
from backend.settings import get_settings

router = APIRouter(prefix="/v1/encore", tags=["encore"])
BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"


def _artist_key(name: str, attraction_id: str | None = None) -> str | None:
    if attraction_id and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", attraction_id):
        return f"artist:id:{attraction_id}"
    normalized = re.sub(r"\s+", " ", name.strip()).casefold()
    if re.fullmatch(r"[^|\x00-\x1f]{1,160}", normalized):
        return f"artist:name:{normalized}"
    return None


class ArtistPreference(StrictAlbumInput):
    artist_key: str = Field(min_length=8, max_length=180)
    artist: str = Field(min_length=1, max_length=160)
    state: Literal["interested", "ignored", "clear"]


ARTIST_STATES = {"saved": "interested", "hidden": "ignored"}


def _artist_preferences(rows):
    # Event IDs cannot contain a colon or pipe. Artist rows use a reserved key namespace
    # and the same saved/hidden database contract as event preferences.
    preferences = {}
    for row in rows:
        key, _, name = row["provider_id"].partition("|")
        if key.startswith("artist:") and name:
            preferences[key] = {
                "artist_key": key,
                "artist": name,
                "state": ARTIST_STATES[row["state"]],
            }
    return preferences


@router.get("/artist-preferences", dependencies=[Depends(limit_requests("discovery"))])
def list_artist_preferences(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        rows = connection.execute(
            """
            select provider_id, state from public.encore_discovery_preferences
            where member_id = %s and provider_id like 'artist:%%' order by provider_id
            """,
            (rest.member.user_id,),
        ).fetchall()
    return sorted(_artist_preferences(rows).values(), key=lambda value: value["artist"].casefold())


@router.put("/artist-preferences", dependencies=[Depends(limit_requests("discovery"))])
def set_artist_preference(
    payload: ArtistPreference, rest: AccountData = Depends(commercial_account)
):
    key, artist = payload.artist_key, payload.artist.strip()
    provider_key = re.fullmatch(r"artist:id:[A-Za-z0-9_-]{1,80}", key)
    if not artist or "\x00" in artist or not (provider_key or key == _artist_key(artist)):
        raise HTTPException(422, "Invalid artist preference")
    member = rest.member.user_id
    with rest._connection() as connection:
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"encore-artist:{member}:{key}",),
        )
        connection.execute(
            """
            delete from public.encore_discovery_preferences
            where member_id = %s and split_part(provider_id, '|', 1) = %s
            """,
            (member, key),
        )
        if payload.state != "clear":
            state = "saved" if payload.state == "interested" else "hidden"
            connection.execute(
                """
                insert into public.encore_discovery_preferences (member_id, provider_id, state)
                values (%s, %s, %s)
                """,
                (member, f"{key}|{artist}", state),
            )
    return {"ok": True}


def geohash(latitude: float, longitude: float) -> str:
    axes = [[-180.0, 180.0], [-90.0, 90.0]]
    coordinates = [longitude, latitude]
    value = 0
    result = []
    for bit in range(35):
        axis = bit % 2
        bounds = axes[axis]
        middle = sum(bounds) / 2
        greater = coordinates[axis] >= middle
        bounds[0 if greater else 1] = middle
        value = value * 2 + int(greater)
        if bit % 5 == 4:
            result.append(BASE32[value])
            value = 0
    return "".join(result)


@lru_cache(maxsize=128)
def nearby_events(radius, latitude, longitude, start, end, keyword, time_bucket):
    """Cache provider reads for five minutes across accounts without caching member data."""
    key = get_settings().ticketmaster_api_key
    query = {
        "apikey": key,
        "geoPoint": geohash(latitude, longitude),
        "radius": radius,
        "unit": "km",
        "countryCode": "CA",
        "classificationName": "Music",
        "sort": "date,asc",
        "size": 60,
        "includeTBA": "yes",
        "includeTBD": "yes",
        "startDateTime": start,
        "endDateTime": end,
    }
    if keyword:
        query["keyword"] = keyword
    payload = _fetch(TICKETMASTER_EVENTS_URL, query)
    events = (payload.get("_embedded") or {}).get("events") or []
    return events, datetime.now(timezone.utc).isoformat()


def _web_url(value):
    try:
        url = urlsplit(value or "")
    except ValueError:
        return None
    return value if url.scheme == "https" and url.hostname else None


def summarize_event(event, center, radius):
    dates = event.get("dates") or {}
    start = dates.get("start") or {}
    venues = (event.get("_embedded") or {}).get("venues") or []
    if not venues:
        return None
    venue = venues[0] or {}
    location = venue.get("location") or {}
    provider_id = str(event.get("id") or "")
    if not provider_id:
        return None
    try:
        distance = _haversine_km(*center, float(location["latitude"]), float(location["longitude"]))
    except (KeyError, TypeError, ValueError):
        distance = None
    if distance is not None and distance > radius:
        return None
    suggestion = _ticketmaster_suggestion(event)
    when = None if start.get("dateTBA") or start.get("dateTBD") else start.get("localDate")
    if not suggestion and when:
        return None
    venue_name = str(venue.get("name") or "").strip()
    artist = suggestion.artist if suggestion else str(event.get("name") or "").strip()
    if not artist or not venue_name:
        return None
    attractions = (event.get("_embedded") or {}).get("attractions") or []
    attraction_id = next(
        (
            str(attraction.get("id") or "")
            for attraction in attractions
            if str(attraction.get("name") or "").strip().casefold() == artist.casefold()
        ),
        None,
    )
    return {
        "id": provider_id,
        "artist": artist,
        "artist_key": _artist_key(artist, attraction_id) if len(artist) <= 160 else None,
        "title": event.get("name") or artist,
        "venue": venue_name,
        "venue_id": venue.get("id"),
        "city": (venue.get("city") or {}).get("name"),
        "date": when,
        "time": suggestion.start_time if suggestion and when else None,
        "zone": dates.get("timezone"),
        "status": (dates.get("status") or {}).get("code"),
        "image": _web_url(suggestion.image) if suggestion else None,
        "ticket_url": _web_url(event.get("url")),
        "genre": suggestion.genre if suggestion else None,
        "distance_km": round(distance) if distance is not None else None,
    }


@router.get("/discover", dependencies=[Depends(limit_requests("discovery"))])
def discover(
    artist: str = Query("", max_length=120),
    venue: str = Query("", max_length=120),
    city: str = Query("", max_length=80),
    festival: str = Query("", max_length=120),
    days: int = Query(30, ge=1, le=180),
    saved_only: bool = False,
    rest: AccountData = Depends(commercial_account),
):
    # Taste reads the shared parts of this file, so it is loaded here and not at the top.
    from backend.encore_taste_routes import gather, notice

    if not get_settings().ticketmaster_api_key:
        return {"configured": False, "entries": [], "checked_at": None}
    member = rest.member.user_id
    with rest._connection() as connection:
        mine = gather(connection, rest, local_today())
        profile = preferences(connection, member)
        preference_rows = connection.execute(
            """
            select provider_id, state from public.encore_discovery_preferences
            where member_id = %s
            """,
            (member,),
        ).fetchall()
        states = {row["provider_id"]: row["state"] for row in preference_rows}
        artist_preferences = _artist_preferences(preference_rows)
        history = connection.execute(
            """
            select c.artist, count(*) as visits from public.concerts c
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
            join public.concert_attendees a on a.concert_id = c.id and a.user_id = %s
            where a.attendance_status = 'Attended' and a.deleted_at is null and c.deleted_at is null
            group by c.artist order by visits desc limit 30
            """,
            (rest.library_id, member),
        ).fetchall()
        journal = {
            row["ticketmaster_id"]: row
            for row in connection.execute(
                """
                select p.ticketmaster_id, c.id, c.concert_date, c.venue, c.status
                from public.encore_performance_journals j
                join public.encore_performances p on p.id = j.performance_id
                join public.concerts c on c.id = j.concert_id and c.deleted_at is null
                where j.library_id = %s
                """,
                (rest.library_id,),
            ).fetchall()
        }
        friend_plans = connection.execute(
            RELATED
            + f"""
            select catalog.ticketmaster_id as provider_id, related.local_date,
                   related.title as posted_venue, count(distinct related.author_id) as friend_count
            from related
            join public.concerts c on c.id = related.journal_id and c.deleted_at is null
            join public.encore_performance_journals j on j.concert_id = c.id
            join public.encore_performances catalog on catalog.id = j.performance_id
            where ({VISIBLE}) and not related.is_muted and related.is_friend
                and related.audience = 'friends' and related.kind = 'going'
                and catalog.ticketmaster_id is not null
            group by catalog.ticketmaster_id, related.local_date, related.title
            """,
            {"member": member},
        ).fetchall()
    friend_counts = {
        (row["provider_id"], str(row["local_date"]), row["posted_venue"]): row["friend_count"]
        for row in friend_plans
    }
    metro = profile["metro"] or "Toronto"
    latitude, longitude, zone = METROS[metro]
    today = datetime.now(ZoneInfo(zone)).date()
    start = datetime.combine(today - timedelta(days=1), time.min, timezone.utc)
    end = datetime.combine(today + timedelta(days=days + 1), time.min, timezone.utc)
    radius = profile["radius_km"]
    events, checked_at = nearby_events(
        radius,
        latitude,
        longitude,
        start.strftime("%Y-%m-%dT%H:%M:%SZ"),
        end.strftime("%Y-%m-%dT%H:%M:%SZ"),
        artist.strip() or festival.strip() or venue.strip(),
        int(monotonic() // 300),
    )
    nearby_rows = [summarize_event(event, (latitude, longitude), radius) for event in events]
    interested_genres = {}
    for row in nearby_rows:
        if (
            row
            and row["genre"]
            and artist_preferences.get(row["artist_key"], {}).get("state") == "interested"
        ):
            interested_genres.setdefault(row["genre"].casefold(), row["artist"])

    explicit = saved_only or any(value.strip() for value in (artist, venue, city, festival))
    matches = []
    seen = set()
    for row in nearby_rows:
        if not row or row["id"] in seen:
            continue
        seen.add(row["id"])
        if row["date"] and not (
            today.isoformat() <= row["date"] <= (today + timedelta(days=days)).isoformat()
        ):
            continue
        state = states.get(row["id"])
        artist_state = artist_preferences.get(row["artist_key"], {}).get("state")
        if state == "hidden" or (saved_only and state != "saved"):
            continue
        if artist_state == "ignored" and not explicit:
            continue
        if artist.strip() and not _artist_relevance(artist.strip(), row["artist"]):
            continue
        if any(
            value.strip().casefold() not in str(row[field] or "").casefold()
            for value, field in ((city, "city"), (venue, "venue"), (festival, "title"))
        ):
            continue
        rank, reason, score = 0, None, None
        related_to = interested_genres.get((row["genre"] or "").casefold())
        if artist_state == "interested":
            rank, reason = 6, "Artist you’re interested in"
        elif any(_artist_relevance(name, row["artist"]) for name in profile["favorite_artists"]):
            rank, reason = 4, "Favorite artist"
        elif any(_artist_relevance(r["artist"], row["artist"]) for r in history):
            rank, reason = 3, "You saw this artist"
        elif row["venue"].casefold() in {name.casefold() for name in profile["favorite_venues"]}:
            rank, reason = 2, "Favorite venue"
        elif (row["genre"] or "").casefold() in {
            name.casefold() for name in profile["favorite_genres"]
        }:
            rank, reason = 1, "Favorite genre"
        elif related_to and related_to.casefold() != row["artist"].casefold():
            rank, reason = 1, f"Same genre as {related_to}"
        if rank < 4 and mine.settings["suggestions"]:
            liked, why, given = notice(mine.music, mine.taste, row["artist"])
            if why:
                own = mine.taste.artists.get(mine.music.refs(row["artist"])[0])
                rank, reason, score = (3 if own else 2) + liked, why, given
            elif liked < 0:
                rank, reason = -1, None
        source_unavailable = row["status"] in {"cancelled", "canceled", "postponed"}
        source_venue = _venue_label(row["venue"], row["city"])
        plan_key = (row["id"], row["date"], source_venue)
        friend_count = 0 if source_unavailable else friend_counts.get(plan_key, 0)
        if friend_count and rank < 5:
            reason, score = f"{friend_count} friend{'s' if friend_count != 1 else ''} going", None
            rank = 5
        linked = journal.get(row["id"])
        needs_review = bool(
            linked
            and linked["status"] == "Want to Go"
            and (
                source_unavailable
                or row["date"] != str(linked["concert_date"])
                or source_venue != linked["venue"]
            )
        )
        matches.append(
            (
                rank,
                {
                    **row,
                    "reason": reason,
                    "reason_score": score,
                    "friend_count": friend_count,
                    "saved": state == "saved",
                    "artist_state": artist_state,
                    "journal_id": linked["id"] if linked else None,
                    "journal_needs_review": needs_review,
                },
            )
        )
    entries = [
        row
        for _, row in sorted(
            matches, key=lambda item: (-item[0], item[1]["date"] or "9999-12-31", item[1]["id"])
        )
    ]
    return {"configured": True, "metro": metro, "entries": entries[:48], "checked_at": checked_at}


@router.put("/discover/{provider_id}")
def preference(
    provider_id: str,
    state: Literal["saved", "hidden", "clear"],
    rest: AccountData = Depends(commercial_account),
):
    _validate_provider_id(provider_id)
    member = rest.member.user_id
    with rest._connection() as connection:
        if state == "clear":
            connection.execute(
                "delete from public.encore_discovery_preferences where member_id = %s "
                "and provider_id = %s",
                (member, provider_id),
            )
        else:
            connection.execute(
                """
                insert into public.encore_discovery_preferences values (%s, %s, %s)
                on conflict (member_id, provider_id) do update set state = excluded.state
                """,
                (member, provider_id, state),
            )
    return {"ok": True}


def _validate_provider_id(provider_id: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", provider_id):
        raise HTTPException(422, "Invalid event reference")


@router.post("/discover/{provider_id}/journal", dependencies=[Depends(limit_requests("discovery"))])
def save_to_journal(provider_id: str, rest: AccountData = Depends(commercial_account)):
    _validate_provider_id(provider_id)
    key = get_settings().ticketmaster_api_key
    if not key:
        raise HTTPException(503, "Concert discovery is unavailable")
    event = _fetch(
        f"{TICKETMASTER_EVENTS_URL[:-5]}/{provider_id}.json", {"apikey": key}, empty_on_404=True
    )
    suggestion = _ticketmaster_suggestion(event)
    dates = event.get("dates") or {}
    start = dates.get("start") or {}
    if not suggestion or not suggestion.date or start.get("dateTBA") or start.get("dateTBD"):
        raise HTTPException(422, "A confirmed concert date is required")
    if suggestion.event_status in {"cancelled", "canceled", "postponed"}:
        raise HTTPException(422, "This show is cancelled or postponed")
    if date.fromisoformat(suggestion.date) < datetime.now(ZoneInfo("America/Toronto")).date():
        raise HTTPException(422, "Choose an upcoming show")
    with rest._connection() as connection:
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"ticketmaster:{provider_id}",),
        )
        performance = connection.execute(
            """
            insert into public.encore_performances (ticketmaster_id, artwork_url) values (%s, %s)
            on conflict (ticketmaster_id) do update set artwork_url = excluded.artwork_url
            returning id
            """,
            (provider_id, _web_url(suggestion.image)),
        ).fetchone()["id"]
        concert = connection.execute(
            """
            select c.id from public.encore_performance_journals j
            join public.concerts c on c.id = j.concert_id and c.deleted_at is null
            where j.performance_id = %s and j.library_id = %s
            """,
            (performance, rest.library_id),
        ).fetchone()
        if concert:
            return {"concert_id": concert["id"]}
        concert_id = uuid4()
        create_concert(
            ConcertCreate(
                id=concert_id,
                artist=suggestion.artist[:200],
                venue=_venue_label(suggestion.venue, suggestion.city)[:200],
                date=suggestion.date,
                status="Want to Go",
                tour=suggestion.tour[:200] if suggestion.tour else None,
                image=_web_url(suggestion.image),
                genre=suggestion.genre,
            ),
            idempotency_key=uuid4(),
            user=rest.member,
            rest=rest,
        )
        connection.execute(
            """
            insert into public.encore_performance_journals (performance_id, library_id, concert_id)
            values (%s, %s, %s) on conflict (performance_id, library_id) do update
            set concert_id = excluded.concert_id
            """,
            (performance, rest.library_id, concert_id),
        )
    return {"concert_id": concert_id}
