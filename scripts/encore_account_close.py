"""Permanently remove one friend's account and private library.

Prints what would be removed. Nothing changes without --apply and --confirm.
Shared household libraries are always refused.
"""

from __future__ import annotations

import argparse

import psycopg

from backend import encore_media, encore_photo_storage
from backend.settings import get_settings

# Run in order: rows that point at other rows go first. %(m)s is the member,
# %(l)s the library, %(c)s the library's concert ids.
_POSTS = "select id from public.friend_posts where author_id = %(m)s or concert_id = any(%(c)s)"
_MEDIA = "select id from public.encore_media where owner_id = %(m)s or library_id = %(l)s"
_IMPORTS = "select id from public.history_imports where member_id = %(m)s or library_id = %(l)s"
_ROOMS = "select id from public.encore_rooms where host_id = %(m)s or concert_id = any(%(c)s)"
STEPS = (
    ("encore_post_likes", "member_id = %(m)s or post_author = %(m)s"),
    ("encore_post_comments", "member_id = %(m)s or post_author = %(m)s"),
    ("encore_post_shares", "member_id = %(m)s or post_author = %(m)s"),
    ("encore_activity_reports", f"reporter_id = %(m)s or post_id in ({_POSTS})"),
    ("friend_reports", f"reporter_id = %(m)s or post_id in ({_POSTS})"),
    ("friend_posts", f"id in ({_POSTS})"),
    ("encore_album_activity", "author_id = %(m)s"),
    ("encore_media_reports", f"reporter_id = %(m)s or media_id in ({_MEDIA})"),
    ("encore_profile_photos", "owner_id = %(m)s"),
    ("encore_media", f"id in ({_MEDIA})"),
    ("encore_room_message_reports", "reporter_id = %(m)s"),
    ("encore_room_messages", "member_id = %(m)s"),
    ("encore_room_album_scores", "member_id = %(m)s"),
    ("encore_room_ballots", "member_id = %(m)s"),
    ("encore_room_votes", "member_id = %(m)s"),
    ("encore_rooms", f"id in ({_ROOMS})"),
    ("encore_room_members", "member_id = %(m)s"),
    ("encore_chat_message_reports", "reporter_id = %(m)s"),
    ("encore_chat_messages", "member_id = %(m)s"),
    ("encore_chats", "creator_id = %(m)s"),
    ("encore_chat_members", "member_id = %(m)s"),
    ("encore_follows", "follower_id = %(m)s or author_id = %(m)s"),
    ("friend_controls", "member_id = %(m)s or other_member = %(m)s"),
    ("friendships", "first_member = %(m)s or second_member = %(m)s"),
    ("social_profiles", "member_id = %(m)s"),
    ("encore_preferences", "member_id = %(m)s"),
    ("encore_album_favorites", "member_id = %(m)s"),
    ("encore_track_favorites", "member_id = %(m)s"),
    ("encore_show_favorites", "member_id = %(m)s or concert_id = any(%(c)s)"),
    ("encore_show_album_answers", "member_id = %(m)s or concert_id = any(%(c)s)"),
    ("encore_festival_acts", "member_id = %(m)s or concert_id = any(%(c)s)"),
    ("encore_taste_settings", "member_id = %(m)s"),
    ("encore_suggestions", "member_id = %(m)s"),
    ("encore_listening", "member_id = %(m)s"),
    ("encore_album_listens", "member_id = %(m)s"),
    ("encore_release_watch", "member_id = %(m)s"),
    ("encore_discovery_preferences", "member_id = %(m)s"),
    ("encore_supporter_interest", "member_id = %(m)s"),
    ("encore_invite_links", "member_id = %(m)s or created_by = %(m)s"),
    ("encore_moderation_decisions", "moderator_id = %(m)s"),
    ("history_import_entries", f"import_id in ({_IMPORTS}) or concert_id = any(%(c)s)"),
    ("history_imports", f"id in ({_IMPORTS})"),
    ("encore_performance_journals", "library_id = %(l)s"),
    ("social_event_concerts", "concert_id = any(%(c)s)"),
    ("library_album_reviews", "library_id = %(l)s"),
    ("album_reviews", "reviewer_user_id = %(m)s"),
    ("library_albums", "library_id = %(l)s"),
    ("library_concerts", "library_id = %(l)s"),
    ("concerts", "id = any(%(c)s)"),
    ("library_memberships", "member_id = %(m)s"),
    ("libraries", "id = %(l)s"),
    ("auth_identities", "member_id = %(m)s"),
    ("auth_enrollments", "member_id = %(m)s"),
    ("spotify_accounts", "user_id = %(m)s"),
    ("app_members", "user_id = %(m)s"),
)


def _exists(connection, table: str) -> bool:
    row = connection.execute("select to_regclass(%s)", (f"public.{table}",)).fetchone()
    return row[0] is not None


def _target(connection, email: str, outside_app: bool) -> dict:
    member = connection.execute(
        "select user_id from public.app_members where email = %s for update", (email,)
    ).fetchone()
    if not member:
        raise SystemExit("No account uses that email")
    libraries = connection.execute(
        """
        select library_id,
            (select count(*) from public.library_memberships o where o.library_id = l.library_id)
        from public.library_memberships l where member_id = %s
        """,
        (member[0],),
    ).fetchall()
    if len(libraries) != 1 or libraries[0][1] != 1:
        raise SystemExit("Only an account that alone owns one library can be removed here")
    if not outside_app and not (
        _exists(connection, "encore_account_closure_requests")
        and connection.execute(
            "select 1 from public.encore_account_closure_requests where member_id = %s",
            (member[0],),
        ).fetchone()
    ):
        raise SystemExit(
            "No closure request on file. If they asked you directly, add --received-outside-app"
        )
    concerts = connection.execute(
        "select concert_id from public.library_concerts where library_id = %s", (libraries[0][0],)
    ).fetchall()
    return {"m": member[0], "l": libraries[0][0], "c": [row[0] for row in concerts]}


def _delete_files(connection, ids: dict) -> int:
    """Remove stored photos and clips before their records, so a failure can be retried."""
    if not _exists(connection, "encore_media"):
        return 0
    rows = connection.execute(
        "select id, storage_backend, storage_bucket, kind from public.encore_media "
        "where owner_id = %(m)s or library_id = %(l)s",
        ids,
    ).fetchall()
    for media_id, backend, bucket, kind in rows:
        if backend == "r2":
            encore_photo_storage.delete(media_id, bucket, kind)
        else:
            encore_media._storage_path(media_id).unlink(missing_ok=True)
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--email", required=True)
    parser.add_argument("--apply", action="store_true", help="Permanently delete")
    parser.add_argument("--confirm", help="Repeat the email to apply")
    parser.add_argument("--received-outside-app", action="store_true")
    args = parser.parse_args()
    email = args.email.strip()
    if args.apply and args.confirm != email:
        parser.error("--apply needs --confirm with the same email")
    settings = get_settings()
    if settings.data_provider != "neon" or not settings.database_url:
        parser.error("Set DATA_PROVIDER=neon and DATABASE_URL")

    with psycopg.connect(settings.database_url, connect_timeout=5) as connection:
        ids = _target(connection, email, args.received_outside_app)
        steps = [(table, where) for table, where in STEPS if _exists(connection, table)]
        if not args.apply:
            for table, where in steps:
                count = connection.execute(
                    f"select count(*) from public.{table} where {where}", ids
                ).fetchone()[0]
                if count:
                    print(f"{table}: {count}")
            print("Dry run. Nothing was changed.")
            return
        files = _delete_files(connection, ids)
        # Keep other people's rooms usable when the leaving member last edited them.
        editors = (("encore_room_polls", "updated_by"), ("encore_room_reveals", "revealed_by"))
        for table, column in editors:
            if _exists(connection, table):
                connection.execute(
                    f"update public.{table} t set {column} = r.host_id from public.encore_rooms r "
                    f"where r.id = t.room_id and t.{column} = %(m)s",
                    ids,
                )
        for table, where in steps:
            connection.execute(f"delete from public.{table} where {where}", ids)
    print(f"Account and library removed; {files} stored files deleted.")
    print("Now delete this person's user in the Clerk dashboard.")


if __name__ == "__main__":
    main()
