"""Works out what someone likes and which album they should hear next.

Plain rules, no black box: every point an album earns comes from a named reason, and the reason
shown is one that earned points. Nothing here touches the database or the network. The weights
are starting points, to be tuned against tests/test_taste.py.
"""

# ruff: noqa: UP045

from __future__ import annotations

import copy
import json
import math
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional, Union

from backend.discovery_routes import _artist_segments
from backend.encore_album_sources import ALSO_KNOWN_AS, name_key, title_key

ATLAS_FILE = Path(__file__).with_name("data") / "atlas.json"
ART = "https://is1-ssl.mzstatic.com/image/thumb/"

# How much each thing someone did says about an artist.
WEIGHTS = {
    "album": 1.0,
    "show": 0.8,
    "favourite": 0.7,
    "pick": 0.6,
    "went": 0.5,
    "ticket": 0.4,
    "dismissed": 0.6,
}
LISTENING_SHARE = 0.25  # Listening history never counts for more than this.
HALF_LIFE_YEARS = 3
CAUTION = 0.6  # One signal gives a cautious result, several a confident one.
# What an album can earn.
OWN, LINK, CLASSIC, MEET, STYLE, FRIEND, HEARD, STANDING = 30, 20, 10, 15, 10, 5, 8, 4
THAT_NIGHT = 25
JUST_REVIEWED = 12
SHOWN_FREE_DAYS, SHOWN_PENALTY, SHOWN_MOST = 3, 3, 15
BAR = 10
LIKED = 0.15
MOST_OF_A_STYLE = 3
HEARD_PLAYS = 30
ROOTS_YEARS = 5

# Collections and side releases are poor places to start with an artist.
NOT_A_START = re.compile(
    r"\b(hits|essentials?|(very )?best of|definitive|box set|the complete|anthology|rarities"
    r"|b-sides|singles|christmas|holiday|motion picture|dj mix|house masters|bd music presents"
    r"|karaoke|instrumentals?|unplugged)\b|\blive (at|from|in)\b|^(greatest|gold: .*)$",
    re.IGNORECASE,
)

Ref = Union[int, str]  # A numbered artist in the atlas, or the name key of one who is not.


@dataclass(frozen=True)
class Album:
    id: int
    title: str
    key: str
    artist: int
    released: date
    weight: float
    art: str
    guests: tuple[tuple[int, Optional[str], Optional[int]], ...]


class Atlas:
    """The shared music map built by scripts/build_music_atlas.py."""

    def __init__(self, data: dict[str, Any]):
        rows = data["artists"]
        self.names: list[str] = [row["n"] for row in rows]
        self.styles: list[str] = [row["s"] for row in rows]
        self.reach: list[int] = [row["r"] for row in rows]
        self.similar = [{at: share for at, share in row["l"]} for row in rows]
        self.credits = [{at: share for at, share, _ in row["c"]} for row in rows]
        self.together = [{at for at, _, joined in row["c"] if joined} for row in rows]
        self.near_to: list[set[int]] = [set() for _ in rows]
        for at, near in enumerate(self.similar):
            for other in near:
                self.near_to[other].add(at)
        chosen = {album for _, album, _ in data["classics"]}
        self.albums: list[list[Album]] = [
            [
                Album(
                    row[0],
                    row[1],
                    title_key(row[1]),
                    at,
                    date.fromisoformat(row[2]),
                    row[3],
                    ART + row[4] + "/600x600bb.jpg",
                    tuple(tuple(guest) for guest in row[5]) if len(row) > 5 else (),
                )
                for row in artist["d"]
                if row[0] in chosen or not NOT_A_START.search(row[1])
            ]
            for at, artist in enumerate(rows)
        ]
        self.by_id = {album.id: album for albums in self.albums for album in albums}
        self.by_key: dict[str, int] = {}
        for at, name in enumerate(self.names):
            self.by_key.setdefault(name_key(name), at)
        # The first classic listed for an artist is the place to start.
        self.classics: dict[int, float] = {}
        seen: dict[int, int] = defaultdict(int)
        for artist, album, _ in data["classics"]:
            self.classics[album] = max(0.5, 1 - 0.15 * seen[artist])
            seen[artist] += 1
        # Artists outside the atlas, by who they share listeners with.
        self.nearby: dict[str, dict[int, float]] = {
            key: {at: share for at, share in near} for key, near in data.get("also", {}).items()
        }

    def extended(self, extras: list[tuple[str, list[dict[str, Any]]]]) -> Atlas:
        """This map with a few more artists at the end, from albums looked up for someone's shows.
        Artists already on the map gain any album that came out after it was built."""
        music = copy.copy(self)
        for name in ("names", "styles", "reach", "similar", "near_to", "credits", "together"):
            setattr(music, name, list(getattr(self, name)))
        music.albums = list(self.albums)
        music.by_id, music.by_key = dict(self.by_id), dict(self.by_key)
        for artist, rows in extras:
            at = music.find(artist)
            if at is None:
                at = len(music.names)
                near = self.nearby.get(name_key(artist), {})
                music.names.append(artist)
                music.styles.append(self.styles[max(near, key=near.get)] if near else "other")
                music.reach.append(0)
                music.similar.append({other: 0.6 * share for other, share in near.items()})
                music.near_to.append(set())
                music.credits.append({})
                music.together.append(set())
                music.albums.append([])
                music.by_key[name_key(artist)] = at
            have = {album.key for album in music.albums[at]}
            added = [
                Album(
                    row["album_id"],
                    row["title"],
                    row["title_key"],
                    at,
                    row["released"],
                    0.3,
                    row["artwork_url"] or "",
                    (),
                )
                for row in rows
                if row["title_key"] not in have
                and row["released"]
                and not NOT_A_START.search(row["title"])
            ]
            music.albums[at] = [*music.albums[at], *added]
            music.by_id.update({album.id: album for album in added})
        return music

    def find(self, name: str) -> Optional[int]:
        key = name_key(name)
        known = ALSO_KNOWN_AS.get(key)
        return self.by_key.get(name_key(known) if known else key)

    def refs(self, credit: str) -> list[Ref]:
        """The artists a billing names, main act first."""
        whole = self.find(credit)
        if whole is not None:
            return [whole]
        parts = _artist_segments(credit)
        found = [self.find(part) for part in parts]
        known: list[Ref] = [at for at in found if at is not None]
        return list(dict.fromkeys(known)) or [name_key(credit)]

    def link(self, left: Ref, right: int) -> tuple[float, str]:
        """How close two artists are, and the stronger of the two kinds of evidence for it."""
        if isinstance(left, str):
            return 0.6 * self.nearby.get(left, {}).get(right, 0), "listeners"
        listeners = max(self.similar[left].get(right, 0), 0.8 * self.similar[right].get(left, 0))
        worked = self.credits[left].get(right, 0)
        if not listeners and not worked:
            return 0.0, "listeners"
        same = self.styles[left] == self.styles[right]
        strength = 0.45 * listeners + 0.4 * worked + 0.15 * same
        return strength, "credit" if worked >= 0.5 and worked >= listeners else "listeners"

    def around(self, ref: Ref) -> set[int]:
        if isinstance(ref, str):
            return set(self.nearby.get(ref, {}))
        return set(self.similar[ref]) | self.near_to[ref] | set(self.credits[ref])


@lru_cache(maxsize=1)
def atlas() -> Atlas:
    return Atlas(json.loads(ATLAS_FILE.read_text(encoding="utf-8")))


@dataclass
class Signal:
    """One thing a member did that says something about an artist."""

    artist: str
    kind: str  # A key of WEIGHTS, or "listening".
    day: Optional[date] = None
    score: Optional[float] = None  # 0 to 10, for albums and shows.
    title: Optional[str] = None
    plays: int = 0
    shown: Optional[float] = None  # A show's score as the member sees it.


@dataclass
class Liking:
    name: str
    value: float = 0.0  # -1 to 1.
    shows: int = 0
    albums: int = 0
    scores: list[float] = field(default_factory=list)
    best_album: Optional[tuple[float, str]] = None
    best_show: Optional[float] = None
    picked: bool = False
    ticket: bool = False
    plays: int = 0
    last_played: Optional[date] = None


@dataclass
class Taste:
    artists: dict[Ref, Liking]
    styles: dict[str, float]
    decades: dict[int, float]
    signals: int

    def liked(self) -> list[Ref]:
        return sorted(
            (ref for ref, liking in self.artists.items() if liking.value >= LIKED),
            key=lambda ref: -self.artists[ref].value,
        )


def _whose(name: str) -> str:
    return f"{name}’" if name.endswith("s") else f"{name}’s"


def _stop(text: str) -> str:
    """End a sentence once, even after "H.E.R." or "Fred again.."."""
    return text if text.endswith(".") else f"{text}."


def _clamp(value: float) -> float:
    return max(-1.0, min(1.0, value))


def _usual(scores: list[float]) -> float:
    """Someone's own average, pulled toward 7 until they have scored a few."""
    return (7 * 3 + sum(scores)) / (3 + len(scores))


def verdict(score: float, usual: float) -> float:
    """What a score means from this person: half against their own average, half as it stands."""
    return 0.5 * _clamp((score - usual) / 2) + 0.5 * _clamp((score - 6) / 3)


def learn(signals: Iterable[Signal], today: date, music: Optional[Atlas] = None) -> Taste:
    music = music or atlas()
    signals = list(signals)
    album_usual = _usual([s.score for s in signals if s.kind == "album" and s.score is not None])
    show_usual = _usual([s.score for s in signals if s.kind == "show" and s.score is not None])
    reviews = sum(1 for signal in signals if signal.score is not None)
    summed: dict[Ref, list[float]] = defaultdict(lambda: [0.0, 0.0])
    artists: dict[Ref, Liking] = {}
    most_played = max((s.plays for s in signals if s.kind == "listening"), default=0)
    heard: dict[Ref, float] = {}

    for signal in signals:
        value = 1.0
        weight = WEIGHTS.get(signal.kind, 0)
        if signal.kind == "album" and signal.score is not None:
            value = verdict(signal.score, album_usual)
        elif signal.kind == "show" and signal.score is not None:
            value = verdict(signal.score, show_usual)
        elif signal.kind == "pick":
            value, weight = 0.9, weight / (1 + reviews / 8)  # Real reviews take over.
        elif signal.kind in ("went", "ticket"):
            value = 0.5
        elif signal.kind == "dismissed":
            value = -0.5
        if signal.day and signal.kind != "pick":
            years = max(0, (today - signal.day).days) / 365.25
            weight *= 0.5 ** (years / HALF_LIFE_YEARS)
        for place, ref in enumerate(music.refs(signal.artist)):
            name = music.names[ref] if isinstance(ref, int) else signal.artist
            liking = artists.setdefault(ref, Liking(name))
            if signal.kind == "listening":
                years = max(0, (today - signal.day).days) / 365.25 if signal.day else 0
                heard[ref] = (
                    math.log1p(signal.plays)
                    / math.log1p(max(most_played, 50))
                    * 0.5 ** (years / HALF_LIFE_YEARS)
                )
                liking.plays, liking.last_played = signal.plays, signal.day
                continue
            share = weight if place == 0 else weight / 2  # A guest on the bill counts for less.
            summed[ref][0] += share * value
            summed[ref][1] += share
            if signal.kind in ("show", "went"):
                liking.shows += 1
            liking.albums += signal.kind == "album"
            liking.picked |= signal.kind == "pick"
            liking.ticket |= signal.kind == "ticket"
            if signal.score is not None:
                seen = signal.score if signal.shown is None else signal.shown
                liking.scores.append(seen)
                if signal.kind == "show":
                    liking.best_show = max(liking.best_show or 0, seen)
                elif signal.title and signal.score > (liking.best_album or (0, ""))[0]:
                    liking.best_album = (signal.score, signal.title)

    for ref, liking in artists.items():
        total, weight = summed[ref]
        if ref in heard:
            # On its own it is a hint; beside real scores it is at most a quarter of the answer.
            extra = weight * LISTENING_SHARE / (1 - LISTENING_SHARE) if weight else 0.35
            total, weight = total + extra * heard[ref], weight + extra
        liking.value = total / (weight + CAUTION) if weight else 0.0

    styles: dict[str, float] = defaultdict(float)
    for ref, liking in artists.items():
        if isinstance(ref, int) and liking.value > 0 and music.styles[ref] != "other":
            styles[music.styles[ref]] += liking.value
    decades: dict[int, float] = defaultdict(float)
    for signal in signals:
        if signal.kind == "album" and (signal.score is None or signal.score >= 6):
            for ref in music.refs(signal.artist)[:1]:
                for album in music.albums[ref] if isinstance(ref, int) else ():
                    if signal.title and album.key == title_key(signal.title):
                        decades[album.released.year // 10 * 10] += 1
    return Taste(artists, _shares(styles), _shares(decades), len(signals))


def _shares(counts: dict[Any, float]) -> dict[Any, float]:
    whole = sum(counts.values()) or 1
    return {key: value / whole for key, value in sorted(counts.items(), key=lambda i: -i[1])}


@dataclass
class Context:
    """What must be left out, held back or pointed out for this member right now."""

    done: set[tuple[int, str]] = field(default_factory=set)  # (artist, album title) finished with.
    skipped: set[int] = field(default_factory=set)  # Album ids answered "Not for me" or known.
    hidden: set[Ref] = field(default_factory=set)
    resting: set[Ref] = field(default_factory=set)  # Artists whose latest album scored low.
    latest: tuple[Ref, ...] = ()  # Artists of the last album or two they scored.
    shown: dict[int, int] = field(default_factory=dict)  # Album id to days on show.
    saved: set[int] = field(default_factory=set)
    friends: dict[int, tuple[str, float]] = field(default_factory=dict)
    plays: dict[tuple[int, str], tuple[int, Optional[date]]] = field(default_factory=dict)
    # Albums played on a night they loved, for an artist whose album they did not.
    that_night: set[tuple[int, str]] = field(default_factory=set)


@dataclass
class Pick:
    album: Album
    points: float
    kind: str  # deeper, classic, meet, new, friend, heard or surprise.
    reason: str  # "{score}" stands for `score`, which the app shows in the member's own scale.
    score: Optional[float] = None
    linked: Optional[Ref] = None


def _pull(taste: Taste, artist: int, music: Atlas) -> tuple[float, list[tuple[float, Ref, str]]]:
    """How strongly the artists someone likes point to this one."""
    away, sources = 1.0, []
    for ref, liking in taste.artists.items():
        if ref == artist or abs(liking.value) < 0.05:
            continue
        strength, why = music.link(ref, artist)
        if not strength:
            continue
        if liking.value > 0:
            away *= 1 - min(0.95, liking.value * strength)
            sources.append((liking.value * strength, ref, why))
        else:
            away *= 1 + 0.4 * -liking.value * strength  # Close to someone they disliked.
    return max(0.0, 1 - away), sorted(sources, key=lambda item: -item[0])


def _own_reason(liking: Liking) -> tuple[str, Optional[float]]:
    name = liking.name
    if liking.best_album and (liking.best_show or 0) <= liking.best_album[0]:
        score, title = liking.best_album
        whole = title if name_key(name) in name_key(title) else f"{_whose(name)} {title}"
        return f"You gave {whole} {score:g}/10.", None
    if liking.best_show is not None and liking.best_show >= 6:
        return f"You gave {name} {{score}} live.", liking.best_show
    if liking.shows:
        return f"You’ve seen {name} live.", None
    if liking.ticket:
        return f"You have {name} coming up.", None
    if liking.picked:
        return _stop(f"You picked {name}"), None
    if liking.plays:
        return f"You play {name} a lot.", None
    return _stop(f"You like {name}"), None


def _link_reason(name: str, sources: list[tuple[float, Ref, str]], taste: Taste) -> str:
    first = sources[0]
    liked = taste.artists[first[1]].name
    if first[2] == "credit":
        return f"{name} and {liked} have made music together."
    others = [taste.artists[ref].name for weight, ref, _ in sources[1:2] if weight > first[0] / 2]
    return _stop(f"People who play {' and '.join([liked, *others])} also play {name}")


def rank(
    taste: Taste, context: Context, music: Optional[Atlas] = None, only: Optional[set[int]] = None
) -> list[Pick]:
    """Every album worth suggesting, best first."""
    music = music or atlas()
    liked = taste.liked()
    artists: set[int] = {ref for ref in liked if isinstance(ref, int)}
    for ref in liked:
        artists |= music.around(ref)
    friends = {music.by_id[album].artist for album in context.friends if album in music.by_id}
    artists |= friends | {at for at, _ in context.that_night}
    if only is not None:
        artists &= only
    picks = []
    for artist in artists - context.hidden:
        liking = taste.artists.get(artist)
        own = liking.value if liking else 0.0
        loved_live = any(night[0] == artist for night in context.that_night)
        if own < -0.1 and not loved_live:
            continue
        pull, sources = _pull(taste, artist, music)
        style = music.styles[artist]
        for album in music.albums[artist]:
            if artist in context.resting and (artist, album.key) not in context.that_night:
                continue
            if album.id in context.skipped or (artist, album.key) in context.done:
                continue
            points: dict[str, float] = {}
            points["own"] = OWN * max(0.0, own)
            points["link"] = LINK * pull
            closeness = min(1.0, max(own, pull) * 1.6)
            points["classic"] = CLASSIC * music.classics.get(album.id, 0) * closeness
            meeting = None
            for guest, song, _ in album.guests:
                both = min(own, taste.artists[guest].value) if guest in taste.artists else 0
                if both >= LIKED and guest != artist and both > (meeting or (0,))[0]:
                    meeting = (both, guest, song)
            quality = max(music.classics.get(album.id, 0), album.weight)
            # A guest spot counts most on an album worth hearing anyway.
            points["meet"] = (
                MEET * min(1.0, meeting[0] * 1.8) * (0.4 + 0.6 * quality) if meeting else 0.0
            )
            era = taste.decades.get(album.released.year // 10 * 10, 0)
            points["style"] = STYLE * (0.7 * min(1, taste.styles.get(style, 0) * 1.5) + 0.3 * era)
            friend = context.friends.get(album.id)
            points["friend"] = FRIEND if friend else 0.0
            plays, last_played = context.plays.get((artist, album.key), (0, None))
            points["heard"] = HEARD * min(1.0, plays / 100) if plays >= HEARD_PLAYS else 0.0
            points["night"] = THAT_NIGHT if (artist, album.key) in context.that_night else 0.0
            if sum(points[part] for part in ("own", "link", "friend", "heard", "night")) < 1:
                continue
            standing = STANDING * quality
            total = sum(points.values()) + standing
            if artist in context.latest and not points["night"]:
                total -= JUST_REVIEWED
            total -= min(
                SHOWN_MOST,
                SHOWN_PENALTY * max(0, context.shown.get(album.id, 0) - SHOWN_FREE_DAYS),
            )
            name = music.names[artist]
            score, linked = None, sources[0][1] if sources else None
            if points["night"]:
                kind, reason = "night", f"You loved {name} live, and they played this one."
            elif meeting and points["meet"] >= 3:
                kind, linked = "meet", meeting[1]
                other = music.names[meeting[1]]
                reason = f"Where {name} and {other} meet. " + (
                    f"{other} is on “{meeting[2]}”." if meeting[2] else f"{other} helped make it."
                )
            elif points["heard"] >= max(points["own"], points["link"]) / 2 and points["heard"]:
                kind = "heard"
                reason = f"You’ve played songs from it {plays} times and never scored it."
            elif friend and points["friend"] >= max(points["own"], points["link"]) * 0.8:
                kind, reason = "friend", f"{friend[0]} gave it {friend[1]:g}/10."
            elif points["classic"] >= 2.5 and own < LIKED and sources:
                kind = "classic"
                reason = "A classic. " + _link_reason(name, sources, taste)
            elif own >= LIKED and points["own"] >= points["link"] / 2:
                kind = "deeper"
                reason, score = _own_reason(liking)
                if points["classic"] >= 2.5:
                    reason = f"One of {_whose(name)} classics. " + reason
            elif sources:
                kind, reason = "new", _link_reason(name, sources, taste)
            else:
                continue
            picks.append(Pick(album, total, kind, reason, score, linked))
    return sorted(picks, key=lambda pick: (-pick.points, pick.album.id))


def balanced(
    picks: list[Pick],
    taste: Taste,
    count: int,
    music: Optional[Atlas] = None,
    *,
    used_artists: Iterable[Ref] = (),
    saved: Iterable[int] = (),
    want_classic: bool = True,
) -> list[Pick]:
    """One album per artist, at most three of a style, with a friend's, a classic and a surprise."""
    music = music or atlas()
    artists = set(used_artists)
    styles: dict[str, int] = defaultdict(int)
    chosen: list[Pick] = []
    saved = set(saved)
    usual = set(list(taste.styles)[:2])

    shares = sorted(taste.styles.values(), reverse=True)
    one_style = bool(shares) and shares[0] >= 0.75 * sum(shares)
    usual_most = MOST_OF_A_STYLE + 2 * one_style  # All jazz? Then jazz, and one surprise.

    def take(options: Iterable[Pick], limit: int, most: int = usual_most) -> None:
        for pick in options:
            if len(chosen) >= limit:
                return
            style = music.styles[pick.album.artist]
            if pick.album.artist in artists or styles[style] >= most:
                continue
            chosen.append(pick)
            artists.add(pick.album.artist)
            styles[style] += 1

    good = [pick for pick in picks if pick.points >= BAR]
    for pick in picks:  # Saved albums stay, whatever else is on the page.
        if pick.album.id in saved and len(chosen) < count:
            chosen.append(pick)
            artists.add(pick.album.artist)
            styles[music.styles[pick.album.artist]] += 1
    if count >= 4:  # One place for an album a friend shared, when it suits them too.
        take([pick for pick in good if pick.kind == "friend"], min(count, len(chosen) + 1))
    room = count - len(chosen)
    keep = min(room, (1 if want_classic else 0) + 1) if count >= 4 else 0
    take(good, count - keep)
    if keep and want_classic and not any(pick.kind == "classic" for pick in chosen):
        classics = [pick for pick in good if pick.kind == "classic"]
        familiar = [pick for pick in classics if music.styles[pick.album.artist] in usual]
        take(familiar + classics, len(chosen) + 1 if len(chosen) < count - 1 else 0)
    if keep:
        different = [
            pick
            for pick in picks
            if music.styles[pick.album.artist] not in usual
            and pick.kind in ("new", "classic")
            and pick.points >= BAR / 2
            and pick.album.artist not in artists
        ]
        before = len(chosen)
        take(different, len(chosen) + 1 if len(chosen) < count else count)
        for pick in chosen[before:]:
            pick.reason = "Something different. " + pick.reason.replace("A classic. ", "")
            pick.kind = "surprise"
    take(good, count)
    take(good, count, most=count)  # Rather four of a style they love than an empty space.
    return chosen


def after_album(
    picks: list[Pick],
    taste: Taste,
    artist: Ref,
    feeling: str,
    music: Optional[Atlas] = None,
) -> list[Pick]:
    """What to offer once an album has a score: three after a good one, one after a so-so one."""
    music = music or atlas()
    good = [pick for pick in picks if pick.points >= BAR * 0.8]
    if feeling != "high":
        night = [pick for pick in good if pick.kind == "night" and pick.album.artist == artist]
        if night:
            return night[:1]
        # Another direction: not them, and not their closest neighbours either.
        apart = [
            pick
            for pick in good
            if pick.album.artist != artist and music.link(artist, pick.album.artist)[0] < 0.35
        ]
        return apart[:1]
    chosen: list[Pick] = []

    def add(options: Iterable[Pick]) -> None:
        for pick in options:
            if len(chosen) < 3 and pick.album.artist not in {p.album.artist for p in chosen}:
                chosen.append(pick)
                return

    add(good)
    # Where they came from: a classic, close to them, from well before their own first album.
    if isinstance(artist, int) and music.albums[artist]:
        first = min(album.released.year for album in music.albums[artist])
        add(
            pick
            for pick in good
            if music.classics.get(pick.album.id)
            and pick.album.artist != artist
            and pick.album.released.year <= first - ROOTS_YEARS
            and music.link(artist, pick.album.artist)[0] >= 0.5
        )
    kinds = (("deeper", "meet"), ("classic",), ("new", "friend", "surprise"))
    for kind in kinds:
        if len(chosen) < 3 and not any(pick.kind in kind for pick in chosen):
            add(pick for pick in good if pick.kind in kind)
    while len(chosen) < 3:
        before = len(chosen)
        add(good)
        if len(chosen) == before:
            break
    return chosen


def feeling(score: float, others: list[float]) -> str:
    """Well above their own average is high, well below it is low."""
    usual = _usual(others)
    if score >= 8 or (score >= 6.5 and score - usual >= 0.8):
        return "high"
    return "low" if score < 5 or usual - score >= 2.5 else "middling"
