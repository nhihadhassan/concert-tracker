import pytest
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient

from backend.server import app
from backend.settings import get_settings

client = TestClient(app)


def test_health_contract() -> None:
    response = client.get("/v1/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "concert-tracker-api",
        "version": "0.3.0",
        "data_mode": "fixtures",
    }


@pytest.mark.parametrize("environment", ["preview", "production"])
def test_hosted_session_refuses_legacy_auth(monkeypatch, environment: str) -> None:
    monkeypatch.setenv("VERCEL_ENV", environment)
    monkeypatch.setenv("ENCORE_AUTH_MODE", "legacy")
    monkeypatch.setenv("SUPABASE_URL", "https://example.invalid")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "test-publishable-key")
    get_settings.cache_clear()
    try:
        response = client.get("/v1/session")
        assert response.status_code == 503
        assert response.json() == {
            "detail": "Account sign-in is required for hosted Encore deployments"
        }
    finally:
        get_settings.cache_clear()


def test_api_exposes_only_reviewed_write_routes() -> None:
    write_routes = {
        (method, route.path)
        for route in iter_route_contexts(app.routes)
        for method in (getattr(route, "methods", None) or set())
        if method in {"POST", "PUT", "PATCH", "DELETE"}
    }

    assert write_routes == {
        ("DELETE", "/v1/concerts/{concert_id}"),
        ("POST", "/v1/analytics/calculate"),
        ("POST", "/v1/concerts"),
        ("POST", "/v1/albums/import"),
        ("POST", "/v1/ratings/calculate"),
        ("PATCH", "/v1/concerts/{concert_id}"),
        ("PUT", "/v1/concerts/{concert_id}/attendees"),
        ("PUT", "/v1/concerts/{concert_id}/review"),
        ("PUT", "/v1/albums/{album_id}/review"),
        ("POST", "/v1/spotify/disconnect"),
        ("POST", "/v1/backups/preview"),
        ("POST", "/v1/backups/restore"),
        ("PUT", "/v1/friends/profile"),
        ("POST", "/v1/friends/connections/{handle}/{action}"),
        ("POST", "/v1/friends/concerts/{concert_id}/posts"),
        ("POST", "/v1/friends/shows/{event_id}/save"),
        ("DELETE", "/v1/friends/posts/{post_id}"),
        ("POST", "/v1/friends/posts/{post_id}/report"),
        ("DELETE", "/v1/encore/activity/{post_id}"),
        ("DELETE", "/v1/encore/comments/{comment_id}"),
        ("PUT", "/v1/encore/activity/{post_id}/like"),
        ("PUT", "/v1/encore/activity/{post_id}/share"),
        ("POST", "/v1/encore/activity/{post_id}/comments"),
        ("PUT", "/v1/encore/activity/{post_id}/report"),
        ("PUT", "/v1/encore/albums/{album_id}/activity"),
        ("PUT", "/v1/encore/preferences"),
        ("PUT", "/v1/encore/profiles/{handle}/follow"),
        ("PUT", "/v1/encore/followers/{handle}"),
        ("POST", "/v1/encore/invite-links"),
        ("DELETE", "/v1/encore/invite-links/{link_id}"),
        ("POST", "/v1/encore/shared-shows"),
        ("POST", "/v1/invite-links/claim"),
        ("PUT", "/v1/encore/favorites/{kind}/{subject_id}"),
        ("PUT", "/v1/encore/listens/{album_id}/{listened_on}"),
        ("POST", "/v1/encore/releases/calendar"),
        ("PUT", "/v1/encore/releases"),
        ("DELETE", "/v1/encore/releases/{release_id}"),
        ("PUT", "/v1/encore/supporter-interest"),
        ("PUT", "/v1/encore/discover/{provider_id}"),
        ("PUT", "/v1/encore/artist-preferences"),
        ("POST", "/v1/encore/discover/{provider_id}/journal"),
        ("POST", "/v1/encore/past-shows/attended"),
        ("POST", "/v1/encore/account-closure"),
        ("DELETE", "/v1/encore/account-closure"),
        ("PUT", "/v1/encore/moderation/{kind}/{subject_id}"),
        ("PUT", "/v1/encore/social/sharing"),
        ("PUT", "/v1/encore/show-albums/{concert_id}"),
        ("PUT", "/v1/encore/show-albums/{concert_id}/acts"),
        ("PUT", "/v1/encore/taste/artist"),
        ("PUT", "/v1/encore/taste/listening"),
        ("PUT", "/v1/encore/taste/picks"),
        ("PUT", "/v1/encore/taste/settings"),
        ("PUT", "/v1/encore/taste/suggestions/{catalog_id}"),
        ("POST", "/v1/encore/taste/start-over"),
        ("DELETE", "/v1/encore/taste/listening"),
        ("POST", "/v1/encore/groups/chats"),
        ("POST", "/v1/encore/groups/chats/direct/{handle}"),
        ("POST", "/v1/encore/groups/chats/{chat_id}/members"),
        ("POST", "/v1/encore/groups/chats/{chat_id}/members/{member_id}/{action}"),
        ("POST", "/v1/encore/groups/chats/{chat_id}/messages"),
        ("DELETE", "/v1/encore/groups/chats/{chat_id}/messages/{message_id}"),
        ("POST", "/v1/encore/groups/chats/{chat_id}/messages/{message_id}/report"),
        ("POST", "/v1/encore/groups"),
        ("POST", "/v1/encore/groups/{room_id}/members"),
        ("POST", "/v1/encore/groups/{room_id}/members/{member_id}/{action}"),
        ("POST", "/v1/encore/groups/{room_id}/schedule/confirm"),
        ("PUT", "/v1/encore/groups/{room_id}/rsvp"),
        ("PUT", "/v1/encore/groups/{room_id}/meetup"),
        ("PUT", "/v1/encore/groups/{room_id}/poll"),
        ("POST", "/v1/encore/groups/{room_id}/poll/vote"),
        ("PUT", "/v1/encore/groups/{room_id}/listening"),
        ("POST", "/v1/encore/groups/{room_id}/ballot"),
        ("POST", "/v1/encore/groups/{room_id}/score"),
        ("POST", "/v1/encore/groups/{room_id}/reveal"),
        ("POST", "/v1/encore/groups/{room_id}/messages"),
        ("DELETE", "/v1/encore/groups/{room_id}/messages/{message_id}"),
        ("POST", "/v1/encore/groups/{room_id}/messages/{message_id}/report"),
        ("POST", "/v1/encore/import/preview"),
        ("POST", "/v1/encore/import/commit"),
        ("POST", "/v1/encore/import/undo"),
        ("POST", "/v1/encore/import/rows"),
        ("POST", "/v1/encore/import/notes"),
        ("POST", "/v1/encore/import/lookup"),
        ("POST", "/v1/encore/media/recaps"),
        ("POST", "/v1/encore/media/profile-photos/{slot}"),
        ("DELETE", "/v1/encore/media/profile-photos/{slot}"),
        ("POST", "/v1/encore/media/seat-views"),
        ("POST", "/v1/encore/media/clips"),
        ("POST", "/v1/encore/media/clips/{media_id}/finish"),
        ("DELETE", "/v1/encore/media/{media_id}"),
        ("PUT", "/v1/encore/media/{media_id}/audience"),
        ("POST", "/v1/encore/media/{media_id}/report"),
        ("POST", "/v1/encore/media/seat-views/{media_id}/review/{decision}"),
        ("POST", "/v1/help/ask"),
        ("POST", "/v1/help/feedback"),
    }
