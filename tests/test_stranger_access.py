"""A signed-in stranger, and nobody at all, against every Encore address."""

import re
from datetime import date
from io import BytesIO
from uuid import uuid4

from PIL import Image

from backend.server import app
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    accepted_friendship,
    commercial_lab,
    signed_lab,
)

# Any member may look up a handle, ask to connect, or mark a public event.
OPEN_TO_MEMBERS = {
    "/v1/friends/connections/{handle}/{action}",
    "/v1/encore/profiles/{handle}",
    "/v1/encore/profiles/{handle}/follow",
    "/v1/encore/discover/{provider_id}",
    "/v1/encore/discover/{provider_id}/journal",
    # Deletes only from the caller's own list, and answers the same when nothing matched.
    "/v1/encore/releases/{release_id}",
    "/v1/encore/media/profile-photos/{slot}",
}


def routes():
    for path, methods in app.openapi()["paths"].items():
        for method in methods:
            yield method.upper(), path


def test_every_address_needs_sign_in(signed_lab):  # noqa: F811
    refused = {
        (method, path): signed_lab.client.request(
            method, re.sub(r"\{\w+\}", str(uuid4()), path)
        ).status_code
        for method, path in routes()
        # An invite link carries its own secret; tests/test_invite_links.py covers it.
        if path not in {"/v1/health", "/v1/invite-links/claim"}
    }
    assert len(refused) > 100
    assert {key: code for key, code in refused.items() if code != 401} == {}


def test_a_stranger_cannot_read_or_change_anything(commercial_lab, monkeypatch):  # noqa: F811
    lab = commercial_lab
    monkeypatch.setenv("ENCORE_GROUP_CHAT_ENABLED", "true")
    owner, stranger = lab.headers["owner"], lab.headers["extra"]
    accepted_friendship(lab, "owner", "visitor")

    def make(method, path, **kwargs):
        result = lab.client.request(method, path, headers=owner, **kwargs)
        assert result.is_success, f"{path}: {result.text}"
        return result.json()

    album = make("GET", "/v1/albums")["albums"][0]["id"]
    posted = make(
        "POST",
        f"/v1/friends/concerts/{lab.future}/posts",
        json={"kind": "going", "audience": "friends"},
    )
    groups = f"{PREVIEW}/groups"
    room = make("POST", groups, json={"kind": "album", "album_id": album})["id"]
    note = make("POST", f"{groups}/{room}/messages", json={"body": "Secret room note"})["id"]
    chat = make("POST", f"{groups}/chats/direct/visitor")["id"]
    text = make("POST", f"{groups}/chats/{chat}/messages", json={"body": "Secret chat"})["id"]
    photo = BytesIO()
    Image.new("RGB", (32, 18), "blue").save(photo, format="JPEG")
    media = make(
        "POST",
        f"{PREVIEW}/media/recaps",
        data={"concert_id": str(lab.past), "audience": "friends", "consent": "true"},
        files={"upload": ("photo.jpg", photo.getvalue(), "image/jpeg")},
    )["id"]

    concert = {
        "artist": "Changed",
        "venue": "Changed",
        "date": date.today().isoformat(),
        "status": "Attended",
        "expected_row_version": 1,
    }
    bodies = {
        "/v1/concerts/{concert_id}": concert,
        "/v1/concerts/{concert_id}/attendees": {"personal_status": "Attended"},
        "/v1/concerts/{concert_id}/review": {"id": str(uuid4()), "enjoyment_score": 1},
        "/v1/friends/concerts/{concert_id}/posts": {"kind": "going"},
        "/v1/encore/albums/{album_id}/activity": {"audience": "friends", "share_rating": True},
        "/v1/albums/{album_id}/review": {"id": str(uuid4()), "overall_score": 1},
        "/v1/encore/groups/{room_id}/members": {"handle": "partner"},
        "/v1/encore/groups/chats/{chat_id}/members": {"handle": "partner"},
        "/v1/encore/groups/{room_id}/schedule/confirm": {"revision": 1},
        "/v1/encore/groups/{room_id}/rsvp": {"status": "going"},
        "/v1/encore/groups/{room_id}/meetup": {"details": "x"},
        "/v1/encore/groups/{room_id}/poll": {"question": "x", "options": ["a", "b"]},
        "/v1/encore/groups/{room_id}/poll/vote": {"option_index": 0},
        "/v1/encore/groups/{room_id}/listening": {"links": []},
        "/v1/encore/groups/{room_id}/ballot": {"track_id": str(uuid4())},
        "/v1/encore/groups/{room_id}/score": {"score": 1},
        "/v1/encore/media/{media_id}/audience": {"audience": "private"},
        "/v1/encore/show-albums/{concert_id}": {"album_id": 1, "corrected": True},
        "/v1/encore/show-albums/{concert_id}/acts": {"acts": ["Someone"]},
        "/v1/encore/taste/suggestions/{catalog_id}": {"answer": "saved"},
    }
    snapshot = """
        select (select jsonb_agg(to_jsonb(c) order by c.id) from public.concerts c),
               (select jsonb_agg(to_jsonb(r) order by r.id) from public.concert_reviews r),
               (select jsonb_agg(to_jsonb(p) order by p.id) from public.friend_posts p),
               (select jsonb_agg(to_jsonb(m) order by m.id) from public.encore_media m),
               (select jsonb_agg(to_jsonb(m) order by m.room_id, m.member_id)
                from public.encore_room_members m),
               (select count(*) from public.encore_room_messages),
               (select count(*) from public.encore_chat_messages)
    """
    before = lab.db.execute(snapshot).fetchone()

    answers = {}
    for method, path in routes():
        if "{" not in path or path in OPEN_TO_MEMBERS:
            continue
        values = {
            "concert_id": lab.past if method != "POST" else lab.future,
            "album_id": album,
            "event_id": posted["event_id"],
            "post_id": posted["id"],
            "room_id": room,
            "chat_id": chat,
            "message_id": text if "/chats/" in path else note,
            "member_id": lab.subjects["owner"],
            "media_id": media,
            "subject_id": album if "/favorites/" in path else media,
            "handle": "owner",
            "link_id": uuid4(),
            "catalog_id": 1,
            "comment_id": uuid4(),
            "listened_on": date.today().isoformat(),
            "kind": "album" if "/favorites/" in path else "photo",
            "action": "remove",
            "decision": "approve",
        }
        text_only = path.endswith(("/messages", "/comments"))
        body = bodies.get(path, {"body": "x"} if text_only else {"reason": "x"})
        result = lab.client.request(
            method,
            path.format(**values),
            headers={**stranger, "Idempotency-Key": str(uuid4())},
            params={
                "decision": "remove",
                "enabled": "true",
                "approved": "true",
                "expected_row_version": 1,
                "q": "xx",
            },
            json=None if method == "GET" else body,
        )
        assert "Secret" not in result.text and "Private" not in result.text
        answers[(method, path)] = result.status_code

    assert len(answers) > 40
    # 422 would mean the request never reached the access check, so it does not count as refused.
    assert {key: code for key, code in answers.items() if code not in {403, 404}} == {}
    assert lab.db.execute(snapshot).fetchone() == before


def test_a_request_or_block_does_not_reveal_a_hidden_name(commercial_lab):  # noqa: F811
    lab = commercial_lab
    connections = "/v1/friends/connections"
    stranger, owner = lab.headers["extra"], lab.headers["owner"]

    def names(headers):
        return [row["display_name"] for row in lab.client.get(connections, headers=headers).json()]

    assert lab.client.post(f"{connections}/owner/request", headers=stranger).is_success
    assert names(stranger) == ["owner"]
    # The person asking chose to be known to the person they asked.
    assert names(owner) == ["Extra"]
    assert lab.client.post(f"{connections}/extra/accept", headers=owner).is_success
    assert names(stranger) == ["Owner"]
    assert lab.client.post(f"{connections}/visitor/block", headers=stranger).is_success
    assert "visitor" in names(stranger)


def test_outside_lookups_share_the_discovery_allowance(commercial_lab, monkeypatch):  # noqa: F811
    from backend.encore_request_limits import REQUESTS_PER_MINUTE

    monkeypatch.setitem(REQUESTS_PER_MINUTE, "discovery", 1)
    headers = commercial_lab.headers["extra"]
    assert commercial_lab.client.get(f"{PREVIEW}/artist-preferences", headers=headers).is_success
    for path in (
        "/v1/discovery/concerts?artist=x",
        "/v1/lyrics/breakdown?artist=x",
        "/v1/artwork/search?q=x",
        "/v1/albums/search?q=xx",
    ):
        result = commercial_lab.client.get(path, headers=headers)
        assert result.status_code == 429, path
