#!/usr/bin/env python3
"""Compare private Encore photo manifests, R2 inventories, and local recovery copies offline."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any

BUCKETS = {"encore-photos", "encore-friends-preview-photos", "encore-commercial-photos"}
KEY = re.compile(r"photos/[a-f0-9]{32}\.jpg")


class InventoryError(ValueError):
    pass


def read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise InventoryError("Provide a readable JSON file for each input") from exc


def valid_size(value: Any) -> bool:
    return type(value) is int and value > 0


def manifest_rows(bucket: str, manifest: Any) -> dict[str, dict]:
    if bucket not in BUCKETS:
        raise InventoryError("Use a dedicated Encore bucket")
    if not isinstance(manifest, list):
        raise InventoryError("The manifest must be a JSON array")
    rows: dict[str, dict] = {}
    for item in manifest:
        if not isinstance(item, dict) or item.get("storage_bucket") != bucket:
            raise InventoryError("The manifest contains a wrong or missing bucket")
        key = item.get("storage_key")
        if (
            not isinstance(key, str)
            or not KEY.fullmatch(key)
            or not valid_size(item.get("size_bytes"))
        ):
            raise InventoryError("The manifest contains an invalid photo key or size")
        if key in rows:
            raise InventoryError("The manifest contains duplicate keys")
        rows[key] = item
    return rows


def compare(bucket: str, manifest: Any, inventory: Any) -> dict[str, int]:
    expected = manifest_rows(bucket, manifest)
    if (
        not isinstance(inventory, dict)
        or inventory.get("Name") != bucket
        or inventory.get("IsTruncated") is not False
    ):
        raise InventoryError("Provide a complete R2 inventory for the selected bucket")
    contents = inventory.get("Contents", [])
    if not isinstance(contents, list):
        raise InventoryError("Inventory Contents must be an array")
    actual: dict[str, int] = {}
    for item in contents:
        if not isinstance(item, dict):
            raise InventoryError("The inventory contains an invalid object")
        key, size = item.get("Key"), item.get("Size")
        if not isinstance(key, str) or not KEY.fullmatch(key) or not valid_size(size):
            raise InventoryError("The inventory contains an unexpected object name or size")
        if key in actual:
            raise InventoryError("The inventory contains duplicate keys")
        actual[key] = size
    return {
        "expected": len(expected),
        "inventory": len(actual),
        "missing": len(expected.keys() - actual.keys()),
        "unclaimed": len(actual.keys() - expected.keys()),
        "wrong_size": sum(
            actual[key] != expected[key]["size_bytes"] for key in actual.keys() & expected.keys()
        ),
    }


def check_backup(bucket: str, manifest: Any, directory: Path) -> dict[str, int]:
    expected = manifest_rows(bucket, manifest)
    if not directory.is_dir() or (directory / "photos").is_symlink():
        raise InventoryError("Provide a local recovery directory with ordinary photo files")
    missing = changed = 0
    for key, item in expected.items():
        sha = item.get("sha256")
        if not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{64}", sha):
            raise InventoryError("Backup verification requires recorded source SHA-256 hashes")
        path = directory / key
        if path.is_symlink():
            raise InventoryError("The recovery directory contains a symbolic link")
        if not path.is_file():
            missing += 1
            continue
        if path.stat().st_size != item["size_bytes"]:
            changed += 1
            continue
        with path.open("rb") as photo:
            changed += hashlib.file_digest(photo, "sha256").hexdigest() != sha
    return {"backup_missing": missing, "backup_changed": changed}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bucket", required=True, choices=sorted(BUCKETS))
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument(
        "--backup-dir", type=Path, help="Verify recovery copies against source hashes"
    )
    args = parser.parse_args()
    try:
        manifest = read_json(args.manifest)
        result = compare(args.bucket, manifest, read_json(args.inventory))
        if args.backup_dir:
            result.update(check_backup(args.bucket, manifest, args.backup_dir))
    except (InventoryError, OSError) as exc:
        parser.exit(2, f"Inventory comparison failed: {exc}\n")
    print(json.dumps(result, sort_keys=True))
    return int(any(result[key] for key in result if key not in {"expected", "inventory"}))


if __name__ == "__main__":
    raise SystemExit(main())
