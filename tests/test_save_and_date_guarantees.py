"""Saves are durable before the client hears about them, and "today" is local."""

import re
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient

from backend import account_data, supabase_rest
from backend.identity import PublicUser, current_user
from backend.local_time import local_today
from backend.server import app

ROOT = Path(__file__).resolve().parents[1]


def test_every_route_closes_its_data_transaction_before_replying():
    # A request-scoped use would commit after the reply, and mixing scopes would open
    # two transactions for one request.
    sources = [path.read_text() for path in (ROOT / "backend").glob("*.py")]
    pattern = r"= (Depends\(get_rest_client[^)]*\))"
    uses = [use for text in sources for use in re.findall(pattern, text)]

    assert uses
    assert set(uses) == {'Depends(get_rest_client, scope="function")'}


def test_commit_happens_before_the_response_is_sent(monkeypatch):
    events = []

    class Data:
        def __init__(self, *_):
            pass

        @contextmanager
        def account_transaction(self):
            yield SimpleNamespace(select=lambda *_a, **_k: [])
            events.append("commit")

    async def recording_app(scope, receive, send):
        async def record(message):
            if message["type"] == "http.response.start":
                events.append("response")
            await send(message)

        await app(scope, receive, record)

    monkeypatch.setattr(account_data, "AccountData", Data)
    monkeypatch.setattr(
        supabase_rest,
        "get_settings",
        lambda: SimpleNamespace(auth_mode="clerk", data_provider="neon", database_url="unused"),
    )
    app.dependency_overrides[current_user] = lambda: PublicUser(
        user_id=uuid4(), email="a@example.invalid", display_name="A", library_id=uuid4()
    )
    try:
        TestClient(recording_app, raise_server_exceptions=False).get("/v1/library")
    finally:
        app.dependency_overrides.clear()

    assert events[:2] == ["commit", "response"]


def test_today_is_the_toronto_day_after_utc_midnight():
    assert local_today(datetime(2026, 12, 22, 1, 0, tzinfo=timezone.utc)) == date(2026, 12, 21)
    assert local_today(datetime(2026, 7, 1, 3, 59, tzinfo=timezone.utc)) == date(2026, 6, 30)
    assert local_today(datetime(2026, 7, 1, 4, 0, tzinfo=timezone.utc)) == date(2026, 7, 1)
