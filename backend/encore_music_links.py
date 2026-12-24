"""Reads who worked with whom, and which albums matter, out of public catalog rows."""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

from backend.encore_album_sources import title_key

# Catalog genre names, grouped into the styles Encore talks about.
_GROUPS = {
    "rap": "Hip-Hop/Rap|Hip-Hop|Rap|Trap|Hardcore Rap|Alternative Rap|Gangsta Rap|Dirty South"
    "|West Coast Rap|East Coast Rap|Underground Rap|UK Hip-Hop|UK Hip Hop|Latin Rap|Old School Rap",
    "rnb": "R&B/Soul|Soul|R&B|Contemporary R&B|Neo-Soul|Funk|Motown|Disco|Gospel|Doo Wop"
    "|Christian & Gospel|Christian",
    "pop": "Pop|Teen Pop|Pop/Rock|Dance|Adult Contemporary|Vocal|Vocal Pop|Easy Listening"
    "|Traditional Pop|J-Pop|French Pop|German Pop|Mandopop|Cantopop/HK-Pop|Indo Pop|Kayokyoku"
    "|Soft Rock|Britpop|Oldies|Holiday|Children's Music|Fitness & Workout",
    "indie": "Alternative|Indie Rock|Indie Pop|College Rock|New Wave|Goth Rock|Grunge|Emo|Punk",
    "rock": "Rock|Hard Rock|Classic Rock|Rock & Roll|Arena Rock|Prog-Rock/Art Rock|Psychedelic"
    "|Glam Rock|Surf|Southern Rock|Blues-Rock|Rockabilly|Blues|British Invasion|Roots Rock"
    "|American Trad Rock|Jam Bands",
    "metal": "Metal|Heavy Metal|Death Metal/Black Metal|Hair Metal",
    "electronic": "Electronic|Electronica|House|Techno|Trance|Dubstep|Jungle/Drum'n'bass|Garage"
    "|Ambient|Downtempo|IDM/Experimental|Industrial|Breakbeat|Bass|EDM|Hardcore|New Age"
    "|Contemporary Instrumental",
    "country": "Country|Americana|Contemporary Country|Outlaw Country|Bluegrass|Honky Tonk"
    "|Alternative Country|Traditional Country",
    "folk": "Singer/Songwriter|Folk|Alternative Folk|Contemporary Folk|Folk-Rock"
    "|Contemporary Singer/Songwriter|Traditional Folk",
    "kpop": "K-Pop|Korean Pop|Korean Hip-Hop|Korean Rock|Korean",
    "latin": "Latin|Latin Urban|Urbano latino|Pop Latino|Música Mexicana|Regional Mexicano"
    "|Salsa y Tropical|Rock y Alternativo|Latin Jazz|Brazilian|Bossa Nova|Raíces|MPB|Sertanejo",
    "jazz": "Jazz|Bebop|Hard Bop|Cool Jazz|Fusion|Smooth Jazz|Vocal Jazz|Contemporary Jazz"
    "|Avant-Garde Jazz|Big Band|Mainstream Jazz",
    "world": "Worldwide|World|Reggae|Roots Reggae|Modern Dancehall|Dub|Ska|Afro-Beat|Afrobeats"
    "|Afro-Pop|African|Amapiano|Indian|Indian Pop|Punjabi|Punjabi Pop|Bollywood|Celtic|Soca"
    "|Regional Indian|Arabic|Turkish|Russian",
}
STYLES = {name: style for style, names in _GROUPS.items() for name in names.split("|")}

_FEATURED = re.compile(r"[(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]", re.IGNORECASE)
_AND = re.compile(r"\s*,\s*|\s+&\s+|\s+and\s+|\s+x\s+", re.IGNORECASE)
_LIVE = re.compile(r"\b(live|remix|karaoke|instrumental|sped up|slowed)\b", re.IGNORECASE)


def guests(track: str, credit: str) -> list[str]:
    """Everyone named beside the main artist. "Tyler, The Creator" is offered whole as well."""
    if _LIVE.search(track):
        return []
    found: list[str] = []
    for names in [*_FEATURED.findall(track), credit]:
        parts = [part.strip() for part in _AND.split(names) if part.strip()]
        found += parts
        found += [f"{left}, {right}" for left, right in zip(parts, parts[1:])]
        found.append(names.strip())
    return list(dict.fromkeys(found))


def album_weights(songs: list[dict[str, Any]], albums: list[dict[str, Any]]) -> dict[str, float]:
    """How much of an artist's best-known music each album holds, from 0 to 1."""
    keys = {album["title_key"] for album in albums}
    counted: Counter[str] = Counter()
    for place, song in enumerate(songs):
        key = title_key(str(song.get("collectionName") or ""))
        if key in keys:
            counted[key] += 1 / (place + 8)
    most = max(counted.values(), default=0)
    return {key: value / most for key, value in counted.items()}
