import hashlib

import pytest

from scripts.encore_media_reconcile import InventoryError, check_backup, compare

BUCKET = "encore-photos"
KEYS = [f"photos/{number:032x}.jpg" for number in range(4)]


def inventory(entries=None, *, bucket=BUCKET, truncated=False):
    return {"Name": bucket, "IsTruncated": truncated, "Contents": entries or []}


def record(key, size, *, bucket=BUCKET, sha256=None):
    return {"storage_bucket": bucket, "storage_key": key, "size_bytes": size, "sha256": sha256}


def test_reports_aggregated_differences():
    manifest = [record(KEYS[0], 10), record(KEYS[1], 7), record(KEYS[2], 2)]
    observed = inventory(
        [
            {"Key": KEYS[0], "Size": 10},
            {"Key": KEYS[2], "Size": 3},
            {"Key": KEYS[3], "Size": 4},
        ]
    )
    assert compare(BUCKET, manifest, observed) == {
        "expected": 3,
        "inventory": 3,
        "missing": 1,
        "unclaimed": 1,
        "wrong_size": 1,
    }


@pytest.mark.parametrize(
    "manifest,observed",
    [
        ([record(KEYS[0], 1, bucket="other")], inventory()),
        ([record("photos/../escape", 1)], inventory()),
        ([record(KEYS[0], 1)] * 2, inventory()),
        ([], inventory(truncated=True)),
        ([], inventory(bucket="encore-commercial-photos")),
        ([], inventory([{"Key": "../escape", "Size": 1}])),
        ([], inventory([{"Key": KEYS[0], "Size": 1}] * 2)),
    ],
)
def test_rejects_invalid_or_incomplete_inputs(manifest, observed):
    with pytest.raises(InventoryError):
        compare(BUCKET, manifest, observed)


def test_verifies_restore_bytes_and_rejects_links(tmp_path):
    stored_photo = b"synthetic-photo"
    path = tmp_path / KEYS[0]
    path.parent.mkdir()
    expected = [record(KEYS[0], len(stored_photo), sha256=hashlib.sha256(stored_photo).hexdigest())]
    assert check_backup(BUCKET, expected, tmp_path)["backup_missing"] == 1
    path.write_bytes(stored_photo)
    assert check_backup(BUCKET, expected, tmp_path) == {"backup_missing": 0, "backup_changed": 0}
    path.write_bytes(stored_photo[::-1])
    assert check_backup(BUCKET, expected, tmp_path)["backup_changed"] == 1
    path.unlink()
    path.symlink_to(tmp_path / "another")
    with pytest.raises(InventoryError):
        check_backup(BUCKET, expected, tmp_path)
