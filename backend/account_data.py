"""Postgres access limited to one verified member's active library."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid5

from backend.identity import PublicUser
from backend.neon_rest import NeonRestClient, _where_clause
from backend.supabase_rest import SupabaseRestError

_CONCERTS = "select concert_id from public.library_concerts where library_id = %s"
_ALBUMS = "select album_id from public.library_albums where library_id = %s"
_ALBUM_REVIEWS = "select album_review_id from public.library_album_reviews where library_id = %s"
_VISIBLE_ALBUM_REVIEWS = (
    "select id from public.album_reviews "
    f"where id in ({_ALBUM_REVIEWS}) and deleted_at is null "
    "and (status = 'published' or reviewer_user_id = %s)"
)
_MEMBERS = "select member_id from public.library_memberships where library_id = %s"

_READ_SCOPES = {
    "app_members": (f"user_id in ({_MEMBERS})", ("library",)),
    "concerts": (f"id in ({_CONCERTS})", ("library",)),
    "concert_attendees": (f"concert_id in ({_CONCERTS})", ("library",)),
    "concert_reviews": (f"concert_id in ({_CONCERTS})", ("library",)),
    "albums": (f"id in ({_ALBUMS})", ("library",)),
    "album_tracks": (f"album_id in ({_ALBUMS})", ("library",)),
    "album_reviews": (f"id in ({_VISIBLE_ALBUM_REVIEWS})", ("library", "member")),
    "album_track_reviews": (
        f"album_review_id in ({_VISIBLE_ALBUM_REVIEWS})",
        ("library", "member"),
    ),
    "spotify_accounts": ("user_id = %s", ("member",)),
    "api_idempotency_keys": ("user_id = %s", ("member",)),
    "rating_rule_versions": ("true", ()),
}
_WRITE_SCOPES = {
    "concerts": _READ_SCOPES["concerts"],
    "concert_attendees": (f"concert_id in ({_CONCERTS}) and user_id = %s", ("library", "member")),
    "concert_reviews": (
        f"concert_id in ({_CONCERTS}) and reviewer_user_id = %s",
        ("library", "member"),
    ),
    "album_reviews": (f"id in ({_ALBUM_REVIEWS}) and reviewer_user_id = %s", ("library", "member")),
    "album_track_reviews": (
        f"album_review_id in ({_ALBUM_REVIEWS}) and reviewer_user_id = %s",
        ("library", "member"),
    ),
    "spotify_accounts": _READ_SCOPES["spotify_accounts"],
}


class AccountData(NeonRestClient):
    def __init__(self, database_url: str, member: PublicUser, *, per_operation: bool = False):
        super().__init__(database_url, member.user_id)
        self.member = member
        self.library_id = str(member.library_id)
        self._transaction = None
        self._backup = False
        self._per_operation = per_operation

    @contextmanager
    def account_transaction(self, *, backup=False):
        with self._connect() as connection, connection.transaction():
            self._transaction = connection
            self._backup = backup
            try:
                if backup:
                    if self.member.role != "owner":
                        raise SupabaseRestError(403, "Only a library owner can configure backup")
                    connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                membership_lock = "" if backup else "for share of l, m"
                active = connection.execute(
                    f"""
                    select 1 from public.library_memberships l
                    join public.app_members m on m.user_id = l.member_id
                    where l.library_id = %s and l.member_id = %s and l.role = %s
                      and m.is_active and m.deleted_at is null
                    {membership_lock}
                    """,
                    (self.library_id, self._actor_id, self.member.role),
                ).fetchone()
                if active is None:
                    raise SupabaseRestError(403, "This library is unavailable")
                yield self
            finally:
                self._transaction = None
                self._backup = False

    @contextmanager
    def _connection(self):
        if self._transaction is None:
            if not self._per_operation:
                raise RuntimeError("Account access requires a transaction")
            with self.account_transaction():
                yield self._transaction
            return
        yield self._transaction

    def _where(self, resource, filters, *, write=False):
        scope = (_WRITE_SCOPES if write else _READ_SCOPES).get(resource)
        if self._backup and not write:
            if resource == "album_reviews":
                scope = (f"id in ({_ALBUM_REVIEWS})", ("library",))
            elif resource == "album_track_reviews":
                scope = (f"album_review_id in ({_ALBUM_REVIEWS})", ("library",))
        if scope is None:
            raise SupabaseRestError(403, "This operation is unavailable")
        condition, names = scope
        existing, values = _where_clause(filters)
        binding = {"library": self.library_id, "member": self._actor_id}
        return f"{existing or ' WHERE true'} AND ({condition})", [
            *values,
            *(binding[name] for name in names),
        ]

    def _require(self, table: str, **values: Any):
        query = {column: f"eq.{value}" for column, value in values.items()}
        rows = self.select(table, params={**query, "limit": 1, "deleted_at": "is.null"})
        if not rows:
            raise SupabaseRestError(404, "Record not found")
        return rows[0]

    def insert(self, resource, payload, *, params=None):
        rows = payload if isinstance(payload, list) else [payload]
        for row in rows:
            if resource in {"concerts", "albums"}:
                continue
            if resource in {"concert_attendees", "concert_reviews"}:
                owner = "user_id" if resource == "concert_attendees" else "reviewer_user_id"
                self._require("concerts", id=row["concert_id"])
            elif resource == "album_reviews":
                owner = "reviewer_user_id"
                self._require("albums", id=row["album_id"])
            elif resource == "album_track_reviews":
                owner = "reviewer_user_id"
                review = self._require(
                    "album_reviews", id=row["album_review_id"], reviewer_user_id=self._actor_id
                )
                self._require("album_tracks", id=row["album_track_id"], album_id=review["album_id"])
            elif resource == "album_tracks":
                self._require("albums", id=row["album_id"])
                continue
            elif resource == "api_idempotency_keys":
                owner = "user_id"
            else:
                raise SupabaseRestError(403, "This operation is unavailable")
            if str(row.get(owner)) != self._actor_id:
                raise SupabaseRestError(403, "Only the owner can change this record")

        inserted = super().insert(resource, payload, params=params)
        with self._connection() as connection:
            for row in inserted:
                if resource == "concerts":
                    connection.execute(
                        "insert into public.library_concerts (concert_id, library_id) "
                        "values (%s, %s)",
                        (row["id"], self.library_id),
                    )
                elif resource == "albums":
                    connection.execute(
                        "insert into public.library_albums (album_id, library_id) values (%s, %s)",
                        (row["id"], self.library_id),
                    )
                elif resource == "album_reviews":
                    connection.execute(
                        """
                        insert into public.library_album_reviews
                            (album_review_id, library_id, album_id)
                        values (%s, %s, %s)
                        """,
                        (row["id"], self.library_id, row["album_id"]),
                    )
        return inserted

    def attach_catalog_album(self, provider_id: str):
        with self._connection() as connection:
            connection.execute(
                "select pg_advisory_xact_lock(hashtextextended(%s, 0))", (provider_id,)
            )
            row = connection.execute(
                """
                select id::text, row_version from public.albums
                where spotify_album_id = %s and deleted_at is null
                """,
                (provider_id,),
            ).fetchone()
            if row:
                connection.execute(
                    """
                    insert into public.library_albums (album_id, library_id)
                    values (%s, %s) on conflict do nothing
                    """,
                    (row["id"], self.library_id),
                )
        return row

    def request(self, method, resource, *, params=None, json=None, prefer=None, timeout=12):
        if resource != "spotify_accounts":
            raise SupabaseRestError(403, "This operation is unavailable")
        if method == "POST" and (
            not isinstance(json, dict)
            or str(json.get("user_id")) != self._actor_id
            or (params or {}).get("on_conflict") != "user_id"
        ):
            raise SupabaseRestError(403, "Only the account owner can connect Spotify")
        return super().request(
            method, resource, params=params, json=json, prefer=prefer, timeout=timeout
        )

    def _rename_taken(self, records) -> None:
        """A backup from another library gets new ids for the shows that library still holds."""
        new = [item for item in records if not item["target_id"]]
        with self._connection() as connection:
            taken = {
                str(row["id"])
                for row in connection.execute(
                    "select id from public.concerts where id = any(%s::uuid[])",
                    ([item["concert"]["id"] for item in new],),
                ).fetchall()
            }
        for item in new:
            old = item["concert"]["id"]
            if old in taken:
                item["concert"]["id"] = str(uuid5(UUID(self.library_id), old))
                for review in item["reviews"]:
                    review["id"] = ""

    def rpc(self, function, payload):
        if function != "restore_encore_backup" or self.member.role != "owner":
            raise SupabaseRestError(403, "Only the library owner can restore a backup")
        if str(payload["actor_id"]) != self._actor_id:
            raise SupabaseRestError(403, "The restore account does not match")
        allowed = {
            row["user_id"] for row in self.select("app_members", params={"select": "user_id"})
        }
        records = payload["payload"]["records"]
        for item in records:
            if item["target_id"]:
                self._require("concerts", id=item["target_id"])
            contributors = {a["user_id"] for a in item["attendees"]} | {
                r["reviewer_user_id"] for r in item["reviews"]
            }
            if contributors - allowed:
                raise SupabaseRestError(403, "The backup includes someone outside this library")
        self._rename_taken(records)
        result = super().rpc(function, payload)
        with self._connection() as connection:
            for item in records:
                if not item["target_id"]:
                    connection.execute(
                        "insert into public.library_concerts (concert_id, library_id) "
                        "values (%s, %s)",
                        (item["concert"]["id"], self.library_id),
                    )
        return result
