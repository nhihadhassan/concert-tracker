"""Member-scoped concert history CSV preview, import, and undo."""

# FastAPI evaluates these annotations on Python 3.9.
# ruff: noqa: UP045

from __future__ import annotations

import csv
import io
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal, Optional
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from backend.account_data import AccountData
from backend.encore_import_matching import (
    date_hint,
    find_shows,
    parse_date,
    read_date_order,
    venue_suggestions,
)
from backend.encore_import_notes import MAX_NOTES, NotesTooLong, read_rows
from backend.encore_request_limits import limit_lookups
from backend.help_routes import api_key
from backend.identity import PublicUser, current_user
from backend.local_time import local_today
from backend.settings import get_settings
from backend.supabase_rest import SupabaseRestClient, get_read_client, get_rest_client

router = APIRouter(prefix="/v1/encore/import", tags=["encore-import"])
logger = logging.getLogger(__name__)
MAX_CSV_BYTES = 1_000_000
MAX_ROWS = 2_000
MAX_PREVIEW_BYTES = 3_000_000
IMPORT_TTL = timedelta(hours=24)
NOTES_SOURCE = "Pasted notes"
NOTES_PER_DAY = 10
FIELDS = {"artist", "date", "venue", "city", "tour", "type", "source_id"}


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    csv_text: str = Field(min_length=1)
    source_name: str = Field(default="concert-history.csv", max_length=200)
    source_timezone: Optional[str] = Field(default=None, max_length=80)
    mappings: dict[str, str] = Field(default_factory=dict)
    date_order: Optional[Literal["mdy", "dmy"]] = None


class NotesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=MAX_NOTES)


class PreviewResponse(BaseModel):
    import_id: str
    columns: list[str]
    rows: list[dict[str, Any]]
    counts: dict[str, int]
    expires_at: str
    # Set when 03/04 could be March or April and nothing else in the file settles it.
    unclear_date: Optional[str] = None
    lookup_available: bool = False
    known_venues: list[str] = Field(default_factory=list)
    venue_suggestions: list[dict[str, Any]] = Field(default_factory=list)


class RowChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_row: int
    artist: Optional[str] = Field(default=None, max_length=200)
    date: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    venue: Optional[str] = Field(default=None, max_length=300)
    tour: Optional[str] = Field(default=None, max_length=300)
    skip: Optional[bool] = None


class RowsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    import_id: UUID
    changes: list[RowChange] = Field(min_length=1, max_length=MAX_ROWS)


class LookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    import_id: UUID
    source_row: int


class CommitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    import_id: UUID
    likely_choices: dict[str, Literal["link", "separate"]] = Field(default_factory=dict)


def _account(rest: SupabaseRestClient = Depends(get_rest_client, scope="function")) -> AccountData:
    if not isinstance(rest, AccountData):
        raise HTTPException(403, "History import requires an Encore account library")
    return rest


def _waiting_account(rest: SupabaseRestClient = Depends(get_read_client)) -> AccountData:
    """For steps that wait on an outside service: every database step is saved on its own."""
    return _account(rest)


def _normal(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip()).casefold()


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
        if "artist" not in mappings:
            raise HTTPException(422, "Choose the artist column to continue")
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
    index: int, source: dict[str, str | None], mappings: dict[str, str], order: str | None
) -> dict[str, Any]:
    def cell(field: str, limit: int) -> str:
        return (source.get(mappings.get(field, "")) or "").strip()[:limit]

    when = parse_date(cell("date", 100), order)
    hint: dict[str, Any] = {} if when else date_hint(cell("date", 100))
    if city := cell("city", 100):
        hint["city"] = city
    return {
        "source_row": index,
        "raw": {key: str(source.get(column) or "")[:2000] for key, column in mappings.items()},
        "artist": cell("artist", 200),
        "venue": cell("venue", 300),
        "date": when.isoformat() if when else None,
        "date_text": cell("date", 100),
        "hint": hint,
        "tour": cell("tour", 300) or None,
        "type": cell("type", 100) or "Concert",
        "source_id": cell("source_id", 300) or None,
    }


def _classify(connection, account: AccountData, rows: list[dict[str, Any]]) -> None:
    """Decide what would happen to every row. Safe to run again after a row is edited."""
    seen: set[tuple[str, ...]] = set()
    for row in rows:
        for key in ("concert_id", "has_attendance", "target", "detail"):
            row.pop(key, None)
        row["needs"] = [key for key in ("artist", "date", "venue") if not row[key]]
        if row.get("skip"):
            row["match"] = "skipped"
            continue
        if row["needs"]:
            row["match"] = "needs"
            continue
        signature = (
            (row["source_id"],)
            if row["source_id"]
            else (_normal(row["artist"]), row["date"], _normal(row["venue"]))
        )
        row["match"] = "duplicate" if signature in seen else "pending"
        seen.add(signature)
    _match_library(connection, account, rows)


def _match_library(connection, account: AccountData, rows: list[dict[str, Any]]) -> None:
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
        "content": "artist,date,venue,city,tour,type,source_id\n",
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
    dates = [source.get(payload.mappings.get("date", "")) or "" for source in source_rows]
    order, unclear = read_date_order(dates)
    order = payload.date_order or order
    rows = [
        _prepare_row(index, source, payload.mappings, order)
        for index, source in enumerate(source_rows, start=2)
        # Spreadsheets often leave rows of empty cells at the end.
        if any(isinstance(value, str) and value.strip() for value in source.values())
    ]
    import_id = uuid4()
    expiry = datetime.now(timezone.utc) + IMPORT_TTL
    with account._connection() as connection:
        _classify(connection, account, rows)
        _check_size(rows)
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
        result = _describe(connection, account, import_id, rows, expiry)
    result.columns = columns
    result.unclear_date = None if payload.date_order else unclear
    return result


def _reserve_notes(connection, account: AccountData, user: PublicUser, import_id: UUID):
    """Count this paste before the model is asked, so a failed one still uses the allowance."""
    connection.execute(
        "select pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"encore-notes:{user.user_id}",)
    )
    reserved = connection.execute(
        """insert into public.history_imports
               (id, library_id, member_id, source_name, status, expires_at)
           select %(id)s, %(library)s, %(member)s, %(source)s, 'preview', %(expiry)s
           where (
               select count(*) from public.history_imports
               where member_id = %(member)s and source_name = %(source)s
                   and created_at > now() - interval '1 day'
           ) < %(limit)s
           returning expires_at""",
        {
            "id": import_id,
            "library": account.library_id,
            "member": user.user_id,
            "source": NOTES_SOURCE,
            "expiry": datetime.now(timezone.utc) + IMPORT_TTL,
            "limit": NOTES_PER_DAY,
        },
    ).fetchone()
    if not reserved:
        raise HTTPException(
            429, f"You can paste notes {NOTES_PER_DAY} times a day. Try again tomorrow."
        )
    return reserved["expires_at"]


@router.post("/notes", response_model=PreviewResponse)
def read_notes(
    payload: NotesRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_waiting_account),
) -> PreviewResponse:
    """Pick the shows out of loose notes. Like a file, nothing is added until it is confirmed."""
    if not payload.text.strip():
        raise HTTPException(422, "Paste some notes first")
    if not api_key():
        raise HTTPException(503, "Reading notes is not available")
    import_id = uuid4()
    with account._connection() as connection:
        expiry = _reserve_notes(connection, account, user, import_id)
    try:
        rows = read_rows(payload.text, local_today())
    except NotesTooLong:
        raise HTTPException(413, "That is too much at once. Paste part of your notes.") from None
    except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
        # The provider's message can quote the notes, so only its type is logged.
        logger.warning("reading notes failed: %s", type(exc).__name__)
        raise HTTPException(502, "Your notes could not be read. Try again shortly.") from None
    if not rows:
        raise HTTPException(422, "No concerts found in those notes")
    with account._connection() as connection:
        _classify(connection, account, rows)
        connection.execute(
            "update public.history_imports set preview_rows = %s::jsonb where id = %s",
            (json.dumps(rows), import_id),
        )
        return _describe(connection, account, import_id, rows, expiry)


def _check_size(rows: list[dict[str, Any]]) -> None:
    if len(json.dumps(rows, ensure_ascii=False).encode()) > MAX_PREVIEW_BYTES:
        raise HTTPException(413, "Preview is too large to store")


def _describe(
    connection, account: AccountData, import_id: UUID, rows: list[dict[str, Any]], expiry: datetime
) -> PreviewResponse:
    venues = [
        row["venue"]
        for row in connection.execute(
            """select c.venue from public.library_concerts l
               join public.concerts c on c.id = l.concert_id
               where l.library_id = %s and c.deleted_at is null
               group by c.venue order by count(*) desc, c.venue limit 300""",
            (account.library_id,),
        ).fetchall()
    ]
    return PreviewResponse(
        import_id=str(import_id),
        columns=[],
        rows=rows,
        counts={
            name: sum(row["match"] == name for row in rows)
            for name in ("exact", "likely", "unmatched", "duplicate", "needs", "skipped")
        },
        expires_at=expiry.isoformat(),
        lookup_available=bool(get_settings().setlistfm_api_key),
        known_venues=venues,
        venue_suggestions=venue_suggestions(rows, venues),
    )


def _open_preview(connection, account: AccountData, user: PublicUser, import_id: UUID):
    batch = connection.execute(
        """select status, preview_rows, expires_at from public.history_imports
           where id = %s and member_id = %s and library_id = %s for update""",
        (import_id, user.user_id, account.library_id),
    ).fetchone()
    if batch is None:
        raise HTTPException(404, "Import preview not found")
    # A preview made before rows could be edited has nothing to edit.
    if (
        batch["status"] != "preview"
        or batch["expires_at"] <= datetime.now(timezone.utc)
        or any("needs" not in row for row in batch["preview_rows"])
    ):
        raise HTTPException(410, "Import preview expired. Create a new preview.")
    return batch


@router.post("/rows", response_model=PreviewResponse)
def edit_rows(
    payload: RowsRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_account),
) -> PreviewResponse:
    """Fill in or correct rows before anything is added to the library."""
    with account._connection() as connection:
        batch = _open_preview(connection, account, user, payload.import_id)
        rows = batch["preview_rows"]
        by_number = {row["source_row"]: row for row in rows}
        for change in payload.changes:
            row = by_number.get(change.source_row)
            if row is None:
                raise HTTPException(422, "That row does not belong to this preview")
            values = change.model_dump(exclude={"source_row", "skip"}, exclude_none=True)
            if change.skip is not None:
                row["skip"] = change.skip
            values = {key: value.strip() for key, value in values.items() if value.strip()}
            if "date" in values:
                try:
                    if date.fromisoformat(values["date"]).year < 1900:
                        raise ValueError
                except ValueError as exc:
                    raise HTTPException(422, "Enter a real date") from exc
            row.update(values)
        _classify(connection, account, rows)
        _check_size(rows)
        connection.execute(
            "update public.history_imports set preview_rows = %s::jsonb where id = %s",
            (json.dumps(rows), payload.import_id),
        )
        return _describe(connection, account, payload.import_id, rows, batch["expires_at"])


@router.post("/lookup", dependencies=[Depends(limit_lookups)])
def look_up_row(
    payload: LookupRequest,
    user: PublicUser = Depends(current_user),
    account: AccountData = Depends(_waiting_account),
) -> dict[str, Any]:
    """Search past shows for one incomplete row. Saves nothing."""
    settings = get_settings()
    if not settings.setlistfm_api_key:
        raise HTTPException(503, "Show lookup is not available")
    with account._connection() as connection:
        batch = _open_preview(connection, account, user, payload.import_id)
    row = next(
        (row for row in batch["preview_rows"] if row["source_row"] == payload.source_row), None
    )
    if row is None:
        raise HTTPException(422, "That row does not belong to this preview")
    if not row["artist"] or not row["needs"]:
        return {"results": [], "more": False, "clear": False}
    return find_shows(settings, row)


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
        today = local_today().isoformat()
        for row in rows:
            choice = payload.likely_choices.get(str(row["source_row"]))
            if row["match"] in {"needs", "skipped", "error", "duplicate"} or (
                row["match"] == "likely" and choice is None
            ):
                skipped += 1
                continue
            upcoming = row["date"] >= today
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
                           created_by, notes, companions)
                       values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        concert_id,
                        row["artist"],
                        row.get("tour"),
                        row["date"],
                        row["venue"],
                        "Want to Go" if upcoming else "Attended",
                        row["type"],
                        user.user_id,
                        row.get("notes") or None,
                        row.get("companions") or None,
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
                       values (%s, %s, %s, %s, %s) on conflict do nothing
                       returning row_version""",
                    (
                        concert_id,
                        user.user_id,
                        "Planned" if upcoming else "Attended",
                        f"history-import:{payload.import_id}",
                        user.user_id,
                    ),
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
