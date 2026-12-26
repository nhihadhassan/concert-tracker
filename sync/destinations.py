from __future__ import annotations

from typing import Any

import httpx

from backend.supabase_rest import SupabaseRestClient
from sync.config import BackupConfig
from sync.storage import TABLE_COLUMNS, BackupDataset, canonical_checksum

SHEETS = {
    "Concerts": "concerts",
    "Attendees": "attendees",
    "Reviews": "reviews",
    "Rankings": "rankings",
    "Analytics": "analytics",
    "Albums": "albums",
    "Album Tracks": "album_tracks",
    "Album Reviews": "album_reviews",
    "Track Reviews": "album_track_reviews",
    "Sync": None,
}
MANAGED_KEY = "encore_backup_tab"
SNAPSHOT_TABLE = "encore_neon_backup"


def mirror_to_supabase(
    config: BackupConfig, library: dict[str, Any], dataset: BackupDataset
) -> None:
    rest = SupabaseRestClient(config.supabase_url, config.supabase_secret_key)
    captured_at = dataset.metadata["fetched_at"]
    checksums = {**dataset.metadata["checksums"], "library": canonical_checksum([library])}
    rest.request(
        "POST",
        SNAPSHOT_TABLE,
        params={"on_conflict": "captured_at"},
        json={
            "captured_at": captured_at,
            "library": library,
            "checksums": checksums,
        },
        prefer="resolution=ignore-duplicates,return=minimal",
    )
    saved = rest.select(
        SNAPSHOT_TABLE,
        params={"select": "library,checksums", "captured_at": f"eq.{captured_at}"},
    )
    if (
        len(saved) != 1
        or saved[0].get("checksums") != checksums
        or saved[0].get("library") != library
    ):
        raise RuntimeError("Supabase could not verify the uploaded snapshot")
    # Keep the newest two verified generations. A delayed retry never deletes newer snapshots.
    latest = rest.select(
        SNAPSHOT_TABLE, params={"select": "captured_at", "order": "captured_at.desc", "limit": 2}
    )
    if len(latest) == 2:
        rest.request(
            "DELETE",
            SNAPSHOT_TABLE,
            params={"captured_at": f"lt.{latest[1]['captured_at']}"},
        )


def _cell(value: Any) -> dict[str, Any]:
    if value is None:
        return {}
    if isinstance(value, bool):
        return {"userEnteredValue": {"boolValue": value}}
    if isinstance(value, (float, int)):
        return {"userEnteredValue": {"numberValue": value}}
    # Explicit string cells keep formula-like titles and notes as literals.
    return {"userEnteredValue": {"stringValue": str(value)}}


def _sheet_rows(dataset: BackupDataset, table: str | None) -> list[list[Any]]:
    if table is None:
        counts = dataset.metadata["counts"]
        return [
            ["Source", "Captured at (UTC)", "Concerts", "Attendees", "Reviews"],
            [
                dataset.metadata["source_url"],
                dataset.metadata["fetched_at"],
                counts["concerts"],
                counts["attendees"],
                counts["reviews"],
            ],
        ]
    columns = TABLE_COLUMNS[table]
    return [columns, *[[row.get(column) for column in columns] for row in dataset.rows[table]]]


def sheet_requests(metadata: dict[str, Any], dataset: BackupDataset) -> list[dict[str, Any]]:
    requests: list[dict[str, Any]] = []
    sheets = metadata.get("sheets", [])
    occupied_titles = {sheet["properties"]["title"].casefold() for sheet in sheets}
    used_ids = {sheet["properties"]["sheetId"] for sheet in sheets}
    for label, table in SHEETS.items():
        matching = [
            sheet["properties"]
            for sheet in sheets
            if any(
                marker["metadataKey"] == MANAGED_KEY and marker.get("metadataValue") == label
                for marker in sheet.get("developerMetadata", [])
            )
        ]
        if len(matching) > 1:
            raise RuntimeError(f"Multiple managed tabs match Encore {label}")
        rows = _sheet_rows(dataset, table)
        final_row = max(len(rows), 2)
        final_col = len(rows[0])
        if matching:
            properties = matching[0]
            sheet_id = properties["sheetId"]
            grid = properties["gridProperties"]
            final_row = max(final_row, grid["rowCount"])
            final_col = max(final_col, grid["columnCount"])
            if final_row > grid["rowCount"] or final_col > grid["columnCount"]:
                requests.append(
                    {
                        "updateSheetProperties": {
                            "properties": {
                                "sheetId": sheet_id,
                                "gridProperties": {"rowCount": final_row, "columnCount": final_col},
                            },
                            "fields": "gridProperties.rowCount,gridProperties.columnCount",
                        }
                    }
                )
        else:
            title = f"Encore {label}"
            while title.casefold() in occupied_titles:
                title += " (sync)"
            occupied_titles.add(title.casefold())
            sheet_id = max(used_ids, default=0) + 1
            used_ids.add(sheet_id)
            requests.extend(
                [
                    {
                        "addSheet": {
                            "properties": {
                                "sheetId": sheet_id,
                                "title": title,
                                "gridProperties": {
                                    "rowCount": final_row,
                                    "columnCount": final_col,
                                    "frozenRowCount": 1,
                                },
                            }
                        }
                    },
                    {
                        "createDeveloperMetadata": {
                            "developerMetadata": {
                                "metadataKey": MANAGED_KEY,
                                "metadataValue": label,
                                "visibility": "DOCUMENT",
                                "location": {"sheetId": sheet_id},
                            }
                        }
                    },
                ]
            )
        requests.append(
            {
                "updateCells": {
                    "range": {
                        "sheetId": sheet_id,
                        "startRowIndex": 0,
                        "startColumnIndex": 0,
                        "endRowIndex": final_row,
                        "endColumnIndex": final_col,
                    },
                    "rows": [{"values": [_cell(value) for value in row]} for row in rows],
                    "fields": "userEnteredValue",
                }
            }
        )
    return requests


def mirror_to_google(config: BackupConfig, dataset: BackupDataset) -> None:
    from google.auth import load_credentials_from_file
    from google.auth.transport.requests import Request

    credentials, _ = load_credentials_from_file(
        config.google_credentials_file, scopes=["https://www.googleapis.com/auth/spreadsheets"]
    )
    credentials.refresh(Request())
    endpoint = f"https://sheets.googleapis.com/v4/spreadsheets/{config.google_spreadsheet_id}"
    with httpx.Client(timeout=35, headers={"Authorization": f"Bearer {credentials.token}"}) as http:
        metadata = http.get(endpoint, params={"fields": "sheets(properties,developerMetadata)"})
        metadata.raise_for_status()
        response = http.post(
            f"{endpoint}:batchUpdate",
            json={"requests": sheet_requests(metadata.json(), dataset)},
        )
        response.raise_for_status()
