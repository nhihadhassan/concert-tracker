"""One-time invite links, from making one to joining, and the ways someone could misuse one."""

import re
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest

from backend import encore_invite_links
from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    commercial_lab,
    signed_lab,
)

LINKS = f"{PREVIEW}/invite-links"
CLAIM = "/v1/invite-links/claim"


@pytest.fixture
def lab(commercial_lab, monkeypatch):  # noqa: F811
    lab = commercial_lab
    monkeypatch.setenv("ENCORE_MODERATOR_IDS", str(lab.subjects["owner"]))
    lab.sent, lab.cancelled, lab.clerk_status = [], [], 200

    def clerk(url, *, json, **_kwargs):
        if url.endswith("/revoke"):
            lab.cancelled.append(url.split("/")[-2])
            return httpx.Response(200, request=httpx.Request("POST", url), json={})
        if lab.clerk_status == 200:
            lab.sent.append(json)
        body = {"id": f"inv_{len(lab.sent)}"}
        return httpx.Response(lab.clerk_status, request=httpx.Request("POST", url), json=body)

    monkeypatch.setattr(encore_invite_links.httpx, "post", clerk)

    def make(name="Ryan"):
        result = lab.client.post(LINKS, headers=lab.headers["owner"], json={"display_name": name})
        assert result.status_code == 200, result.text
        return result.json()["url"].split("#invite=")[1]

    def claim(token, email):
        return lab.client.post(CLAIM, json={"token": token, "email": email})

    def join(name, email, invitation, status="verified"):
        lab.profiles[f"user_{name}"] = {
            "id": f"user_{name}",
            "public_metadata": invitation["public_metadata"],
            "primary_email_address_id": "primary",
            "email_addresses": [
                {"id": "primary", "email_address": email, "verification": {"status": status}}
            ],
        }
        return lab.client.get("/v1/library", headers=lab.signed(name))

    def listed():
        rows = lab.client.get(LINKS, headers=lab.headers["owner"]).json()
        return [(row["display_name"], row["email"], row["status"]) for row in rows]

    lab.make, lab.claim, lab.join, lab.listed = make, claim, join, listed
    return lab


def count(lab, table):
    return lab.db.execute(f"select count(*) from public.{table}").fetchone()[0]


def test_a_link_brings_one_person_into_an_empty_library(lab):
    token = lab.make()
    assert re.fullmatch(r"ryan-[2-9a-z]{10}", token) and token != lab.make("Ryan")
    assert encore_invite_links._new_token("Zoë O'Neil").startswith("zoe-")
    assert encore_invite_links._new_token("李雷").startswith("friend-")
    lab.client.delete(
        f"{LINKS}/{lab.client.get(LINKS, headers=lab.headers['owner']).json()[0]['id']}",
        headers=lab.headers["owner"],
    )
    assert lab.listed() == [("Ryan", None, "waiting")]
    stored = lab.db.execute("select l::text from public.encore_invite_links l").fetchone()[0]
    assert token not in stored
    answer = lab.claim(token, " Ryan@Example.invalid ")
    # The answer never contains the sign-up link; only the inbox does.
    assert (answer.status_code, answer.json()) == (200, {"ok": True})
    assert lab.sent[0]["email_address"] == "ryan@example.invalid" and lab.sent[0]["notify"] is True
    assert lab.sent[0]["ignore_existing"] is True
    assert lab.listed() == [("Ryan", "ryan@example.invalid", "emailed")]

    assert lab.join("ryan", "ryan@example.invalid", lab.sent[0], "unverified").status_code == 403
    assert lab.join("thief", "thief@example.invalid", lab.sent[0]).status_code == 403
    library = lab.join("ryan", "ryan@example.invalid", lab.sent[0])
    assert library.status_code == 200 and library.json()["concerts"] == []
    assert lab.listed() == [("Ryan", "ryan@example.invalid", "joined")]

    # Used up: nobody else can claim it, and it cannot be cancelled into deleting the account.
    assert lab.claim(token, "second@example.invalid").status_code == 404
    link = lab.client.get(LINKS, headers=lab.headers["owner"]).json()[0]["id"]
    assert lab.client.delete(f"{LINKS}/{link}", headers=lab.headers["owner"]).status_code == 409
    assert lab.client.get("/v1/library", headers=lab.signed("ryan")).status_code == 200
    assert len(lab.sent) == 1


def test_a_mistyped_email_can_be_corrected_and_the_first_one_stops_working(lab):
    token, members = lab.make(), count(lab, "app_members")
    assert lab.claim(token, "typo@example.invalid").status_code == 200
    assert lab.claim(token, "ryan@example.invalid").status_code == 200
    assert lab.cancelled == ["inv_1"]
    assert count(lab, "app_members") == members + 1
    assert lab.join("typo", "typo@example.invalid", lab.sent[0]).status_code == 403
    assert lab.join("ryan", "ryan@example.invalid", lab.sent[1]).status_code == 200


def test_bad_expired_cancelled_and_overused_links_do_nothing(lab):
    before = count(lab, "app_members"), count(lab, "libraries")
    assert lab.claim("x" * 43, "a@example.invalid").status_code == 404
    token = lab.make()
    assert lab.claim(token, "not an email").status_code == 422
    # An existing account is never touched, and guessing addresses runs out of tries.
    owner_email = lab.db.execute(
        "select email::text from public.app_members where user_id = %s", (lab.subjects["owner"],)
    ).fetchone()[0]
    for _ in range(encore_invite_links.MAX_ATTEMPTS):
        assert lab.claim(token, owner_email).status_code == 409
    assert lab.claim(token, "a@example.invalid").status_code == 429

    cancelled = lab.make("Sam")
    assert lab.claim(cancelled, "sam@example.invalid").status_code == 200
    for link in lab.client.get(LINKS, headers=lab.headers["owner"]).json():
        path = f"{LINKS}/{link['id']}"
        assert lab.client.delete(path, headers=lab.headers["partner"]).status_code == 404
        assert lab.client.delete(path, headers=lab.headers["owner"]).status_code == 200
    assert lab.claim(cancelled, "sam@example.invalid").status_code == 404
    assert lab.join("sam", "sam@example.invalid", lab.sent[0]).status_code == 403
    assert (count(lab, "app_members"), count(lab, "libraries")) == before

    expired = lab.make("Alex")
    assert lab.claim(expired, "alex@example.invalid").status_code == 200
    lab.db.execute("update public.encore_invite_links set expires_at = now()")
    assert lab.claim(expired, "alex@example.invalid").status_code == 404
    # The same person can still use a fresh link.
    assert lab.claim(lab.make("Alex"), "alex@example.invalid").status_code == 200
    assert lab.cancelled[-1] == "inv_2"
    assert lab.join("alex", "alex@example.invalid", lab.sent[-1]).status_code == 200


def test_a_failed_email_leaves_nothing_behind_and_signed_out_people_cannot_invite(lab):
    before = count(lab, "app_members"), count(lab, "libraries"), count(lab, "auth_enrollments")
    token = lab.make()
    for status, expected in ((500, 503), (422, 409)):
        lab.clerk_status = status
        assert lab.claim(token, "ryan@example.invalid").status_code == expected
    after = count(lab, "app_members"), count(lab, "libraries"), count(lab, "auth_enrollments")
    assert after == before
    lab.clerk_status = 200
    assert lab.claim(token, "ryan@example.invalid").status_code == 200

    assert lab.client.post(LINKS, json={"display_name": "X"}).status_code == 401


def test_two_people_opening_one_link_at_once_leave_one_account(lab):
    token, members = lab.make(), count(lab, "app_members")
    emails = ["first@example.invalid", "second@example.invalid"]
    with ThreadPoolExecutor(2) as pool:
        answers = list(pool.map(lambda email: lab.claim(token, email).status_code, emails))
    assert answers == [200, 200]
    assert count(lab, "app_members") == members + 1
    # Only the newest invitation works, whichever order they landed in.
    old, new = lab.sent
    assert lab.join("old", old["email_address"], old).status_code == 403
    assert lab.join("new", new["email_address"], new).status_code == 200


def test_only_the_picked_shows_are_offered_to_the_new_member(lab):
    owner = lab.headers["owner"]
    lab.db.execute(
        """
        update public.concerts set status = 'Attended', companions = 'Ryan Lee, Mia',
            notes = 'Private note', seat = 'Row 1', price = 90,
            image_url = 'https://example.invalid/art.jpg'
        where id = %s
        """,
        (lab.past,),
    )
    listed = lab.client.get(f"{LINKS}/shows", headers=owner).json()
    assert {"Ryan Lee", "Mia"} <= set(next(r for r in listed if r["id"] == str(lab.past))["with"])

    body = {"display_name": "Ryan", "concert_ids": [str(lab.past), str(uuid4())]}
    token = lab.client.post(LINKS, headers=owner, json=body).json()["url"].split("#invite=")[1]
    assert lab.claim(token, "ryan@example.invalid").status_code == 200
    assert lab.join("ryan", "ryan@example.invalid", lab.sent[0]).status_code == 200
    ryan, shared = lab.signed("ryan"), f"{PREVIEW}/shared-shows"

    offer = lab.client.get(shared, headers=ryan).json()
    assert [row["id"] for row in offer["shows"]] == [str(lab.past)]
    assert set(offer["shows"][0]) == {"id", "artist", "date", "venue", "image"}
    # Nobody else is offered them.
    assert lab.client.get(shared, headers=lab.headers["visitor"]).json()["shows"] == []

    wanted = {"ids": [str(lab.past)]}
    assert lab.client.post(shared, headers=lab.headers["visitor"], json=wanted).status_code == 404
    assert lab.client.post(shared, headers=ryan, json=wanted).json() == {"added": 1}
    assert lab.client.post(shared, headers=ryan, json=wanted).status_code == 404
    (mine,) = lab.client.get("/v1/library", headers=ryan).json()["concerts"]
    assert mine["status"] == "Attended" and mine["id"] != str(lab.past)
    assert mine["companions"] and mine["image"] == "https://example.invalid/art.jpg"
    assert (mine["notes"], mine["seat"], mine["price"]) == (None, None, None)


def test_every_member_can_invite_and_sees_only_their_own_links(lab):
    owner, visitor = lab.headers["owner"], lab.headers["visitor"]
    lab.make("Sam")
    made = lab.client.post(LINKS, headers=visitor, json={"display_name": "Kit"})
    assert made.status_code == 200, made.text

    def names(headers):
        rows = lab.client.get(LINKS, headers=headers).json()
        return {row["display_name"]: row for row in rows}

    assert set(names(visitor)) == {"Kit"} and names(visitor)["Kit"]["invited_by"] is None
    # The person who runs Encore sees everyone's, with who made each.
    assert set(names(owner)) == {"Sam", "Kit"} and names(owner)["Kit"]["invited_by"]
    sam = f"{LINKS}/{names(owner)['Sam']['id']}"
    assert lab.client.delete(sam, headers=visitor).status_code == 404

    for number in range(encore_invite_links.MAX_OPEN_LINKS - 1):
        body = {"display_name": f"Friend {number}"}
        assert lab.client.post(LINKS, headers=visitor, json=body).status_code == 200
    over = lab.client.post(LINKS, headers=visitor, json={"display_name": "One more"})
    assert over.status_code == 409
    # One member's limit never stops another.
    assert lab.client.post(LINKS, headers=owner, json={"display_name": "Lee"}).status_code == 200

    token = made.json()["url"].split("#invite=")[1]
    assert lab.claim(token, "kit@example.invalid").status_code == 200
    assert lab.join("kit", "kit@example.invalid", lab.sent[0]).status_code == 200
    kit = f"{LINKS}/{names(owner)['Kit']['id']}"
    assert lab.client.delete(kit, headers=owner).status_code == 409


def test_a_member_links_their_own_shows_and_nobody_elses(lab):
    visitor = lab.headers["visitor"]
    show = {
        "id": str(uuid4()),
        "artist": "Fixture Act",
        "venue": "Fixture Hall",
        "date": "2026-05-01",
        "status": "Attended",
        "companions": "Kit",
    }
    saved = lab.client.post(
        "/v1/concerts", headers={**visitor, "Idempotency-Key": str(uuid4())}, json=show
    )
    assert saved.status_code < 300, saved.text
    listed = lab.client.get(f"{LINKS}/shows", headers=visitor).json()
    assert [(row["id"], row["with"]) for row in listed] == [(show["id"], ["Kit"])]

    # The owner's show is slipped in; it is not the visitor's to share.
    body = {"display_name": "Kit", "concert_ids": [show["id"], str(lab.past)]}
    token = lab.client.post(LINKS, headers=visitor, json=body).json()["url"].split("#invite=")[1]
    assert lab.claim(token, "kit@example.invalid").status_code == 200
    assert lab.join("kit", "kit@example.invalid", lab.sent[0]).status_code == 200
    offer = lab.client.get(f"{PREVIEW}/shared-shows", headers=lab.signed("kit")).json()
    assert [row["id"] for row in offer["shows"]] == [show["id"]]
