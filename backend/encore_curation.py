"""Private curation and the account profile used by the commercial preview."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta
from typing import Annotated, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import Field, HttpUrl, model_validator

from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.album_routes import _find_album
from backend.encore_activity import BLOCKED, commercial_account
from backend.encore_aura import aura
from backend.encore_release_catalog import CATALOG_DAYS, artist_key, personalized_releases
from backend.friends_routes import _needs_profile
from backend.library_routes import _find_concert

router = APIRouter(prefix="/v1/encore", tags=["encore"])
METROS = {
    "Toronto": (43.6532, -79.3832, "America/Toronto"),
}
DEFAULT_PREFERENCES = {
    "metro": None,
    "radius_km": 50,
    "favorite_artists": [],
    "favorite_venues": [],
    "favorite_genres": [],
    "show_profile": False,
    "onboarding_completed": False,
    "profile_name": None,
}


def preferences(connection, member_id):
    row = connection.execute(
        """
        select metro, radius_km, favorite_artists, favorite_venues, favorite_genres, show_profile,
               onboarding_completed, profile_name
        from public.encore_preferences where member_id = %s
        """,
        (member_id,),
    ).fetchone()
    return row or DEFAULT_PREFERENCES


class Preferences(StrictAlbumInput):
    metro: Optional[Literal["Toronto"]] = None
    radius_km: int = Field(default=50, ge=5, le=100)
    favorite_artists: list[str] = Field(default_factory=list, max_length=20)
    favorite_venues: list[str] = Field(default_factory=list, max_length=20)
    favorite_genres: list[str] = Field(default_factory=list, max_length=20)
    profile_name: Optional[str] = Field(default=None, max_length=60)
    show_profile: bool = False
    onboarding_completed: bool = False

    @model_validator(mode="after")
    def clean(self):
        for field in ("favorite_artists", "favorite_venues", "favorite_genres"):
            names = getattr(self, field)
            if any(len(name) > 120 for name in names):
                raise ValueError("Favorite names can contain up to 120 characters")
            setattr(self, field, list(dict.fromkeys(n.strip() for n in names if n.strip())))
        self.profile_name = self.profile_name.strip() or None if self.profile_name else None
        return self


@router.get("/preferences")
def get_preferences(rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        profile = connection.execute(
            "select handle from public.social_profiles where member_id = %s", (member,)
        ).fetchone()
        return {**preferences(connection, member), "handle": profile["handle"] if profile else None}


@router.put("/preferences")
def store_preferences(payload: Preferences, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        connection.execute(
            """
            insert into public.encore_preferences
            (member_id, metro, radius_km, favorite_artists, favorite_venues, favorite_genres,
                show_profile, onboarding_completed, profile_name)
            values (%(member)s, %(metro)s, %(radius_km)s, %(favorite_artists)s,
                %(favorite_venues)s, %(favorite_genres)s, %(show_profile)s,
                %(onboarding_completed)s, %(profile_name)s)
            on conflict (member_id) do update set
                metro = excluded.metro, radius_km = excluded.radius_km,
                favorite_artists = excluded.favorite_artists, favorite_venues =
                    excluded.favorite_venues,
                favorite_genres = excluded.favorite_genres, show_profile = excluded.show_profile,
                onboarding_completed = excluded.onboarding_completed,
                profile_name = excluded.profile_name
            """,
            {**payload.model_dump(), "member": member},
        )
    return {"ok": True}


def profile_by_handle(connection, member, handle):
    row = connection.execute(
        f"""
        select p.author_id, p.handle,
            case when e.show_profile then coalesce(e.profile_name, m.display_name)
                 else p.handle end as display_name,
            case when e.show_profile then e.metro end as metro,
            case when e.show_profile then e.favorite_artists else '{{}}' end as favorite_artists,
            f.approved_at is not null as following,
            f.follower_id is not null and f.approved_at is null as requested
        from (select member_id as author_id, handle from public.social_profiles) p
        join public.app_members m on m.user_id = p.author_id and m.is_active
            and m.deleted_at is null
        left join public.encore_preferences e on e.member_id = p.author_id
        left join public.encore_follows f on f.follower_id = %(member)s
            and f.author_id = p.author_id
        where p.handle = %(handle)s and p.author_id <> %(member)s and not ({BLOCKED})
        """,
        {"member": member, "handle": handle.strip().lower()},
    ).fetchone()
    if not row:
        raise HTTPException(404, "Handle not found")
    return row


@router.get("/profiles/{handle}")
def member_profile(handle: str, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        row = profile_by_handle(connection, rest.member.user_id, handle)
        total = aura(connection, row["author_id"])["total"]
    return {**{key: value for key, value in row.items() if key != "author_id"}, "aura": total}


@router.put("/profiles/{handle}/follow")
def set_follow(handle: str, enabled: bool, rest: AccountData = Depends(commercial_account)):
    member = rest.member.user_id
    with rest._connection() as connection:
        _needs_profile(connection, member)
        target = profile_by_handle(connection, member, handle)
        if enabled:
            connection.execute(
                """
                insert into public.encore_follows (follower_id, author_id) values (%s, %s)
                on conflict do nothing
                """,
                (member, target["author_id"]),
            )
        else:
            connection.execute(
                "delete from public.encore_follows where follower_id = %s and author_id = %s",
                (member, target["author_id"]),
            )
        current = profile_by_handle(connection, member, handle)
    return {"following": current["following"], "requested": current["requested"]}


@router.get("/followers")
def followers(rest: AccountData = Depends(commercial_account)):
    """People who follow the member, and people waiting for the member to approve them."""
    with rest._connection() as connection:
        return connection.execute(
            f"""
            select p.handle, coalesce(e.profile_name, m.display_name) as display_name,
                   f.approved_at is not null as approved
            from public.encore_follows f
            join (select member_id as author_id, handle from public.social_profiles) p
                on p.author_id = f.follower_id
            join public.app_members m on m.user_id = p.author_id and m.is_active
                and m.deleted_at is null
            left join public.encore_preferences e on e.member_id = p.author_id
            where f.author_id = %(member)s and not ({BLOCKED})
            order by approved, display_name, p.handle
            """,
            {"member": rest.member.user_id},
        ).fetchall()


@router.put("/followers/{handle}")
def answer_follower(handle: str, approved: bool, rest: AccountData = Depends(commercial_account)):
    """Approve a request, or decline it. Declining also removes a current follower."""
    member = rest.member.user_id
    change = (
        "update public.encore_follows set approved_at = coalesce(approved_at, now())"
        if approved
        else "delete from public.encore_follows"
    )
    with rest._connection() as connection:
        follower = profile_by_handle(connection, member, handle)["author_id"]
        answered = connection.execute(
            change + " where follower_id = %s and author_id = %s returning follower_id",
            (follower, member),
        ).fetchone()
    if not answered:
        raise HTTPException(404, "Follow request not found")
    return {"ok": True}


@router.get("/favorites")
def favorites(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        member = rest.member.user_id
        albums = connection.execute(
            """
            select a.id, a.title, a.artist from public.encore_album_favorites f
            join public.albums a on a.id = f.album_id and a.deleted_at is null
            join public.library_albums l on l.album_id = a.id and l.library_id = %s
            where f.member_id = %s order by a.title
            """,
            (rest.library_id, member),
        ).fetchall()
        tracks = connection.execute(
            """
            select t.id, t.title, t.album_id from public.encore_track_favorites f
            join public.album_tracks t on t.id = f.track_id and t.deleted_at is null
            join public.albums a on a.id = t.album_id and a.deleted_at is null
            join public.library_albums l on l.album_id = a.id and l.library_id = %s
            where f.member_id = %s order by t.title
            """,
            (rest.library_id, member),
        ).fetchall()
        concerts = connection.execute(
            """
            select c.id, c.artist, c.venue, c.concert_date from public.encore_show_favorites f
            join public.concerts c on c.id = f.concert_id and c.deleted_at is null
            join public.library_concerts l on l.concert_id = c.id and l.library_id = %s
            where f.member_id = %s order by c.concert_date desc
            """,
            (rest.library_id, member),
        ).fetchall()
    return {"album": albums, "track": tracks, "concert": concerts}


@router.put("/favorites/{kind}/{subject_id}")
def favorite(
    kind: Literal["album", "track", "concert"],
    subject_id: UUID,
    enabled: bool,
    rest: AccountData = Depends(commercial_account),
):
    if kind == "album":
        table, key, record = "encore_album_favorites", "album_id", _find_album(rest, subject_id)
    elif kind == "track":
        table, key = "encore_track_favorites", "track_id"
        rows = rest.select(
            "album_tracks", params={"id": f"eq.{subject_id}", "deleted_at": "is.null"}
        )
        record = rows and _find_album(rest, UUID(str(rows[0]["album_id"])))
    else:
        table, key, record = "encore_show_favorites", "concert_id", _find_concert(rest, subject_id)
    if not record:
        raise HTTPException(404, "Journal entry not found")
    member = rest.member.user_id
    with rest._connection() as connection:
        if enabled:
            connection.execute(
                f"insert into public.{table} (member_id, {key}) values (%s, %s) on conflict "
                "do nothing",
                (member, subject_id),
            )
        else:
            connection.execute(
                f"delete from public.{table} where member_id = %s and {key} = %s",
                (member, subject_id),
            )
    return {"enabled": enabled}


@router.get("/listens")
def listens(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        return connection.execute(
            """
            select s.album_id, s.listened_on from public.encore_album_listens s
            join public.albums a on a.id = s.album_id and a.deleted_at is null
            join public.library_albums l on l.album_id = a.id and l.library_id = %s
            where s.member_id = %s order by s.listened_on desc, s.album_id
            """,
            (rest.library_id, rest.member.user_id),
        ).fetchall()


@router.put("/listens/{album_id}/{listened_on}")
def log_listen(
    album_id: UUID,
    listened_on: date,
    enabled: bool = True,
    rest: AccountData = Depends(commercial_account),
):
    if not _find_album(rest, album_id):
        raise HTTPException(404, "Album not found")
    if listened_on > datetime.now(ZoneInfo("America/Toronto")).date():
        raise HTTPException(422, "Choose a listen date on or before today")
    params = (rest.member.user_id, album_id, listened_on)
    with rest._connection() as connection:
        if enabled:
            connection.execute(
                "insert into public.encore_album_listens values (%s, %s, %s) on conflict "
                "do nothing",
                params,
            )
        else:
            connection.execute(
                """
                delete from public.encore_album_listens
                where member_id = %s and album_id = %s and listened_on = %s
                """,
                params,
            )
    return {"enabled": enabled}


class ReleaseWrite(StrictAlbumInput):
    artist: str = Field(min_length=1, max_length=160)
    title: str = Field(min_length=1, max_length=160)
    announced_date: str = Field(pattern=r"^\d{4}(-\d{2}(-\d{2})?)?$")
    source_url: HttpUrl


def date_span(value):
    if not value:
        raise ValueError("Missing date")
    if len(value) == 4:
        start = date(int(value), 1, 1)
        return start, start.replace(month=12, day=31), "year"
    if len(value) == 7:
        start = date.fromisoformat(value + "-01")
        last = calendar.monthrange(start.year, start.month)[1]
        return start, start.replace(day=last), "month"
    start = date.fromisoformat(value)
    return start, start, "day"


def display_date(value, precision):
    return value.isoformat()[: {"year": 4, "month": 7, "day": 10}[precision]]


@router.get("/releases")
def releases(
    artist: str = Query("", max_length=160),
    start: Optional[date] = None,
    end: Optional[date] = None,
    rest: AccountData = Depends(commercial_account),
):
    return _release_entries(rest, artist, start, end)


@router.get("/releases/calendar")
def release_calendar(
    background: BackgroundTasks,
    artist: str = Query("", max_length=160),
    start: Optional[date] = None,
    end: Optional[date] = None,
    rest: AccountData = Depends(commercial_account),
):
    return _release_calendar(rest, background, artist, start, end)


class ReleaseArtistImport(StrictAlbumInput):
    artists: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(max_length=5000)


@router.post("/releases/calendar")
def release_calendar_from_import(
    payload: ReleaseArtistImport,
    background: BackgroundTasks,
    artist: str = Query("", max_length=160),
    start: Optional[date] = None,
    end: Optional[date] = None,
    rest: AccountData = Depends(commercial_account),
):
    return _release_calendar(rest, background, artist, start, end, payload.artists)


def _release_calendar(rest, background, artist, start, end, imported_artists=()):
    today = datetime.now(ZoneInfo("America/Toronto")).date()
    start = start or today
    if end and end < start:
        raise HTTPException(422, "End date must follow the start date")
    automatic, status = [], "outside_window"
    if start <= today + timedelta(days=CATALOG_DAYS) and (end is None or end >= today):
        automatic, status = personalized_releases(rest, background, today, imported_artists)
    return {"entries": _release_entries(rest, artist, start, end, automatic), "catalog": status}


def _release_entries(rest, artist, start, end, automatic=()):
    start = start or datetime.now(ZoneInfo("America/Toronto")).date()
    if end and end < start:
        raise HTTPException(422, "End date must follow the start date")
    with rest._connection() as connection:
        private = connection.execute(
            """
            select id, artist, title, announced_date, precision, source_url, checked_at
            from public.encore_release_watch where member_id = %s
            """,
            (rest.member.user_id,),
        ).fetchall()
    records = [
        {
            "id": r["id"],
            "artist": r["artist"],
            "title": r["title"],
            "date": display_date(r["announced_date"], r["precision"]),
            "source": "Saved source",
            "source_url": r["source_url"],
            "last_checked": r["checked_at"],
            "editable": True,
            "album_id": None,
            "image_url": None,
        }
        for r in private
    ]
    for row in rest.select(
        "albums",
        params={
            "deleted_at": "is.null",
            "select": (
                "id,title,artist,release_date,release_date_precision,spotify_url,created_at,image_url"
            ),
        },
    ):
        raw_date, precision = row.get("release_date"), row.get("release_date_precision")
        if not raw_date or precision not in {"year", "month", "day"}:
            continue
        records.append(
            {
                "id": row["id"],
                "artist": row["artist"],
                "title": row["title"],
                "date": str(raw_date)[: {"year": 4, "month": 7, "day": 10}[precision]],
                "source": "Spotify",
                "source_url": row["spotify_url"],
                "last_checked": row["created_at"],
                "editable": False,
                "album_id": row["id"],
                "image_url": row["image_url"],
            }
        )
    matches = []
    known = {}
    saved_count = len(records)
    for index, record in enumerate([*records, *automatic]):
        try:
            first, last, precision = date_span(record["date"])
        except ValueError:
            continue
        key = (artist_key(record["artist"]), artist_key(record["title"]))
        # Preserve a journal or saved-source entry when the catalog corroborates its date.
        recorded = known.setdefault(key, [])
        if index >= saved_count and (first, last) in recorded:
            continue
        recorded.append((first, last))
        if (
            artist.strip().casefold() in record["artist"].casefold()
            and last >= start
            and (end is None or first <= end)
        ):
            matches.append((first, last, key, {**record, "precision": precision}))
    return [
        {
            **record,
            "conflicting": any(
                first > other_last or last < other_first for other_first, other_last in known[key]
            ),
        }
        for first, last, key, record in sorted(matches, key=lambda item: (item[0], item[2]))
    ]


@router.put("/releases")
def save_release(payload: ReleaseWrite, rest: AccountData = Depends(commercial_account)):
    if payload.source_url.scheme != "https":
        raise HTTPException(422, "Use an HTTPS source link")
    try:
        start, _, precision = date_span(payload.announced_date)
    except ValueError as exc:
        raise HTTPException(422, "Enter a valid year, month or date") from exc
    if not payload.artist.strip() or not payload.title.strip():
        raise HTTPException(422, "Enter an artist and title")
    with rest._connection() as connection:
        return connection.execute(
            """
            insert into public.encore_release_watch
            (member_id, artist, title, announced_date, precision, source_url)
            values (%s, %s, %s, %s, %s, %s)
            on conflict (member_id, artist, title, source_url) do update
            set announced_date = excluded.announced_date, precision = excluded.precision,
                checked_at = now()
            returning id
            """,
            (
                rest.member.user_id,
                payload.artist.strip(),
                payload.title.strip(),
                start,
                precision,
                str(payload.source_url),
            ),
        ).fetchone()


@router.delete("/releases/{release_id}")
def delete_release(release_id: UUID, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            "delete from public.encore_release_watch where member_id = %s and id = %s",
            (rest.member.user_id, release_id),
        )
    return {"ok": True}


class SupporterInterest(StrictAlbumInput):
    feature: Literal["advanced_stats", "recaps", "media"]
    billing_period: Literal["monthly", "annual"]


@router.put("/supporter-interest")
def supporter_interest(payload: SupporterInterest, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            """
            insert into public.encore_supporter_interest (member_id, feature, billing_period)
            values (%s, %s, %s) on conflict (member_id) do update
            set feature = excluded.feature, billing_period = excluded.billing_period,
                updated_at = now()
            """,
            (rest.member.user_id, payload.feature, payload.billing_period),
        )
    return {"ok": True}
