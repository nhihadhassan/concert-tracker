"""Two-owner and friend isolation through FastAPI against isolated Postgres.

Set ENCORE_TEST_POSTGRES_BIN to a local Postgres bin directory to run these tests.
No existing database, provider account, or network is used.
"""

import os
import subprocess
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from uuid import uuid4

import jwt
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from backend import clerk_auth
from backend.server import app
from backend.settings import get_settings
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
