"""Two-owner and friend isolation through FastAPI against isolated Postgres.

Set ENCORE_TEST_POSTGRES_BIN to a local Postgres bin directory to run these tests.
No existing database, provider account, or network is used.
"""

import os
import subprocess
import sys
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from uuid import uuid4

import httpx
import jwt
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from backend import clerk_auth, db_pool
from backend.account_data import AccountData
from backend.identity import PublicUser
from backend.server import app
from backend.settings import get_settings
from scripts import encore_account_close, encore_auth_invite
from scripts.encore_account_backfill import backfill_legacy_library
from sync.cloud import fetch_library
from sync.config import BackupConfig

ROOT = Path(__file__).resolve().parents[1]
ISSUER = "https://test-issuer.example.invalid"
ORIGIN = "http://localhost:5173"


@pytest.fixture
def signed_lab(monkeypatch):
    bin_path = os.environ.get("ENCORE_TEST_POSTGRES_BIN")
    if not bin_path:
        pytest.skip("Set ENCORE_TEST_POSTGRES_BIN for the isolated Postgres rehearsal")
    binary = Path(bin_path)
    with TemporaryDirectory(prefix="encore-tests-", dir="/tmp") as folder:
        pg_root = Path(folder)

        def pg(command, *options):
            return subprocess.run(
                [str(binary / command), "-D", str(pg_root / "db"), *options],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                check=True,
            )

        pg("initdb", "--auth=trust", "--no-locale", "--encoding=UTF8")
        pg(
            "pg_ctl",
            "-l",
            str(pg_root / "pg.log"),
            "-o",
            f"-c listen_addresses='' -c unix_socket_directories={pg_root}",
            "-w",
            "start",
        )
        try:
            url = psycopg.conninfo.make_conninfo(host=folder, dbname="postgres")
            with psycopg.connect(url, autocommit=True) as db:
                yield from configure_lab(monkeypatch, db, url)
        finally:
            get_settings.cache_clear()
            db_pool.close_all()
            pg("pg_ctl", "-m", "fast", "-w", "stop")


def configure_lab(monkeypatch, db, url):
    db.execute((ROOT / "db/neon/schema.sql").read_text())
    for path in sorted((ROOT / "db/neon/migrations").glob("20261215*.sql")):
        db.execute(path.read_text())
    owner, partner, visitor, extra = (uuid4() for _ in range(4))
    library, visitor_library, extra_library = (uuid4() for _ in range(3))
    past, future, album, album_review = (uuid4() for _ in range(4))
    subjects = {"owner": owner, "partner": partner, "visitor": visitor, "extra": extra}
    profiles = {}
    with db.cursor() as cur:
        cur.executemany(
            "insert into public.app_members (user_id, email, display_name) values (%s, %s, %s)",
            [(uid, f"{name}@example.invalid", name.title()) for name, uid in subjects.items()],
        )
        cur.executemany(
            """
            insert into public.concerts
                (id, artist, concert_date, venue, status, price, seat, notes)
            values (%s, %s, %s, 'Fixture theatre', %s, 51, 'Private seat', 'Private note')
            """,
            [
                (past, "Fixture past", date.today() - timedelta(days=10), "Attended"),
                (future, "Fixture future", date.today() + timedelta(days=30), "Want to Go"),
            ],
        )
        cur.executemany(
            """
            insert into public.concert_attendees (concert_id, user_id, attendance_status)
            values (%s, %s, %s)
            """,
            [(past, owner, "Attended"), (past, partner, "Attended"), (future, owner, "Planned")],
        )
        cur.execute(
            """
            insert into public.concert_reviews
                (concert_id, reviewer_user_id, created_by, enjoyment_score, review_notes)
            values (%s, %s, %s, 0, 'Private review')
            """,
            (past, partner, owner),
        )
        cur.execute(
            """
            insert into public.rating_rule_versions (version, enjoyment_weight, stage_weight,
                setlist_weight, seat_weight, performance_weight)
            values (2, .6, .1, .1, .1, .1)
            """
        )
        cur.execute(
            """
            insert into public.albums (id, spotify_album_id, title, artist)
            values (%s, 'fixture', 'Fixture album', 'Fixture artist')
            """,
            (album,),
        )
        cur.execute(
            """
            insert into public.album_reviews (id, album_id, reviewer_user_id, review_markdown)
            values (%s, %s, %s, 'Draft lyric notes')
            """,
            (album_review, album, partner),
        )
    backfill_legacy_library(
        db,
        library_id=library,
        owner_id=owner,
        partner_id=partner,
        concert_ids=[past, future],
        album_ids=[album],
        album_review_ids=[album_review],
    )
    for member, private_library in [(visitor, visitor_library), (extra, extra_library)]:
        db.execute("insert into public.libraries values (%s, 'Private')", (private_library,))
        db.execute(
            "insert into public.library_memberships values (%s, %s, 'owner')",
            (private_library, member),
        )
    for name, member_id in subjects.items():
        enrollment = db.execute(
            """
            insert into public.auth_enrollments (member_id, expires_at)
            values (%s, now() + interval '1 day') returning id
            """,
            (member_id,),
        ).fetchone()[0]
        profiles[f"user_{name}"] = {
            "id": f"user_{name}",
            "public_metadata": {"encore_enrollment": str(enrollment)},
            "primary_email_address_id": "primary",
            "email_addresses": [
                {
                    "id": "primary",
                    "email_address": f"{name}@example.invalid",
                    "verification": {"status": "verified"},
                }
            ],
        }

    for name, value in {
        "DATA_PROVIDER": "neon",
        "DATABASE_URL": url,
        "ENCORE_AUTH_MODE": "clerk",
        "ENCORE_FRIENDS_ENABLED": "true",
        "CLERK_ISSUER": ISSUER,
        "CLERK_APP_ORIGIN": ORIGIN,
        "CLERK_SECRET_KEY": "fixture",
    }.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key = SimpleNamespace(key=private_key.public_key())
    monkeypatch.setattr(
        clerk_auth, "_keys", lambda _issuer: SimpleNamespace(get_signing_key_from_jwt=lambda _: key)
    )
    revoked = set()

    def provider(_settings, path):
        if path.startswith("users/"):
            return profiles[path.split("/")[1]]
        name = path.split("sess_", 1)[1]
        return {"status": "revoked" if name in revoked else "active", "user_id": f"user_{name}"}

    monkeypatch.setattr(clerk_auth, "_provider_record", provider)

    def signed(name, **overrides):
        now = datetime.now(timezone.utc)
        claims = {
            "iss": ISSUER,
            "sub": f"user_{name}",
            "sid": f"sess_{name}",
            "iat": now,
            "nbf": now,
            "exp": now + timedelta(minutes=1),
            "azp": ORIGIN,
            **overrides,
        }
        token = jwt.encode(claims, private_key, algorithm="RS256")
        return {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        yield SimpleNamespace(
            db=db,
            client=client,
            signed=signed,
            subjects=subjects,
            past=past,
            future=future,
            profiles=profiles,
            revoked=revoked,
        )


def test_operator_invites_a_new_member_to_an_empty_private_library(
    signed_lab, monkeypatch, tmp_path
):
    lab = signed_lab
    link = tmp_path / "invite.json"
    email = "new-friend@example.invalid"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "encore_auth_invite",
            "--friend-email",
            email,
            "--display-name",
            "New Friend",
            "--private-link",
            str(link),
        ],
    )

    def provider_unavailable(*_args, **_kwargs):
        raise httpx.ConnectError("fixture outage")

    monkeypatch.setattr(encore_auth_invite.httpx, "post", provider_unavailable)
    with pytest.raises(SystemExit, match="Clerk did not confirm"):
        encore_auth_invite.main()
    assert not link.exists()
    assert lab.db.execute("select count(*) from public.libraries").fetchone() == (3,)
    assert lab.db.execute("select count(*) from public.app_members").fetchone() == (4,)
    assert lab.db.execute("select count(*) from public.auth_enrollments").fetchone() == (4,)

    invitations = []

    def issue_invitation(url, *, json, **_kwargs):
        invitations.append(json)
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"url": "https://fixture.example.invalid/invite"},
        )

    monkeypatch.setattr(encore_auth_invite.httpx, "post", issue_invitation)
    encore_auth_invite.main()
    assert link.stat().st_mode & 0o777 == 0o600
    invitation = invitations[0]
    assert invitation["email_address"] == email
    assert invitation["notify"] is False
    lab.profiles["user_newfriend"] = {
        "id": "user_newfriend",
        "public_metadata": invitation["public_metadata"],
        "primary_email_address_id": "primary",
        "email_addresses": [
            {"id": "primary", "email_address": email, "verification": {"status": "verified"}}
        ],
    }
    response = lab.client.get("/v1/library", headers=lab.signed("newfriend"))
    assert response.status_code == 200
    assert response.json()["concerts"] == []
    with pytest.raises(SystemExit, match="already uses that email"):
        encore_auth_invite.main()
    assert len(invitations) == 1
    assert lab.db.execute("select count(*) from public.libraries").fetchone() == (4,)


def test_two_owner_access_and_verified_enrollment(signed_lab):
    lab = signed_lab
    get, put = lab.client.get, lab.client.put
    alice, rachel, visitor = (lab.signed(name) for name in ("owner", "partner", "visitor"))

    assert get("/v1/library").status_code == 401
    assert get("/v1/discovery/status").status_code == 401
    assert get("/v1/health").status_code == 200
    assert (
        get("/v1/session", headers=lab.signed("owner", azp="https://other.invalid")).status_code
        == 401
    )
    expired = datetime.now(timezone.utc) - timedelta(minutes=1)
    assert get("/v1/session", headers=lab.signed("owner", exp=expired)).status_code == 401
    extra_email = lab.profiles["user_extra"]["email_addresses"][0]
    extra_email["verification"]["status"] = "unverified"
    assert get("/v1/session", headers=lab.signed("extra")).status_code == 403
    extra_email["verification"]["status"] = "verified"
    extra_email["email_address"] = "partner@example.invalid"
    assert get("/v1/session", headers=lab.signed("extra")).status_code == 403
    first = get("/v1/session", headers=alice)
    invitation = lab.profiles["user_partner"]["public_metadata"].pop("encore_enrollment")
    assert get("/v1/session", headers=rachel).status_code == 403
    visitor_invite = lab.profiles["user_visitor"]["public_metadata"]["encore_enrollment"]
    wrong_email = {**rachel, "X-Encore-Enrollment": visitor_invite}
    assert get("/v1/session", headers=wrong_email).status_code == 403
    second = get("/api/v1/session", headers={**rachel, "X-Encore-Enrollment": invitation})
    assert first.status_code == second.status_code == 200
    assert first.json()["library_id"] == second.json()["library_id"]
    assert first.json()["user_id"] != second.json()["user_id"]
    assert first.headers["cache-control"] == "private, no-store"
    assert get("/v1/session", headers=rachel).status_code == 200
    assert lab.db.execute("select count(*) from public.auth_identities").fetchone() == (2,)

    owners = [get("/v1/library", headers=headers).json() for headers in (alice, rachel)]
    assert all(len(result["concerts"]) == 2 for result in owners)
    partner_past = next(row for row in owners[1]["concerts"] if row["id"] == str(lab.past))
    assert partner_past["personal_rating"] == 0
    assert get("/v1/library", headers=visitor).json()["concerts"] == []
    assert get("/v1/albums", headers=alice).json()["albums"][0]["reviews"] == []
    assert len(get("/v1/albums", headers=rachel).json()["albums"][0]["reviews"]) == 1
    assert get("/v1/albums", headers=visitor).json()["albums"] == []
    assert "Fixture past" in get("/v1/concerts/export.csv", headers=rachel).text
    assert "Fixture past" not in get("/v1/concerts/export.csv", headers=visitor).text

    assert (
        put(
            f"/v1/concerts/{lab.past}/review",
            headers={**visitor, "Idempotency-Key": str(uuid4())},
            json={"id": str(uuid4()), "enjoyment_score": 10},
        ).status_code
        == 404
    )
    assert (
        put(
            f"/v1/concerts/{lab.past}/review",
            headers={
                **alice,
                "Idempotency-Key": str(uuid4()),
                "X-Encore-Member": str(lab.subjects["partner"]),
            },
            json={"id": str(uuid4()), "enjoyment_score": 10},
        ).status_code
        == 403
    )
    assert (
        put(
            f"/v1/concerts/{lab.past}/review",
            headers={**alice, "Idempotency-Key": str(uuid4())},
            json={"id": str(uuid4()), "enjoyment_score": 10},
        ).status_code
        == 200
    )
    scores = lab.db.execute(
        "select reviewer_user_id, enjoyment_score from public.concert_reviews "
        "where concert_id = %s",
        (lab.past,),
    ).fetchall()
    assert dict(scores) == {lab.subjects["owner"]: 10, lab.subjects["partner"]: 0}
    backup_config = BackupConfig(
        project_root=str(ROOT),
        supabase_url="",
        publishable_key="",
        owner_email="owner@example.invalid",
        python_path="",
        node_path="",
        artifact_node_modules="",
        data_provider="neon",
        database_url=get_settings().database_url,
        public_user_id=str(lab.subjects["owner"]),
        library_id=first.json()["library_id"],
    )
    backup = fetch_library(backup_config)
    assert len(backup["concerts"]) == 2
    assert backup["albums"][0]["reviews"][0]["review_markdown"] == "Draft lyric notes"
    with pytest.raises(RuntimeError, match="Set the Encore backup library"):
        fetch_library(replace(backup_config, library_id=""))

    lab.revoked.add("partner")
    assert get("/v1/library", headers=rachel).status_code == 401


def test_shared_going_reviews_and_withdrawal(signed_lab):
    lab = signed_lab
    client = lab.client
    owner, partner, visitor = (lab.signed(name) for name in ("owner", "partner", "visitor"))
    base = "/v1/friends"
    for handle, headers in [("owner", owner), ("partner", partner), ("visitor", visitor)]:
        assert (
            client.put(f"{base}/profile", headers=headers, json={"handle": handle}).status_code
            == 200
        )

    def publish(library_concert, headers, **body):
        response = client.post(
            f"{base}/concerts/{library_concert}/posts", headers=headers, json=body
        )
        assert response.status_code == 200, response.text
        return response.json()

    assert client.get(f"{base}/feed", headers=visitor).json()["upcoming"] == []
    future = publish(lab.future, owner, kind="going", venue_zone="America/Toronto")
    event_url = f"{base}/shows/{future['event_id']}"
    assert client.get(event_url, headers=visitor).status_code == 404
    assert client.post(f"{base}/connections/visitor/request", headers=owner).status_code == 200
    assert client.get(event_url, headers=visitor).status_code == 404
    assert client.post(f"{base}/connections/owner/accept", headers=visitor).status_code == 200
    inbox = client.get(f"{base}/feed", headers=visitor).json()["upcoming"]
    assert [post["artist"] for post in inbox] == ["Fixture future"]
    assert all(
        field not in str(inbox) for field in ("Private note", "Private seat", "example.invalid")
    )
    assert client.post(f"{event_url}/save", headers=visitor).status_code == 200
    assert client.post(f"{event_url}/save", headers=visitor).status_code == 200
    assert len(client.get("/v1/library", headers=visitor).json()["concerts"]) == 1

    assert client.post(f"{base}/connections/visitor/request", headers=partner).status_code == 200
    assert client.post(f"{base}/connections/partner/accept", headers=visitor).status_code == 200
    review = publish(lab.past, partner, kind="review", share_rating=True, review_text="Chosen text")
    rows = client.get(f"{base}/feed", headers=visitor).json()["reviews"]
    assert rows[0]["score"] == 0
    assert rows[0]["review_text"] == "Chosen text"
    assert "Private review" not in str(rows)
    assert (
        publish(lab.past, partner, kind="review", share_rating=True, review_text="Update") == review
    )
    assert client.delete(f"{base}/posts/{review['id']}", headers=visitor).status_code == 404
    assert (
        client.post(
            f"{base}/posts/{review['id']}/report", headers=visitor, json={"reason": "Fixture"}
        ).status_code
        == 200
    )
    assert client.post(f"{base}/connections/owner/block", headers=visitor).status_code == 200
    assert client.get(event_url, headers=visitor).status_code == 404
    assert client.get(f"{base}/feed", headers=visitor).json()["upcoming"] == []
    assert client.delete(f"{base}/posts/{review['id']}", headers=partner).status_code == 200
    assert client.get(f"{base}/feed", headers=visitor).json()["reviews"] == []


PREVIEW = "/v1/encore"
CLIPS = ROOT / "db/neon/migrations/20261222120000_encore_clips.sql"
FOLLOW_APPROVAL = ROOT / "db/neon/migrations/20261222130000_encore_follow_approval.sql"
INVITE_LINKS = ROOT / "db/neon/migrations/20261222140000_encore_invite_links.sql"
AURA = ROOT / "db/neon/migrations/20261222150000_encore_aura.sql"
INVITE_SHOWS = ROOT / "db/neon/migrations/20261222160000_encore_invite_shows.sql"
MESSAGES = ROOT / "db/neon/migrations/20261223120000_encore_messages.sql"
SHOW_SHARING = ROOT / "db/neon/migrations/20261223180000_encore_show_sharing.sql"
REVIEW_SHARING = ROOT / "db/neon/migrations/20261223200000_encore_review_sharing.sql"
SHOW_ALBUMS = ROOT / "db/neon/migrations/20261224120000_encore_show_albums.sql"
TASTE = ROOT / "db/neon/migrations/20261225090000_encore_taste.sql"
HELP_DESK = ROOT / "db/neon/migrations/20261221140000_encore_help_desk.sql"


@pytest.fixture
def commercial_lab(signed_lab, monkeypatch, tmp_path):
    from backend import encore_media

    lab = signed_lab
    for path in sorted((ROOT / "db/neon/migrations").glob("2026121[67]*.sql")):
        lab.db.execute(path.read_text())
    for path in sorted((ROOT / "db/neon/migrations").glob("20261220*.sql")):
        lab.db.execute(path.read_text())
    lab.db.execute(HELP_DESK.read_text())
    lab.db.execute(CLIPS.read_text())
    lab.db.execute(FOLLOW_APPROVAL.read_text())
    lab.db.execute(INVITE_LINKS.read_text())
    lab.db.execute(AURA.read_text())
    lab.db.execute(INVITE_SHOWS.read_text())
    lab.db.execute(MESSAGES.read_text())
    lab.db.execute(SHOW_SHARING.read_text())
    lab.db.execute(REVIEW_SHARING.read_text())
    lab.db.execute(SHOW_ALBUMS.read_text())
    lab.db.execute(TASTE.read_text())
    assert lab.client.get(f"{PREVIEW}/preferences", headers=lab.signed("owner")).status_code == 404
    monkeypatch.setenv("ENCORE_COMMERCIAL_ENABLED", "true")
    monkeypatch.setattr(encore_media, "MEDIA_ROOT", tmp_path / "private-media")
    for variable in (
        "ENCORE_R2_BUCKET",
        "ENCORE_R2_ACCOUNT_ID",
        "ENCORE_R2_ACCESS_KEY_ID",
        "ENCORE_R2_SECRET_ACCESS_KEY",
    ):
        monkeypatch.delenv(variable, raising=False)
    lab.headers = {}
    for name in ("owner", "partner", "visitor", "extra"):
        headers = lab.signed(name, exp=datetime.now(timezone.utc) + timedelta(minutes=5))
        result = lab.client.put("/v1/friends/profile", headers=headers, json={"handle": name})
        assert result.status_code == 200, result.text
        lab.headers[name] = headers
    return lab


def accepted_friendship(lab, first, second):
    path = "/v1/friends/connections"
    result = lab.client.post(f"{path}/{second}/request", headers=lab.headers[first])
    assert result.status_code == 200, result.text
    result = lab.client.post(f"{path}/{first}/accept", headers=lab.headers[second])
    assert result.status_code == 200, result.text


def test_preview_album_and_concert_activity_audiences(commercial_lab, monkeypatch):
    lab = commercial_lab
    owner, partner, visitor = (lab.headers[key] for key in ("owner", "partner", "visitor"))
    accepted_friendship(lab, "partner", "visitor")
    assert lab.client.get("/v1/session", headers=owner).json()["commercial_enabled"]
    album = lab.client.get("/v1/albums", headers=partner).json()["albums"][0]
    album_id = album["id"]
    catalog_art = "https://i.scdn.co/image/fixture"
    lab.db.execute("update public.albums set image_url = %s where id = %s", (catalog_art, album_id))
    lab.db.execute(
        "update public.concerts set image_url = %s where id = %s",
        ("https://example.invalid/private-concert-photo", lab.past),
    )
    review = album["reviews"][0]
    track = uuid4()
    lab.db.execute(
        """
        insert into public.album_tracks (id, album_id, spotify_track_id, title, track_number)
        values (%s, %s, 'fixtureTrack', 'Fixture track', 1)
        """,
        (track, album_id),
    )
    body = {
        "id": review["id"],
        "expected_row_version": review["row_version"],
        "status": "published",
        "overall_score": 0,
        "track_reviews": [{"id": str(uuid4()), "album_track_id": str(track), "notes": "Private"}],
    }
    payload = lab.client.put(
        f"/v1/albums/{album_id}/review",
        headers={**partner, "Idempotency-Key": str(uuid4())},
        json=body,
    )
    assert payload.status_code == 200, payload.text
    assert (
        lab.client.get("/v1/albums", headers=owner).json()["albums"][0]["reviews"][0][
            "track_reviews"
        ][0]["notes"]
        is None
    )
    assert lab.client.get("/v1/albums", headers=visitor).json()["albums"] == []

    result = lab.client.put(
        f"{PREVIEW}/albums/{album_id}/activity",
        headers=partner,
        json={"audience": "followers", "share_rating": True},
    )
    assert result.status_code == 200, result.text
    post_id = result.json()["id"]
    direct = f"{PREVIEW}/activity/{post_id}"
    assert lab.client.get(direct, headers=visitor).status_code == 404
    follow = f"{PREVIEW}/profiles/partner/follow?enabled=true"
    waiting = {"following": False, "requested": True}
    assert lab.client.put(follow, headers=visitor).json() == waiting
    assert lab.client.get(direct, headers=visitor).status_code == 404
    approve = "?approved=true"
    # Only the author can approve, and only someone who asked.
    own = f"{PREVIEW}/followers/partner{approve}"
    assert lab.client.put(own, headers=visitor).status_code == 404
    assert lab.client.put(f"{PREVIEW}/followers/extra{approve}", headers=partner).status_code == 404
    assert lab.client.get(direct, headers=visitor).status_code == 404
    answer = f"{PREVIEW}/followers/visitor"
    assert lab.client.put(f"{answer}{approve}", headers=partner).status_code == 200
    listed = lab.client.get(f"{PREVIEW}/followers", headers=partner).json()
    assert [(row["handle"], row["approved"]) for row in listed] == [("visitor", True)]
    assert lab.client.get(direct, headers=visitor).status_code == 200
    # Asking again changes nothing, and removing a follower takes access away.
    assert lab.client.put(follow, headers=visitor).json()["following"] is True
    assert lab.client.put(f"{answer}?approved=false", headers=partner).status_code == 200
    assert lab.client.get(direct, headers=visitor).status_code == 404
    assert lab.client.put(follow, headers=visitor).json() == waiting
    assert lab.client.put(f"{answer}{approve}", headers=partner).status_code == 200
    visible = lab.client.get(direct, headers=visitor)
    assert visible.status_code == 200, visible.text
    assert visible.json()["score"] == 0
    assert visible.json()["artwork_url"] == catalog_art
    assert visible.json()["review_text"] is None and visible.json()["journal_id"] is None

    path = f"{PREVIEW}/activity"
    # A review stays private only for someone who has turned automatic sharing off.
    off = lab.client.put(
        f"{PREVIEW}/social/sharing", headers=partner, json={"show_reviews": False}
    )
    assert off.status_code == 200, off.text
    diary_filters = {"include_journal": "true", "category": "concert", "limit": 1}
    own = lab.client.get(path, params=diary_filters, headers=partner).json()
    assert len(own["entries"]) == 1
    private_review = own["entries"][0]
    assert private_review["audience"] == "private"
    assert private_review["subject_id"] == str(lab.past)
    assert private_review["is_mine"] and private_review["review_text"] is None
    for actor in (owner, visitor):
        assert lab.client.get(path, params=diary_filters, headers=actor).json()["entries"] == []
        assert lab.client.get(f"{path}/{private_review['id']}", headers=actor).status_code == 404
    first = lab.client.get(path, params={"include_journal": "true", "limit": 1}, headers=partner)
    page = first.json()
    next_page = lab.client.get(
        path, params={"include_journal": "true", **page["cursor"]}, headers=partner
    ).json()
    assert {item["id"] for item in page["entries"] + next_page["entries"]} == {
        private_review["id"],
        post_id,
    }

    concert = lab.client.post(
        f"/v1/friends/concerts/{lab.past}/posts",
        headers=partner,
        json={"kind": "review", "share_rating": True},
    )
    assert concert.status_code == 200, concert.text
    shared_only = lab.client.get(path, params=diary_filters, headers=partner).json()
    assert [entry["id"] for entry in shared_only["entries"]] == [concert.json()["id"]]

    concert_post = lab.client.get(
        f"{PREVIEW}/activity/{concert.json()['id']}", headers=visitor
    ).json()
    assert concert_post["artwork_url"] is None
    activity = lab.client.get(f"{PREVIEW}/activity?limit=1", headers=visitor).json()
    assert len(activity["entries"]) == 1
    assert (
        lab.client.get(f"{PREVIEW}/activity", params=activity["cursor"], headers=visitor).json()[
            "entries"
        ][0]["id"]
        == post_id
    )
    assert lab.client.get(f"{PREVIEW}/popular", headers=visitor).json() == []
    assert (
        lab.client.put(
            f"{PREVIEW}/favorites/track/{track}?enabled=true", headers=partner
        ).status_code
        == 200
    )
    assert len(lab.client.get(f"{PREVIEW}/favorites", headers=partner).json()["track"]) == 1
    assert lab.client.get(f"{PREVIEW}/favorites", headers=owner).json()["track"] == []

    assert (
        lab.client.put(
            f"{direct}/report", headers=visitor, json={"reason": "Fixture report"}
        ).status_code
        == 200
    )
    assert lab.client.get(f"{PREVIEW}/moderation", headers=visitor).status_code == 404
    monkeypatch.setenv("ENCORE_MODERATOR_IDS", str(lab.subjects["owner"]))
    assert lab.client.get(f"{PREVIEW}/moderation", headers=owner).json()[0]["subject_id"] == post_id
    assert lab.client.get(f"{PREVIEW}/pilot-summary", headers=owner).json()["invites_used"] == 4
    assert (
        lab.client.post("/v1/friends/connections/partner/block", headers=visitor).status_code == 200
    )
    assert lab.client.get(direct, headers=visitor).status_code == 404
    # Unblocking does not quietly bring the follow back.
    assert lab.client.post("/v1/friends/connections/partner/unblock", headers=visitor).is_success
    assert lab.client.get(direct, headers=visitor).status_code == 404
    assert lab.client.delete(direct, headers=partner).status_code == 200
    assert lab.client.get(direct, headers=partner).status_code == 404
    assert lab.client.get(f"{PREVIEW}/account-export", headers=visitor).json()["album_posts"] == []


def test_closure_request_is_private_reversible_and_idempotent(commercial_lab, monkeypatch):
    lab = commercial_lab
    owner, partner = (lab.headers[name] for name in ("owner", "partner"))
    path = f"{PREVIEW}/account-closure"
    queue = f"{PREVIEW}/moderation/account-closures"
    assert lab.client.get(path).status_code == 401
    assert lab.client.get(path, headers=owner).json() == {"requested_at": None}
    assert lab.client.post(path, headers=owner, json={"confirmation": "Yes"}).status_code == 422
    confirmation = {"confirmation": "Close my account"}
    assert (
        lab.client.post(
            path, headers=owner, json={**confirmation, "member_id": str(lab.subjects["partner"])}
        ).status_code
        == 422
    )
    response = lab.client.post(path, headers=owner, json=confirmation)
    assert response.status_code == 200, response.text
    request = response.json()
    assert request["requested_at"]
    assert lab.client.post(path, headers=owner, json=confirmation).json() == request
    assert lab.client.get(path, headers=partner).json() == {"requested_at": None}
    assert lab.client.delete(path, headers=partner).json() == {"requested_at": None}
    assert lab.client.get(path, headers=owner).json() == request
    assert lab.client.get("/v1/library", headers=owner).status_code == 200
    assert lab.client.get(queue, headers=partner).status_code == 404
    monkeypatch.setenv("ENCORE_MODERATOR_IDS", str(lab.subjects["partner"]))
    assert lab.client.get(queue, headers=partner).json() == [
        {"member_id": str(lab.subjects["owner"]), **request}
    ]
    assert lab.client.get(f"{PREVIEW}/account-export", headers=owner).json()["account_closure"]
    assert lab.client.delete(path, headers=owner).json() == {"requested_at": None}
    assert lab.client.get(queue, headers=partner).json() == []


def test_private_profile_lookup_uses_handle_until_opt_in(commercial_lab):
    lab = commercial_lab
    owner, viewer = (lab.headers[name] for name in ("owner", "visitor"))
    prefs = f"{PREVIEW}/preferences"
    profile = f"{PREVIEW}/profiles/owner"
    assert lab.client.put(
        prefs,
        headers=owner,
        json={"profile_name": "Custom name", "favorite_artists": ["Private fixture artist"]},
    ).is_success
    private = lab.client.get(profile, headers=viewer).json()
    assert private["display_name"] == "owner"
    assert private["metro"] is None and private["favorite_artists"] == []
    assert lab.client.put(
        prefs,
        headers=owner,
        json={
            "profile_name": "Custom name",
            "favorite_artists": ["Fixture artist"],
            "metro": "Toronto",
            "show_profile": True,
        },
    ).is_success
    visible = lab.client.get(profile, headers=viewer).json()
    assert visible["display_name"] == "Custom name"
    assert visible["metro"] == "Toronto" and visible["favorite_artists"] == ["Fixture artist"]


def test_room_and_media_abuse_limits_are_separate(commercial_lab, monkeypatch):
    from backend.encore_request_limits import REQUESTS_PER_MINUTE

    lab = commercial_lab
    owner, visitor = (lab.headers[name] for name in ("owner", "visitor"))
    monkeypatch.setitem(REQUESTS_PER_MINUTE, "message", 1)
    monkeypatch.setitem(REQUESTS_PER_MINUTE, "report", 1)
    monkeypatch.setitem(REQUESTS_PER_MINUTE, "discovery", 1)
    accepted_friendship(lab, "owner", "visitor")
    base = f"{PREVIEW}/groups"
    created = lab.client.post(
        base, headers=owner, json={"kind": "concert", "concert_id": str(lab.future)}
    )
    assert created.is_success, created.text
    room = f"{base}/{created.json()['id']}"
    assert lab.client.post(f"{room}/members", headers=owner, json={"handle": "visitor"}).is_success
    message = lab.client.post(f"{room}/messages", headers=owner, json={"body": "Fixture"})
    assert message.is_success, message.text
    blocked_message = lab.client.post(f"{room}/messages", headers=owner, json={"body": "Second"})
    assert blocked_message.status_code == 429 and blocked_message.headers["retry-after"]
    assert lab.client.post(f"{room}/messages", headers=visitor, json={"body": "Reply"}).is_success
    item = lab.client.get(room, headers=visitor).json()["messages"][0]
    report = lab.client.post(
        f"{room}/messages/{item['id']}/report", headers=visitor, json={"reason": "Fixture reason"}
    )
    assert report.is_success, report.text
    blocked_report = lab.client.post(
        f"{PREVIEW}/media/{uuid4()}/report", headers=visitor, json={"reason": "Fixture reason"}
    )
    assert blocked_report.status_code == 429
    assert lab.client.get(f"{PREVIEW}/discover", headers=visitor).is_success
    assert lab.client.get(f"{PREVIEW}/discover", headers=visitor).status_code == 429


def test_preview_csv_duplicate_likely_and_undo(commercial_lab):
    lab = commercial_lab
    owner, visitor = lab.headers["owner"], lab.headers["visitor"]
    path = f"{PREVIEW}/import"
    day = (date.today() - timedelta(days=10)).isoformat()
    csv_text = (
        "artist,date,venue,source_id\n"
        f"Fixture past,{day},Different venue,\n"
        "Example Act,2026-01-01T00:30:00+14:00,Example Venue,nightA\n"
        "Example Act,2026-01-01,Example Venue,nightB\n"
        "Example Act,2026-01-01,Example Venue,nightB\n"
        "Invalid,not-a-date,Example Venue,\n"
    )
    body = {
        "csv_text": csv_text,
        "source_timezone": "Pacific/Kiritimati",
        "mappings": {key: key for key in ("artist", "date", "venue", "source_id")},
    }
    first = lab.client.post(f"{path}/preview", headers=owner, json=body)
    assert first.status_code == 200, first.text
    preview_id = first.json()["import_id"]
    assert first.json()["counts"] == {
        "exact": 0,
        "likely": 1,
        "unmatched": 2,
        "duplicate": 1,
        "needs": 1,
        "skipped": 0,
    }
    assert (
        lab.client.post(
            f"{path}/commit", headers=visitor, json={"import_id": preview_id}
        ).status_code
        == 404
    )
    second = lab.client.post(f"{path}/preview", headers=owner, json=body).json()
    commit = lab.client.post(f"{path}/commit", headers=owner, json={"import_id": preview_id})
    assert commit.status_code == 200, commit.text
    assert (commit.json()["imported"], commit.json()["skipped"]) == (2, 3)
    assert lab.client.post(f"{path}/commit", headers=owner, json={"import_id": preview_id}).json()[
        "replayed"
    ]
    another = lab.client.post(
        f"{path}/commit", headers=owner, json={"import_id": second["import_id"]}
    )
    assert another.status_code == 200, another.text
    assert another.json()["imported"] == 0
    rows = lab.client.get("/v1/library", headers=owner).json()["concerts"]
    assert [r["date"] for r in rows if r["artist"] == "Example Act"] == ["2026-01-01"] * 2
    undone = lab.client.post(f"{path}/undo", headers=owner, json={"import_id": preview_id})
    assert undone.status_code == 200, undone.text
    assert undone.json() == {"undone": 2, "kept": 0}
    assert lab.client.get("/v1/library", headers=visitor).json()["concerts"] == []


def test_preview_rooms_scores_mute_and_chat_revocation(commercial_lab, monkeypatch):
    lab = commercial_lab
    owner, partner, visitor = (lab.headers[key] for key in ("owner", "partner", "visitor"))
    accepted_friendship(lab, "owner", "visitor")
    accepted_friendship(lab, "owner", "partner")
    album = lab.client.get("/v1/albums", headers=owner).json()["albums"][0]["id"]
    base = f"{PREVIEW}/groups"
    assert lab.client.get(f"{base}/chats", headers=owner).status_code == 404
    result = lab.client.post(base, headers=owner, json={"kind": "album", "album_id": album})
    assert result.status_code == 200, result.text
    path = f"{base}/{result.json()['id']}"
    assert lab.client.get(path, headers=visitor).status_code == 404
    for name in ("visitor", "partner"):
        invited = lab.client.post(f"{path}/members", headers=owner, json={"handle": name})
        assert invited.status_code == 200, invited.text
    assert "album_id" not in lab.client.get(path, headers=visitor).json()["room"]
    assert (
        lab.client.put(
            f"{path}/listening",
            headers=owner,
            json={
                "timezone": "America/Toronto",
                "scheduled_local": "2027-03-14T02:30",
                "links": [],
            },
        ).status_code
        == 422
    )
    listen = lab.client.put(
        f"{path}/listening",
        headers=owner,
        json={
            "timezone": "America/Toronto",
            "scheduled_local": "2027-03-14T19:30",
            "links": ["https://open.spotify.com/album/example"],
        },
    )
    assert listen.status_code == 200, listen.text
    starts = lab.client.get(path, headers=visitor).json()["details"]["listening_start"]
    assert datetime.fromisoformat(starts) == datetime(2027, 3, 14, 23, 30, tzinfo=timezone.utc)
    assert lab.client.post(f"{path}/score", headers=owner, json={"score": 0}).status_code == 200
    assert lab.client.get(path, headers=visitor).json()["scores"] == []
    assert lab.client.post(f"{path}/score", headers=visitor, json={"score": 8}).status_code == 200
    scores = lab.client.get(path, headers=visitor).json()["scores"]
    assert {float(item["score"]) for item in scores} == {0, 8}
    assert lab.client.post(f"{path}/reveal", headers=owner).status_code == 200
    assert lab.client.post(f"{path}/score", headers=partner, json={"score": 9}).status_code == 409
    assert (
        lab.client.post(f"{path}/messages", headers=owner, json={"body": "Group note"}).status_code
        == 200
    )
    visitor_id = lab.subjects["visitor"]
    assert lab.client.post(f"{path}/members/{visitor_id}/mute", headers=visitor).status_code == 200
    assert lab.client.get(path, headers=visitor).json()["messages"] == []

    concert = lab.client.post(
        base, headers=owner, json={"kind": "concert", "concert_id": str(lab.future)}
    )
    assert concert.status_code == 200, concert.text
    concert_room = f"{base}/{concert.json()['id']}"
    assert (
        lab.client.post(
            f"{concert_room}/members", headers=owner, json={"handle": "visitor"}
        ).status_code
        == 200
    )
    poll = {"question": "Where should we meet?", "options": ["West gate", "East gate"]}
    assert lab.client.put(f"{concert_room}/poll", headers=owner, json=poll).status_code == 200
    assert (
        lab.client.post(
            f"{concert_room}/poll/vote", headers=visitor, json={"option_index": 1}
        ).status_code
        == 200
    )
    assert lab.client.put(f"{concert_room}/poll", headers=owner, json=poll).status_code == 200
    assert lab.client.get(concert_room, headers=owner).json()["poll"]["tallies"] == [0, 1]
    assert (
        lab.client.put(
            f"{concert_room}/rsvp", headers=visitor, json={"status": "going"}
        ).status_code
        == 200
    )

    monkeypatch.setenv("ENCORE_GROUP_CHAT_ENABLED", "true")
    named = lab.client.post(
        f"{base}/chats",
        headers=owner,
        json={"name": "Fixture chat", "handles": ["visitor", "partner"]},
    )
    assert named.status_code == 200, named.text
    assert lab.client.get(f"{base}/chats/{named.json()['id']}", headers=visitor).status_code == 200
    response = lab.client.post(f"{base}/chats/direct/visitor", headers=owner)
    assert response.status_code == 200, response.text
    chat = f"{base}/chats/{response.json()['id']}"
    assert lab.client.get(chat, headers=partner).status_code == 404
    assert lab.client.get(chat, headers=visitor).status_code == 200
    assert (
        lab.client.post("/v1/friends/connections/visitor/block", headers=owner).status_code == 200
    )
    assert lab.client.get(chat, headers=visitor).status_code == 404
    assert lab.client.get(f"{base}/chats", headers=visitor).json() == []
    assert lab.client.post(f"{path}/members/{visitor_id}/remove", headers=owner).status_code == 200
    assert lab.client.get(path, headers=visitor).status_code == 404
    assert lab.client.get(path, headers=owner).status_code == 200


def test_concert_room_rescheduling_needs_host_confirmation(commercial_lab):
    lab = commercial_lab
    owner, friend, stranger = (lab.headers[k] for k in ("owner", "visitor", "extra"))
    accepted_friendship(lab, "owner", "visitor")
    base = f"{PREVIEW}/groups"
    created = lab.client.post(
        base, headers=owner, json={"kind": "concert", "concert_id": str(lab.future)}
    )
    assert created.status_code == 200, created.text
    room = f"{base}/{created.json()['id']}"
    assert lab.client.post(f"{room}/members", headers=owner, json={"handle": "visitor"}).is_success
    assert lab.client.put(f"{room}/rsvp", headers=friend, json={"status": "going"}).is_success
    assert lab.client.put(
        f"{room}/poll", headers=owner, json={"question": "Meet where?", "options": ["East", "West"]}
    ).is_success
    assert lab.client.put(
        f"{room}/meetup", headers=owner, json={"details": "At the old venue"}
    ).is_success

    new_date = date.today() + timedelta(days=44)
    lab.db.execute(
        "update public.concerts set concert_date=%s, venue=%s, "
        "row_version=row_version+1 where id=%s",
        (new_date, "Unshared venue", lab.future),
    )
    visible = lab.client.get(room, headers=friend).json()
    assert visible["room"]["schedule_status"] == "changed"
    assert "Unshared venue" not in str(visible)
    assert visible["poll"] is None and visible["details"]["meetup_note"] is None
    assert all(row["rsvp"] is None for row in visible["members"])
    assert lab.client.get(base, headers=friend).json()[0]["schedule_status"] == "changed"
    assert lab.client.get(room, headers=stranger).status_code == 404
    assert (
        lab.client.put(f"{room}/rsvp", headers=friend, json={"status": "going"}).status_code == 409
    )
    assert lab.client.put(f"{room}/rsvp", headers=friend, json={"status": "pass"}).is_success

    update = lab.client.get(room, headers=owner).json()["schedule_update"]
    assert update["venue"] == "Unshared venue" and update["concert_date"] == new_date.isoformat()
    payload = {"revision": update["revision"]}
    assert (
        lab.client.post(f"{room}/schedule/confirm", headers=friend, json=payload).status_code == 403
    )
    assert (
        lab.client.post(
            f"{room}/schedule/confirm", headers=owner, json={"revision": update["revision"] + 1}
        ).status_code
        == 409
    )
    result = lab.client.post(f"{room}/schedule/confirm", headers=owner, json=payload)
    assert result.is_success, result.text
    visible = lab.client.get(room, headers=friend).json()
    assert (
        visible["room"]["schedule_status"] == "current"
        and visible["room"]["venue"] == "Unshared venue"
    )
    assert all(row["rsvp"] is None for row in visible["members"])
    assert lab.client.put(f"{room}/rsvp", headers=friend, json={"status": "going"}).is_success
    assert lab.client.post(f"{room}/schedule/confirm", headers=owner, json=payload).is_success
    visible = lab.client.get(room, headers=friend).json()
    assert any(row["rsvp"] == "going" for row in visible["members"])

    lab.db.execute("update public.concerts set status='Cancelled' where id=%s", (lab.future,))
    assert lab.client.get(room, headers=friend).json()["room"]["schedule_status"] == "cancelled"
    assert (
        lab.client.put(f"{room}/rsvp", headers=friend, json={"status": "going"}).status_code == 409
    )
    assert (
        lab.client.post(f"{room}/schedule/confirm", headers=owner, json=payload).status_code == 409
    )


@pytest.mark.parametrize("kind", ["room", "chat"])
def test_group_message_history_pages_preserve_access(commercial_lab, monkeypatch, kind):
    lab = commercial_lab
    owner, visitor = (lab.headers[name] for name in ("owner", "visitor"))
    accepted_friendship(lab, "owner", "visitor")
    base = f"{PREVIEW}/groups"
    if kind == "room":
        created = lab.client.post(
            base, headers=owner, json={"kind": "concert", "concert_id": str(lab.future)}
        )
        assert created.is_success, created.text
        detail = f"{base}/{created.json()['id']}"
        assert lab.client.post(
            f"{detail}/members", headers=owner, json={"handle": "visitor"}
        ).is_success
        insert = (
            "insert into public.encore_room_messages (id, room_id, member_id, body, created_at) "
            "values (%s, %s, %s, 'Fixture', %s)"
        )
    else:
        monkeypatch.setenv("ENCORE_GROUP_CHAT_ENABLED", "true")
        created = lab.client.post(
            f"{base}/chats", headers=owner, json={"name": "Fixture", "handles": ["visitor"]}
        )
        assert created.is_success, created.text
        detail = f"{base}/chats/{created.json()['id']}"
        insert = (
            "insert into public.encore_chat_messages (id, chat_id, member_id, body, created_at) "
            "values (%s, %s, %s, 'Fixture', %s)"
        )
    ids = sorted(uuid4() for _ in range(103))
    same_time = datetime.now(timezone.utc)
    with lab.db.cursor() as cur:
        cur.executemany(
            insert, [(mid, created.json()["id"], lab.subjects["owner"], same_time) for mid in ids]
        )
    fresh = lab.client.get(detail, headers=visitor)
    assert fresh.is_success, fresh.text
    page = fresh.json()
    assert len(page["messages"]) == 100
    assert [row["id"] for row in page["messages"]] == [str(mid) for mid in ids[3:]]
    cursor = page["older_messages"]
    older = lab.client.get(detail, params=cursor, headers=visitor).json()
    assert older["older_messages"] is None
    assert [row["id"] for row in older["messages"]] == [str(mid) for mid in ids[:3]]
    assert (
        lab.client.get(
            detail, headers=visitor, params={"before": same_time.isoformat()}
        ).status_code
        == 422
    )
    assert lab.client.post(
        f"{detail}/members/{lab.subjects['visitor']}/mute", headers=visitor
    ).is_success
    muted = lab.client.get(detail, params=cursor, headers=visitor).json()
    assert muted["messages"] == [] and muted["older_messages"] is None
    assert lab.client.post("/v1/friends/connections/visitor/block", headers=owner).is_success
    assert lab.client.get(detail, params=cursor, headers=visitor).status_code == 404


def test_preview_media_authorization_and_sanitization(commercial_lab, monkeypatch):
    from io import BytesIO

    from PIL import Image

    lab = commercial_lab
    owner, partner, visitor = (lab.headers[key] for key in ("owner", "partner", "visitor"))
    accepted_friendship(lab, "owner", "visitor")
    base = f"{PREVIEW}/media"
    caps = lab.client.get(f"{base}/capabilities", headers=owner).json()
    assert caps["recaps"] and not caps["seat_views"] and not caps["clips"]
    photo = BytesIO()
    exif = Image.Exif()
    exif[315] = "Test private metadata"
    Image.new("RGB", (32, 18), "blue").save(photo, format="JPEG", exif=exif)
    fields = {"concert_id": str(lab.past), "caption": "Fixture photo", "consent": "true"}
    files = {"upload": ("photo.jpg", photo.getvalue(), "image/jpeg")}
    response = lab.client.post(f"{base}/recaps", headers=owner, data=fields, files=files)
    assert response.status_code == 200, response.text
    media_id = response.json()["id"]
    content = f"{base}/{media_id}/content"
    assert lab.client.get(content, headers=visitor).status_code == 404
    assert lab.client.get(content, headers=partner).status_code == 404
    assert (
        lab.client.put(
            f"{base}/{media_id}/audience", headers=owner, json={"audience": "friends"}
        ).status_code
        == 200
    )
    image = lab.client.get(content, headers=visitor)
    assert image.status_code == 200, image.text
    assert image.headers["cache-control"] == "private, no-store"
    assert image.headers["x-content-type-options"] == "nosniff"
    assert not Image.open(BytesIO(image.content)).getexif()
    assert lab.client.get(base, headers=visitor).json()[0]["concert_id"] is None
    assert image.headers["x-frame-options"] == "DENY"
    assert "noindex" in image.headers["x-robots-tag"]
    assert (
        lab.client.post("/v1/friends/connections/owner/block", headers=visitor).status_code == 200
    )
    assert lab.client.get(content, headers=visitor).status_code == 404

    home = lab.client.get("/v1/session", headers=owner).json()["library_id"]
    monkeypatch.setenv("ENCORE_HOUSEHOLD_LIBRARY_ID", home)
    monkeypatch.setenv("ENCORE_SEAT_VIEWS_ENABLED", "true")
    assert lab.client.get(f"{base}/capabilities", headers=partner).json()["seat_views"]
    assert not lab.client.get(f"{base}/capabilities", headers=visitor).json()["seat_views"]
    seat = lab.client.post(
        f"{base}/seat-views",
        headers=partner,
        data={
            **fields,
            "venue": "Fixture theatre",
            "section": "Carefully identified",
            "configuration": "End stage",
        },
        files=files,
    )
    assert seat.status_code == 200, seat.text
    seat_id = seat.json()["id"]
    review = f"{base}/seat-views/{seat_id}/review/approve"
    assert lab.client.post(review, headers=partner).status_code == 404
    assert lab.client.post(review, headers=owner).status_code == 200
    assert lab.client.get(f"{base}/{seat_id}/content", headers=owner).status_code == 200
    assert lab.client.get(f"{base}/{seat_id}/content", headers=visitor).status_code == 404
    assert lab.client.delete(f"{base}/{media_id}", headers=owner).status_code == 200
    assert lab.client.get(content, headers=owner).status_code == 404


def test_profile_photos_are_private_and_replaceable(commercial_lab):
    from io import BytesIO

    from PIL import Image

    lab = commercial_lab
    owner, partner, visitor = (lab.headers[key] for key in ("owner", "partner", "visitor"))
    path = f"{PREVIEW}/media/profile-photos"
    media = f"{PREVIEW}/media"
    assert lab.client.get(path, headers=partner).json()["available"] is False
    assert lab.client.get(media, headers=partner).status_code == 200
    migration = ROOT / "db/neon/migrations/20261221120000_encore_profile_photos.sql"
    lab.db.execute(migration.read_text())
    accepted_friendship(lab, "partner", "visitor")

    photo = BytesIO()
    metadata = Image.Exif()
    metadata[315] = "Private fixture metadata"
    Image.new("RGB", (60, 25), "orange").save(photo, "JPEG", exif=metadata)
    files = {"upload": ("profile.jpg", photo.getvalue(), "image/jpeg")}
    upload = lab.client.post(f"{path}/banner", headers=partner, files=files)
    assert upload.status_code == 200, upload.text
    original = upload.json()["id"]
    original_content = f"{media}/{original}/content"
    saved = lab.client.get(path, headers=partner).json()
    assert saved == {"avatar": None, "banner": original, "available": True}
    assert lab.client.get(path, headers=owner).json()["banner"] is None
    assert lab.client.get(path, headers=visitor).json()["banner"] is None
    image = lab.client.get(original_content, headers=partner)
    assert image.status_code == 200, image.text
    assert image.headers["cache-control"] == "private, no-store"
    assert not Image.open(BytesIO(image.content)).getexif()
    assert lab.client.get(original_content, headers=owner).status_code == 404
    assert lab.client.get(original_content, headers=visitor).status_code == 404
    assert lab.client.get(media, headers=partner).json() == []
    assert (
        lab.client.put(
            f"{media}/{original}/audience", headers=partner, json={"audience": "friends"}
        ).status_code
        == 404
    )
    assert lab.client.delete(f"{media}/{original}", headers=partner).status_code == 404

    replacement = lab.client.post(f"{path}/banner", headers=partner, files=files)
    assert replacement.status_code == 200, replacement.text
    replacement_id = replacement.json()["id"]
    assert lab.client.get(original_content, headers=partner).status_code == 404
    assert lab.client.get(path, headers=partner).json()["banner"] == replacement_id
    assert lab.client.delete(f"{path}/banner", headers=visitor).json()["removed"] is False
    assert lab.client.get(path, headers=partner).json()["banner"] == replacement_id
    assert lab.client.delete(f"{path}/banner", headers=partner).json()["removed"] is True
    assert lab.client.get(f"{media}/{replacement_id}/content", headers=partner).status_code == 404
    assert lab.client.get(path, headers=partner).json()["banner"] is None


def test_encore_photo_r2_private_access_and_quota(commercial_lab, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO

    from botocore.exceptions import ClientError
    from PIL import Image

    from backend import encore_media, encore_photo_storage

    lab = commercial_lab
    owner, partner = (lab.headers[name] for name in ("owner", "partner"))
    base = f"{PREVIEW}/media"
    for key, value in (
        ("ENCORE_R2_ACCOUNT_ID", "a" * 32),
        ("ENCORE_R2_ACCESS_KEY_ID", "test-key"),
        ("ENCORE_R2_SECRET_ACCESS_KEY", "test-secret"),
        ("VERCEL", "1"),
    ):
        monkeypatch.setenv(key, value)

    objects = {}
    deleted_keys = []

    def put_object(*, Bucket, Key, Body, ContentType, CacheControl):
        assert Bucket == "encore-photos" and Key.startswith("photos/")
        assert ContentType == "image/jpeg" and CacheControl == "private, no-store"
        objects[Key] = Body

    def get_object(*, Bucket, Key):
        assert Bucket == "encore-photos"
        return {"ContentLength": len(objects[Key]), "Body": BytesIO(objects[Key])}

    def delete_object(*, Bucket, Key):
        assert Bucket == "encore-photos"
        deleted_keys.append(Key)
        objects.pop(Key, None)

    store = SimpleNamespace(
        put_object=put_object, get_object=get_object, delete_object=delete_object
    )

    def client(account, key, secret):
        assert (account, key, secret) == ("a" * 32, "test-key", "test-secret")
        return store

    monkeypatch.setattr(encore_photo_storage, "_client", client)
    cap = lab.client.get(f"{base}/capabilities", headers=owner).json()
    assert cap["storage_mode"] == "cloudflare-r2"
    assert cap["concert_bytes"] == 100_000_000 and cap["account_bytes"] == 1_000_000_000
    assert cap["photo_upload_bytes"] == 4_000_000
    assert not cap["clips"]

    oversized = lab.client.post(
        f"{base}/recaps",
        headers={**owner, "Content-Length": "4064001"},
        data={"consent": "true"},
    )
    assert oversized.status_code == 413

    source = BytesIO()
    exif = Image.Exif()
    exif[315] = "Private test metadata"
    Image.new("RGB", (2000, 1000), "orange").save(source, "JPEG", exif=exif)
    files = {"upload": ("photo.jpg", source.getvalue(), "image/jpeg")}
    fields = {"concert_id": str(lab.past), "consent": "true", "quality": "compact"}

    def upload(headers, data=fields):
        return lab.client.post(f"{base}/recaps", headers=headers, data=data, files=files)

    monkeypatch.setenv("ENCORE_R2_SECRET_ACCESS_KEY", "")
    assert upload(owner).status_code == 503
    monkeypatch.setenv("ENCORE_R2_SECRET_ACCESS_KEY", "test-secret")
    saved = upload(owner)
    assert saved.status_code == 200, saved.text
    item = saved.json()
    assert item["size_bytes"] < len(source.getvalue())
    assert "storage_key" not in item
    size = item["size_bytes"]
    key = f"photos/{item['id'].replace('-', '')}.jpg"
    assert set(objects) == {key}
    assert not encore_media.MEDIA_ROOT.exists()
    stored_bucket = lab.db.execute(
        "select storage_bucket from public.encore_media where id = %s", (item["id"],)
    ).fetchone()[0]
    assert stored_bucket == "encore-photos"
    monkeypatch.setenv("ENCORE_R2_BUCKET", "photography")
    assert upload(owner).status_code == 503
    monkeypatch.setenv("ENCORE_R2_BUCKET", "encore-friends-preview-photos")
    assert lab.client.get(f"{base}/{item['id']}/content", headers=owner).status_code == 503
    assert lab.client.delete(f"{base}/{item['id']}", headers=owner).status_code == 503
    assert set(objects) == {key}
    monkeypatch.delenv("ENCORE_R2_BUCKET")

    content_path = f"{base}/{item['id']}/content"
    assert lab.client.get(content_path, headers=partner).status_code == 404
    monkeypatch.setattr(encore_media, "CONCERT_QUOTA_BYTES", size)
    downloaded = lab.client.get(content_path, headers=owner)
    assert downloaded.status_code == 200
    assert len(downloaded.content) == size
    with Image.open(BytesIO(downloaded.content)) as image:
        assert image.size == (1600, 800)
        assert not image.getexif()
    assert lab.client.get(content_path, headers=owner).status_code == 429
    lab.db.execute("update public.encore_media_download_usage set usage_day = usage_day - 1")
    assert lab.client.get(content_path, headers=owner).status_code == 200

    assert upload(partner).status_code == 413  # Concert storage is shared across contributors.
    monkeypatch.setattr(encore_media, "ACCOUNT_QUOTA_BYTES", size)
    assert upload(owner, {**fields, "concert_id": str(lab.future)}).status_code == 413

    # Competing uploads cannot both use the same remaining concert quota.
    monkeypatch.setattr(encore_media, "ACCOUNT_QUOTA_BYTES", size * 3)
    monkeypatch.setattr(encore_media, "CONCERT_QUOTA_BYTES", size * 2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = sorted(pool.map(lambda headers: upload(headers).status_code, (owner, partner)))
    assert codes == [200, 413]
    assert len(objects) == 2

    def fail_delete(**kwargs):
        raise ClientError({"Error": {"Code": "InternalError"}}, "DeleteObject")

    monkeypatch.setattr(store, "delete_object", fail_delete)
    assert lab.client.delete(f"{base}/{item['id']}", headers=owner).status_code == 503
    monkeypatch.setattr(store, "delete_object", delete_object)
    assert lab.client.get(content_path, headers=owner).status_code == 200
    assert lab.client.delete(f"{base}/{item['id']}", headers=owner).status_code == 200
    assert deleted_keys == [key]
    assert key not in objects
    assert lab.client.get(content_path, headers=owner).status_code == 404


def test_encore_media_limits_attempts_across_accounts_and_routes(commercial_lab, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO

    from PIL import Image

    from backend.encore_request_limits import REQUESTS_PER_MINUTE

    lab = commercial_lab
    owner, visitor = (lab.headers[name] for name in ("owner", "visitor"))
    monkeypatch.setitem(REQUESTS_PER_MINUTE, "upload", 2)
    monkeypatch.setitem(REQUESTS_PER_MINUTE, "download", 2)
    base = f"{PREVIEW}/media"
    photo = BytesIO()
    Image.new("RGB", (24, 24), "blue").save(photo, "JPEG")
    fields = {"concert_id": str(lab.past), "consent": "true"}
    file = {"upload": ("small.jpg", photo.getvalue(), "image/jpeg")}

    no_session = lab.client.post(f"{base}/recaps", data=fields, files=file)
    assert no_session.status_code == 401
    saved = lab.client.post(f"{base}/recaps", headers=owner, data=fields, files=file)
    assert saved.status_code == 200, saved.text
    invalid = lab.client.post(
        f"{base}/recaps",
        headers=owner,
        data=fields,
        files={"upload": ("broken.jpg", b"invalid photo", "image/jpeg")},
    )
    assert invalid.status_code == 415

    # This payload would fail multipart/form validation if it reached that stage.
    blocked = lab.client.post(
        f"{base}/seat-views",
        headers={**owner, "Content-Type": "multipart/form-data"},
        content=b"not multipart",
    )
    assert blocked.status_code == 429
    assert 1 <= int(blocked.headers["retry-after"]) <= 60

    content = f"{base}/{saved.json()['id']}/content"
    assert lab.client.get(content).status_code == 401
    # Rejected probes must count for the signed-in visitor without spending the owner's allowance.
    assert lab.client.get(content, headers=visitor).status_code == 404
    assert lab.client.get(content, headers=visitor).status_code == 404
    assert lab.client.get(content, headers=visitor).status_code == 429
    with ThreadPoolExecutor(max_workers=3) as pool:
        codes = list(
            pool.map(lambda _: lab.client.get(content, headers=owner).status_code, range(3))
        )
    assert sorted(codes) == [200, 200, 429]

    lab.db.execute(
        """
        update public.encore_request_limits
        set window_start = window_start - interval '1 minute'
        where member_id = %s
        """,
        (lab.subjects["owner"],),
    )
    assert lab.client.get(content, headers=owner).status_code == 200
    assert (
        lab.client.post(f"{base}/recaps", headers=owner, data=fields, files=file).status_code == 200
    )


def _upload_budget_photo(lab, account, concert_id):
    from io import BytesIO

    from PIL import Image

    photo = BytesIO()
    Image.new("RGB", (32, 32), "green").save(photo, "JPEG")
    return lab.client.post(
        f"{PREVIEW}/media/recaps",
        headers=lab.headers[account],
        data={"concert_id": str(concert_id), "consent": "true"},
        files={"upload": ("budget.jpg", photo.getvalue(), "image/jpeg")},
    )


def test_encore_deployment_storage_budget_cross_accounts(commercial_lab, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    from backend import encore_media

    lab = commercial_lab
    first = _upload_budget_photo(lab, "owner", lab.past)
    assert first.status_code == 200
    size = first.json()["size_bytes"]
    monkeypatch.setattr(encore_media, "DEPLOYMENT_STORAGE_LIMIT_BYTES", size * 2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        owner = pool.submit(_upload_budget_photo, lab, "owner", lab.future)
        partner = pool.submit(_upload_budget_photo, lab, "partner", lab.past)
        results = {"owner": owner.result(), "partner": partner.result()}
    assert sorted(result.status_code for result in results.values()) == [200, 413]
    blocked = next(account for account, result in results.items() if result.status_code == 413)
    assert "storage is full" in results[blocked].json()["detail"]

    removal = lab.client.delete(
        f"{PREVIEW}/media/{first.json()['id']}", headers=lab.headers["owner"]
    )
    assert removal.status_code == 200
    assert _upload_budget_photo(lab, blocked, lab.past).status_code == 200


def test_encore_deployment_daily_download_budget_cross_accounts(commercial_lab, monkeypatch):
    from backend import encore_media

    lab = commercial_lab
    owner = _upload_budget_photo(lab, "owner", lab.past)
    partner = _upload_budget_photo(lab, "partner", lab.future)
    assert owner.status_code == partner.status_code == 200
    monkeypatch.setattr(
        encore_media, "DEPLOYMENT_DAILY_DOWNLOAD_LIMIT_BYTES", owner.json()["size_bytes"]
    )
    owner_path = f"{PREVIEW}/media/{owner.json()['id']}/content"
    partner_path = f"{PREVIEW}/media/{partner.json()['id']}/content"
    assert lab.client.get(owner_path, headers=lab.headers["owner"]).status_code == 200
    blocked = lab.client.get(partner_path, headers=lab.headers["partner"])
    assert blocked.status_code == 429
    assert "daily media limit" in blocked.json()["detail"]
    lab.db.execute("update public.encore_media_download_usage set usage_day = usage_day - 1")
    assert lab.client.get(partner_path, headers=lab.headers["partner"]).status_code == 200


def test_encore_deployment_upload_request_limit_cross_accounts(commercial_lab, monkeypatch):
    from backend.encore_request_limits import DEPLOYMENT_MEDIA_REQUESTS_PER_MINUTE

    lab = commercial_lab
    monkeypatch.setitem(DEPLOYMENT_MEDIA_REQUESTS_PER_MINUTE, "upload", 1)
    assert _upload_budget_photo(lab, "owner", lab.past).status_code == 200
    blocked = _upload_budget_photo(lab, "partner", lab.future)
    assert blocked.status_code == 429
    assert 1 <= int(blocked.headers["retry-after"]) <= 60
    lab.db.execute(
        "update public.encore_media_transfer_request_limits "
        "set window_start = window_start - interval '1 minute' where operation = 'upload'"
    )
    assert _upload_budget_photo(lab, "partner", lab.future).status_code == 200


def test_encore_clips_upload_privacy_and_removal(commercial_lab, monkeypatch):
    from io import BytesIO
    from urllib.parse import parse_qs, urlsplit

    from botocore.exceptions import ClientError

    from backend import encore_photo_storage
    from tests.test_encore_clips import mp4

    lab = commercial_lab
    lab.db.execute(CLIPS.read_text())  # Safe to run twice.
    owner, partner, visitor = (lab.headers[name] for name in ("owner", "partner", "visitor"))
    accepted_friendship(lab, "owner", "visitor")
    base = f"{PREVIEW}/media"
    clip = mp4(30)
    body = {"concert_id": str(lab.past), "consent": True, "size_bytes": len(clip)}
    assert lab.client.post(f"{base}/clips", headers=owner, json=body).status_code == 404
    for key, value in (
        ("ENCORE_CLIPS_ENABLED", "true"),
        ("ENCORE_R2_ACCOUNT_ID", "a" * 32),
        ("ENCORE_R2_ACCESS_KEY_ID", "test-key"),
        ("ENCORE_R2_SECRET_ACCESS_KEY", "test-secret"),
    ):
        monkeypatch.setenv(key, value)
    # Sign links with the real client, and stand in for the bucket itself.
    signer = encore_photo_storage._client("a" * 32, "test-key", "test-secret")
    objects = {}

    def get_object(*, Bucket, Key, Range):
        if Key not in objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        last = int(Range.rpartition("-")[2])
        return {
            "Body": BytesIO(objects[Key][: last + 1]),
            "ContentRange": f"bytes 0-{last}/{len(objects[Key])}",
            "ETag": str(hash(objects[Key])),
        }

    def copy_object(*, Bucket, Key, CopySource, CopySourceIfMatch):
        content = objects[CopySource["Key"]]
        assert CopySourceIfMatch == str(hash(content))
        objects[Key] = content

    store = SimpleNamespace(
        generate_presigned_url=signer.generate_presigned_url,
        get_object=get_object,
        copy_object=copy_object,
        delete_object=lambda *, Bucket, Key: objects.pop(Key, None),
    )
    monkeypatch.setattr(encore_photo_storage, "_client", lambda *_: store)
    caps = lab.client.get(f"{base}/capabilities", headers=owner).json()
    assert caps["clips"] and caps["clip_seconds"] == 30

    def start(headers=owner, **changes):
        # Uploads share one allowance per minute, which other tests cover.
        lab.db.execute("delete from public.encore_request_limits")
        lab.db.execute("delete from public.encore_media_transfer_request_limits")
        return lab.client.post(f"{base}/clips", headers=headers, json={**body, **changes})

    def finish(item, content=clip, headers=owner):
        objects[f"uploading/{item.replace('-', '')}.mp4"] = content
        return lab.client.post(f"{base}/clips/{item}/finish", headers=headers)

    def listed(headers):
        return [row["id"] for row in lab.client.get(base, headers=headers).json()]

    assert start(consent=False).status_code == 400
    assert start(size_bytes=25_000_001).status_code == 413
    assert start(concert_id=str(uuid4())).status_code == 404

    started = start()
    assert started.status_code == 200, started.text
    item = started.json()["id"]
    link = urlsplit(started.json()["upload_url"])
    query = parse_qs(link.query)
    assert link.path == f"/encore-photos/uploading/{item.replace('-', '')}.mp4"
    assert query["X-Amz-SignedHeaders"] == ["content-length;content-type;host"]
    assert query["X-Amz-Expires"] == ["600"]
    playback = f"{base}/clips/{item}/playback"
    # Nobody sees a clip, its owner included, until the file has been checked.
    assert listed(owner) == []
    assert lab.client.get(playback, headers=owner).status_code == 404
    assert finish(item, headers=visitor).status_code == 404
    saved = finish(item)
    assert saved.status_code == 200, saved.text
    assert saved.json()["audience"] == "private" and saved.json()["status"] == "available"
    assert finish(item).json()["id"] == item  # A repeated finish is harmless.
    # A late upload through the same link lands beside the checked copy, never on it.
    assert objects.pop(f"uploading/{item.replace('-', '')}.mp4")
    assert list(objects) == [f"clips/{item.replace('-', '')}.mp4"]

    # Only me really means only me, even for someone in the same library.
    assert listed(owner) == [item] and listed(partner) == [] and listed(visitor) == []
    links = lab.client.get(playback, headers=owner).json()
    assert parse_qs(urlsplit(links["url"]).query)["X-Amz-Expires"] == ["900"]
    assert "attachment" in links["download_url"] and "attachment" not in links["url"]
    assert lab.client.get(playback, headers=partner).status_code == 404
    assert lab.client.get(playback, headers=visitor).status_code == 404
    assert lab.client.get(f"{base}/{item}/content", headers=owner).status_code == 404
    audience = f"{base}/{item}/audience"
    friends = {"audience": "friends"}
    assert lab.client.put(audience, headers=owner, json=friends).status_code == 200
    assert listed(visitor) == [item] and listed(partner) == []
    assert lab.client.get(playback, headers=visitor).status_code == 200
    report = {"reason": "Fixture"}
    assert lab.client.post(f"{base}/{item}/report", headers=visitor, json=report).status_code == 200
    blocked = lab.client.post("/v1/friends/connections/owner/block", headers=visitor)
    assert blocked.status_code == 200
    assert lab.client.get(playback, headers=visitor).status_code == 404

    # A file that is not what was promised is refused, removed, and frees its place.
    for content, status in ((clip[:-1], 409), (mp4(30, udta=True), 409), (None, 404)):
        started = start()
        assert started.status_code == 200, started.text
        bad = started.json()["id"]
        if content is None:
            result = lab.client.post(f"{base}/clips/{bad}/finish", headers=owner)
        else:
            result = finish(bad, content)
        assert result.status_code == status, result.text
    located = mp4(30, udta=True)
    bad = start(size_bytes=len(located)).json()["id"]
    assert finish(bad, located).status_code == 415
    assert len(objects) == 1

    # Three per show. Abandoned uploads give their place back.
    assert [start().status_code for _ in range(3)] == [200, 200, 409]
    lab.db.execute(
        "update public.encore_media set created_at = now() - interval '1 hour' "
        "where status = 'uploading'"
    )
    assert start().status_code == 200
    assert (
        lab.db.execute(
            "select count(*) from public.encore_media where status = 'uploading'"
        ).fetchone()[0]
        == 1
    )

    # An older household clip never gave consent for friends.
    lab.db.execute(
        "update public.encore_media set audience = 'private', "
        "consent_scope = 'recording_and_household_share' where id = %s",
        (item,),
    )
    assert lab.client.put(audience, headers=owner, json=friends).status_code == 404
    monkeypatch.setenv("ENCORE_CLIPS_ENABLED", "false")
    assert listed(owner) == []
    assert lab.client.delete(f"{base}/{item}", headers=owner).status_code == 200
    assert objects == {}


def test_preview_discovery_save_and_release_precision(commercial_lab, monkeypatch):
    from backend import encore_discover
    from backend.encore_request_limits import REQUESTS_PER_MINUTE

    monkeypatch.setitem(REQUESTS_PER_MINUTE, "discovery", 40)
    lab = commercial_lab
    owner, visitor = lab.headers["owner"], lab.headers["visitor"]
    upcoming = (date.today() + timedelta(days=12)).isoformat()
    event = {
        "id": "TesT1",
        "name": "Fixture Act",
        "url": "https://example.invalid/events/1",
        "images": [{"url": "https://s1.ticketm.net/fixture.jpg", "width": 640}],
        "dates": {
            "start": {"localDate": upcoming},
            "timezone": "America/Toronto",
            "status": {"code": "onsale"},
        },
        "_embedded": {
            "attractions": [{"name": "Fixture Act"}],
            "venues": [{"name": "Fixture venue", "city": {"name": "Toronto"}}],
        },
    }

    event["_embedded"]["attractions"][0]["id"] = "ArtistFixture"
    event["classifications"] = [{"genre": {"name": "Rock"}}]
    related = {
        **event,
        "id": "TesT2",
        "name": "Other Act",
        "_embedded": {
            **event["_embedded"],
            "attractions": [{"name": "Other Act", "id": "OtherFixture"}],
        },
    }
    provider_events = [event]

    def fetch(url, params, **kwargs):
        if url.endswith("/TesT1.json"):
            return event
        return {"_embedded": {"events": provider_events}}

    monkeypatch.setenv("TICKETMASTER_API_KEY", "fixture")
    monkeypatch.setattr(encore_discover, "_fetch", fetch)
    encore_discover.nearby_events.cache_clear()
    get_settings.cache_clear()
    base = f"{PREVIEW}/discover"
    assert (
        lab.client.put(
            f"{PREVIEW}/preferences", headers=owner, json={"favorite_artists": ["Fixture Act"]}
        ).status_code
        == 200
    )
    events = lab.client.get(base, headers=owner)
    assert events.status_code == 200, events.text
    assert events.json()["entries"][0]["reason"] == "Favorite artist"
    save = lab.client.post(f"{base}/TesT1/journal", headers=owner)
    assert save.status_code == 200, save.text
    assert lab.client.post(f"{base}/TesT1/journal", headers=owner).json() == save.json()
    assert lab.client.get("/v1/library", headers=visitor).json()["concerts"] == []
    accepted_friendship(lab, "owner", "visitor")
    concert_id = save.json()["concert_id"]
    lab.db.execute(
        "update public.concerts set image_url = %s where id = %s",
        ("https://example.invalid/private-custom-art", concert_id),
    )
    posted = lab.client.post(
        f"/v1/friends/concerts/{concert_id}/posts",
        headers=owner,
        json={"kind": "going"},
    )
    assert posted.status_code == 200, posted.text
    shared = lab.client.get(f"{PREVIEW}/activity/{posted.json()['id']}", headers=visitor).json()
    assert shared["artwork_url"] == "https://s1.ticketm.net/fixture.jpg"
    own_entry = lab.client.get(base, headers=owner).json()["entries"][0]
    assert own_entry["journal_id"] == concert_id and not own_entry["journal_needs_review"]
    event["dates"]["status"]["code"] = "cancelled"
    missed = lab.client.get(base, headers=owner).json()["entries"][0]
    assert missed["journal_id"] == concert_id and missed["journal_needs_review"]
    assert lab.client.get(base, headers=visitor).json()["entries"][0]["journal_id"] is None
    event["dates"]["status"]["code"] = "onsale"

    friend_reason = lab.client.get(base, headers=visitor).json()["entries"][0]
    assert friend_reason["friend_count"] == 1 and friend_reason["reason"] == "1 friend going"
    unrelated = lab.client.get(base, headers=lab.headers["extra"]).json()["entries"][0]
    assert unrelated["friend_count"] == 0 and unrelated["reason"] is None
    assert lab.client.post("/v1/friends/connections/owner/mute", headers=visitor).is_success
    assert lab.client.get(base, headers=visitor).json()["entries"][0]["friend_count"] == 0
    assert lab.client.post("/v1/friends/connections/owner/unmute", headers=visitor).is_success
    assert lab.client.post("/v1/friends/connections/owner/block", headers=visitor).is_success
    assert lab.client.get(base, headers=visitor).json()["entries"][0]["friend_count"] == 0

    assert lab.client.put(f"{base}/TesT1?state=hidden", headers=owner).status_code == 200
    assert lab.client.get(base, headers=owner).json()["entries"] == []
    assert len(lab.client.get(base, headers=visitor).json()["entries"]) == 1
    assert lab.client.put(f"{base}/TesT1?state=clear", headers=owner).is_success
    provider_events.append(related)
    encore_discover.nearby_events.cache_clear()
    preference_path = f"{PREVIEW}/artist-preferences"
    preference = {"artist_key": "artist:id:ArtistFixture", "artist": "Fixture Act"}
    assert lab.client.put(
        preference_path, headers=owner, json={**preference, "state": "interested"}
    ).is_success
    choices = lab.client.get(preference_path, headers=owner).json()
    assert choices == [{**preference, "state": "interested"}]
    assert lab.client.get(preference_path, headers=visitor).json() == []
    recommendations = lab.client.get(base, headers=owner).json()["entries"]
    assert recommendations[0]["artist_state"] == "interested"
    assert recommendations[1]["reason"] == "Same genre as Fixture Act"
    assert lab.client.put(
        preference_path, headers=owner, json={**preference, "state": "ignored"}
    ).is_success
    assert lab.client.get(base, headers=owner).json()["entries"][0]["artist"] == "Other Act"
    assert (
        lab.client.get(base, headers=owner, params={"artist": "Fixture Act"}).json()["entries"][0][
            "artist_state"
        ]
        == "ignored"
    )
    assert lab.client.put(
        preference_path, headers=owner, json={**preference, "state": "clear"}
    ).is_success
    assert lab.client.get(preference_path, headers=owner).json() == []
    release_path = f"{PREVIEW}/releases"
    for day, source in [("2099-01", "first"), ("2099-02-14", "second")]:
        row = lab.client.put(
            release_path,
            headers=owner,
            json={
                "artist": "Fixture Act",
                "title": "Example Release",
                "announced_date": day,
                "source_url": f"https://example.invalid/{source}",
            },
        )
        assert row.status_code == 200, row.text
    dates = lab.client.get(release_path, headers=owner).json()
    assert [row["precision"] for row in dates] == ["month", "day"]
    assert all(row["conflicting"] for row in dates)
    assert lab.client.get(release_path, headers=visitor).json() == []


def test_upcoming_catalog_refresh_and_personalization(commercial_lab, monkeypatch):
    from backend import encore_release_catalog

    lab = commercial_lab
    migration = ROOT / "db/neon/migrations/20261221130000_encore_release_catalog.sql"
    lab.db.execute(migration.read_text())
    monkeypatch.setenv("ENCORE_AUTOMATIC_RELEASES", "1")
    calls = []

    def catalog(url, *, params, **_):
        import httpx

        assert url == "https://api.listenbrainz.org/1/explore/fresh-releases/"
        assert params["past"] == "false" and params["future"] == "true"
        assert set(params) == {"release_date", "days", "past", "future"}
        calls.append(params)
        today = date.fromisoformat(params["release_date"])
        announced = (today + timedelta(days=12)).isoformat()
        return httpx.Response(
            200,
            request=httpx.Request("GET", url),
            json={
                "payload": {
                    "releases": [
                        {
                            "release_group_mbid": str(uuid4()),
                            "artist_credit_name": artist,
                            "release_name": title,
                            "release_date": announced,
                            "release_group_primary_type": kind,
                        }
                        for artist, title, kind in (
                            ("Followed Artist", "New Album", "Album"),
                            ("Listened Artist", "New EP", "EP"),
                            ("Listened Artist", "New Single", "Single"),
                            ("Unrelated Artist", "Unrelated Album", "Album"),
                        )
                    ]
                }
            },
        )

    monkeypatch.setattr(encore_release_catalog.httpx, "get", catalog)
    owner, visitor = lab.headers["owner"], lab.headers["visitor"]
    base = f"{PREVIEW}/releases/calendar"
    assert lab.client.get(base, headers=visitor).json() == {"entries": [], "catalog": "no_artists"}
    preference = {
        "artist_key": "artist:name:followed artist",
        "artist": "Followed Artist",
        "state": "interested",
    }
    assert lab.client.put(
        f"{PREVIEW}/artist-preferences", headers=owner, json=preference
    ).is_success
    album_id = lab.client.get("/v1/albums", headers=owner).json()["albums"][0]["id"]
    lab.db.execute("update public.albums set artist = 'Listened Artist' where id = %s", (album_id,))
    listened = (date.today() - timedelta(days=2)).isoformat()
    assert lab.client.put(f"{PREVIEW}/listens/{album_id}/{listened}", headers=owner).is_success
    assert lab.client.get(base, headers=owner).json()["catalog"] == "refreshing"
    result = lab.client.get(base, headers=owner).json()
    assert result["catalog"] == "current"
    assert {entry["title"] for entry in result["entries"]} == {"New Album", "New EP"}
    assert all(
        entry["source_url"].startswith("https://musicbrainz.org/release-group/")
        for entry in result["entries"]
    )
    assert len(calls) == 1
    imported = lab.client.post(
        base, headers=visitor, json={"artists": ["  FOLLOWED ARTIST ", "Listened Artist"]}
    )
    assert imported.status_code == 200, imported.text
    assert {entry["title"] for entry in imported.json()["entries"]} == {"New Album", "New EP"}
    assert lab.client.get(base, headers=visitor).json()["entries"] == []
    assert lab.client.put(
        f"{PREVIEW}/artist-preferences", headers=owner, json={**preference, "state": "ignored"}
    ).is_success
    assert [entry["title"] for entry in lab.client.get(base, headers=owner).json()["entries"]] == [
        "New EP"
    ]
    ignored = lab.client.post(base, headers=owner, json={"artists": ["Followed Artist"]})
    assert [entry["title"] for entry in ignored.json()["entries"]] == ["New EP"]
    assert lab.client.get(f"{base}?end={listened}", headers=owner).status_code == 422


def _rows_mentioning(db, value):
    """Every table that still stores this id, ignoring edit-history columns."""
    columns = db.execute(
        "select table_name, column_name from information_schema.columns "
        "where table_schema = 'public' and data_type = 'uuid' "
        "and column_name not in ('created_by', 'updated_by')"
    ).fetchall()
    return [
        (table, column)
        for table, column in columns
        if db.execute(f"select 1 from public.{table} where {column} = %s", (value,)).fetchone()
    ]


def test_operator_closes_only_a_solo_library(commercial_lab, monkeypatch, capsys):
    from io import BytesIO

    from PIL import Image

    from backend import encore_media

    lab = commercial_lab
    visitor = lab.subjects["visitor"]
    library = lab.db.execute(
        "select library_id from public.library_memberships where member_id = %s", (visitor,)
    ).fetchone()[0]
    concert = uuid4()
    lab.db.execute(
        "insert into public.concerts (id, artist, concert_date, venue, status) "
        "values (%s, 'Leaving', current_date - 1, 'Hall', 'Attended')",
        (concert,),
    )
    lab.db.execute("insert into public.library_concerts values (%s, %s)", (concert, library))
    lab.db.execute(
        "insert into public.concert_attendees (concert_id, user_id) values (%s, %s)",
        (concert, visitor),
    )
    lab.db.execute(
        "insert into public.concert_reviews (concert_id, reviewer_user_id, enjoyment_score) "
        "values (%s, %s, 8)",
        (concert, visitor),
    )
    accepted_friendship(lab, "visitor", "owner")
    owner, leaving = (lab.headers[name] for name in ("owner", "visitor"))

    def call(method, path, headers, **kwargs):
        response = getattr(lab.client, method)(path, headers=headers, **kwargs)
        assert response.status_code == 200, response.text
        return response.json()

    # A shared post, a report on it, a photo, and activity inside the owner's room.
    post = call(
        "post",
        f"/v1/friends/concerts/{concert}/posts",
        leaving,
        json={"kind": "review", "venue_zone": "America/Toronto", "review_text": "Great show"},
    )
    call("post", f"/v1/friends/posts/{post['id']}/report", owner, json={"reason": "Fixture"})
    picture = BytesIO()
    Image.new("RGB", (32, 18), "blue").save(picture, format="JPEG")
    call(
        "post",
        f"{PREVIEW}/media/recaps",
        leaving,
        data={"concert_id": str(concert), "caption": "Mine", "consent": "true"},
        files={"upload": ("photo.jpg", picture.getvalue(), "image/jpeg")},
    )
    assert list(encore_media.MEDIA_ROOT.glob("*.bin"))
    groups = f"{PREVIEW}/groups"
    room = call("post", groups, owner, json={"kind": "concert", "concert_id": str(lab.future)})
    path = f"{groups}/{room['id']}"
    call("post", f"{path}/members", owner, json={"handle": "visitor"})
    poll = {"question": "Where?", "options": ["West", "East"]}
    call("put", f"{path}/poll", owner, json=poll)
    call("post", f"{path}/poll/vote", leaving, json={"option_index": 1})
    call("post", f"{path}/messages", leaving, json={"body": "See you there"})
    before = lab.db.execute("select count(*) from public.concerts").fetchone()[0]

    def close(email, *extra):
        monkeypatch.setattr(sys, "argv", ["encore_account_close", "--email", email, *extra])
        encore_account_close.main()

    with pytest.raises(SystemExit, match="alone owns"):
        close("owner@example.invalid", "--received-outside-app")
    with pytest.raises(SystemExit, match="No closure request"):
        close("visitor@example.invalid")
    lab.client.post(
        f"{PREVIEW}/account-closure",
        headers=lab.headers["visitor"],
        json={"confirmation": "Close my account"},
    )
    close("visitor@example.invalid")
    assert "Dry run" in capsys.readouterr().out
    assert _rows_mentioning(lab.db, visitor)

    close("visitor@example.invalid", "--apply", "--confirm", "visitor@example.invalid")
    assert _rows_mentioning(lab.db, visitor) == []
    assert _rows_mentioning(lab.db, library) == []
    assert _rows_mentioning(lab.db, concert) == []
    assert lab.db.execute("select count(*) from public.concerts").fetchone()[0] == before - 1
    assert lab.client.get("/v1/library", headers=lab.headers["owner"]).status_code == 200
    assert not list(encore_media.MEDIA_ROOT.glob("*.bin"))
    assert call("get", path, owner)["messages"] == []


def _concert_edit(concert, **changes):
    keys = (
        "artist tour date venue price genre projected seat status type "
        "setlist_url spotify_url image notes companions"
    ).split()
    return {
        **{key: concert[key] for key in keys},
        "expected_row_version": concert["row_version"],
        **changes,
    }


def test_status_edit_moves_only_the_editors_attendance(signed_lab):
    lab = signed_lab
    owner = lab.signed("owner")
    lab.client.get("/v1/session", headers=owner)

    def show():
        rows = lab.client.get("/v1/library", headers=owner).json()["concerts"]
        return next(row for row in rows if row["id"] == str(lab.future))

    def mine():
        user_id = str(lab.subjects["owner"])
        return next(a for a in show()["attendees"] if a["user_id"] == user_id)

    def edit(status):
        response = lab.client.patch(
            f"/v1/concerts/{lab.future}",
            headers={**owner, "Idempotency-Key": str(uuid4())},
            json=_concert_edit(show(), status=status),
        )
        assert response.status_code == 200, response.text

    for status, attendance in [
        ("Attended", "Attended"),
        ("Cancelled", "Did Not Attend"),
        ("Want to Go", "Planned"),
    ]:
        edit(status)
        assert mine()["attendance_status"] == attendance

    lab.db.execute(
        "update public.concert_attendees set attendance_status = 'Did Not Attend' "
        "where concert_id = %s and user_id = %s",
        (lab.future, lab.subjects["owner"]),
    )
    edit("Attended")
    assert mine()["attendance_status"] == "Did Not Attend"


def test_backup_restores_a_deleted_concert(signed_lab):
    lab = signed_lab
    owner = lab.signed("owner")
    lab.client.get("/v1/session", headers=owner)

    def concerts():
        return lab.client.get("/v1/library", headers=owner).json()["concerts"]

    backup = {
        "format": "encore-concert-backup",
        "version": 1,
        "exported_at": "2026-12-21T00:00:00Z",
        "concerts": concerts(),
    }
    past = next(row for row in backup["concerts"] if row["id"] == str(lab.past))
    deleted = lab.client.delete(
        f"/v1/concerts/{lab.past}?expected_row_version={past['row_version']}",
        headers={**owner, "Idempotency-Key": str(uuid4())},
    )
    assert deleted.status_code == 200, deleted.text
    assert len(concerts()) == 1

    preview = lab.client.post("/v1/backups/preview", headers=owner, json={"backup": backup}).json()
    restored = lab.client.post(
        "/v1/backups/restore",
        headers={**owner, "Idempotency-Key": str(uuid4())},
        json={
            "backup": backup,
            "backup_hash": preview["backup_hash"],
            "revision_hash": preview["revision_hash"],
        },
    )

    assert restored.status_code == 200, restored.text
    assert restored.json()["restored"] == 1
    back = next(row for row in concerts() if row["id"] == str(lab.past))
    assert back["artist"] == "Fixture past"
    assert len(back["reviews"]) == len(past["reviews"])
    links = lab.db.execute(
        "select count(*) from public.library_concerts where concert_id = %s", (lab.past,)
    ).fetchone()
    assert links == (1,)


def test_help_chat_limits_questions_and_keeps_feedback_private(signed_lab, monkeypatch):
    from backend import help_routes

    lab = signed_lab
    lab.db.execute(HELP_DESK.read_text())
    owner, visitor = lab.signed("owner"), lab.signed("visitor")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("ENCORE_MODERATOR_IDS", str(lab.subjects["owner"]))
    question = {"messages": [{"role": "user", "content": "How are ratings weighted?"}]}

    assert lab.client.get("/v1/help", headers=visitor).json() == {"ai": False, "inbox": False}
    assert lab.client.post("/v1/help/ask", headers=visitor, json=question).status_code == 503

    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(help_routes, "answer", lambda messages: "Enjoyment counts most.")
    monkeypatch.setattr(help_routes, "QUESTIONS_PER_DAY", 1)
    first = lab.client.post("/v1/help/ask", headers=visitor, json=question)
    assert first.json() == {"answer": "Enjoyment counts most."}
    assert lab.client.post("/v1/help/ask", headers=visitor, json=question).status_code == 429

    note = {"kind": "idea", "message": "Add setlist search", "page": "/?view=stats"}
    assert lab.client.post("/v1/help/feedback", headers=visitor, json=note).status_code == 200
    assert lab.client.get("/v1/help/feedback", headers=visitor).status_code == 403
    received = lab.client.get("/v1/help/feedback", headers=owner).json()
    assert [(row["message"], row["display_name"]) for row in received] == [
        ("Add setlist search", "Visitor")
    ]


def test_connections_are_reused_and_dead_ones_replaced(signed_lab):
    url = get_settings().database_url

    def backend_pid():
        with db_pool.connection(url) as conn:
            return conn.execute("select pg_backend_pid() as pid").fetchone()["pid"]

    first = backend_pid()
    assert backend_pid() == first

    signed_lab.db.execute("select pg_terminate_backend(%s)", (first,))
    assert backend_pid() != first


def test_read_client_holds_no_transaction_between_reads(signed_lab):
    lab = signed_lab
    owner = lab.signed("owner")
    session = lab.client.get("/v1/session", headers=owner).json()
    member = PublicUser(
        **{key: session[key] for key in ("user_id", "email", "display_name")},
        library_id=session["library_id"],
        role=session["role"],
    )
    reader = AccountData(get_settings().database_url, member, per_operation=True)

    assert len(reader.select("concerts", params={"deleted_at": "is.null"})) == 2
    open_transactions = lab.db.execute(
        "select count(*) from pg_stat_activity where state = 'idle in transaction'"
    ).fetchone()
    assert open_transactions == (0,)


def test_account_export_includes_the_journal(commercial_lab):
    lab = commercial_lab
    partner = lab.signed("partner")
    lab.client.get("/v1/session", headers=partner)

    export = lab.client.get("/v1/encore/account-export", headers=partner).json()

    assert {row["artist"] for row in export["concerts"]} == {"Fixture past", "Fixture future"}
    assert [row["review_notes"] for row in export["concert_reviews"]] == ["Private review"]
    assert [row["review_markdown"] for row in export["album_reviews"]] == ["Draft lyric notes"]
    visitor = lab.signed("visitor")
    lab.client.get("/v1/session", headers=visitor)
    other = lab.client.get("/v1/encore/account-export", headers=visitor).json()
    assert other["concerts"] == other["concert_reviews"] == other["album_reviews"] == []


def test_past_shows_can_be_marked_attended_without_a_review(commercial_lab, monkeypatch):
    from backend import encore_past_shows

    lab = commercial_lab
    owner, visitor = lab.headers["owner"], lab.headers["visitor"]
    night = date.today() - timedelta(days=5)

    def setlist(artist, venue, songs):
        return {
            "artist": {"name": artist},
            "venue": {"name": venue},
            "eventDate": night.strftime("%d-%m-%Y"),
            "sets": {"set": [{"song": [{}] * songs}] if songs else []},
        }

    def fetch(url, params, **kwargs):
        venue = params["venueName"]
        if venue != "Scotiabank Arena":
            return {}
        return {"setlist": [setlist("Opener", venue, 4), setlist("Headliner", venue, 20)]}

    monkeypatch.setenv("SETLISTFM_API_KEY", "fixture")
    monkeypatch.setattr(encore_past_shows, "_fetch", fetch)
    monkeypatch.setattr(encore_past_shows, "sleep", lambda _: None)
    encore_past_shows.venue_setlists.cache_clear()
    get_settings.cache_clear()
    base = f"{PREVIEW}/past-shows"

    (entry,) = lab.client.get(base, headers=owner).json()["entries"]
    assert entry["artists"] == ["Headliner", "Opener"]
    assert entry["headliner_known"] and not entry["attended"]

    show = {"artist": "Headliner", "venue": "Scotiabank Arena", "date": night.isoformat()}
    first = lab.client.post(f"{base}/attended", headers=owner, json=show)
    assert first.status_code == 200, first.text
    again = lab.client.post(f"{base}/attended", headers=owner, json=show)
    assert again.json() == first.json()

    (entry,) = lab.client.get(base, headers=owner).json()["entries"]
    assert entry["attended"] and entry["concert_id"] == first.json()["concert_id"]
    (other,) = lab.client.get(base, headers=visitor).json()["entries"]
    assert other["concert_id"] is None

    # A show already saved as a plan is marked, not duplicated.
    lab.db.execute(
        "update public.concerts set status = 'Want to Go' where id = %s",
        (entry["concert_id"],),
    )
    marked = lab.client.post(f"{base}/attended", headers=owner, json=show)
    assert marked.json() == first.json()

    old = {**show, "date": (date.today() - timedelta(days=45)).isoformat()}
    assert lab.client.post(f"{base}/attended", headers=owner, json=old).status_code == 422
    elsewhere = {**show, "venue": "History"}
    assert lab.client.post(f"{base}/attended", headers=owner, json=elsewhere).status_code == 422
    encore_past_shows.venue_setlists.cache_clear()
