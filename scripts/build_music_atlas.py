"""Builds backend/data/atlas.json, the shared music map behind album suggestions.

    python scripts/build_music_atlas.py --cache /some/folder [--artists 2000] [--seeds file]

Everything comes from open data, and nothing about any member is read or sent:
  ListenBrainz  who shares listeners with whom (CC0)
  Wikidata      which catalog artist is which, group members, album producers (CC0)
  Apple         album names, dates, guests and styles, as public catalog facts
The classics come from backend/data/classics.txt, and any that cannot be found are reported.
Replies are cached, so a stopped run picks up where it left off.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.encore_album_sources import collapse_albums, name_key, title_key  # noqa: E402
from backend.encore_music_links import STYLES, album_weights, guests  # noqa: E402

AGENT = {"User-Agent": "MusicAlbumLookup/1.0"}
ALGORITHM = (
    "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"
)
SIMILAR_KEPT = 40
POPULARITY = 0.25  # 0 favours the biggest names, 0.5 hides them.
ALBUMS_KEPT = 10
CLASSICS = ROOT / "backend/data/classics.txt"
OUT = ROOT / "backend/data/atlas.json"
cache: Path


def fetch(method: str, url: str, key: object, client=httpx, **options):
    file = cache / (hashlib.sha1(f"{url}{key}".encode()).hexdigest() + ".json")
    if file.exists():
        return json.loads(file.read_text())
    for attempt in range(6):
        try:
            reply = client.request(
                method, url, headers=AGENT, timeout=90, follow_redirects=True, **options
            )
            reply.raise_for_status()
            data = reply.json()
            if isinstance(data, dict) and "error" in data:
                raise ValueError(data["error"])
            file.write_text(json.dumps(data))
            return data
        except (httpx.HTTPError, ValueError) as error:
            print("  retry", attempt, url[:50], repr(error)[:90], flush=True)
            time.sleep(8 * (attempt + 1))
    raise SystemExit(f"{url} did not answer")


def batches(items: list, size: int) -> list[list]:
    return [items[at : at + size] for at in range(0, len(items), size)]


def similar(mbids: list[str]) -> dict[str, list[dict]]:
    """Saved for each artist, so changing the list of artists only fetches the new ones."""
    url = "https://labs.api.listenbrainz.org/similar-artists/json"

    def file(mbid: str) -> Path:
        return cache / f"similar-{mbid}.json"

    # One artist at a time: asked for together, they would share one limit of a hundred. Over one
    # connection that takes about a second each, and more at once gets refused.
    wanted = [mbid for mbid in mbids if not file(mbid).exists()]
    with httpx.Client(headers=AGENT, timeout=90) as client:
        for at, mbid in enumerate(wanted, 1):
            body = [{"artist_mbids": [mbid], "algorithm": ALGORITHM}]
            rows = fetch("POST", url, mbid, client=client, json=body)
            own = {row["artist_mbid"]: row for row in rows if row["reference_mbid"] == mbid}
            file(mbid).write_text(json.dumps(list(own.values())))
            if at % 50 == 0:
                print(f"  shared listeners {at}/{len(wanted)}", flush=True)
    return {mbid: json.loads(file(mbid).read_text()) for mbid in mbids}


def sparql(query: str) -> list[dict]:
    data = fetch(
        "POST",
        "https://query.wikidata.org/sparql",
        query,
        data={"query": query, "format": "json"},
    )
    time.sleep(0.3)
    return [{k: v["value"] for k, v in row.items()} for row in data["results"]["bindings"]]


def quoted(values) -> str:
    return " ".join(json.dumps(value, ensure_ascii=False) for value in values)


def apple(ids: list[int], entity: str, limit: int) -> list[dict]:
    params = {
        "id": ",".join(map(str, ids)),
        "entity": entity,
        "limit": limit,
        "country": "ca",
    }
    return fetch("GET", "https://itunes.apple.com/lookup", params, params=params)["results"]


def apple_all(ids: list[int], entity: str, limit: int, size: int) -> list[dict]:
    rows = []
    groups = batches(ids, size)
    with ThreadPoolExecutor(2) as pool:
        for at, found in enumerate(pool.map(lambda g: apple(g, entity, limit), groups)):
            rows += found
            if at % 10 == 9:
                print(f"  {entity} {at + 1}/{len(groups)}", flush=True)
    return rows


def classics() -> list[tuple[str, str, str]]:
    style, picks = "", []
    for line in CLASSICS.read_text().splitlines():
        line = line.split("#")[0].strip()
        if line.startswith("["):
            style = line.strip("[]")
        elif "|" in line:
            artist, title = (part.strip() for part in line.split("|", 1))
            picks.append((style, artist, title))
    return picks


def neighbours(ids: list[str], names: dict[str, str], links: dict[str, list[dict]]):
    """Who shares listeners with whom, by number, and how widely each artist is played.

    Everyone's listeners also play the biggest names, so those are held back, but only a little."""
    number = {mbid: at for at, mbid in enumerate(ids)}
    reach: Counter[str] = Counter()
    for rows in links.values():
        for row in rows:
            reach[row["artist_mbid"]] += row["score"]
    near = {}
    for mbid in ids:
        found = sorted(
            (
                (row["score"] / reach[row["artist_mbid"]] ** POPULARITY, number[row["artist_mbid"]])
                for row in links.get(mbid, [])
                if row["artist_mbid"] in number and row["artist_mbid"] != mbid
            ),
            reverse=True,
        )[:SIMILAR_KEPT]
        near[mbid] = [[at, round(score / found[0][0], 2)] for score, at in found]
    # Artists too small to be numbered still point to the ones who share their listeners.
    also = defaultdict(list)
    numbered = {name_key(names[mbid]) for mbid in ids}
    for mbid in ids:
        rows = links.get(mbid, [])
        most = max((row["score"] for row in rows), default=1)
        for row in rows:
            key = name_key(row["name"])
            if key not in numbered:
                also[key].append([number[mbid], round(row["score"] / most, 2)])
    small = {
        key: sorted(rows, key=lambda item: -item[1])[:6]
        for key, rows in also.items()
        if len(rows) >= 2
    }
    return reach, near, small


def save(atlas: dict) -> None:
    OUT.write_text(json.dumps(atlas, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(len(atlas["artists"]), "artists,", OUT.stat().st_size, "bytes", flush=True)


def refresh_neighbours() -> None:
    """Keeps the artists and albums, and only asks again who shares listeners with whom."""
    atlas = json.loads(OUT.read_text())
    names = {artist["m"]: artist["n"] for artist in atlas["artists"]}
    reach, near, atlas["also"] = neighbours(list(names), names, similar(list(names)))
    for artist in atlas["artists"]:
        artist["l"], artist["r"] = near[artist["m"]], reach[artist["m"]]
    save(atlas)


def main() -> None:
    global cache
    options = argparse.ArgumentParser()
    options.add_argument("--cache", required=True, type=Path)
    options.add_argument("--artists", type=int, default=2000)
    options.add_argument("--seeds", type=Path)
    options.add_argument("--neighbours", action="store_true", help="only refresh those")
    args = options.parse_args()
    cache = args.cache
    cache.mkdir(parents=True, exist_ok=True)
    if args.neighbours:
        return refresh_neighbours()

    # 1. Who to include.
    top = fetch(
        "GET",
        "https://api.listenbrainz.org/1/stats/sitewide/artists?range=all_time&count=1000",
        "",
    )["payload"]["artists"]
    names = {row["artist_mbid"]: row["artist_name"] for row in top if row["artist_mbid"]}
    picks = classics()
    wanted = list(dict.fromkeys(artist for _, artist, _ in picks))
    if args.seeds:
        text = args.seeds.read_text().replace("\\,", "\0")
        wanted += [n.replace("\0", ",").strip() for n in re.split(r"[,\n]", text) if n.strip()]
    links = similar(list(names))
    known: dict[str, str] = {}
    reach: Counter[str] = Counter()
    for rows in links.values():
        for row in rows:
            names.setdefault(row["artist_mbid"], row["name"])
            reach[row["artist_mbid"]] += row["score"]
    for mbid in sorted(names, key=lambda m: -reach[m]):
        known.setdefault(name_key(names[mbid]), mbid)
    chosen = [known[name_key(name)] for name in wanted if name_key(name) in known]
    missing = [name for name in dict.fromkeys(wanted) if name_key(name) not in known]
    print(len(chosen), "named artists found,", len(missing), "to look up", flush=True)
    for group in batches(missing, 60):
        rows = sparql(
            "SELECT ?label ?mb (COUNT(?s) AS ?links) WHERE { VALUES ?label { "
            + " ".join(
                json.dumps(n, ensure_ascii=False) + tag for n in group for tag in ("@en", "@mul")
            )
            + " } ?a rdfs:label ?label; wdt:P434 ?mb; wdt:P2850 ?ap. ?s schema:about ?a. }"
            " GROUP BY ?label ?mb"
        )
        for row in sorted(rows, key=lambda r: -int(r["links"])):
            if name_key(row["label"]) not in known:
                known[name_key(row["label"])] = row["mb"]
                names[row["mb"]] = row["label"]
                chosen.append(row["mb"])
    entities: dict[str, str] = {}
    for name in [n for n in missing if name_key(n) not in known]:
        params = {
            "action": "wbsearchentities",
            "search": name,
            "language": "en",
            "limit": 7,
            "format": "json",
        }
        rows = fetch("GET", "https://www.wikidata.org/w/api.php", name, params=params)["search"]
        time.sleep(0.5)
        for row in rows:
            if name_key(row["match"]["text"]) == name_key(name):
                entities.setdefault(row["id"], name)
    for group in batches(list(entities), 100):
        rows = sparql(
            "SELECT ?a ?mb (COUNT(?s) AS ?links) WHERE { VALUES ?a { "
            + " ".join(f"wd:{entity}" for entity in group)
            + " } ?a wdt:P434 ?mb. ?s schema:about ?a. } GROUP BY ?a ?mb"
        )
        for row in sorted(rows, key=lambda r: -int(r["links"])):
            name = entities[row["a"].rsplit("/", 1)[1]]
            if name_key(name) not in known:
                known[name_key(name)] = row["mb"]
                names[row["mb"]] = name
                chosen.append(row["mb"])
    print("not found:", [n for n in missing if name_key(n) not in known], flush=True)
    order = [*chosen, *(m for m, _ in reach.most_common())]
    ids = list(dict.fromkeys(order))[: args.artists]

    # 2. Shared listeners for everyone, and which catalog artist each one is.
    links.update(similar([mbid for mbid in ids if mbid not in links]))
    catalog: dict[str, int] = {}
    for group in batches(ids, 250):
        for row in sparql(
            f"SELECT ?mb ?ap WHERE {{ VALUES ?mb {{ {quoted(group)} }} "
            "?a wdt:P434 ?mb; wdt:P2850 ?ap. }"
        ):
            if row["ap"].isdigit():  # Anyone can edit Wikidata, and some ids are typos.
                catalog.setdefault(row["mb"], int(row["ap"]))
    for mbid in [m for m in dict.fromkeys(chosen) if m not in catalog]:
        found = fetch(
            "GET",
            "https://itunes.apple.com/search",
            f"artist|{names[mbid]}",
            params={"term": names[mbid], "entity": "musicArtist", "limit": 10, "country": "ca"},
        )["results"]
        time.sleep(3.2)  # About twenty searches a minute are allowed.
        for row in found:
            if name_key(row["artistName"]) == name_key(names[mbid]):
                catalog[mbid] = int(row["artistId"])
                break
    ids = [mbid for mbid in ids if mbid in catalog]
    print(len(ids), "artists have a catalog id", flush=True)
    by_apple = {catalog[mbid]: mbid for mbid in ids}

    # 3. Albums, styles, best-known songs and guests.
    apple_ids = list(by_apple)
    album_rows = apple_all(apple_ids, "album", 200, 10)
    song_rows = apple_all(apple_ids, "song", 100, 10)
    styles = Counter()
    style_of = {}
    for row in album_rows:
        if row.get("wrapperType") == "artist":
            style_of[row["artistId"]] = STYLES.get(row.get("primaryGenreName"), "other")
            if style_of[row["artistId"]] == "other":
                styles[row.get("primaryGenreName")] += 1
    print("styles without a home:", styles.most_common(15), flush=True)
    albums = defaultdict(list)
    for album in collapse_albums(album_rows):
        if album["artist_id"] in by_apple and album["kind"] == "album" and album["released"]:
            albums[album["artist_id"]].append(album)
    songs = defaultdict(list)
    for row in song_rows:
        if row.get("wrapperType") == "track":
            songs[row["artistId"]].append(row)

    # 4. Classics must exist in the catalog under the name in the list.
    found_classics, lost = [], []
    key_to_mbid = {name_key(names[m]): m for m in reversed(ids)}
    for style, artist, title in picks:
        mbid = key_to_mbid.get(name_key(artist))
        match = (
            next((a for a in albums[catalog[mbid]] if a["title_key"] == title_key(title)), None)
            if mbid
            else None
        )
        if not match:
            rows = fetch(
                "GET",
                "https://itunes.apple.com/search",
                f"{artist}|{title}",
                params={
                    "term": f"{artist} {title}",
                    "entity": "album",
                    "limit": 15,
                    "country": "ca",
                },
            )["results"]
            match = next(
                (
                    a
                    for a in collapse_albums(rows)
                    if a["title_key"] == title_key(title)
                    and (
                        name_key(artist) in name_key(a["artist"])
                        or name_key(a["artist"]) in name_key(artist)
                    )
                ),
                None,
            )
            time.sleep(0.4)
            if match and mbid:
                match = {**match, "kind": "album"}
                albums[catalog[mbid]].append(match)
        if match and mbid:
            found_classics.append((style, mbid, match["album_id"]))
        else:
            lost.append(f"{artist} | {title}" + ("" if mbid else "  (artist)"))
    print(len(found_classics), "classics checked. Not found:", lost, flush=True)
    classic_ids = {album for _, _, album in found_classics}

    # 5. The albums worth suggesting, and who else is on them.
    kept: dict[int, list[dict]] = {}
    for artist in apple_ids:
        weights = album_weights(songs[artist], albums[artist])
        ranked = sorted(
            albums[artist],
            key=lambda a: (
                a["album_id"] not in classic_ids,
                -weights.get(a["title_key"], 0),
                -a["released"].toordinal(),
            ),
        )
        kept[artist] = [
            {**a, "weight": round(weights.get(a["title_key"], 0), 3)}
            for a in ranked[:ALBUMS_KEPT]
            if a["album_id"] in classic_ids or weights.get(a["title_key"], 0) > 0
        ]
    listed = [a["album_id"] for artist in apple_ids for a in kept[artist][:4]]
    listed = list(dict.fromkeys([*classic_ids, *listed]))[:3600]
    tracks = apple_all(listed, "song", 200, 20)
    artist_keys = {name_key(names[m]): m for m in reversed(ids)}
    credit: dict[tuple[str, str], dict] = {}
    for row in [*tracks, *song_rows]:
        if row.get("wrapperType") != "track" or row.get("artistId") not in by_apple:
            continue
        host = by_apple[row["artistId"]]
        for guest in guests(str(row.get("trackName")), str(row.get("artistName"))):
            other = artist_keys.get(name_key(guest))
            if other and other != host:
                seen = credit.setdefault((host, other), {"songs": {}, "made": set()})
                seen["songs"].setdefault(
                    name_key(re.sub(r"[(\[].*", "", row["trackName"])),
                    (row.get("collectionId"), row["trackName"], row.get("trackNumber")),
                )
    for group in batches(ids, 150):
        rows = sparql(
            f"SELECT DISTINCT ?x ?y ?title WHERE {{ VALUES ?x {{ {quoted(group)} }} "
            "?artist wdt:P434 ?x. ?album wdt:P175 ?artist; wdt:P31/wdt:P279* wd:Q482994; "
            "wdt:P162 ?maker; rdfs:label ?title. ?maker wdt:P434 ?y. "
            'FILTER(LANG(?title) = "en") }'
        )
        for row in rows:
            if row["y"] in catalog and row["y"] != row["x"]:
                credit.setdefault((row["x"], row["y"]), {"songs": {}, "made": set()})["made"].add(
                    row["title"]
                )
    members = set()
    for group in batches(ids, 250):
        for row in sparql(
            f"SELECT ?x ?y WHERE {{ VALUES ?x {{ {quoted(group)} }} "
            "?p wdt:P434 ?x; wdt:P463 ?band. ?band wdt:P434 ?y. }"
        ):
            if row["y"] in catalog:
                members.add((row["x"], row["y"]))

    # 6. Turn it all into compact links between numbered artists.
    number = {mbid: at for at, mbid in enumerate(ids)}
    reach, near, also = neighbours(ids, names, links)
    out = []
    for mbid in ids:
        together = []
        for other in ids:
            here, there = credit.get((mbid, other)), credit.get((other, mbid))
            joined = (mbid, other) in members or (other, mbid) in members
            if not (here or there or joined):
                continue
            count = sum(
                len(side["songs"]) + 2 * len(side["made"]) for side in (here, there) if side
            )
            strength = 1.0 if joined else round(1 - math.exp(-count / 4), 2)
            together.append([number[other], strength, int(joined)])
        together.sort(key=lambda item: -item[1])
        artist = catalog[mbid]
        own = []
        for album in kept[artist]:
            row = [
                album["album_id"],
                album["title"],
                album["released"].isoformat(),
                album["weight"],
            ]
            art = re.search(r"/thumb/(.+)/[^/]+$", album["artwork_url"] or "")
            if not art:
                continue
            row.append(art[1])
            on_it = []
            for (host, other), what in credit.items():
                if host != mbid:
                    continue
                song = next((s for s in what["songs"].values() if s[0] == album["album_id"]), None)
                made = album["title_key"] in {title_key(t) for t in what["made"]}
                if song or made:
                    name = re.sub(r"\s*[(\[].*", "", song[1]) if song else None
                    on_it.append([number[other], name, song[2] if song else None])
            if on_it:
                row.append(on_it[:12])
            own.append(row)
        out.append(
            {
                "n": names[mbid],
                "a": artist,
                "m": mbid,
                "s": style_of.get(artist, "other"),
                "r": reach[mbid],
                "l": near[mbid],
                "c": together[:30],
                "d": own,
            }
        )
    atlas = {
        "built": time.strftime("%Y-%m-%d"),
        "artists": out,
        "also": also,
        "classics": [[number[m], album, style] for style, m, album in found_classics],
    }
    save(atlas)


if __name__ == "__main__":
    main()
