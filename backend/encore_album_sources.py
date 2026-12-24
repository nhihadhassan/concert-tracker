"""Works out which album a show goes with, from public sources.

Tried in order, stopping at the first solid answer:
  tour     the tour's own Wikipedia page names the album it supports
  setlist  the album with the most songs in that night's setlist
  recent   the newest album out in the 18 months before the show
  known    the artist's best-known album
Only the artist's name and the show's date are ever sent. Nothing about a member leaves Encore.
"""

# ruff: noqa: UP045

from __future__ import annotations

import re
import unicodedata
from calendar import monthrange
from collections import Counter
from datetime import date, datetime, timedelta
from time import monotonic, sleep
from typing import Any, Optional
from urllib.parse import quote

import httpx

from backend.discovery_routes import SETLISTFM_SEARCH_URL, _artist_relevance, _artist_segments
from backend.settings import get_settings

WIKIPEDIA_URL = "https://en.wikipedia.org/w/api.php"
APPLE_SEARCH_URL = "https://itunes.apple.com/search"
APPLE_LOOKUP_URL = "https://itunes.apple.com/lookup"
USER_AGENT = "MusicAlbumLookup/1.0"
RECENT_DAYS = 548  # 18 months
SETLIST_ALBUMS = 6
MIN_SETLIST_SONGS = 4
MIN_SETLIST_SHARE = 0.3
# Artists whose catalog is filed under another name.
ALSO_KNOWN_AS = {"ye": "Kanye West"}

# These have no album to suggest, or no tour that supports one.
NO_ALBUM = re.compile(
    r"\b(comedy|comedian|stand-?up|tribute|candlelight|orchestra|symphony|philharmonic"
    r"|podcast|musical|theatre|theater)\b",
    re.IGNORECASE,
)
NOT_THE_ARTIST = re.compile(r"\b(tribute|candlelight)\b", re.IGNORECASE)
NO_TOUR = re.compile(r"\b(festival|dj)\b", re.IGNORECASE)
FESTIVAL = re.compile(r"\bfestival\b", re.IGNORECASE)

_SINGLE = re.compile(r"\s+-\s+Single$", re.IGNORECASE)
_EP = re.compile(r"\s+-\s+EP$", re.IGNORECASE)
_BRACKETED_END = re.compile(r"\s*[(\[][^()\[\]]*[)\]]\s*$")
_EDITION_END = re.compile(
    r"\s*(?:[-:,]\s*|[(\[]\s*)(?=[^()\[\]]*\b(?:deluxe|edition|expanded|explicit|clean|remaster(?:ed)?"
    r"|anniversary|bonus|version|re-?issue|extended)\b)[^()\[\]]*[)\]]?\s*$",
    re.IGNORECASE,
)
_NOT_STUDIO = re.compile(
    r"\b(live (?:at|from|in|on|session)|unplugged|soundtrack|music from|original score"
    r"|greatest hits|best of|the hits|essentials?|collection|anthology|karaoke|instrumentals?"
    r"|remix(?:es|ed)?|commentary|interview|sped up|slowed|a cappella)\b|[(\[]live\b",
    re.IGNORECASE,
)
_last_request: dict[str, float] = {}
_GAPS = {"itunes.apple.com": 1.0, "en.wikipedia.org": 0.5, "api.setlist.fm": 0.6}


class SourceUnavailable(Exception):
    """An outside service did not answer. The lookup is worth trying again later."""


def _get(url: str, params: dict[str, Any], headers: Optional[dict[str, str]] = None) -> dict:
    """One polite request. A service that refuses is given one more chance, then left alone."""
    host = httpx.URL(url).host
    for attempt in range(2):
        wait = _GAPS.get(host, 0) - (monotonic() - _last_request.get(host, 0))
        if wait > 0:
            sleep(wait)
        _last_request[host] = monotonic()
        try:
            response = httpx.get(
                url,
                params=params,
                headers={"User-Agent": USER_AGENT, **(headers or {})},
                timeout=12,
                follow_redirects=True,
            )
            # setlist.fm answers "nothing found" with 404.
            if response.status_code == 404:
                return {}
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict):
                raise ValueError("Unexpected reply")
            return payload
        except (httpx.HTTPError, ValueError) as error:
            if attempt:
                raise SourceUnavailable(host) from error
            sleep(1.5)
    raise SourceUnavailable(host)


def name_key(value: str) -> str:
    """Compare names and titles without case, accents, spacing or punctuation."""
    folded = unicodedata.normalize("NFKD", value).casefold().replace("$", "s").replace("&", "and")
    kept = "".join(ch for ch in folded if ch.isalnum())
    return kept or folded.strip()


def title_key(title: str) -> str:
    """The same album under any edition name."""
    base = _EP.sub("", title)
    while True:
        shorter = _EDITION_END.sub("", base).strip()
        if not shorter or shorter == base:
            return name_key(base)
        base = shorter


def _song_key(title: str) -> str:
    return name_key(re.sub(r"[(\[].*", "", title).strip() or title)


# --- Apple's catalog: who the artist is, and what they have released ---


def find_artist(name: str) -> Optional[dict[str, Any]]:
    """The catalog's record for a name as someone typed it, or None when nothing really matches."""
    wanted = ALSO_KNOWN_AS.get(name_key(name), name)
    # A shared bill is filed under its first name when the whole billing is not an act.
    segments = _artist_segments(wanted)
    for term in dict.fromkeys([wanted, *segments[:1]]):
        found = _get(
            APPLE_SEARCH_URL,
            {"term": term, "entity": "musicArtist", "limit": 10, "country": "ca"},
        ).get("results", [])
        for row in found:
            # The catalog lists the best-known act of a name first.
            if row.get("artistId") and name_key(str(row.get("artistName"))) == name_key(term):
                return {"id": int(row["artistId"]), "name": str(row["artistName"])}
    return None


def _released(value: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def collapse_albums(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One entry per album: the deluxe, clean and bonus-track versions become the original."""
    rows = [
        row
        for row in rows
        if row.get("wrapperType") == "collection"
        and row.get("collectionId")
        and row.get("collectionName")
        and not _SINGLE.search(row["collectionName"])
    ]
    keys = {title_key(row["collectionName"]) for row in rows}
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for row in rows:
        title = row["collectionName"]
        key = title_key(title)
        # "GUTS (spilled)" is an edition only because "GUTS" is there too.
        plain = title_key(_BRACKETED_END.sub("", _EP.sub("", title)))
        if plain in keys:
            key = plain
        groups.setdefault((key, str(row.get("artistId"))), []).append(row)
    albums = []
    for (key, _), versions in groups.items():
        dates = [day for day in (_released(row.get("releaseDate")) for row in versions) if day]
        main = min(
            versions,
            key=lambda row: (
                len(row["collectionName"]),
                row.get("collectionExplicitness") == "cleaned",
                -int(row.get("trackCount") or 0),
            ),
        )
        title = main["collectionName"]
        art = str(main.get("artworkUrl100") or "").replace("100x100bb", "600x600bb")
        albums.append(
            {
                "album_id": int(main["collectionId"]),
                "artist_id": int(main.get("artistId") or 0),
                "title_key": key,
                "title": _EP.sub("", title),
                "artist": str(main.get("artistName") or ""),
                "released": min(dates) if dates else None,
                "kind": "ep"
                if _EP.search(title)
                else "other"
                if _NOT_STUDIO.search(title)
                else "album",
                "artwork_url": art if art.startswith("https://") else None,
                "store_url": main.get("collectionViewUrl"),
            }
        )
    return sorted(albums, key=lambda row: row["released"] or date.min, reverse=True)


def artist_albums(artist: dict[str, Any]) -> list[dict[str, Any]]:
    rows = _get(
        APPLE_LOOKUP_URL,
        {"id": artist["id"], "entity": "album", "limit": 200, "country": "ca"},
    ).get("results", [])
    if len(rows) >= 200:  # Singles can crowd older albums out of the first list.
        rows += _get(
            APPLE_SEARCH_URL,
            {
                "term": artist["name"],
                "entity": "album",
                "attribute": "artistTerm",
                "limit": 200,
                "country": "ca",
            },
        ).get("results", [])
        rows = [row for row in rows if _credited(artist["name"], str(row.get("artistName") or ""))]
    albums = collapse_albums(list({row.get("collectionId"): row for row in rows}.values()))
    # A shared album is filed under someone else's id but still belongs in this artist's list.
    unique: dict[str, dict[str, Any]] = {}
    for album in albums:
        unique.setdefault(album["title_key"], {**album, "artist_id": artist["id"]})
    return list(unique.values())


def search_albums(query: str) -> list[dict[str, Any]]:
    """For someone looking for an album the artist's own list does not have."""
    rows = _get(
        APPLE_SEARCH_URL, {"term": query, "entity": "album", "limit": 25, "country": "ca"}
    ).get("results", [])
    return [album for album in collapse_albums(rows) if album["artist_id"]]


def _credited(artist: str, credit: str) -> bool:
    return _artist_relevance(artist, credit) >= 90 or name_key(artist) == name_key(credit)


def album_songs(album_id: int) -> list[str]:
    rows = _get(
        APPLE_LOOKUP_URL, {"id": album_id, "entity": "song", "limit": 200, "country": "ca"}
    ).get("results", [])
    return [str(row["trackName"]) for row in rows if row.get("trackName")]


def best_known(artist: dict[str, Any], albums: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """The album behind most of the artist's most-found songs."""
    rows = _get(
        APPLE_SEARCH_URL,
        {
            "term": artist["name"],
            "entity": "song",
            "attribute": "artistTerm",
            "limit": 50,
            "country": "ca",
        },
    ).get("results", [])
    by_key = {album["title_key"]: album for album in albums if album["kind"] == "album"}
    counted: Counter[str] = Counter()
    for row in rows:
        title = str(row.get("collectionName") or "")
        for key in (title_key(title), title_key(_BRACKETED_END.sub("", title))):
            if key in by_key and _credited(artist["name"], str(row.get("artistName") or "")):
                counted[key] += 1
                break
    return by_key[counted.most_common(1)[0][0]] if counted else None


# --- The tour's own page ---


def _infobox(text: str) -> dict[str, str]:
    """The fields of the concert infobox. Fields may hold nested templates, links and new lines."""
    start = re.search(r"\{\{\s*Infobox concert\b", text, re.IGNORECASE)
    if not start:
        return {}
    text = re.sub(r"<!--.*?-->", "", text[start.start() :], flags=re.DOTALL)
    text = re.sub(r"<ref[^>]*/>|<ref.*?</ref>", "", text, flags=re.DOTALL | re.IGNORECASE)
    depth = 0
    parts, current = [], []
    index = 0
    while index < len(text):
        pair = text[index : index + 2]
        if pair in ("{{", "[["):
            depth += 1
        elif pair in ("}}", "]]"):
            depth -= 1
            if depth == 0:
                break
        elif text[index] == "|" and depth == 1:
            parts.append("".join(current))
            current = []
            index += 1
            continue
        if pair in ("{{", "[[", "}}", "]]"):
            current.append(pair)
            index += 2
        else:
            current.append(text[index])
            index += 1
    parts.append("".join(current))
    fields = {}
    for part in parts[1:]:
        name, separator, value = part.partition("=")
        if separator:
            fields[name.strip().casefold()] = value.strip()
    return fields


_LINK = re.compile(r"\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]")


def _names(value: str) -> list[str]:
    """Every name a field links to or shows, without Wikipedia's "(album)" labels."""
    value = re.sub(r"\{\{\s*(?:efn|refn|sfn)\b.*?\}\}", "", value, flags=re.DOTALL | re.IGNORECASE)
    found = [part for link in _LINK.findall(value) for part in link if part]
    plain = re.sub(r"\{\{[^{}|]*\|?|\}\}|<br\s*/?>|\|", "\n", _LINK.sub("", value))
    found += plain.split("\n")
    names = []
    for name in found:
        name = re.sub(
            r"\s*\([^()]*\b(?:album|EP|mixtape|musician|rapper|singer|band)\)\s*$", "", name
        )
        name = name.replace("'''", "").replace("''", "").strip(' *"\t')
        if name_key(name) and any(ch.isalnum() for ch in name):
            names.append(name)
    return list(dict.fromkeys(names))


def _tour_day(value: str, *, last: bool) -> Optional[date]:
    """A start or end date as Wikipedia writes them. A missing day means the whole month."""
    template = re.search(r"\{\{\s*(?:start|end)[ -]date[^|{}]*\|([^{}]*)\}\}", value, re.IGNORECASE)
    if template:
        numbers = [int(part) for part in re.findall(r"(?<![\w=])\d+(?!\w)", template[1])][:3]
        if len(numbers) < 2 or numbers[0] < 1900 or not 1 <= numbers[1] <= 12:
            return None
        year, month = numbers[:2]
        day = numbers[2] if len(numbers) > 2 else monthrange(year, month)[1] if last else 1
        try:
            return date(year, month, day)
        except ValueError:
            return None
    text = re.search(r"([A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2} [A-Z][a-z]+ \d{4})", value)
    for pattern in ("%B %d, %Y", "%d %B %Y") if text else ():
        try:
            return datetime.strptime(text[1], pattern).date()
        except ValueError:
            continue
    return None


def read_tour(text: str) -> Optional[dict[str, Any]]:
    """Who toured, when, and for which albums, from the top of a tour's page."""
    fields = _infobox(text)
    start = _tour_day(fields.get("start_date", ""), last=False)
    if not start:
        return None
    return {
        "artists": _names(fields.get("artist", "")),
        "albums": _names(fields.get("album") or fields.get("albums") or ""),
        "start": start,
        # A tour with no end yet is given a year.
        "end": _tour_day(fields.get("end_date", ""), last=True) or start + timedelta(days=365),
    }


def artist_tours(name: str) -> list[dict[str, Any]]:
    pages = (
        _get(
            WIKIPEDIA_URL,
            {
                "action": "query",
                "generator": "search",
                "gsrsearch": f'hastemplate:"Infobox concert" "{name.replace(chr(34), "")}"',
                "gsrlimit": 40,
                "prop": "revisions",
                "rvprop": "content",
                "rvslots": "main",
                "rvsection": 0,
                "format": "json",
                "formatversion": 2,
            },
        )
        .get("query", {})
        .get("pages", [])
    )
    tours = []
    for page in pages:
        revisions = page.get("revisions") or [{}]
        text = revisions[0].get("slots", {}).get("main", {}).get("content", "")
        tour = read_tour(text)
        if tour and name_key(name) in {name_key(artist) for artist in tour["artists"]}:
            title = str(page["title"])
            url = "https://en.wikipedia.org/wiki/" + quote(title.replace(" ", "_"))
            tours.append({**tour, "title": re.sub(r"\s*\([^()]*\)$", "", title), "url": url})
    return tours


def tour_album(
    tours: list[dict[str, Any]],
    albums: list[dict[str, Any]],
    day: date,
    today: date,
    tour_name: Optional[str],
) -> Optional[tuple[dict[str, Any], dict[str, Any]]]:
    """The album of the tour that was on that day. A newer album does not take its place."""
    running = [tour for tour in tours if tour["start"] <= day <= tour["end"]]
    typed = name_key(tour_name or "")

    def fit(tour):
        title = name_key(tour["title"])
        named = bool(typed) and (typed in title or title in typed)
        return (not named, tour["end"] - tour["start"])

    for tour in sorted(running, key=fit):
        wanted = {title_key(title) for title in tour["albums"]}
        named = [album for album in albums if album["title_key"] in wanted and album["released"]]
        out = [album for album in named if album["released"] <= day]
        if out:
            # Of several albums, the one the tour is named after, or else the newest at the time.
            return max(
                out,
                key=lambda album: (
                    len(album["title_key"]) > 3 and album["title_key"] in name_key(tour["title"]),
                    album["released"],
                ),
            ), tour
        # Some tours start before their album is out. It only helps once people can hear it.
        later = [album for album in named if album["released"] <= today]
        if later:
            return min(later, key=lambda album: album["released"]), tour
    return None


# --- What they played, and what was out ---


def setlist_songs(artist: str, day: date) -> list[str]:
    key = get_settings().setlistfm_api_key
    if not key:
        return []
    found = _get(
        SETLISTFM_SEARCH_URL,
        {"artistName": artist, "date": day.strftime("%d-%m-%Y")},
        headers={"x-api-key": key, "Accept": "application/json"},
    ).get("setlist", [])
    best: list[str] = []
    for entry in found:
        if _artist_relevance(artist, str((entry.get("artist") or {}).get("name") or "")) < 90:
            continue
        songs = [
            str(song["name"])
            for part in (entry.get("sets") or {}).get("set") or []
            for song in part.get("song") or []
            if song.get("name") and not song.get("cover") and not song.get("tape")
        ]
        best = max(best, songs, key=len)
    return best


def played_albums(songs: list[str], tracks: list[tuple[dict[str, Any], list[str]]]) -> list[int]:
    """Every album they played from, most songs first."""
    played = {_song_key(part) for song in songs for part in song.split(" / ")} - {""}
    counted = [
        (len(played & {_song_key(title) for title in titles}), album["album_id"])
        for album, titles in tracks
    ]
    return [album for count, album in sorted(counted, key=lambda row: -row[0]) if count]


def setlist_album(
    songs: list[str], tracks: list[tuple[dict[str, Any], list[str]]]
) -> Optional[dict[str, Any]]:
    """The album most of the set came from, when it is clearly that album."""
    played = {_song_key(part) for song in songs for part in song.split(" / ")} - {""}
    if not played:
        return None
    scored = [
        (len(played & {_song_key(title) for title in titles}), album) for album, titles in tracks
    ]
    count, album = max(scored, key=lambda row: row[0], default=(0, None))
    if count >= MIN_SETLIST_SONGS and count / len(played) >= MIN_SETLIST_SHARE:
        return album
    return None


def recent_album(artist: str, albums: list[dict[str, Any]], day: date) -> Optional[dict[str, Any]]:
    out = [
        album
        for album in albums
        if album["kind"] == "album"
        and album["released"]
        and day - timedelta(days=RECENT_DAYS) <= album["released"] <= day
    ]
    own = [album for album in out if name_key(album["artist"]) == name_key(artist)]
    return max(own or out, key=lambda album: album["released"], default=None)


def match_show(
    artist: dict[str, Any],
    albums: list[dict[str, Any]],
    *,
    day: date,
    today: date,
    tour_name: Optional[str],
    has_tour: bool,
    songs_of,
) -> dict[str, Any]:
    """`songs_of(album)` gives an album's songs, from storage when Encore has them."""
    if has_tour:
        found = tour_album(artist_tours(artist["name"]), albums, day, today, tour_name)
        if found:
            album, tour = found
            return {
                "album_id": album["album_id"],
                "source": "tour",
                "source_name": tour["title"],
                "source_url": tour["url"],
            }
    source = None
    album = None
    played: list[int] = []
    if day <= today:
        songs = setlist_songs(artist["name"], day)
        if len(songs) >= MIN_SETLIST_SONGS:
            out = [
                row
                for row in albums
                if row["kind"] != "other" and row["released"] and row["released"] <= day
            ][:SETLIST_ALBUMS]
            tracks = [(row, songs_of(row)) for row in out]
            album = setlist_album(songs, tracks)
            played = played_albums(songs, tracks)
            source = "setlist"
    if not album:
        album, source = recent_album(artist["name"], albums, day), "recent"
    if not album:
        album, source = best_known(artist, albums), "known"
    return {
        "album_id": album["album_id"] if album else None,
        "source": source if album else None,
        "source_name": None,
        "source_url": None,
        "played": played or None,
    }
