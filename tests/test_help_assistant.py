import httpx
import pytest

from backend import help_routes


def reply(status, body):
    request = httpx.Request("POST", help_routes.ENDPOINT)
    return httpx.Response(status, json=body, request=request)


def test_the_question_goes_to_gemini_and_thoughts_are_left_out(monkeypatch):
    sent = {}

    def post(url, **kwargs):
        sent.update(kwargs, url=url)
        parts = [{"text": "hmm", "thought": True}, {"text": "Open Albums."}]
        return reply(200, {"candidates": [{"content": {"parts": parts}}]})

    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(httpx, "post", post)
    turns = [
        {"role": "user", "content": "Hi"},
        {"role": "assistant", "content": "Hello"},
        {"role": "user", "content": "Where are albums?"},
    ]

    assert help_routes.answer(turns) == "Open Albums."
    assert sent["headers"] == {"x-goog-api-key": "test-key"}
    assert "test-key" not in sent["url"]
    assert [turn["role"] for turn in sent["json"]["contents"]] == ["user", "model", "user"]


def test_a_blocked_question_gets_a_plain_refusal(monkeypatch):
    blocked = {"promptFeedback": {"blockReason": "SAFETY"}}
    monkeypatch.setattr(httpx, "post", lambda url, **kwargs: reply(200, blocked))

    assert help_routes.answer([{"role": "user", "content": "?"}]) == "I can't help with that one."


def test_a_provider_error_is_raised(monkeypatch):
    monkeypatch.setattr(httpx, "post", lambda url, **kwargs: reply(429, {}))

    with pytest.raises(httpx.HTTPStatusError):
        help_routes.answer([{"role": "user", "content": "?"}])
