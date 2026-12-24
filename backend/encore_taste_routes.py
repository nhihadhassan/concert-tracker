"""What Encore thinks a member likes, and the albums it suggests because of it.

The rules are in encore_taste.py. This file gathers one member's own shows, scores, favourites,
picks and listening summary, plus reviews friends already shared with them. Taste is worked out
fresh each time and never stored, so removing a review removes its influence. Private notes and
review text are never read.
"""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from time import monotonic
from typing import Annotated, Any, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from psycopg.types.json import Jsonb
from pydantic import Field

from backend import encore_show_albums as show_albums
from backend import encore_taste as rules
from backend.account_data import AccountData
from backend.album_models import StrictAlbumInput
from backend.encore_activity import RELATED, VISIBLE, commercial_account
from backend.encore_album_sources import name_key, title_key
from backend.encore_curation import METROS, preferences
from backend.encore_discover import _artist_key, _artist_preferences, nearby_events, summarize_event
from backend.encore_operations import moderator_account
from backend.encore_request_limits import limit_requests
from backend.encore_taste import Atlas, Context, Pick, Signal, Taste
from backend.local_time import local_today
from backend.settings import get_settings

router = APIRouter(prefix="/v1/encore/taste", tags=["encore"])

UP_NEXT = 6
SHOWS_FIRST = 3  # Up to this many of the six come straight from their shows.
STARTERS = 12
LATER_DAYS = 14
LATEST_DAYS = 30
RESTING_DAYS = 60
LOVED_SHOW = 8
FRIEND_SCORE = 8
LEARNING = 4  # Fewer things than this to go on, and the page says so.
OFFER_SCORE = 8.5
GROUP_MINIMUM = 50
STORE = "https://music.apple.com/ca/album/{}"

Answer = Literal["later", "saved", "known", "dismissed"]
Name = Annotated[str, Field(min_length=1, max_length=160)]


# --- One member's side of it ---


@dataclass
class State:
    settings: dict[str, Any]
    music: Atlas
    taste: Taste
    context: Context
    shows: list[dict]
    known: dict[str, Any]
    history: dict[int, dict]
    picked: list[str]
    hidden: list[str]
    listening: Optional[dict]


SETTINGS = {
    "suggestions": True,
    "suggestions_at": None,
    "offers": False,
    "offers_at": None,
    "totals": False,
    "totals_at": None,
    "picked_at": None,
    "reset_at": None,
}


def settings_of(connection, member: UUID) -> dict[str, Any]:
    row = connection.execute(
        "select * from public.encore_taste_settings where member_id = %s", (member,)
    ).fetchone()
    return {**SETTINGS, **(row or {})}


def _named(connection, member: UUID) -> tuple[list[str], list[str]]:
    """Artists they picked, and artists they never want suggested."""
    rows = connection.execute(
        "select provider_id, state from public.encore_discovery_preferences "
        "where member_id = %s and provider_id like 'artist:%%' order by provider_id",
        (member,),
    ).fetchall()
    chosen = _artist_preferences(rows).values()
    hidden = [row["artist"] for row in chosen if row["state"] == "ignored"]
    never = {name_key(artist) for artist in hidden}
    picked = {name_key(row["artist"]): row["artist"] for row in chosen}
    return [artist for key, artist in picked.items() if key not in never], hidden


FAVOURITES = """
    select a.artist, a.title from public.encore_album_favorites f
    join public.albums a on a.id = f.album_id and a.deleted_at is null
    join public.library_albums l on l.album_id = a.id and l.library_id = %(library)s
    where f.member_id = %(member)s
    union all
    select distinct a.artist, null from public.encore_track_favorites f
    join public.album_tracks t on t.id = f.track_id and t.deleted_at is null
    join public.albums a on a.id = t.album_id and a.deleted_at is null
    join public.library_albums l on l.album_id = a.id and l.library_id = %(library)s
    where f.member_id = %(member)s
    union all
    select c.artist, null from public.encore_show_favorites f
    join public.concerts c on c.id = f.concert_id and c.deleted_at is null
    join public.library_concerts l on l.concert_id = c.id and l.library_id = %(library)s
    where f.member_id = %(member)s
"""

FRIENDS = (
    RELATED
    + f"""
    select related.artist, related.title, related.score, related.display_name from related
    where ({VISIBLE}) and not is_mine and not is_muted and category = 'album'
        and score >= {FRIEND_SCORE}
    order by score desc, published_at desc limit 200
"""
)


def gather(connection, rest: AccountData, today: date) -> State:
    member = rest.member.user_id
    who = {"member": member, "library": rest.library_id}
    settings = settings_of(connection, member)
    since = settings["reset_at"]
    shows = show_albums._shows(connection, rest)
    known = show_albums._known(connection, rest, show_albums._album_shows(shows))
    picked, hidden = _named(connection, member)
    history = {
        row["album_id"]: row
        for row in connection.execute(
            "select * from public.encore_suggestions where member_id = %s", (member,)
        ).fetchall()
    }
    listening = connection.execute(
        "select * from public.encore_listening where member_id = %s", (member,)
    ).fetchone()

    def counts(noted: Optional[datetime]) -> bool:
        return since is None or (noted is not None and noted > since)

    signals = [Signal(artist, "pick") for artist in picked]
    music = _music(connection, shows)
    for show in shows:
        if not show["has_album"] or show["needs_acts"] or not counts(show["noted_at"]):
            continue
        if not show["attended"]:
            if show["day"] >= today:
                signals.append(Signal(show["artist"], "ticket"))
        elif show["felt"] is None or show["festival"]:
            # One score for a whole festival says little about each act.
            signals.append(Signal(show["artist"], "went", show["day"]))
        else:
            signals.append(
                Signal(show["artist"], "show", show["day"], show["felt"], shown=show["score"])
            )
    scored = [
        row
        for row in known["journal"]
        if row["overall_score"] is not None and row["reviewed"] and counts(row["reviewed_at"])
    ]
    signals += [
        Signal(
            row["artist"],
            "album",
            row["reviewed_at"].date(),
            float(row["overall_score"]),
            row["title"],
        )
        for row in scored
    ]
    if since is None:  # Favourites carry no date, so a fresh start leaves them out.
        signals += [
            Signal(artist, "pick") for artist in preferences(connection, member)["favorite_artists"]
        ]
        signals += [
            Signal(row["artist"], "favourite", title=row["title"])
            for row in connection.execute(FAVOURITES, who).fetchall()
        ]
    signals += [
        Signal(row["artist"], "dismissed", row["answered_at"].date())
        for row in history.values()
        if row["answer"] == "dismissed"
    ]
    if listening:
        signals += [
            Signal(
                row["artist"],
                "listening",
                date.fromisoformat(row["last_played"]) if row.get("last_played") else None,
                plays=max(0, row["plays"] - row["skips"]),
            )
            for row in listening["artists"]
        ]
    taste = rules.learn(signals, today, music)
    context = _context(connection, music, known, shows, history, listening, scored, today)
    context.hidden = {ref for artist in hidden for ref in music.refs(artist)[:1]}
    for row in connection.execute(FRIENDS, {"member": member}).fetchall():
        album = _on_map(music, row["artist"], row["title"])
        if album is not None:
            context.friends.setdefault(
                album, (str(row["display_name"]).split(" ")[0], float(row["score"]))
            )
    return State(settings, music, taste, context, shows, known, history, picked, hidden, listening)


def _music(connection, shows: list[dict]) -> Atlas:
    """The shared map, plus albums already looked up for this member's shows."""
    names = {show["artist_key"]: show["artist"] for show in shows if show["has_album"]}
    rows = connection.execute(
        """
        select n.name_key, a.album_id, a.title, a.title_key, a.released, a.artwork_url
        from public.encore_artists n
        join public.encore_catalog_albums a on a.artist_id = n.artist_id and a.kind = 'album'
        where n.name_key = any(%s) and a.released <= current_date
        order by a.released desc
        """,
        (list(names),),
    ).fetchall()
    albums = defaultdict(list)
    for row in rows:
        albums[row["name_key"]].append(row)
    return rules.atlas().extended([(names[key], own) for key, own in albums.items()])


def _on_map(music: Atlas, artist: str, title: str) -> Optional[int]:
    key = title_key(title)
    for ref in music.refs(artist):
        for album in music.albums[ref] if isinstance(ref, int) else ():
            if album.key == key:
                return album.id
    return None


def _context(
    connection,
    music: Atlas,
    known: dict[str, Any],
    shows: list[dict],
    history: dict[int, dict],
    listening: Optional[dict],
    scored: list[dict],
    today: date,
) -> Context:
    context = Context()
    for row in known["journal"]:
        if row["reviewed"]:
            context.done |= {(ref, title_key(row["title"])) for ref in music.refs(row["artist"])}
    for album_id in known["dismissed"]:
        album = known["albums"].get(album_id)
        if album:
            context.done |= {(ref, album["title_key"]) for ref in music.refs(album["artist"])}
    for album_id, row in history.items():
        if row["answer"] in ("known", "dismissed") or (
            row["answer"] == "later"
            and row["answered_at"].date() > today - timedelta(days=LATER_DAYS)
        ):
            context.skipped.add(album_id)
        elif row["answer"] == "saved":
            context.saved.add(album_id)
        else:
            context.shown[album_id] = row["days_shown"]
    recent = sorted(scored, key=lambda row: row["reviewed_at"], reverse=True)
    latest: list[rules.Ref] = []
    for row in recent:
        age = (today - row["reviewed_at"].date()).days
        ref = music.refs(row["artist"])[0]
        if ref in latest:
            continue
        others = [float(r["overall_score"]) for r in scored if r is not row]
        if (
            age <= RESTING_DAYS
            and rules.feeling(float(row["overall_score"]), others) == "low"
            and ref not in context.resting
        ):
            _rest(connection, context, music, ref, shows, known)
        if age <= LATEST_DAYS and len(latest) < 2:
            latest.append(ref)
    context.latest = tuple(latest)
    if listening:
        for row in listening["albums"]:
            day = date.fromisoformat(row["last_played"]) if row.get("last_played") else None
            for ref in music.refs(row["artist"])[:1]:
                context.plays[(ref, title_key(row["title"]))] = (row["plays"], day)
    return context


def _rest(
    connection,
    context: Context,
    music: Atlas,
    ref: rules.Ref,
    shows: list[dict],
    known: dict,
) -> None:
    """No more from an artist whose album scored low, unless they loved the show. Then the other
    album with the most songs from that night is worth a try."""
    context.resting.add(ref)
    nights = [
        show
        for show in shows
        if (show["felt"] or 0) >= LOVED_SHOW
        and not show["festival"]
        and music.refs(show["artist"])[0] == ref
    ]
    for show in sorted(nights, key=lambda show: show["day"], reverse=True):
        played = (known["matches"].get((show["artist_key"], show["day"])) or {}).get("played")
        rows = {
            row["album_id"]: row["title_key"]
            for row in connection.execute(
                "select album_id, title_key from public.encore_catalog_albums "
                "where album_id = any(%s)",
                (played or [],),
            ).fetchall()
        }
        for album_id in played or []:
            if album_id in rows and (ref, rows[album_id]) not in context.done:
                context.that_night.add((ref, rows[album_id]))
                return


# --- Suggestions ---


def _entry(state: State, pick: Pick) -> dict[str, Any]:
    album = pick.album
    artist = state.music.names[album.artist]
    mine = show_albums._in_journal(
        state.known["journal"], {"artist": artist, "title_key": album.key}
    )
    row = state.history.get(album.id)
    return {
        "album": {
            "id": album.id,
            "title": album.title,
            "artist": artist,
            "released": album.released,
            "artwork_url": album.art or None,
            "store_url": STORE.format(album.id),
        },
        "kind": pick.kind,
        "reason": pick.reason,
        "show_score": pick.score,
        "answer": row["answer"] if row and row["answer"] == "saved" else None,
        "journal_album_id": mine["id"] if mine else None,
    }


def _remember(connection, member: UUID, entries: list[dict[str, Any]], today: date) -> None:
    """Note what was shown, once a day, so the same album doesn't sit there forever."""
    for entry in entries:
        album = entry["album"]
        connection.execute(
            """
            insert into public.encore_suggestions as s
                (member_id, album_id, artist, title, kind, first_shown, last_shown)
            values (%(member)s, %(album)s, %(artist)s, %(title)s, %(kind)s, %(today)s, %(today)s)
            on conflict (member_id, album_id) do update set
                days_shown = s.days_shown + 1, last_shown = excluded.last_shown,
                kind = excluded.kind
            where s.last_shown < excluded.last_shown
            """,
            {
                "member": member,
                "album": album["id"],
                "artist": album["artist"],
                "title": album["title"],
                "kind": entry["kind"],
                "today": today,
            },
        )


def suggest(state: State, count: int, used: set[rules.Ref] = frozenset()) -> list[Pick]:
    ranked = rules.rank(state.taste, state.context, state.music)
    return rules.balanced(
        ranked,
        state.taste,
        count,
        state.music,
        used_artists=used,
        saved=state.context.saved,
    )


@router.get("/up-next")
def up_next(background: BackgroundTasks, rest: AccountData = Depends(commercial_account)):
    """Six albums at most: a few straight from their shows, the rest from what they like."""
    today = local_today()
    with rest._connection() as connection:
        state = gather(connection, rest, today)
        if not state.settings["suggestions"]:
            return {
                "enabled": False,
                "entries": [],
                "picks": [],
                "prompt": None,
                "looking": False,
                "learning": False,
            }
        entries, waiting = show_albums.show_entries(state.shows, state.known, today)
        entries = [
            entry
            for entry in entries
            if not state.context.hidden & set(state.music.refs(entry["artist"])[:1])
        ]
        prompt = show_albums.card(entries, today)
        used = {ref for entry in entries for ref in state.music.refs(entry["artist"])[:1]}
        used |= {ref for show in waiting for ref in state.music.refs(show["artist"])[:1]}
        room = UP_NEXT - min(len(entries) + len(waiting), SHOWS_FIRST)
        picks = [_entry(state, pick) for pick in suggest(state, room, used)]
        _remember(connection, rest.member.user_id, picks, today)
    show_albums.look_up(rest, background, waiting, today)
    return {
        "enabled": True,
        "entries": entries[: UP_NEXT - len(picks)],
        "picks": picks,
        "prompt": prompt["concert_id"] if prompt else None,
        "looking": bool(waiting),
        "learning": state.taste.signals < LEARNING,
    }


@router.get("/after/{album_id}")
def after_review(album_id: UUID, rest: AccountData = Depends(commercial_account)):
    """What to hear next, straight after an album gets a score."""
    today = local_today()
    with rest._connection() as connection:
        state = gather(connection, rest, today)
        mine = next((row for row in state.known["journal"] if row["id"] == album_id), None)
        if mine is None:
            raise HTTPException(404, "Album not found")
        if mine["overall_score"] is None or not state.settings["suggestions"]:
            return {"feeling": None, "picks": []}
        score = float(mine["overall_score"])
        others = [
            float(row["overall_score"])
            for row in state.known["journal"]
            if row["overall_score"] is not None and row["reviewed"] and row["id"] != album_id
        ]
        felt = rules.feeling(score, others)
        artist = state.music.refs(mine["artist"])[0]
        state.context.latest = (artist, *state.context.latest)
        ranked = rules.rank(state.taste, state.context, state.music)
        picks = [
            _entry(state, pick)
            for pick in rules.after_album(ranked, state.taste, artist, felt, state.music)
        ]
        _remember(connection, rest.member.user_id, picks, today)
    return {"feeling": felt, "picks": picks}


class AnswerWrite(StrictAlbumInput):
    answer: Answer


@router.put("/suggestions/{catalog_id}")
def answer(catalog_id: int, payload: AnswerWrite, rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        changed = connection.execute(
            "update public.encore_suggestions set answer = %s, answered_at = now() "
            "where member_id = %s and album_id = %s returning 1",
            (payload.answer, rest.member.user_id, catalog_id),
        ).fetchone()
        if not changed:
            raise HTTPException(404, "That album wasn’t suggested")
    return {"ok": True}


# --- Who do you listen to? ---


def _face(music: Atlas, at: int) -> dict[str, Any]:
    """An artist, shown by the cover of their best-known album. Encore has no artist photos."""
    best = max(music.albums[at], key=lambda album: album.weight, default=None)
    return {
        "artist": music.names[at],
        "key": name_key(music.names[at]),
        "cover": best.art if best else None,
    }


@router.get("/picker")
def picker(rest: AccountData = Depends(commercial_account)):
    """Twelve artists to start from, with the ones from their shows and earlier picks first."""
    with rest._connection() as connection:
        picked, hidden = _named(connection, rest.member.user_id)
        shows = show_albums._shows(connection, rest)
        done = settings_of(connection, rest.member.user_id)["picked_at"]
        music = _music(connection, shows)
    seen = [s["artist"] for s in shows if s["has_album"] and not s["needs_acts"]]
    never = {name_key(artist) for artist in hidden}
    chosen: dict[str, dict[str, Any]] = {}
    for artist in [*picked, *(seen if done is None else [])]:
        ref = music.refs(artist)[0]
        face = (
            _face(music, ref)
            if isinstance(ref, int)
            else {"artist": artist, "key": name_key(artist), "cover": None}
        )
        if face["key"] not in never:
            chosen.setdefault(face["key"], face)
    artists = list(chosen.values())
    # Then the biggest names, a style at a time so everyone sees something familiar.
    room = max(STARTERS - len(artists), 6)
    by_style: dict[str, list[int]] = defaultdict(list)
    for at in sorted(range(len(music.names)), key=lambda at: -music.reach[at]):
        key = name_key(music.names[at])
        if music.albums[at] and key not in chosen and key not in never:
            by_style[music.styles[at]].append(at)
    order = ["rap", "pop", "rnb", "rock", "indie", "electronic", "kpop", "country", "latin"]
    turn = 0
    while room > 0 and any(by_style[style] for style in order):
        style = order[turn % len(order)]
        turn += 1
        if by_style[style]:
            artists.append(_face(music, by_style[style].pop(0)))
            room -= 1
    return {"artists": artists, "picked": list(chosen), "answered": done is not None}


@router.get("/artists")
def artists(
    q: str = Query("", max_length=160),
    near: str = Query("", max_length=160),
    rest: AccountData = Depends(commercial_account),
):
    """Artists whose name matches, or the ones closest to an artist just picked."""
    music = rules.atlas()
    if near:
        ref = music.refs(near)[0]
        found = sorted(music.around(ref), key=lambda at: -music.link(ref, at)[0])
        return {"artists": [_face(music, at) for at in found if music.albums[at]][:10]}
    wanted = name_key(q)
    if not wanted:
        return {"artists": []}
    matches = [at for at, name in enumerate(music.names) if wanted in name_key(name)]
    matches.sort(
        key=lambda at: (not name_key(music.names[at]).startswith(wanted), -music.reach[at])
    )
    return {"artists": [_face(music, at) for at in matches[:8]]}


def _choose(connection, member: UUID, artist: str, state: Optional[str]) -> None:
    """Replace anything said about this artist before, whichever way it was stored."""
    key = _artist_key(artist)
    if key is None:
        raise HTTPException(422, "Invalid artist")
    rows = connection.execute(
        "select provider_id from public.encore_discovery_preferences "
        "where member_id = %s and provider_id like 'artist:%%'",
        (member,),
    ).fetchall()
    same = [
        row["provider_id"]
        for row in rows
        if name_key(row["provider_id"].partition("|")[2]) == name_key(artist)
    ]
    connection.execute(
        "delete from public.encore_discovery_preferences "
        "where member_id = %s and provider_id = any(%s)",
        (member, same),
    )
    if state:
        connection.execute(
            "insert into public.encore_discovery_preferences (member_id, provider_id, state) "
            "values (%s, %s, %s) on conflict (member_id, provider_id) do update "
            "set state = excluded.state",
            (member, f"{key}|{artist.strip()}", state),
        )


def _change(connection, member: UUID, **values: Any) -> dict[str, Any]:
    names = list(values)
    connection.execute(
        f"""
        insert into public.encore_taste_settings (member_id, {", ".join(names)})
        values (%(member)s, {", ".join(f"%({name})s" for name in names)})
        on conflict (member_id) do update set
            {", ".join(f"{name} = excluded.{name}" for name in names)}
        """,
        {"member": member, **values},
    )
    return settings_of(connection, member)


class PicksWrite(StrictAlbumInput):
    add: list[Name] = Field(default_factory=list, max_length=60)
    remove: list[Name] = Field(default_factory=list, max_length=60)


@router.put("/picks")
def pick_artists(payload: PicksWrite, rest: AccountData = Depends(commercial_account)):
    """Save the picker. Sent empty when someone skips, so it isn't offered again."""
    member = rest.member.user_id
    with rest._connection() as connection:
        for artist in payload.remove:
            _choose(connection, member, artist, None)
        for artist in payload.add:
            _choose(connection, member, artist, "saved")
        _change(connection, member, picked_at=datetime.now(timezone.utc))
        return {"picked": _named(connection, member)[0]}


class ArtistWrite(StrictAlbumInput):
    artist: Name
    hidden: bool


@router.put("/artist")
def hide_artist(payload: ArtistWrite, rest: AccountData = Depends(commercial_account)):
    """Stop suggesting an artist, or allow them again."""
    with rest._connection() as connection:
        _choose(
            connection, rest.member.user_id, payload.artist, "hidden" if payload.hidden else None
        )
    return {"ok": True}


# --- The taste page ---


@router.get("")
def taste_page(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        state = gather(connection, rest, local_today())
    artists = []
    for ref in state.taste.liked():
        liking = state.taste.artists[ref]
        if ref in state.context.hidden:
            continue
        known = isinstance(ref, int)
        artists.append(
            {
                "artist": liking.name,
                "key": name_key(liking.name),
                "cover": _face(state.music, ref)["cover"] if known else None,
                "strength": round(liking.value, 2),
                "shows": liking.shows,
                "albums": liking.albums,
                "average": round(sum(liking.scores) / len(liking.scores), 1)
                if liking.scores
                else None,
                "picked": liking.picked,
                "ticket": liking.ticket,
                "plays": liking.plays,
            }
        )
    summary = state.listening
    return {
        "settings": {
            name: state.settings[name]
            for name in (
                "suggestions",
                "suggestions_at",
                "offers",
                "offers_at",
                "totals",
                "totals_at",
                "reset_at",
            )
        },
        "learning": state.taste.signals < LEARNING,
        "artists": artists[:12],
        "styles": [
            {"style": style, "share": round(share, 2)}
            for style, share in list(state.taste.styles.items())[:5]
            if share >= 0.05
        ],
        "decades": [
            {"decade": decade, "share": round(share, 2)}
            for decade, share in list(state.taste.decades.items())[:4]
            if share >= 0.05
        ],
        "hidden": state.hidden,
        "listening": {
            "artists": len(summary["artists"]),
            "albums": len(summary["albums"]),
            "first_day": summary["first_day"],
            "last_day": summary["last_day"],
            "added_at": summary["added_at"],
        }
        if summary
        else None,
    }


class SettingsWrite(StrictAlbumInput):
    suggestions: Optional[bool] = None
    offers: Optional[bool] = None
    totals: Optional[bool] = None


@router.put("/settings")
def change_settings(payload: SettingsWrite, rest: AccountData = Depends(commercial_account)):
    """Each permission is separate, and keeps the date it was last changed."""
    now = datetime.now(timezone.utc)
    values: dict[str, Any] = {}
    with rest._connection() as connection:
        current = settings_of(connection, rest.member.user_id)
        for name, value in payload.model_dump(exclude_none=True).items():
            if value != current[name]:
                values |= {name: value, f"{name}_at": now}
        if values:
            current = _change(connection, rest.member.user_id, **values)
    return {name: current[name] for name in SETTINGS if name != "picked_at"}


@router.post("/start-over")
def start_over(rest: AccountData = Depends(commercial_account)):
    """Forget picks, hidden artists, answers and the listening summary. Shows and reviews stay in
    the library, but only what is added or changed from now on counts."""
    member = rest.member.user_id
    with rest._connection() as connection:
        for table, only in (
            ("encore_suggestions", ""),
            ("encore_listening", ""),
            ("encore_discovery_preferences", " and provider_id like 'artist:%%'"),
        ):
            connection.execute(f"delete from public.{table} where member_id = %s{only}", (member,))
        _change(connection, member, reset_at=datetime.now(timezone.utc), picked_at=None)
    return {"ok": True}


# --- Listening history ---


class Played(StrictAlbumInput):
    artist: Name
    plays: int = Field(ge=1, le=1_000_000)
    skips: int = Field(default=0, ge=0, le=1_000_000)
    minutes: int = Field(ge=0, le=10_000_000)
    last_played: Optional[date] = None


class PlayedAlbum(Played):
    title: Annotated[str, Field(min_length=1, max_length=300)]


class ListeningWrite(StrictAlbumInput):
    artists: list[Played] = Field(min_length=1, max_length=300)
    albums: list[PlayedAlbum] = Field(max_length=500)
    first_day: Optional[date] = None
    last_day: Optional[date] = None


@router.put("/listening")
def add_listening(payload: ListeningWrite, rest: AccountData = Depends(commercial_account)):
    """Save the summary made on their device. It replaces the one before."""
    body = payload.model_dump(mode="json")
    with rest._connection() as connection:
        connection.execute(
            """
            insert into public.encore_listening (member_id, artists, albums, first_day, last_day)
            values (%s, %s, %s, %s, %s)
            on conflict (member_id) do update set artists = excluded.artists,
                albums = excluded.albums, first_day = excluded.first_day,
                last_day = excluded.last_day, added_at = now()
            """,
            (
                rest.member.user_id,
                Jsonb(body["artists"]),
                Jsonb(body["albums"]),
                payload.first_day,
                payload.last_day,
            ),
        )
    return {"ok": True}


@router.delete("/listening")
def delete_listening(rest: AccountData = Depends(commercial_account)):
    with rest._connection() as connection:
        connection.execute(
            "delete from public.encore_listening where member_id = %s", (rest.member.user_id,)
        )
    return {"ok": True}


# --- Only with permission ---


@router.get("/offers", dependencies=[Depends(limit_requests("discovery"))])
def offers(rest: AccountData = Depends(commercial_account)):
    """Artists they scored highly who are playing near them. Off until they turn it on."""
    today = local_today()
    with rest._connection() as connection:
        if not settings_of(connection, rest.member.user_id)["offers"]:
            return {"enabled": False, "shows": []}
        state = gather(connection, rest, today)
        profile = preferences(connection, rest.member.user_id)
    if not get_settings().ticketmaster_api_key or not profile["metro"]:
        return {"enabled": True, "shows": [], "needs_metro": not profile["metro"]}
    latitude, longitude, zone = METROS[profile["metro"]]
    radius = profile["radius_km"]
    start = datetime.combine(datetime.now(ZoneInfo(zone)).date(), time.min, timezone.utc)
    window = [
        moment.strftime("%Y-%m-%dT%H:%M:%SZ") for moment in (start, start + timedelta(days=180))
    ]
    going = {(show["artist_key"], show["day"].isoformat()) for show in state.shows}
    found = []
    best = [
        (max(liking.scores), liking)
        for ref, liking in state.taste.artists.items()
        if liking.scores and max(liking.scores) >= OFFER_SCORE and ref not in state.context.hidden
    ]
    for score, liking in sorted(best, key=lambda item: -item[0])[:3]:
        try:
            events, _ = nearby_events(
                radius, latitude, longitude, *window, liking.name, int(monotonic() // 300)
            )
        except HTTPException:
            break
        rows = [summarize_event(event, (latitude, longitude), radius) for event in events]
        for row in rows:
            if (
                row
                and row["date"]
                and row["status"] not in ("cancelled", "canceled", "postponed")
                and name_key(row["artist"]) == name_key(liking.name)
                and (name_key(row["artist"]), row["date"]) not in going
            ):
                found.append(
                    {
                        **{name: row[name] for name in ("id", "artist", "date", "venue", "city")},
                        "ticket_url": row["ticket_url"],
                        "score": score,
                        "from_show": liking.best_show == score,
                    }
                )
                break
    return {"enabled": True, "shows": found}


@router.get("/group-totals")
def group_totals(rest: AccountData = Depends(moderator_account)):
    """Counts of members who agreed to be counted, for groups of fifty or more, to the nearest ten
    below. Nobody can be picked out, and listening files are not part of it."""
    with rest._connection() as connection:
        rows = connection.execute(
            """
            with agreed as (
                select s.member_id, l.library_id from public.encore_taste_settings s
                join public.app_members m on m.user_id = s.member_id and m.is_active
                    and m.deleted_at is null
                join public.library_memberships l on l.member_id = s.member_id
                where s.totals
            ), liked as (
                select a.member_id, lower(trim(c.artist)) as artist from agreed a
                join public.concert_attendees t on t.user_id = a.member_id
                    and t.attendance_status = 'Attended' and t.deleted_at is null
                join public.concerts c on c.id = t.concert_id and c.deleted_at is null
                union
                select a.member_id, lower(trim(b.artist)) from agreed a
                join public.album_reviews r on r.reviewer_user_id = a.member_id
                    and r.deleted_at is null and r.overall_score >= 8
                join public.albums b on b.id = r.album_id and b.deleted_at is null
            )
            select artist, count(distinct member_id) as members from liked
            group by artist having count(distinct member_id) >= %s
            order by members desc, artist limit 200
            """,
            (GROUP_MINIMUM,),
        ).fetchall()
    return {
        "minimum": GROUP_MINIMUM,
        "artists": [{"artist": r["artist"], "members": r["members"] // 10 * 10} for r in rows],
    }


def notice(music: Atlas, taste: Taste, artist: str) -> tuple[float, Optional[str], Optional[float]]:
    """For Discover: how much they'd like this act, from -1 to 1, and why."""
    ref = music.refs(artist)[0]
    liking = taste.artists.get(ref)
    if liking and (liking.value >= rules.LIKED or liking.value < -0.1):
        reason, score = rules._own_reason(liking) if liking.value > 0 else (None, None)
        return liking.value, reason, score
    if not isinstance(ref, int):
        return 0.0, None, None
    pull, sources = rules._pull(taste, ref, music)
    if pull < 0.25 or not sources:
        return 0.0, None, None
    return pull * 0.8, rules._link_reason(music.names[ref], sources, taste), None
