"""Taste through the API: what one member's data can and cannot do. No network is used."""

from datetime import date, timedelta
from uuid import uuid4

import pytest

from backend import encore_discover
from backend.encore_taste import atlas
from backend.settings import get_settings
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    accepted_friendship,
    commercial_lab,
    signed_lab,
)
from tests.test_show_albums import shows  # noqa: F401 (fixture)

PATH = "/v1/encore/taste"


@pytest.fixture
def lab(shows):  # noqa: F811
    def call(name, method, path="", body=None):
        result = shows.client.request(
            method, f"{PATH}{path}", headers=shows.headers[name], json=body
        )
        assert result.is_success, (path, result.text)
        return result.json()

    def score(name, artist, title, value, share=None):
        album = uuid4()
        shows.db.execute(
            "insert into public.albums (id, spotify_album_id, title, artist) "
            "values (%s, %s, %s, %s)",
            (album, uuid4().hex[:22], title, artist),
        )
        shows.db.execute(
            "insert into public.library_albums (library_id, album_id) select l.library_id, %s "
            "from public.library_memberships l where l.member_id = %s",
            (album, shows.subjects[name]),
        )
        shows.client.put(
            "/v1/encore/social/sharing",
            headers=shows.headers[name],
            json={"show_reviews": False},
        )
        saved = shows.client.put(
            f"/v1/albums/{album}/review",
            headers={**shows.headers[name], "Idempotency-Key": str(uuid4())},
            json={"id": str(uuid4()), "overall_score": value, "status": "published"},
        )
        assert saved.is_success, saved.text
        if share:
            posted = shows.client.put(
                f"/v1/encore/albums/{album}/activity",
                headers=shows.headers[name],
                json={"audience": share, "share_rating": True},
            )
            assert posted.is_success, posted.text
        return str(album)

    shows.call, shows.score = call, score
    return shows


def titles(page):
    return [(pick["album"]["artist"], pick["album"]["title"]) for pick in page["picks"]]


def test_the_sign_up_step_gives_six_albums_with_no_reviews(lab):
    start = lab.call("visitor", "GET", "/picker")
    assert len(start["artists"]) == 12 and start["picked"] == [] and not start["answered"]
    assert all(row["cover"] for row in start["artists"])
    assert lab.call("visitor", "GET", "/up-next")["picks"] == []

    near = lab.call("visitor", "GET", "/artists?near=Travis%20Scott")["artists"]
    assert len(near) >= 3 and "Travis Scott" not in [row["artist"] for row in near]
    found = lab.call("visitor", "GET", "/artists?q=kendri")["artists"]
    assert found[0]["artist"] == "Kendrick Lamar"
    assert lab.call("visitor", "GET", "/artists?q=%20")["artists"] == []

    picks = ["Travis Scott", "SZA", "Tame Impala", "My Cousin's Band"]
    saved = lab.call("visitor", "PUT", "/picks", {"add": picks})
    assert sorted(saved["picked"]) == sorted(picks)
    page = lab.call("visitor", "GET", "/up-next")
    assert len(page["picks"]) == 6 and page["entries"] == []
    assert lab.call("visitor", "GET", "/picker")["answered"]
    # Artist choices also show in Discover's own list.
    listed = lab.client.get("/v1/encore/artist-preferences", headers=lab.headers["visitor"])
    assert {row["artist"] for row in listed.json()} == set(picks)
    lab.call("visitor", "PUT", "/picks", {"remove": ["SZA"]})
    assert "sza" not in lab.call("visitor", "GET", "/picker")["picked"]


def test_artists_from_their_shows_come_ticked_until_they_answer(lab):
    lab.add("visitor", "Travis Scott", -20, score=9)
    start = lab.call("visitor", "GET", "/picker")
    assert start["artists"][0]["artist"] == "Travis Scott" and start["picked"] == ["travisscott"]
    lab.call("visitor", "PUT", "/picks", {})  # Skipped.
    again = lab.call("visitor", "GET", "/picker")
    assert again["answered"] and again["picked"] == []


def test_after_a_score_and_its_answers(lab):
    lab.add("visitor", "Travis Scott", -20, score=9.2)
    utopia = lab.score("visitor", "Travis Scott", "UTOPIA", 9)
    after = lab.call("visitor", "GET", f"/after/{utopia}")
    assert after["feeling"] == "high" and len(after["picks"]) == 3
    first = after["picks"][0]["album"]
    assert first["store_url"].endswith(str(first["id"])) and first["artwork_url"]

    dropout = lab.score("visitor", "Kanye West", "The College Dropout", 9.4)
    after = lab.call("visitor", "GET", f"/after/{dropout}")
    rodeo = next(pick for pick in after["picks"] if pick["album"]["title"] == "Rodeo")
    assert rodeo["kind"] == "meet" and rodeo["reason"].startswith("Where Travis Scott and Kanye")

    path = f"/suggestions/{rodeo['album']['id']}"
    lab.call("visitor", "PUT", path, {"answer": "saved"})
    page = lab.call("visitor", "GET", "/up-next")
    assert next(p for p in page["picks"] if p["album"]["title"] == "Rodeo")["answer"] == "saved"
    for answer in ("later", "known", "dismissed"):
        lab.call("visitor", "PUT", path, {"answer": answer})
        assert ("Travis Scott", "Rodeo") not in titles(lab.call("visitor", "GET", "/up-next"))
    # Someone else's list is not touched, and nobody can answer for an album they never saw.
    other = lab.client.put(f"{PATH}{path}", headers=lab.headers["extra"], json={"answer": "saved"})
    assert other.status_code == 404
    refused = lab.client.get(f"{PATH}/after/{utopia}", headers=lab.headers["extra"])
    assert refused.status_code == 404


def test_deleting_a_review_removes_its_influence(lab):
    album = lab.score("visitor", "Metallica", "Master of Puppets", 9.8)
    lab.score("visitor", "Slipknot", "Iowa", 9)
    assert "metal" in [row["style"] for row in lab.call("visitor", "GET")["styles"]]
    lab.db.execute(
        "update public.album_reviews set deleted_at = now() where album_id = %s", (album,)
    )
    page = lab.call("visitor", "GET")
    assert "Metallica" not in [row["artist"] for row in page["artists"]]


def test_the_taste_page_and_hiding_an_artist(lab):
    empty = lab.call("visitor", "GET")
    assert empty["learning"] and empty["artists"] == [] and empty["listening"] is None
    lab.add("visitor", "Travis Scott", -20, score=9)
    lab.score("visitor", "Travis Scott", "UTOPIA", 9)
    lab.score("visitor", "Travis Scott", "Rodeo", 9.3)
    lab.score("visitor", "SZA", "SOS", 8.5)
    page = lab.call("visitor", "GET")
    top = page["artists"][0]
    assert (top["artist"], top["shows"], top["albums"], top["average"]) == (
        "Travis Scott",
        1,
        2,
        9.1,
    )
    assert not page["learning"]
    assert page["styles"][0]["style"] == "rap" and page["decades"]

    lab.call("visitor", "PUT", "/artist", {"artist": "Travis Scott", "hidden": True})
    page = lab.call("visitor", "GET")
    assert page["hidden"] == ["Travis Scott"]
    assert "Travis Scott" not in [row["artist"] for row in page["artists"]]
    assert "Travis Scott" not in [
        artist for artist, _ in titles(lab.call("visitor", "GET", "/up-next"))
    ]
    lab.call("visitor", "PUT", "/artist", {"artist": "travis scott", "hidden": False})
    assert lab.call("visitor", "GET")["hidden"] == []


def test_turning_suggestions_off_and_starting_over(lab):
    lab.add("visitor", "Travis Scott", -20, score=9)
    lab.score("visitor", "SZA", "SOS", 9)
    lab.call("visitor", "PUT", "/picks", {"add": ["Drake"]})
    assert lab.call("visitor", "GET", "/up-next")["picks"]
    off = lab.call("visitor", "PUT", "/settings", {"suggestions": False})
    assert off["suggestions"] is False and off["suggestions_at"]
    page = lab.call("visitor", "GET", "/up-next")
    assert not page["enabled"] and page["picks"] == page["entries"] == []
    lab.call("visitor", "PUT", "/settings", {"suggestions": True})
    assert lab.call("visitor", "GET", "/up-next")["picks"]

    lab.call("visitor", "POST", "/start-over")
    page = lab.call("visitor", "GET")
    assert page["artists"] == [] and page["learning"] and page["settings"]["reset_at"]
    assert lab.client.get("/v1/library", headers=lab.headers["visitor"]).json()["concerts"]
    lab.score("visitor", "Radiohead", "In Rainbows", 9.5)
    assert [row["artist"] for row in lab.call("visitor", "GET")["artists"]] == ["Radiohead"]


# --- Friends ---


def friend_picks(lab):
    return [
        pick for pick in lab.call("visitor", "GET", "/up-next")["picks"] if pick["kind"] == "friend"
    ]


def test_only_a_review_still_shared_with_them_counts(lab):
    accepted_friendship(lab, "extra", "visitor")
    lab.score("visitor", "Radiohead", "In Rainbows", 9.5)
    plain = titles(lab.call("visitor", "GET", "/up-next"))

    def taste():
        lab.db.execute("delete from public.encore_suggestions")
        return lab.call("visitor", "GET", "/up-next")["picks"]

    # Private: nothing changes.
    album = lab.score("extra", "Portishead", "Dummy", 9.6)
    assert [(p["album"]["artist"], p["album"]["title"]) for p in taste()] == plain
    assert not any("gave it" in pick["reason"] for pick in taste())
    # Shared: it can be suggested, with the score they shared.
    path = f"/v1/encore/albums/{album}/activity"
    lab.client.put(
        path, headers=lab.headers["extra"], json={"audience": "friends", "share_rating": True}
    )
    shared = next(pick for pick in taste() if pick["album"]["title"] == "Dummy")
    assert shared["kind"] == "friend" and shared["reason"].endswith("gave it 9.6/10.")
    # Muted, withdrawn or blocked: back to where it was.
    controls = "/v1/friends/connections/extra"
    assert lab.client.post(f"{controls}/mute", headers=lab.headers["visitor"]).is_success
    assert [(p["album"]["artist"], p["album"]["title"]) for p in taste()] == plain
    assert lab.client.post(f"{controls}/unmute", headers=lab.headers["visitor"]).is_success
    assert any("gave it" in pick["reason"] for pick in taste())
    lab.db.execute("update public.encore_album_activity set withdrawn_at = now()")
    assert [(p["album"]["artist"], p["album"]["title"]) for p in taste()] == plain
    lab.db.execute("update public.encore_album_activity set withdrawn_at = null")
    assert lab.client.post(f"{controls}/block", headers=lab.headers["visitor"]).is_success
    assert [(p["album"]["artist"], p["album"]["title"]) for p in taste()] == plain


# --- Listening history ---

HEARD = {
    "artists": [
        {"artist": "Radiohead", "plays": 900, "minutes": 3600, "last_played": "2026-12-01"},
        {"artist": "Tame Impala", "plays": 600, "skips": 40, "minutes": 2100},
    ],
    "albums": [{"artist": "Radiohead", "title": "In Rainbows", "plays": 140, "minutes": 560}],
    "first_day": "2024-01-01",
    "last_day": "2026-12-01",
}


def test_a_listening_summary_helps_and_deleting_it_undoes_that(lab):
    lab.score("visitor", "Drake", "Take Care", 9)
    before = titles(lab.call("visitor", "GET", "/up-next"))
    lab.call("visitor", "PUT", "/listening", HEARD)
    page = lab.call("visitor", "GET", "/up-next")
    heard = next(pick for pick in page["picks"] if pick["album"]["title"] == "In Rainbows")
    assert heard["kind"] == "heard" and "140 times" in heard["reason"]
    assert lab.call("visitor", "GET")["listening"]["artists"] == 2
    export = lab.client.get("/v1/encore/account-export", headers=lab.headers["visitor"]).json()
    assert export["listening_summary"][0]["artists"][0]["artist"] == "Radiohead"
    assert export["taste_settings"] == [] and export["suggestions"]

    lab.call("visitor", "DELETE", "/listening")
    lab.db.execute("delete from public.encore_suggestions")
    assert lab.call("visitor", "GET")["listening"] is None
    assert titles(lab.call("visitor", "GET", "/up-next")) == before


def test_a_whole_file_is_refused(lab):
    row = HEARD["artists"][0]
    for body in (
        {**HEARD, "streams": []},
        {**HEARD, "artists": [row] * 301},
        {**HEARD, "artists": [{**row, "ip_addr": "1.2.3.4"}]},
    ):
        result = lab.client.put(f"{PATH}/listening", headers=lab.headers["visitor"], json=body)
        assert result.status_code == 422


# --- Discover, offers and totals ---


def nearby(monkeypatch, *artists):
    def event(number, artist):
        return {
            "id": f"Test{number}",
            "name": artist,
            "url": "https://example.invalid/events/1",
            "dates": {
                "start": {"localDate": (date.today() + timedelta(days=5 + number)).isoformat()},
                "timezone": "America/Toronto",
                "status": {"code": "onsale"},
            },
            "_embedded": {
                "attractions": [{"name": artist}],
                "venues": [{"name": "Fixture venue", "city": {"name": "Toronto"}}],
            },
        }

    events = [event(number, artist) for number, artist in enumerate(artists)]
    monkeypatch.setenv("TICKETMASTER_API_KEY", "fixture")
    monkeypatch.setattr(
        encore_discover, "_fetch", lambda url, params, **_: {"_embedded": {"events": events}}
    )
    encore_discover.nearby_events.cache_clear()
    get_settings.cache_clear()


def test_discover_is_sorted_by_taste(lab, monkeypatch):
    nearby(monkeypatch, "Unknown Local Act", "Slipknot", "Kendrick Lamar", "Travis Scott")
    lab.score("visitor", "Travis Scott", "UTOPIA", 9)
    lab.score("visitor", "Drake", "Take Care", 9)
    lab.score("visitor", "Slipknot", "Iowa", 2)

    def found():
        page = lab.client.get("/v1/encore/discover", headers=lab.headers["visitor"]).json()
        return page["entries"]

    entries = found()
    assert [row["artist"] for row in entries] == [
        "Travis Scott",
        "Kendrick Lamar",
        "Unknown Local Act",
        "Slipknot",
    ]
    assert entries[0]["reason"] == "You gave Travis Scott’s UTOPIA 9/10."
    assert "Kendrick Lamar" in entries[1]["reason"] and entries[3]["reason"] is None
    lab.call("visitor", "PUT", "/settings", {"suggestions": False})
    assert found()[0]["artist"] == "Unknown Local Act"


def test_offers_are_off_until_asked_for(lab, monkeypatch):
    nearby(monkeypatch, "Travis Scott", "Travis Scott Tribute")
    lab.add("visitor", "Travis Scott", -20, score=9)
    assert lab.call("visitor", "GET", "/offers") == {"enabled": False, "shows": []}
    changed = lab.call("visitor", "PUT", "/settings", {"offers": True})
    assert changed["offers"] and changed["offers_at"] and changed["totals"] is False
    assert lab.call("visitor", "GET", "/offers")["needs_metro"]
    lab.client.put(
        "/v1/encore/preferences", headers=lab.headers["visitor"], json={"metro": "Toronto"}
    )
    offered = lab.call("visitor", "GET", "/offers")["shows"]
    assert [(row["artist"], row["score"]) for row in offered] == [("Travis Scott", 9.0)]


def test_group_totals_need_fifty_people_who_agreed(lab, monkeypatch):
    assert lab.client.get(f"{PATH}/group-totals", headers=lab.headers["visitor"]).status_code == 404
    monkeypatch.setenv("ENCORE_MODERATOR_IDS", str(lab.subjects["owner"]))
    lab.score("visitor", "SZA", "SOS", 9)

    def totals():
        return lab.call("owner", "GET", "/group-totals")["artists"]

    lab.call("visitor", "PUT", "/settings", {"totals": True})
    assert totals() == []
    from backend import encore_taste_routes

    monkeypatch.setattr(encore_taste_routes, "GROUP_MINIMUM", 1)
    assert totals() == [{"artist": "sza", "members": 0}]  # Rounded down, never exact.
    lab.call("visitor", "PUT", "/settings", {"totals": False})
    assert totals() == []


def test_the_map_ships_with_the_app():
    assert len(atlas().names) > 1000
