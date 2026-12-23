"""Reading untidy import files: loose dates, near-identical venue names, and show lookups.

Nothing here changes a row. Each function returns something for the member to confirm.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import date, datetime
from difflib import SequenceMatcher
from time import sleep
from typing import Any

from backend.discovery_routes import (
    SETLISTFM_SEARCH_URL,
    TORONTO,
    _artist_relevance,
    _fetch,
    _venue_label,
)
from backend.settings import Settings

MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
MAX_COMPARED_VENUES = 300
MAX_RESULTS = 20
# On their own these say what kind of place it is, not which one.
GENERIC = frozenset(
    "arena hall theatre theater club stadium centre center music concert park room ballroom "
    "house opera garden gardens festival bar live amphitheatre toronto".split()
)
_NUMERIC = re.compile(r"(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?:[ T,]+\d{1,2}:.*)?")
_YEAR_FIRST = re.compile(r"(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:[ T,]+\d{1,2}:.*)?")


def _numeric_parts(raw: str) -> tuple[int, int, int] | None:
    match = _NUMERIC.fullmatch(raw.strip())
    if not match:
        return None
    year = match[4]
    if len(year) == 2:
        # 19-08-03 could start with the year, so only 08/03/19 is read this way.
        if match[2] != "/":
            return None
        year = datetime.strptime(year, "%y").year
    return int(match[1]), int(match[3]), int(year)


def _order(raw: str) -> str | None:
    """'mdy' or 'dmy' when one date can only be read one way, 'either' when it cannot tell."""
    parts = _numeric_parts(raw)
    if not parts or parts[0] == parts[1]:
        return None
    first, second, _ = parts
    if first > 12 >= second:
        return "dmy"
    if second > 12 >= first:
        return "mdy"
    return "either" if first <= 12 and second <= 12 else None


def is_unclear_date(raw: str, order: str | None) -> bool:
    return order is None and _order(raw) == "either"


def read_date_order(values: list[str]) -> tuple[str | None, str | None]:
    """The order the file proves, plus an unclear example when it proves nothing."""
    unclear = None
    found = set()
    for value in values:
        order = _order(value)
        if order == "either":
            unclear = unclear or value.strip()
        elif order:
            found.add(order)
    if unclear is None:
        return None, None
    return (found.pop(), None) if len(found) == 1 else (None, unclear)


def parse_date(raw: str, order: str | None = None) -> date | None:
    value = raw.strip()
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        pass
    try:
        if match := _YEAR_FIRST.fullmatch(value):
            return date(int(match[1]), int(match[2]), int(match[3]))
        if parts := _numeric_parts(value):
            first, second, year = parts
            known = _order(value)
            if known == "either":
                known = order
                if known is None:
                    return None
            return date(year, second, first) if known == "dmy" else date(year, first, second)
    except ValueError:
        return None
    # "Sat, Aug 3rd, 2019" and "3 August 2019" become plain words.
    words = re.sub(r"(\d)(?:st|nd|rd|th)\b", r"\1", value.replace(",", " ").replace(".", " "))
    words = " ".join(words.split())
    words = re.sub(r"^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\s+", "", words, flags=re.IGNORECASE)
    words = re.sub(r"\bsept\b", "Sep", words, flags=re.IGNORECASE)
    for pattern in ("%b %d %Y", "%B %d %Y", "%d %b %Y", "%d %B %Y"):
        try:
            return datetime.strptime(words, pattern).date()
        except ValueError:
            continue
    return None


def date_hint(raw: str) -> dict[str, int]:
    """The year, and month if given, from something like 'Summer 2019' or '2019-08'."""
    year = re.search(r"(?<!\d)(?:19|20)\d{2}(?!\d)", raw)
    if not year:
        return {}
    hint = {"year": int(year[0])}
    if match := re.fullmatch(r"\s*(?:\d{4}[-/](\d{1,2})|(\d{1,2})[-/]\d{4})\s*", raw):
        month = int(match[1] or match[2])
        if 1 <= month <= 12:
            hint["month"] = month
    elif match := re.search(rf"\b({'|'.join(MONTHS)})[a-z]*\b", raw.casefold()):
        hint["month"] = MONTHS.index(match[1]) + 1
    return hint


def _place(name: str) -> tuple[frozenset[str], str]:
    city = re.search(r"\(([^)]*)\)\s*$", name)
    words = re.findall(r"\w+", re.sub(r"\([^)]*\)\s*$", "", name).casefold().replace("'", ""))
    return frozenset(words) - {"the"}, (city[1] if city else "").strip().casefold()


def _alike(left: tuple[frozenset[str], str], right: tuple[frozenset[str], str]) -> bool:
    (a, city_a), (b, city_b) = left, right
    if city_a != city_b or not a or not b:
        return False
    if a == b:
        return True
    if {w for w in a if w.isdigit()} != {w for w in b if w.isdigit()}:
        return False
    if a < b or b < a:
        return bool(min(a, b, key=len) - GENERIC)
    one, two = " ".join(sorted(a)), " ".join(sorted(b))
    if min(len(one), len(two)) < 6:
        return False
    matcher = SequenceMatcher(None, one, two)
    return matcher.quick_ratio() >= 0.88 and matcher.ratio() >= 0.88


def venue_suggestions(rows: list[dict[str, Any]], library: list[str]) -> list[dict[str, Any]]:
    """File spellings that look like a venue already in the library, or a fuller name in the file.

    A name that could be two venues is left alone.
    """
    used = Counter(row["venue"] for row in rows if row.get("venue"))
    if len(used) > MAX_COMPARED_VENUES:
        return []
    known = {name.casefold() for name in library}
    library_places = [(name, _place(name)) for name in dict.fromkeys(library)]
    places = {name: _place(name) for name in used}
    found = []
    for name, count in used.items():
        if name.casefold() in known:
            continue
        options = [other for other, place in library_places if _alike(places[name], place)]
        if not options:
            options = [
                other
                for other, times in used.items()
                if other.casefold() != name.casefold()
                and _alike(places[name], places[other])
                and (
                    places[name][0] < places[other][0]
                    or (not places[other][0] < places[name][0] and times > count)
                )
            ]
        if len(options) == 1:
            found.append(
                {
                    "from": name,
                    "to": options[0],
                    "rows": [row["source_row"] for row in rows if row.get("venue") == name],
                }
            )
    return found


def _search(settings: Settings, params: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
    payload = _fetch(
        SETLISTFM_SEARCH_URL,
        params,
        headers={"x-api-key": settings.setlistfm_api_key, "Accept": "application/json"},
        empty_on_404=True,
    )
    found = payload.get("setlist") or []
    return found, int(payload.get("total") or 0) > len(found)


def find_shows(settings: Settings, row: dict[str, Any]) -> dict[str, Any]:
    """Real shows that fit what a row already says. `clear` means only one does."""
    hint = row.get("hint") or {}
    artist, venue, day = row["artist"], row["venue"], row["date"]
    base: dict[str, Any] = {"artistName": artist}
    if day:
        attempts = [{"date": date.fromisoformat(day).strftime("%d-%m-%Y")}]
    else:
        when = {"year": hint["year"]} if hint.get("year") else {}
        city = {"cityName": hint["city"]} if hint.get("city") else {}
        attempts = []
        if venue:
            attempts.append({"venueName": re.sub(r"\s*\([^)]*\)\s*$", "", venue), **when})
        if when:
            attempts.append({**(city or {"cityName": TORONTO}), **when})
            attempts.append(when)
    shows: dict[tuple[str, str], dict[str, Any]] = {}
    more = False
    sure = True
    for number, attempt in enumerate(attempts):
        if number:
            sleep(0.6)  # setlist.fm allows two requests a second.
        found, more = _search(settings, {**base, **attempt})
        for entry in found:
            relevance = _artist_relevance(
                artist, str((entry.get("artist") or {}).get("name") or "")
            )
            place = entry.get("venue") or {}
            name = str(place.get("name") or "").strip()
            try:
                when_held = datetime.strptime(str(entry.get("eventDate")), "%d-%m-%Y").date()
            except ValueError:
                continue
            if not relevance or not name:
                continue
            if hint.get("month") and not day and when_held.month != hint["month"]:
                continue
            label = _venue_label(name, (place.get("city") or {}).get("name"))[:300]
            sure = sure and relevance >= 90
            shows.setdefault(
                (when_held.isoformat(), label.casefold()),
                {
                    "date": when_held.isoformat(),
                    "venue": label,
                    "tour": str((entry.get("tour") or {}).get("name") or "").strip()[:300] or None,
                },
            )
        if shows:
            # A wider search than the row asked for is only ever a list to choose from.
            sure = sure and number == 0 and bool(day or venue)
            # Toronto was our assumption, so the member may have been somewhere else.
            more = more or (attempt.get("cityName") == TORONTO and not hint.get("city"))
            break
    results = sorted(shows.values(), key=lambda show: (show["date"], show["venue"]))
    return {
        "results": results[:MAX_RESULTS],
        "more": more or len(results) > MAX_RESULTS,
        "clear": sure and len(results) == 1 and not more,
    }
