"""Which album a show goes with, and what members can say about it. No network is used."""

from datetime import date, timedelta
from uuid import uuid4

import pytest

from backend import encore_album_sources as sources
from backend import encore_show_albums
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    commercial_lab,
    signed_lab,
)

PATH = "/v1/encore/show-albums"
OCTANE_PAGE = """{{Short description|2026 concert tour}}
{{Infobox concert
| concert_tour_name = Octane World Tour <!-- a | b -->
| artist            = [[Don Toliver]]
| album             = [[Octane (Don Toliver album)|''Octane'']]<ref>{{cite web|title=A | B}}</ref>
| start_date        = {{Start date|2026|5|8}}
| end_date          = {{End date|2026|12|15}}
| last_tour         = [[Psycho Tour]]<br />(2024–2025)
}}
The '''Octane World Tour'''"""
DAWN_PAGE = """{{Infobox concert
|artist=[[the Weeknd]]|album={{Flatlist|
* ''[[After Hours (The Weeknd album)|After Hours]]''
* ''[[Dawn FM]]''
* ''[[Hurry Up Tomorrow (album)|Hurry Up Tomorrow]]''{{efn|Added in 2025.}}
}}|start_date=July 14, 2022|end_date=5 November 2026
}}"""


def album(number, title, released, *, artist="Don Toliver", kind="album"):
    return {
        "album_id": number,
        "artist_id": 1,
        "title_key": sources.title_key(title),
        "title": title,
        "artist": artist,
        "released": date.fromisoformat(released),
        "kind": kind,
        "artwork_url": f"https://is1-ssl.mzstatic.com/{number}.jpg",
        "store_url": f"https://music.apple.com/ca/album/{number}",
    }


DON = [
    album(3, "NITROUS", "2026-12-03"),
    album(2, "OCTANE", "2026-01-29"),
    album(1, "HARDSTONE PSYCHO", "2024-06-14"),
]
TODAY = date(2026, 12, 24)


def tour(text, title="A Tour"):
    return {**sources.read_tour(text), "title": title, "url": "https://en.wikipedia.org/wiki/T"}


def test_a_tour_page_gives_its_artist_dates_and_albums():
    octane = sources.read_tour(OCTANE_PAGE)
    assert octane["artists"] == ["Don Toliver"]
    assert "Octane" in octane["albums"]
    assert (octane["start"], octane["end"]) == (date(2026, 5, 8), date(2026, 12, 15))
    dawn = sources.read_tour(DAWN_PAGE)
    assert {"After Hours", "Dawn FM", "Hurry Up Tomorrow"} <= set(dawn["albums"])
    assert (dawn["start"], dawn["end"]) == (date(2022, 7, 14), date(2026, 11, 5))
    assert sources.read_tour("An article about a band.") is None


@pytest.mark.parametrize("day", ["2026-07-01", "2026-12-10"])
def test_a_new_album_does_not_take_over_a_running_tour(day):
    found = sources.tour_album(
        [tour(OCTANE_PAGE)], DON, date.fromisoformat(day), TODAY, "Octane World Tour"
    )
    assert found[0]["title"] == "OCTANE"


def test_a_tour_for_several_albums():
    weeknd = [
        album(1, "After Hours", "2020-03-20"),
        album(2, "Dawn FM", "2022-01-07"),
        album(3, "Hurry Up Tomorrow", "2025-01-31"),
    ]
    dawn = tour(DAWN_PAGE)
    assert sources.tour_album([dawn], weeknd, date(2022, 9, 1), TODAY, None)[0]["title"] == (
        "Dawn FM"
    )
    assert sources.tour_album([dawn], weeknd, date(2025, 7, 27), TODAY, None)[0]["title"] == (
        "Hurry Up Tomorrow"
    )
    named = {**dawn, "title": "After Hours til Dawn Tour"}
    assert sources.tour_album([named], weeknd, date(2025, 7, 27), TODAY, None)[0]["title"] == (
        "After Hours"
    )
    assert sources.tour_album([dawn], weeknd, date(2027, 1, 1), TODAY, None) is None


def test_an_album_nobody_can_hear_yet_is_not_suggested():
    future = [album(9, "Octane", "2027-02-01")]
    assert sources.tour_album([tour(OCTANE_PAGE)], future, date(2026, 6, 1), TODAY, None) is None


def test_editions_become_one_album():
    def row(number, name, released, tracks, explicitness="explicit"):
        return {
            "wrapperType": "collection",
            "collectionId": number,
            "collectionName": name,
            "artistId": 1,
            "artistName": "Olivia Rodrigo",
            "releaseDate": f"{released}T07:00:00Z",
            "trackCount": tracks,
            "collectionExplicitness": explicitness,
        }

    albums = sources.collapse_albums(
        [
            row(1, "GUTS", "2023-09-08", 12, "cleaned"),
            row(2, "GUTS", "2023-09-08", 12),
            row(3, "GUTS (spilled)", "2023-09-08", 20),
            row(4, "BULLY - DELUXE", "2026-06-19", 32),
            row(5, "BULLY", "2026-03-28", 18),
            row(6, "vampire - Single", "2023-06-30", 1),
            row(7, "Live From Glastonbury (A BBC Recording)", "2025-12-05", 20),
            row(8, "Six Paths - EP", "2016-09-30", 5),
            row(9, "Love (Hurts)", "2020-01-01", 9),
        ]
    )
    assert [(item["album_id"], item["title"], item["kind"]) for item in albums] == [
        (5, "BULLY", "album"),
        (7, "Live From Glastonbury (A BBC Recording)", "other"),
        (2, "GUTS", "album"),
        (9, "Love (Hurts)", "album"),
        (8, "Six Paths", "ep"),
    ]
    assert albums[0]["released"] == date(2026, 3, 28)


def test_the_setlist_needs_a_clear_answer():
    octane = (DON[1], ["E85", "Body (feat. Somebody)", "ATM", "Tuition", "K9"])
    psycho = (DON[2], ["BANDIT", "TORE UP", "ATTITUDE", "4X4"])
    songs = ["E85", "Body", "ATM", "Tuition", "Bandit", "Tore Up", "You", "No Idea"]
    assert sources.setlist_album(songs, [octane, psycho]) is DON[1]
    assert sources.setlist_album(songs[:3], [octane, psycho]) is None
    assert sources.setlist_album([*songs, *map(str, range(9))], [octane, psycho]) is None
    assert sources.setlist_album([], [octane]) is None


def test_the_newest_album_at_the_time_is_never_from_after_the_show():
    assert sources.recent_album("Don Toliver", DON, date(2026, 12, 2))["title"] == "OCTANE"
    assert sources.recent_album("Don Toliver", DON, date(2024, 6, 13)) is None
    shared = album(5, "JACKBOYS 2", "2026-05-01", artist="JACKBOYS & Don Toliver")
    assert sources.recent_album("Don Toliver", [shared, *DON], date(2026, 6, 1)) is DON[1]


def test_a_low_match_falls_back_to_the_best_known_album(monkeypatch):
    monkeypatch.setattr(sources, "artist_tours", lambda name: [])
    monkeypatch.setattr(sources, "setlist_songs", lambda artist, day: [])
    monkeypatch.setattr(
        sources,
        "_get",
        lambda url, params, headers=None: {
            "results": [
                {"artistName": "Don Toliver", "collectionName": "HARDSTONE PSYCHO (Deluxe)"},
                {"artistName": "Someone Else", "collectionName": "OCTANE"},
            ]
        },
    )
    match = sources.match_show(
        {"id": 1, "name": "Don Toliver"},
        DON,
        day=date(2020, 1, 1),
        today=TODAY,
        tour_name=None,
        has_tour=True,
        songs_of=lambda row: [],
    )
    assert (match["album_id"], match["source"]) == (1, "known")


# --- Through the API ---


@pytest.fixture
def shows(commercial_lab, monkeypatch):  # noqa: F811
    lab = commercial_lab
    today = date.today()
    lab.lookups = []

    def match_show(artist, albums, **show):
        lab.lookups.append((artist["name"], show["day"], show["has_tour"]))
        return {
            "album_id": albums[0]["album_id"],
            "source": "tour" if show["has_tour"] else "recent",
            "source_name": "The Tour" if show["has_tour"] else None,
            "source_url": None,
        }

    def find_artist(name):
        return None if name == "Nobody" else {"id": abs(hash(name)) % 10**6, "name": name}

    def artist_albums(artist):
        base = artist["id"] * 10
        return [
            {**row, "album_id": base + number, "artist_id": artist["id"], "artist": artist["name"]}
            for number, row in enumerate(
                (album(0, "Newest", "2026-01-01"), album(0, "Older", "2023-01-01"))
            )
        ]

    monkeypatch.setattr(sources, "find_artist", find_artist)
    monkeypatch.setattr(sources, "artist_albums", artist_albums)
    monkeypatch.setattr(sources, "match_show", match_show)

    def add(name, artist, days, *, score=None, **fields):
        concert = str(uuid4())
        body = {
            "id": concert,
            "artist": artist,
            "date": (today + timedelta(days=days)).isoformat(),
            "venue": "History",
            "status": "Attended" if days < 0 else "Want to Go",
            "type": "Concert",
            "attendee_user_ids": [],
            **fields,
        }
        if score is not None:
            body["review"] = {"id": str(uuid4()), "enjoyment_score": score}
        made = lab.client.post(
            "/v1/concerts",
            headers={**lab.headers[name], "Idempotency-Key": str(uuid4())},
            json=body,
        )
        assert made.is_success, made.text
        return concert

    def get(name, concert=None):
        path = f"{PATH}/{concert}" if concert else PATH
        result = lab.client.get(path, headers=lab.headers[name])
        assert result.status_code == 200, result.text
        return result.json()

    def put(name, concert, **body):
        return lab.client.put(f"{PATH}/{concert}", headers=lab.headers[name], json=body)

    lab.add, lab.get, lab.put = add, get, put
    return lab


def test_up_next_order_and_the_home_card(shows):
    soon = shows.add("visitor", "Soon Artist", 20)
    shows.add("visitor", "Far Artist", 90)
    loved = shows.add("visitor", "Loved Artist", -20, score=9.4)
    plain = shows.add("visitor", "Plain Artist", -5)
    low = shows.add("visitor", "Low Artist", -3, score=3)
    shows.add("visitor", "Nobody", -4, score=9)
    shows.add("visitor", "Candlelight: A Tribute", -2, score=9)

    first = shows.get("visitor")
    assert first["entries"] == [] and first["looking"] and first["prompt"] is None
    after = shows.get("visitor")
    assert not shows.get("visitor")["looking"]
    after = shows.get("visitor")
    order = [entry["concert_id"] for entry in after["entries"]]
    assert order[:3] == [soon, loved, plain]
    assert low not in order
    assert after["prompt"] == soon
    entry = after["entries"][1]
    assert entry["show_score"] == 9.4 and entry["when"] == "after"
    assert entry["album"]["title"] == "Newest" and entry["source_name"] == "The Tour"
    assert not entry["guess"]
    assert "Candlelight: A Tribute" not in [row[0] for row in shows.lookups]
    # A low score is still answered in the show's own details, without a push.
    shows.get("visitor", low)
    assert shows.get("visitor", low)["entry"]["album"]["title"] == "Newest"


def test_each_show_is_looked_up_once_for_everyone(shows):
    mine = shows.add("visitor", "Same Artist", -5, score=9)
    theirs = shows.add("extra", "same artist", -5)
    assert shows.get("visitor", mine)["looking"]
    assert shows.get("extra", theirs)["entry"]["album"]["title"] == "Newest"
    shows.get("visitor", mine)
    assert len(shows.lookups) == 1


def test_answers_quiet_a_show_and_stay_private(shows):
    concert = shows.add("visitor", "Loved Artist", -20, score=9)
    other_night = shows.add("visitor", "Loved Artist", -19, score=9)
    theirs = shows.add("extra", "Loved Artist", -20, score=9)
    for name, one in (("visitor", concert), ("visitor", other_night), ("extra", theirs)):
        shows.get(name, one)
    page = shows.get("visitor")
    assert len(page["entries"]) == 1  # One per album, however many nights.
    shown = page["entries"][0]["concert_id"]
    album_id = page["entries"][0]["album"]["id"]

    assert shows.put("visitor", shown, album_id=album_id, answer="saved").status_code == 200
    page = shows.get("visitor")
    assert page["entries"][0]["answer"] == "saved" and page["prompt"] is None
    assert shows.put("visitor", shown, album_id=album_id, answer="dismissed").status_code == 200
    assert shows.get("visitor")["entries"] == []  # Neither night brings it back.
    assert shows.get("extra")["prompt"] == theirs

    export = shows.client.get("/v1/encore/account-export", headers=shows.headers["visitor"]).json()
    assert [row["answer"] for row in export["show_album_answers"]] == ["dismissed"]
    export = shows.client.get("/v1/encore/account-export", headers=shows.headers["extra"]).json()
    assert export["show_album_answers"] == []


def test_a_wrong_match_can_be_put_right(shows):
    nights = {name: shows.add(name, "Loved Artist", -20, score=9) for name in ("visitor", "extra")}
    owners = shows.add("owner", "Loved Artist", -20, score=9)
    for name, concert in nights.items():
        shows.get(name, concert)
    path = f"{PATH}/{nights['visitor']}"
    listed = shows.client.get(f"{path}/choices", headers=shows.headers["visitor"]).json()["albums"]
    assert [row["title"] for row in listed] == ["Newest", "Older"]

    fixed = shows.put("visitor", nights["visitor"], album_id=listed[1]["id"], corrected=True)
    assert fixed.json()["entry"]["album"]["title"] == "Older"
    assert fixed.json()["entry"]["source"] == "you"
    assert shows.get("owner", owners)["entry"]["album"]["title"] == "Newest"
    # Saving it afterwards does not undo the correction.
    saved = shows.put("visitor", nights["visitor"], album_id=listed[1]["id"], answer="saved")
    assert saved.json()["entry"]["source"] == "you"

    # A second person agreeing settles it for everyone at that show.
    shows.put("extra", nights["extra"], album_id=listed[1]["id"], corrected=True)
    agreed = shows.get("owner", owners)["entry"]
    assert (agreed["album"]["title"], agreed["source"]) == ("Older", "members")

    assert shows.put("visitor", nights["visitor"], album_id=1).status_code == 422
    assert shows.put("visitor", owners, album_id=listed[1]["id"]).status_code == 404
    refused = shows.client.get(f"{PATH}/{owners}/choices", headers=shows.headers["visitor"])
    assert refused.status_code == 404


def test_search_offers_albums_the_artist_list_is_missing(shows, monkeypatch):
    concert = shows.add("visitor", "Wrong Person", -5, score=9)
    shows.get("visitor", concert)
    monkeypatch.setattr(
        sources, "search_albums", lambda query: [{**album(77, "Right One", "2025-01-01")}]
    )
    path = f"{PATH}/{concert}/search?q=right+one"
    found = shows.client.get(path, headers=shows.headers["visitor"]).json()["albums"]
    assert found[0]["title"] == "Right One"
    fixed = shows.put("visitor", concert, album_id=77, corrected=True)
    assert fixed.json()["entry"]["album"]["title"] == "Right One"

    def down(query):
        raise sources.SourceUnavailable("itunes.apple.com")

    monkeypatch.setattr(sources, "search_albums", down)
    assert shows.client.get(path, headers=shows.headers["visitor"]).status_code == 502


def test_a_reviewed_album_is_not_suggested_again(shows):
    concert = shows.add("owner", "Fixture Artist", -5, score=9)
    shows.get("owner", concert)
    entry = shows.get("owner", concert)["entry"]
    assert entry["journal_album_id"] is None and not entry["reviewed"]
    shows.db.execute("update public.albums set title = 'Newest (Deluxe Edition)'")
    mine = shows.get("owner", concert)["entry"]
    assert mine["journal_album_id"] and not mine["reviewed"]
    member = shows.db.execute(
        "select user_id from public.app_members where display_name = 'Owner'"
    ).fetchone()[0]
    saved = shows.client.put(
        f"/v1/albums/{mine['journal_album_id']}/review",
        headers={**shows.headers["owner"], "Idempotency-Key": str(uuid4())},
        json={"id": str(uuid4()), "overall_score": 8.5, "status": "published"},
    )
    assert saved.is_success, (saved.text, member)
    mine = shows.get("owner", concert)["entry"]
    assert mine["reviewed"] and mine["album_score"] == 8.5
    assert concert not in [row["concert_id"] for row in shows.get("owner")["entries"]]


def test_an_outage_is_retried_later_and_never_breaks_a_page(shows, monkeypatch):
    concert = shows.add("visitor", "Loved Artist", -5, score=9)

    def down(name):
        raise sources.SourceUnavailable("itunes.apple.com")

    monkeypatch.setattr(sources, "find_artist", down)
    assert shows.get("visitor", concert)["looking"]
    after = shows.get("visitor", concert)
    assert after["entry"] is None and not after["looking"]
    row = shows.db.execute(
        "select refresh_id, next_attempt_at > now() from public.encore_show_albums"
    ).fetchone()
    assert row == (None, True)


def test_a_festival_asks_who_they_saw(shows):
    concert = shows.add("visitor", "Big Weekend", -5, score=9, type="Festival")
    page = shows.get("visitor", concert)
    assert page["festival"] == "Big Weekend" and page["acts"] == [] and page["entry"] is None
    assert not page["looking"] and shows.lookups == []

    path = f"{PATH}/{concert}/acts"
    acts = {"acts": ["Loved Artist", "Second Act", "loved artist"]}
    headers = shows.headers["visitor"]
    assert shows.client.put(path, headers=headers, json=acts).json()["looking"]
    assert {row[0] for row in shows.lookups} == {"loved artist", "Second Act"}
    assert all(row[2] is False for row in shows.lookups)  # A festival is not a tour.
    page = shows.get("visitor", concert)
    first = page["entry"]
    assert first["guess"] and first["festival"] == "Big Weekend" and len(page["acts"]) == 2

    # Only one of its albums is suggested at a time. Answering brings up the next act.
    assert len(shows.get("visitor")["entries"]) == 1
    page = shows.put(
        "visitor",
        concert,
        album_id=first["album"]["id"],
        artist_key=first["artist_key"],
        answer="dismissed",
    ).json()
    assert page["entry"]["artist"] != first["artist"]

    assert shows.client.put(path, headers=headers, json={"acts": []}).json()["acts"] == []
    plain = shows.add("visitor", "Loved Artist", -9, score=9)
    refused = shows.client.put(f"{PATH}/{plain}/acts", headers=headers, json=acts)
    assert refused.status_code == 422


def test_moving_a_show_looks_it_up_again(shows):
    concert = shows.add("visitor", "Loved Artist", -20, score=9)
    shows.get("visitor", concert)
    first = shows.get("visitor", concert)["entry"]
    shows.put("visitor", concert, album_id=first["album"]["id"], answer="saved")
    shows.db.execute(
        "update public.concerts set concert_date = concert_date - 400 where id = %s", (concert,)
    )
    assert shows.get("visitor", concert)["looking"]
    assert shows.get("visitor", concert)["entry"]["answer"] is None
    assert encore_show_albums.UP_NEXT == 6
