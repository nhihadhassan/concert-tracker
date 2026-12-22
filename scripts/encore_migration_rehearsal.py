#!/usr/bin/env python3
"""Plan Encore migrations, or rehearse them in a disposable local Postgres cluster."""

from __future__ import annotations

import argparse
import hashlib
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "db/neon/schema.sql"
MIGRATIONS = ROOT / "db/neon/migrations"
EXPECTED_TABLES = (
    "app_members",
    "friendships",
    "encore_media",
    "encore_profile_photos",
    "encore_rooms",
    "encore_request_limits",
    "encore_media_transfer_request_limits",
    "encore_account_closure_requests",
    "encore_feedback",
)


def migration_files() -> list[Path]:
    prefixes = (
        "20261215150000",
        "20261215153000",
        "20261215160000",
        "20261216",
        "20261217",
        "20261220100000",
        "20261221120000",
        "20261221140000",
        "20261222",
    )
    return sorted(path for path in MIGRATIONS.glob("*.sql") if path.name.startswith(prefixes))


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_rehearsal(bin_dir: Path) -> None:
    initdb, pg_ctl = (bin_dir / name for name in ("initdb", "pg_ctl"))
    if not all(path.is_file() for path in (initdb, pg_ctl)):
        raise SystemExit("Postgres bin directory must contain initdb and pg_ctl")
    with tempfile.TemporaryDirectory(prefix="encore-release-", dir="/tmp") as temp:
        base = Path(temp)
        data, sockdir = base / "data", base / "socket"
        sockdir.mkdir(mode=0o700)
        subprocess.run(
            [
                str(initdb),
                "-D",
                str(data),
                "-A",
                "trust",
                "-U",
                "encore_rehearsal",
                "--no-locale",
                "--encoding=UTF8",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        started = False
        try:
            subprocess.run(
                [
                    str(pg_ctl),
                    "-D",
                    str(data),
                    "-l",
                    str(base / "postgres.log"),
                    "-o",
                    f"-c listen_addresses='' -c unix_socket_directories={sockdir} -p 5432",
                    "-w",
                    "start",
                ],
                check=True,
                stdout=subprocess.DEVNULL,
            )
            started = True
            import psycopg

            conn_args = {
                "host": str(sockdir),
                "port": 5432,
                "user": "encore_rehearsal",
                "dbname": "postgres",
            }
            with psycopg.connect(**conn_args, autocommit=True) as connection:
                connection.execute("CREATE DATABASE encore_rehearsal")
            conn_args["dbname"] = "encore_rehearsal"
            with psycopg.connect(**conn_args, autocommit=True) as connection:
                for path in [SCHEMA, *migration_files()]:
                    print(f"Applying {path.relative_to(ROOT)}")
                    connection.execute(path.read_text())
                tables = {
                    row[0]
                    for row in connection.execute(
                        "select table_name from information_schema.tables "
                        "where table_schema='public'"
                    )
                }
            missing = set(EXPECTED_TABLES) - tables
            if missing:
                raise SystemExit(f"Expected Encore tables missing: {', '.join(sorted(missing))}")
            print(f"Rehearsal passed; confirmed {', '.join(EXPECTED_TABLES)}")
        finally:
            if started:
                subprocess.run(
                    [str(pg_ctl), "-D", str(data), "-m", "fast", "-w", "stop"],
                    check=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--postgres-bin",
        type=Path,
        help="Run against a new temporary local cluster using this Postgres bin directory",
    )
    args = parser.parse_args()
    files = [SCHEMA, *migration_files()]
    for path in files:
        print(f"{digest(path)}  {path.relative_to(ROOT)}")
    if args.postgres_bin:
        run_rehearsal(args.postgres_bin.resolve())
    else:
        print("Plan only; no database was created or modified.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
