"""The Friends screen, unread marks and shows sent into a chat."""

# ruff: noqa: F811 (the shared `lab` fixture name is also a plain parameter)

from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    accepted_friendship,
    commercial_lab,
    signed_lab,
)
from tests.test_invite_links import lab  # noqa: F401 (fixture)

SOCIAL = f"{PREVIEW}/social"
CHATS = f"{PREVIEW}/groups/chats"


def people(lab, name):
    result = lab.client.get(f"{SOCIAL}/people", headers=lab.headers[name])
    assert result.status_code == 200, result.text
    return result.json()


def badges(lab, name):
    return lab.client.get(f"{SOCIAL}/badges", headers=lab.headers[name]).json()


def names(rows):
    return [row["display_name"] for row in rows]


def test_requests_friends_and_friends_of_friends(commercial_lab):  # noqa: F811
    lab = commercial_lab
    accepted_friendship(lab, "owner", "partner")
    accepted_friendship(lab, "partner", "visitor")
    lab.client.post("/v1/friends/connections/owner/request", headers=lab.headers["extra"])

    page = people(lab, "owner")
    assert names(page["friends"]) == ["Partner"]
    assert names(page["requests"]) == ["Extra"]
    assert [(row["display_name"], row["via"]) for row in page["suggestions"]] == [
        ("Visitor", "Partner")
    ]
    assert badges(lab, "owner") == {"requests": 1, "unread": 0}
    # Strangers are offered nobody.
    assert people(lab, "extra")["suggestions"] == []

    lab.client.post("/v1/friends/connections/visitor/block", headers=lab.headers["owner"])
    assert people(lab, "owner")["suggestions"] == []


def test_unread_and_shared_show(commercial_lab, monkeypatch):  # noqa: F811
    lab = commercial_lab
    monkeypatch.setenv("ENCORE_GROUP_CHAT_ENABLED", "true")
    accepted_friendship(lab, "owner", "partner")
    opened = lab.client.post(f"{CHATS}/direct/partner", headers=lab.headers["owner"])
    chat = opened.json()["id"]
    concert = lab.client.get("/v1/library", headers=lab.headers["owner"]).json()["concerts"][0]
    sent = lab.client.post(
        f"{CHATS}/{chat}/messages",
        headers=lab.headers["owner"],
        json={"show_id": concert["id"]},
    )
    assert sent.status_code == 200, sent.text
    assert set(sent.json()["show"]) == {"artist", "venue", "date", "image"}
    assert badges(lab, "partner") == {"requests": 0, "unread": 1}
    assert badges(lab, "owner") == {"requests": 0, "unread": 0}
    listed = lab.client.get(CHATS, headers=lab.headers["partner"]).json()
    assert [(item["title"], item["unread"]) for item in listed] == [("Owner", True)]

    seen = lab.client.get(f"{CHATS}/{chat}", headers=lab.headers["partner"]).json()
    assert seen["messages"][0]["show"]["artist"] == concert["artist"]
    assert badges(lab, "partner") == {"requests": 0, "unread": 0}

    # Someone else's show cannot be sent.
    refused = lab.client.post(
        f"{CHATS}/{chat}/messages",
        headers=lab.headers["partner"],
        json={"show_id": "00000000-0000-4000-8000-000000000000"},
    )
    assert refused.status_code == 404


def test_joining_from_a_link_makes_friends(lab):  # noqa: F811
    token = lab.make("Ryan")
    assert lab.claim(token, "ryan@example.invalid").status_code == 200
    assert people(lab, "owner")["friends"] == []
    assert lab.join("ryan", "ryan@example.invalid", lab.sent[-1]).status_code == 200
    assert names(people(lab, "owner")["friends"]) == ["Ryan"]

    # Running the backfill again changes nothing and does not restore a removed friend's block.
    handle = people(lab, "owner")["friends"][0]["handle"]
    lab.client.post(f"/v1/friends/connections/{handle}/block", headers=lab.headers["owner"])
    from tests.test_accounts_friends_postgres import MESSAGES

    lab.db.execute(MESSAGES.read_text())
    assert people(lab, "owner")["friends"] == []


def test_only_friends_see_a_profile_and_shows_can_be_hidden(commercial_lab):  # noqa: F811
    lab = commercial_lab
    accepted_friendship(lab, "owner", "partner")
    handle = people(lab, "partner")["friends"][0]["handle"]

    def profile(name, target=handle):
        return lab.client.get(f"{SOCIAL}/friends/{target}", headers=lab.headers[name])

    seen = profile("partner")
    assert seen.status_code == 200, seen.text
    body = seen.json()
    assert body["shows"]
    assert set(body["shows"][0]) == {"id", "artist", "date", "venue", "image", "favorite", "yours"}
    assert body["reviews"] == []  # nothing was shared
    assert profile("extra").status_code == 404
    assert profile("owner").status_code == 404  # not your own friend

    saved = lab.client.put(
        f"{SOCIAL}/sharing", headers=lab.headers["owner"], json={"show_concerts": False}
    )
    assert saved.status_code == 200, saved.text
    assert profile("partner").json()["shows"] is None
    assert lab.client.get(f"{SOCIAL}/sharing", headers=lab.headers["owner"]).json() == {
        "show_concerts": False
    }

    lab.client.post("/v1/friends/connections/partner/block", headers=lab.headers["owner"])
    assert profile("partner").status_code == 404
