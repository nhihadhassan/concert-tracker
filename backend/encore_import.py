"""Member-scoped concert history CSV preview, import, and undo."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal, Optional
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from backend.account_data import AccountData
from backend.identity import PublicUser, current_user
from backend.supabase_rest import SupabaseRestClient, get_rest_client

router = APIRouter(prefix="/v1/encore/import", tags=["encore-import"])
MAX_CSV_BYTES = 1_000_000
MAX_ROWS = 2_000
MAX_PREVIEW_BYTES = 3_000_000
IMPORT_TTL = timedelta(hours=24)
FIELDS = {"artist", "date", "venue", "tour", "type", "source_id"}


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    csv_text: str = Field(min_length=1)
    source_name: str = Field(default="concert-history.csv", max_length=200)
    source_timezone: Optional[str] = Field(default=None, max_length=80)
    mappings: dict[str, str] = Field(default_factory=dict)


class PreviewResponse(BaseModel):
    import_id: str
    columns: list[str]
    rows: list[dict[str, Any]]
    counts: dict[str, int]
    expires_at: str


class CommitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    import_id: UUID
    likely_choices: dict[str, Literal["link", "separate"]] = Field(default_factory=dict)


def _account(rest: SupabaseRestClient = Depends(get_rest_client, scope="function")) -> AccountData:
    if not isinstance(rest, AccountData):
        raise HTTPException(403, "History import requires an Encore account library")
    return rest


def _normal(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip()).casefold()


def _parse_date(raw: str) -> date | None:
    value = raw.strip()
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        pass
    if re.fullmatch(r"\d{1,2}/\d{1,2}/\d{4}", value):
        left, right, _ = map(int, value.split("/"))
        if left <= 12 and right <= 12 and left != right:
            return None
    for pattern in ("%m/%d/%Y", "%d/%m/%Y", "%Y/%m/%d", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(value, pattern).date()
        except ValueError:
            continue
    return None


def _read_csv(text: str, mappings: dict[str, str]) -> tuple[list[str], list[dict[str, Any]]]:
    if len(text.encode("utf-8")) > MAX_CSV_BYTES:
        raise HTTPException(413, "CSV files must be 1 MB or smaller")
    try:
        reader = csv.DictReader(io.StringIO(text.removeprefix("\ufeff"), newline=""))
        columns = [str(name or "").strip() for name in (reader.fieldnames or [])]
        reader.fieldnames = columns
        if not columns or len(columns) > 100:
            raise HTTPException(422, "The CSV needs a header row with up to 100 columns")
        if len(set(columns)) != len(columns) or any(not name for name in columns):
            raise HTTPException(422, "Column names must be present and unique")
        for field, column in mappings.items():
            if field not in FIELDS or column not in columns:
                raise HTTPException(422, "Choose a listed column for each mapped field")
        required = {"artist", "date", "venue"}
        if not required.issubset(mappings):
            raise HTTPException(422, "Map artist, date, and venue to continue")
        # Encore's own export marks text that looks like a formula with a leading apostrophe.
        rows = [
            {
                key: re.sub(r"^'(?=\s*[=+\-@])", "", value) if isinstance(value, str) else value
                for key, value in row.items()
            }
            for row in reader
        ]
    except csv.Error as exc:
        raise HTTPException(422, "The CSV could not be read") from exc
    if len(rows) > MAX_ROWS:
        raise HTTPException(413, f"Import up to {MAX_ROWS} rows at a time")
    return columns, rows


def _prepare_row(
    index: int, source: dict[str, str | None], mappings: dict[str, str], seen: set[tuple[str, ...]]
) -> dict[str, Any]:
    raw = {key: str(source.get(column) or "")[:2000] for key, column in mappings.items()}
    artist = (source.get(mappings["artist"]) or "").strip()[:200]
    venue = (source.get(mappings["venue"]) or "").strip()[:300]
    concert_date = _parse_date(source.get(mappings["date"]) or "")
    errors = []
    if not artist:
        errors.append("Artist is missing")
    if not venue:
        errors.append("Venue is missing")
    if concert_date is None:
        errors.append("Date is missing or unsupported")
    if errors:
        return {"source_row": index, "raw": raw, "errors": errors, "match": "error"}
    source_id = (
        (source.get(mappings.get("source_id", "")) or "").strip()[:300]
        if mappings.get("source_id")
        else ""
    )
    tour = (
        (source.get(mappings.get("tour", "")) or "").strip()[:300] if mappings.get("tour") else ""
    )
    kind = (
        (source.get(mappings.get("type", "")) or "Concert").strip()[:100]
        if mappings.get("type")
        else "Concert"
    )
    signature = (
        (source_id,) if source_id else (_normal(artist), concert_date.isoformat(), _normal(venue))
    )
    if signature in seen:
        match = "duplicate"
    else:
        seen.add(signature)
        match = "pending"
    return {
        "source_row": index,
        "raw": raw,
        "artist": artist,
        "venue": venue,
        "date": concert_date.isoformat(),
        "tour": tour or None,
        "type": kind or "Concert",
        "source_id": source_id or None,
        "signature": list(signature),
        "errors": [],
        "match": match,
    }


def _classify(account: AccountData, rows: list[dict[str, Any]]) -> None:
    with account._connection() as connection:
        existing = connection.execute(
            """select c.id::text, c.artist, c.venue, c.concert_date::text,
                      a.attendance_status
               from public.library_concerts l
               join public.concerts c on c.id = l.concert_id
               left join public.concert_attendees a
                 on a.concert_id = c.id and a.user_id = %s and a.deleted_at is null
               where l.library_id = %s and c.deleted_at is null""",
            (account.member.user_id, account.library_id),
        ).fetchall()
        sources = connection.execute(
            """select e.source_record_id, e.concert_id::text, c.artist, c.venue,
                c.concert_date::text
               from public.history_import_entries e
               join public.history_imports i on i.id = e.import_id
               join public.concerts c on c.id = e.concert_id
               where i.member_id = %s and e.source_record_id is not null
                 and c.deleted_at is null and i.library_id = %s and i.status = 'imported'""",
            (account.member.user_id, account.library_id),
        ).fetchall()
    source_by_id = {row["source_record_id"]: row for row in sources}
    for row in rows:
        if row["match"] != "pending":
            continue
        source_match = source_by_id.get(row["source_id"])
        source_id = row.get("source_id")
        exact = next(
            (
                item
                for item in existing
                if _normal(item["artist"]) == _normal(row["artist"])
                and _normal(item["venue"]) == _normal(row["venue"])
                and item["concert_date"] == row["date"]
            ),
            None,
        )
        if source_match:
            row["match"] = "exact"
            row["concert_id"] = source_match["concert_id"]
            row["detail"] = "Previously imported source record"
        elif exact and not source_id:
            row["match"] = "exact"
            row["concert_id"] = exact["id"]
            row["has_attendance"] = exact["attendance_status"] == "Attended"
            row["detail"] = "Same artist, venue, and date in your library"
        else:
            likely = next(
                (
                    item
                    for item in existing
                    if _normal(item["artist"]) == _normal(row["artist"])
                    and item["concert_date"] == row["date"]
                ),
                None,
            )
            if likely:
                row["match"] = "likely"
                row["concert_id"] = likely["id"]
                row["target"] = {
                    "artist": likely["artist"],
                    "venue": likely["venue"],
                    "date": likely["concert_date"],
                }
                row["detail"] = (
                    "Same artist/date/venue but a distinct source performance ID"
                    if source_id and _normal(likely["venue"]) == _normal(row["venue"])
                    else "Same artist and date, different venue"
                )
            else:
                row["match"] = "unmatched"
                row["detail"] = "New concert"


@router.get("/template")
def template() -> dict[str, str]:
    return {
        "filename": "encore-concert-history-template.csv",
        "content": "artist,date,venue,tour,type,source_id\n",
    }


@router.post("/preview", response_model=PreviewResponse)
def preview(
    payload: PreviewRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_account),
) -> PreviewResponse:
    if payload.source_timezone:
        try:
            ZoneInfo(payload.source_timezone)
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise HTTPException(422, "Enter a valid IANA time zone") from exc
    columns, source_rows = _read_csv(payload.csv_text, payload.mappings)
    rows = []
    seen: set[tuple[str, ...]] = set()
    for index, source in enumerate(source_rows, start=2):
        rows.append(_prepare_row(index, source, payload.mappings, seen))
    _classify(account, rows)
    if len(json.dumps(rows, ensure_ascii=False).encode()) > MAX_PREVIEW_BYTES:
        raise HTTPException(413, "Preview is too large to store")
    import_id = uuid4()
    expiry = datetime.now(timezone.utc) + IMPORT_TTL
    with account._connection() as connection:
        connection.execute(
            """insert into public.history_imports
               (id, library_id, member_id, source_name, source_timezone, status, preview_rows,
                   expires_at)
               values (%s, %s, %s, %s, %s, 'preview', %s::jsonb, %s)""",
            (
                import_id,
                account.library_id,
                user.user_id,
                payload.source_name.strip() or "concert-history.csv",
                payload.source_timezone,
                json.dumps(rows),
                expiry,
            ),
        )
    counts = {
        name: sum(row["match"] == name for row in rows)
        for name in ("exact", "likely", "unmatched", "duplicate", "error")
    }
    return PreviewResponse(
        import_id=str(import_id),
        columns=columns,
        rows=rows,
        counts=counts,
        expires_at=expiry.isoformat(),
    )


def _lock_import(connection, library_id):
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
        (f"encore-import:{library_id}",),
    )


@router.post("/commit")
def commit(
    payload: CommitRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_account),
) -> dict[str, Any]:
    with account._connection() as connection:
        _lock_import(connection, account.library_id)
        batch = connection.execute(
            """select id, source_name, source_timezone, status, preview_rows, expires_at
               from public.history_imports where id = %s and member_id = %s and library_id = %s
               for update""",
            (payload.import_id, user.user_id, account.library_id),
        ).fetchone()
        if batch is None:
            raise HTTPException(404, "Import preview not found")
        if batch["status"] == "imported":
            receipt = connection.execute(
                "select imported_count, skipped_count from public.history_imports where id = %s",
                (payload.import_id,),
            ).fetchone()
            return {
                "import_id": str(payload.import_id),
                "imported": int(receipt["imported_count"]),
                "skipped": int(receipt["skipped_count"]),
                "replayed": True,
            }
        if batch["status"] != "preview" or batch["expires_at"] <= datetime.now(timezone.utc):
            raise HTTPException(410, "Import preview expired. Create a new preview.")
        rows = batch["preview_rows"]
        row_numbers = {str(row["source_row"]) for row in rows if row["match"] == "likely"}
        if set(payload.likely_choices) - row_numbers:
            raise HTTPException(422, "A likely match choice does not belong to this preview")
        imported = skipped = 0
        for row in rows:
            choice = payload.likely_choices.get(str(row["source_row"]))
            if row["match"] in {"error", "duplicate"} or (
                row["match"] == "likely" and choice is None
            ):
                skipped += 1
                continue
            use_target = row["match"] == "likely" and choice == "link"
            concert_id = (
                UUID(row["concert_id"])
                if row.get("concert_id") and (row["match"] != "likely" or use_target)
                else uuid4()
            )
            created_concert = row["match"] == "unmatched" or (
                row["match"] == "likely" and choice == "separate"
            )
            if created_concert:
                if row.get("source_id"):
                    now_existing = connection.execute(
                        """select e.concert_id from public.history_import_entries e
                           join public.history_imports i on i.id = e.import_id
                           join public.concerts c on c.id = e.concert_id and c.deleted_at is null
                           where i.library_id = %s and i.member_id = %s and i.status = 'imported'
                             and e.source_record_id = %s limit 1""",
                        (account.library_id, user.user_id, row["source_id"]),
                    ).fetchone()
                elif row["match"] == "unmatched":
                    now_existing = connection.execute(
                        """select c.id from public.library_concerts l
                           join public.concerts c on c.id = l.concert_id and c.deleted_at is null
                           where l.library_id = %s and lower(c.artist) = lower(%s)
                             and lower(c.venue) = lower(%s) and c.concert_date = %s limit 1""",
                        (account.library_id, row["artist"], row["venue"], row["date"]),
                    ).fetchone()
                else:
                    now_existing = None
                if now_existing:
                    skipped += 1
                    continue
                connection.execute(
                    """insert into public.concerts
                       (id, artist, tour_name, concert_date, venue, status, concert_type,
                           created_by)
                       values (%s, %s, %s, %s, %s, 'Attended', %s, %s)""",
                    (
                        concert_id,
                        row["artist"],
                        row.get("tour"),
                        row["date"],
                        row["venue"],
                        row["type"],
                        user.user_id,
                    ),
                )
                connection.execute(
                    "insert into public.library_concerts (concert_id, library_id) values (%s, %s)",
                    (concert_id, account.library_id),
                )
            elif not connection.execute(
                """select 1 from public.library_concerts l
                   join public.concerts c on c.id = l.concert_id and c.deleted_at is null
                   where l.library_id = %s and c.id = %s for share of c""",
                (account.library_id, concert_id),
            ).fetchone():
                skipped += 1
                continue
            existing_attendee = connection.execute(
                "select row_version from public.concert_attendees where concert_id = %s "
                "and user_id = %s",
                (concert_id, user.user_id),
            ).fetchone()
            created_attendee = existing_attendee is None
            if not created_attendee:
                skipped += 1
                continue
            if created_attendee:
                new_attendee = connection.execute(
                    """insert into public.concert_attendees
                       (concert_id, user_id, attendance_status, legacy_source, created_by)
                       values (%s, %s, 'Attended', %s, %s) on conflict do nothing
                       returning row_version""",
                    (concert_id, user.user_id, f"history-import:{payload.import_id}", user.user_id),
                ).fetchone()
                if new_attendee is None:
                    skipped += 1
                    continue
            concert_version = connection.execute(
                "select row_version from public.concerts where id = %s", (concert_id,)
            ).fetchone()["row_version"]
            attendee_version = connection.execute(
                "select row_version from public.concert_attendees where concert_id = %s "
                "and user_id = %s",
                (concert_id, user.user_id),
            ).fetchone()["row_version"]
            connection.execute(
                """insert into public.history_import_entries
                   (import_id, source_row, concert_id, created_concert, created_attendee,
                    concert_row_version, attendee_row_version, source_record_id, raw_source)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)""",
                (
                    payload.import_id,
                    row["source_row"],
                    concert_id,
                    created_concert,
                    created_attendee,
                    concert_version,
                    attendee_version,
                    row.get("source_id"),
                    json.dumps(
                        {
                            "source_name": batch["source_name"],
                            "source_timezone": batch["source_timezone"],
                            "row": row["raw"],
                        }
                    ),
                ),
            )
            imported += 1
        connection.execute(
            "update public.history_imports set status = 'imported', committed_at = now(), "
            "imported_count = %s, skipped_count = %s, commit_choices = %s::jsonb where id = %s",
            (imported, skipped, json.dumps(payload.likely_choices), payload.import_id),
        )
    return {
        "import_id": str(payload.import_id),
        "imported": imported,
        "skipped": skipped,
        "replayed": False,
    }


@router.post("/undo")
def undo(
    payload: CommitRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_account),
) -> dict[str, int]:
    with account._connection() as connection:
        _lock_import(connection, account.library_id)
        batch = connection.execute(
            """select status from public.history_imports where id = %s and member_id = %s
                and library_id = %s for update""",
            (payload.import_id, user.user_id, account.library_id),
        ).fetchone()
        if batch is None:
            raise HTTPException(404, "Import not found")
        if batch["status"] == "undone":
            return {"undone": 0, "kept": 0}
        if batch["status"] != "imported":
            raise HTTPException(409, "Only a committed import can be undone")
        entries = connection.execute(
            """select * from public.history_import_entries where import_id = %s
               order by source_row for update""",
            (payload.import_id,),
        ).fetchall()
        undone = kept = 0
        for entry in entries:
            concert_id = entry["concert_id"]
            concert = connection.execute(
                "select row_version from public.concerts where id = %s "
                "and deleted_at is null for update",
                (concert_id,),
            ).fetchone()
            if not entry["created_attendee"] or not concert:
                kept += 1
                continue
            if entry["created_concert"] and concert["row_version"] != entry["concert_row_version"]:
                kept += 1
                continue
            removed = connection.execute(
                """
                update public.concert_attendees a set deleted_at = now()
                where a.concert_id = %s and a.user_id = %s and a.deleted_at is null
                    and a.row_version = %s and not exists (
                        select 1 from public.concert_reviews r where r.concert_id = a.concert_id
                            and r.reviewer_user_id = a.user_id and r.deleted_at is null
                    )
                returning a.concert_id
                """,
                (concert_id, user.user_id, entry["attendee_row_version"]),
            ).fetchone()
            if not removed:
                kept += 1
                continue
            if entry["created_concert"]:
                connection.execute(
                    """
                    update public.concerts c set deleted_at = now()
                    where c.id = %s and not exists (
                        select 1 from public.concert_attendees a where a.concert_id = c.id
                            and a.deleted_at is null
                    ) and not exists (
                        select 1 from public.concert_reviews r where r.concert_id = c.id
                            and r.deleted_at is null
                    ) and not exists (
                        select 1 from public.encore_rooms room where room.concert_id = c.id
                    ) and not exists (
                        select 1 from public.encore_media m where m.concert_id = c.id
                            and m.deleted_at is null
                    )
                    """,
                    (concert_id,),
                )
            undone += 1
        connection.execute(
            "update public.history_imports set status = 'undone', undone_at = now() where id = %s",
            (payload.import_id,),
        )
    return {"undone": undone, "kept": kept}
