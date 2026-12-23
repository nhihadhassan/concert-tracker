"""Loose notes become rows to review, and only say what the notes say."""

import json
from datetime import date

import httpx
import pytest

from backend import encore_import, encore_import_notes
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    commercial_lab,
    signed_lab,
)

PATH = f"{PREVIEW}/import"
TODAY = date(2026, 12, 23)
NOTES = """2022
the weeknd rogers centre, best show ever
aug 3 - example act at Example Hall w/ mike and jo. 9/10 but seats sucked
saw drake at scotiabank last summer, insane"""


def reply(shows, status=200, **candidate):
    text = json.dumps({"shows": shows})
    body = {"candidates": [{"content": {"parts": [{"text": text}]}, **candidate}]}
    return httpx.Response(status, json=body, request=httpx.Request("POST", "https://x.invalid"))


def show(line, last=None, **values):
    return {"first_line": line, "last_line": last or line, **values}


@pytest.fixture
def model(monkeypatch):
    calls = []
    monkeypatch.setenv("GEMINI_API_KEY", "fixture")

    def post(_url, **kwargs):
        calls.append(kwargs)
        return post.answer

    post.calls = calls
    monkeypatch.setattr(encore_import_notes.httpx, "post", post)
    return post


def read(model, notes, *shows):
    model.answer = reply(list(shows))
    return encore_import_notes.read_rows(notes, TODAY)


def test_notes_become_rows_with_the_members_own_words(model):
    weeknd, example, drake = read(
        model,
        NOTES,
        show(2, artist="The Weeknd", venue="rogers centre", year=2022, thoughts="best show ever"),
        show(
            3,
            artist="Example Act",
            venue="Example Hall",
            date_text="aug 3",
            year=2022,
            month=8,
            day=3,
            companions=["mike", "jo", "Sam"],
            thoughts="Great show, bad seats",
        ),
        show(4, artist="Drake", venue="scotiabank", date_text="last summer", year=2026, day=4),
    )
    assert "1: 2022\n2: the weeknd" in model.calls[0]["json"]["contents"][0]["parts"][0]["text"]
    assert (weeknd["artist"], weeknd["date"], weeknd["hint"]) == (
        "The Weeknd",
        None,
        {"year": 2022},
    )
    assert weeknd["notes"] == "best show ever"
    # The year comes from the heading, and "Sam" was never written.
    assert (example["date"], example["companions"]) == ("2022-08-03", "mike, jo")
    # A reworded opinion is replaced by the line it came from.
    assert example["notes"] == NOTES.splitlines()[2]
    # "last summer" narrows the search but is never turned into a date.
    assert (drake["date"], drake["date_text"], drake["hint"]) == (
        None,
        "last summer",
        {"year": 2026},
    )


def test_invented_details_and_unclear_dates_are_left_blank(model):
    notes = "example act somewhere 03/04/2022\nanother act 25/12/21"
    (row,) = read(
        model,
        "example act somewhere",
        show(1, artist="Example Act", venue="Madison Square Garden", year=2019, month=5, day=2),
    )
    assert (row["venue"], row["date"], row["notes"]) == ("", None, "")
    unclear = show(1, artist="Example Act", date_text="03/04/2022", year=2022, month=3, day=4)
    (row,) = read(model, notes.splitlines()[0], unclear)
    assert (row["date"], row["hint"]) == (None, {"year": 2022})
    # Another date in the same notes settles the order.
    rows = read(model, notes, unclear, show(2, artist="Another Act", date_text="25/12/21"))
    assert [row["date"] for row in rows] == ["2022-04-03", "2021-12-25"]
    assert read(model, "one line", show(5, artist="X"), show(2, 1), {"artist": "Y"}) == []


@pytest.fixture
def lab(commercial_lab, model):  # noqa: F811
    lab = commercial_lab
    lab.model = model

    def post(path, body, name="owner"):
        return lab.client.post(f"{PATH}/{path}", headers=lab.headers[name], json=body)

    lab.post = post
    return lab


def test_confirmed_notes_are_saved_and_rows_can_be_corrected_or_left_out(lab):
    notes = "aug 3 2019 exmple act at Example Hall w/ mike, 9/10\naug 4 2019 not a show at Home"
    lab.model.answer = reply(
        [
            show(
                1,
                artist="Exmple Act",
                venue="Example Hall",
                date_text="aug 3 2019",
                companions=["mike"],
                thoughts="9/10",
            ),
            show(2, artist="Not A Show", venue="Home", date_text="aug 4 2019"),
        ]
    )
    preview = lab.post("notes", {"text": notes}).json()
    assert preview["counts"]["unmatched"] == 2
    assert preview["rows"][0]["source_text"] == notes.splitlines()[0]
    ask = {"import_id": preview["import_id"]}
    changes = [{"source_row": 1, "artist": "Example Act"}, {"source_row": 2, "skip": True}]
    edited = lab.post("rows", {**ask, "changes": changes}).json()
    assert (edited["counts"]["unmatched"], edited["counts"]["skipped"]) == (1, 1)
    back = lab.post("rows", {**ask, "changes": [{"source_row": 2, "skip": False}]}).json()
    assert back["counts"]["unmatched"] == 2
    lab.post("rows", {**ask, "changes": [{"source_row": 2, "skip": True}]})
    assert lab.post("commit", ask).json()["imported"] == 1

    concerts = lab.client.get("/v1/library", headers=lab.headers["owner"]).json()["concerts"]
    saved = next(row for row in concerts if row["artist"] == "Example Act")
    assert (saved["notes"], saved["companions"], saved["date"]) == ("9/10", "mike", "2019-08-03")
    # A score in the notes is never turned into a rating.
    assert saved["reviews"] == [] and saved["personal_rating"] is None
    assert not any(row["artist"] == "Not A Show" for row in concerts)


def test_pasting_is_capped_and_failures_say_so_plainly(lab, monkeypatch):
    assert lab.client.post(f"{PATH}/notes", json={"text": "x"}).status_code == 401
    assert lab.post("notes", {"text": "x" * 6001}).status_code == 422
    assert lab.post("notes", {"text": "  "}).status_code == 422
    for answer, expected in (
        (reply([]), 422),
        (reply([], status=500), 502),
        (reply([], finishReason="MAX_TOKENS"), 413),
    ):
        lab.model.answer = answer
        failed = lab.post("notes", {"text": "private words"})
        assert failed.status_code == expected and "private words" not in failed.text
    monkeypatch.setattr(encore_import, "NOTES_PER_DAY", 4)
    lab.model.answer = reply([show(1, artist="Example Act")])
    assert lab.post("notes", {"text": "example act"}).status_code == 200
    asked = len(lab.model.calls)
    assert lab.post("notes", {"text": "example act"}).status_code == 429
    assert len(lab.model.calls) == asked
    # One person's allowance is their own.
    assert lab.post("notes", {"text": "example act"}, "visitor").status_code == 200
    monkeypatch.delenv("GEMINI_API_KEY")
    assert lab.post("notes", {"text": "example act"}, "visitor").status_code == 503
