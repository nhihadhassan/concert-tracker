"""Importing a file with gaps: loose dates, venue spellings, lookups, and rows fixed in place."""

from datetime import date, timedelta

import pytest

from backend import encore_import, encore_import_matching
from backend.encore_import_matching import (
    date_hint,
    parse_date,
    read_date_order,
    venue_suggestions,
)
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    commercial_lab,
    signed_lab,
)

PATH = f"{PREVIEW}/import"


@pytest.mark.parametrize(
    ("raw", "order", "expected"),
    [
        ("2019-08-03", None, "2019-08-03"),
        ("2019-08-03T20:00:00Z", None, "2019-08-03"),
        ("2019/8/3", None, "2019-08-03"),
        ("Sat, Aug 3rd, 2019", None, "2019-08-03"),
        ("3 August 2019", None, "2019-08-03"),
        ("Sept 5, 2021", None, "2021-09-05"),
        ("25/12/2019", None, "2019-12-25"),
        ("12/25/19", None, "2019-12-25"),
        ("12/25/2019 19:30", None, "2019-12-25"),
        ("03/04/2022", None, None),
        ("03/04/2022", "mdy", "2022-03-04"),
        ("03/04/2022", "dmy", "2022-04-03"),
        ("04/04/2022", None, "2022-04-04"),
        ("25/12/2019", "mdy", "2019-12-25"),
        ("19-08-03", None, None),
        ("31/02/2020", None, None),
        ("Summer 2019", None, None),
        ("", None, None),
    ],
)
def test_dates_are_read_or_left_for_the_member(raw, order, expected):
    found = parse_date(raw, order)
    assert (found.isoformat() if found else None) == expected


def test_date_order_and_partial_dates():
    assert read_date_order(["03/04/2022", "12/25/2019"]) == ("mdy", None)
    assert read_date_order(["03/04/2022", "25/12/2019"]) == ("dmy", None)
    # Contradicting files and files with no proof both ask.
    assert read_date_order(["03/04/2022", "25/12/2019", "12/25/2019"]) == (None, "03/04/2022")
    assert read_date_order(["2019-08-03", "03/04/2022"]) == (None, "03/04/2022")
    assert read_date_order(["2019-08-03"]) == (None, None)
    assert date_hint("Summer 2019") == {"year": 2019}
    assert date_hint("August 2019") == {"year": 2019, "month": 8}
    assert date_hint("2019-08") == date_hint("08/2019") == {"year": 2019, "month": 8}
    assert date_hint("no idea") == {}


def test_venue_names_are_only_suggested_when_one_place_fits():
    def suggest(names, library=()):
        rows = [{"source_row": i, "venue": name} for i, name in enumerate(names, 2)]
        return {item["from"]: item["to"] for item in venue_suggestions(rows, list(library))}

    assert suggest(["Scotiabank"], ["Scotiabank Arena"]) == {"Scotiabank": "Scotiabank Arena"}
    assert suggest(["Danforth Music Hall"], ["The Danforth Music Hall"]) == {
        "Danforth Music Hall": "The Danforth Music Hall"
    }
    assert suggest(["Scotiabnk Arena"], ["Scotiabank Arena"]) == {
        "Scotiabnk Arena": "Scotiabank Arena"
    }
    # A new member has no library yet, so the fuller name in the same file is used.
    assert suggest(["Scotiabank", "Scotiabank Arena"]) == {"Scotiabank": "Scotiabank Arena"}
    assert suggest(["Scotiabank"], ["Scotiabank Arena", "Scotiabank Saddledome"]) == {}
    assert suggest(["Music Hall", "Room 1", "History"], ["Massey Hall", "Room 2"]) == {}
    assert suggest(["History (Vancouver)"], ["History"]) == {}


def _show(day, venue, city="Toronto", artist="Example Act"):
    return {
        "eventDate": day,
        "artist": {"name": artist},
        "venue": {"name": venue, "city": {"name": city}},
        "tour": {"name": "Example Tour"},
    }


@pytest.fixture
def lab(commercial_lab, monkeypatch):  # noqa: F811
    lab = commercial_lab
    lab.searches, lab.answers = [], []
    settings = encore_import.get_settings()
    object.__setattr__(settings, "setlistfm_api_key", "fixture")

    def fetch(_url, params, **_kwargs):
        lab.searches.append(params)
        found = lab.answers.pop(0) if lab.answers else []
        return {"setlist": found, "total": len(found)}

    monkeypatch.setattr(encore_import_matching, "_fetch", fetch)
    monkeypatch.setattr(encore_import_matching, "sleep", lambda _seconds: None)

    def post(path, body, name="owner"):
        return lab.client.post(f"{PATH}/{path}", headers=lab.headers[name], json=body)

    def preview(text, *fields, **extra):
        body = {"csv_text": text, "mappings": {field: field for field in fields}, **extra}
        result = post("preview", body)
        assert result.status_code == 200, result.text
        return result.json()

    lab.post, lab.preview = post, preview
    return lab


def test_a_file_without_venues_can_be_completed_and_imported(lab):
    preview = lab.preview("artist,date\nExample Act,2019-08-03\n,\n", "artist", "date")
    assert [row["needs"] for row in preview["rows"]] == [["venue"]]
    assert preview["counts"]["needs"] == 1 and preview["lookup_available"]
    ask = {"import_id": preview["import_id"], "source_row": 2}

    lab.answers = [[_show("03-08-2019", "Example Hall"), _show("03-08-2019", "X", artist="Other")]]
    found = lab.post("lookup", ask).json()
    assert lab.searches == [{"artistName": "Example Act", "date": "03-08-2019"}]
    assert found["clear"] and found["results"] == [
        {"date": "2019-08-03", "venue": "Example Hall", "tour": "Example Tour"}
    ]
    # Looking something up saves nothing, and an incomplete row is never imported.
    assert lab.post("commit", {"import_id": preview["import_id"]}).json()["imported"] == 0

    preview = lab.preview("artist,date\nExample Act,2019-08-03\n", "artist", "date")
    change = {"source_row": 2, "venue": "Example Hall", "tour": "Example Tour"}
    edit = {"import_id": preview["import_id"], "changes": [change]}
    assert lab.post("rows", edit, "visitor").status_code == 404
    edited = lab.post("rows", edit).json()
    assert edited["counts"]["unmatched"] == 1 and edited["counts"]["needs"] == 0
    assert lab.post("commit", {"import_id": preview["import_id"]}).json()["imported"] == 1
    assert lab.post("rows", edit).status_code == 410
    concerts = lab.client.get("/v1/library", headers=lab.headers["owner"]).json()["concerts"]
    saved = next(row for row in concerts if row["artist"] == "Example Act")
    assert (saved["venue"], saved["tour"], saved["status"]) == (
        "Example Hall",
        "Example Tour",
        "Attended",
    )


def test_a_rough_date_lists_shows_instead_of_choosing_one(lab):
    text = "artist,date,venue\nExample Act,Summer 2019,\nExample Act,August 2019,Example Hall\n"
    preview = lab.preview(text, "artist", "date", "venue")
    ask = {"import_id": preview["import_id"], "source_row": 2}
    # Toronto first, then anywhere. One result from a guess like that is still not "clear".
    lab.answers = [[], [_show("03-08-2019", "Far Hall", "Montreal")]]
    found = lab.post("lookup", ask).json()
    assert [search.get("cityName") for search in lab.searches] == ["Toronto", None]
    assert not found["clear"] and found["results"][0]["venue"] == "Far Hall (Montreal)"
    lab.answers = [[_show("03-08-2019", "Example Hall")]]
    found = lab.post("lookup", ask).json()
    assert found["more"] and not found["clear"]

    lab.answers = [[_show("03-08-2019", "Example Hall"), _show("05-02-2019", "Example Hall")]]
    found = lab.post("lookup", {**ask, "source_row": 3}).json()
    assert lab.searches[-1] == {
        "artistName": "Example Act",
        "venueName": "Example Hall",
        "year": 2019,
    }
    assert found["clear"] and [show["date"] for show in found["results"]] == ["2019-08-03"]


def test_unclear_dates_ask_once_and_bad_edits_are_refused(lab):
    text = "artist,date,venue\nExample Act,03/04/2022,Example Hall\n"
    preview = lab.preview(text, "artist", "date", "venue")
    assert preview["unclear_date"] == "03/04/2022" and preview["counts"]["needs"] == 1
    answered = lab.preview(text, "artist", "date", "venue", date_order="dmy")
    assert answered["unclear_date"] is None and answered["rows"][0]["date"] == "2022-04-03"
    for change in (
        {"source_row": 99, "venue": "X"},
        {"source_row": 2, "date": "2022-02-31"},
        {"source_row": 2, "date": "0001-01-01"},
        {"source_row": 2, "match": "exact"},
    ):
        body = {"import_id": preview["import_id"], "changes": [change]}
        assert lab.post("rows", body).status_code == 422, change


def test_a_future_show_is_imported_as_planned(lab):
    soon = (date.today() + timedelta(days=60)).isoformat()
    preview = lab.preview(
        f"artist,date,venue\nExample Act,{soon},Example Hall\n", "artist", "date", "venue"
    )
    assert lab.post("commit", {"import_id": preview["import_id"]}).json()["imported"] == 1
    concerts = lab.client.get("/v1/library", headers=lab.headers["owner"]).json()["concerts"]
    saved = next(row for row in concerts if row["artist"] == "Example Act")
    assert saved["status"] == "Want to Go"
    assert saved["attendees"][0]["attendance_status"] == "Planned"
    undone = lab.post("undo", {"import_id": preview["import_id"]}).json()
    assert undone == {"undone": 1, "kept": 0}
