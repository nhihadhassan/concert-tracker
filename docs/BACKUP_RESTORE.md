# Backup And Restore

## Schedule And Authority

Production Neon is the source for the synchronized backup. The LaunchAgent fetches one
read-only snapshot and uses it for the Mac files, plus a private Supabase copy and Google Sheets
when each is configured. Backup destinations never write into production or into each other. See
[Data providers](DATA_PROVIDERS.md) for details on the existing Supabase fallback tables.

**Scope:** one library's concerts and albums. Other accounts, photos, videos, messages and
groups are not included. Recovering those depends on the database provider's restore window and
on the media bucket, so check both before relying on them.

The LaunchAgent label is `com.nhihad.concert-tracker-backup`. It runs at 2:00 AM in the Mac's
local timezone, currently `America/Toronto`, and runs a catch-up check at login. Catch-up skips
when the last successful backup is less than 24 hours old.

## Files

- SQLite latest: `data/concert_tracker.sqlite3`
- Excel latest: `data/exports/concerts-latest.xlsx`
- Excel archives: `data/exports/archive/concerts-*.xlsx`
- Backup log: `data/logs/backup.log`
- launchd logs: `data/logs/launchd.out.log` and `data/logs/launchd.err.log`
- Local config: `~/Library/Application Support/Concert Tracker Backup/config.json`

The workbook contains Concerts, Attendees, Reviews, Rankings, Analytics, and Sync Metadata
sheets. The metadata sheet records counts and deterministic checksums for the cloud snapshot.

## Manual Backup

```bash
cd "~/dev/Concert Tracker"
.venv/bin/python -m sync.backup --now
```

The command exits nonzero if a configured destination fails. Once the Mac copies are saved,
an unavailable remote destination does not undo them or prevent another destination from being
updated. The next scheduled catch-up retries incomplete runs with a fresh Neon snapshot.

## Status

```bash
.venv/bin/python -m sync.launchd status
tail -50 data/logs/backup.log
```

A healthy idle agent reports `state = not running` and `last exit code = 0`; launchd starts it
only for the calendar or login trigger.

## Enable Production Sync For An Installed Agent

Use the production Neon connection string as `DATABASE_URL` in the terminal environment.
The command tests that the connection can read the configured owner's data before switching
the installed agent. Its next run uses the new settings without needing a LaunchAgent reload.

```bash
.venv/bin/python -m pip install -e '.[sheets]'
.venv/bin/python -m sync.launchd configure-sync \
  --google-spreadsheet-id "YOUR_BACKUP_SPREADSHEET_ID" \
  --google-credentials-file "/absolute/path/to/google-credentials.json"
.venv/bin/python -m sync.backup --now
```

Authenticate with a service account whose Google Cloud project has the Sheets API enabled.
Share the target backup spreadsheet with that account as an Editor and keep the credential
JSON outside the repository. The spreadsheet ID is the value between `/d/` and `/edit` in its URL. An
authorized-user credentials file with the Sheets scope also works. To enable just the
Neon-to-Mac and Supabase paths initially, omit both Google arguments.

- **Supabase.** Apply [the backup table SQL](../sync/supabase_snapshot.sql) once to the
  linked Encore Supabase project. The job retains two verified snapshots in
  `public.encore_neon_backup`. Retrieve the newest by ordering `captured_at` descending.
  Switching production back to Supabase still requires importing and validating the snapshot
  against the existing application tables before cutover.
- **Google Sheets.** The job creates its own `Encore ...` tabs for concert and album data
  and an `Encore Sync` tab with the source and capture time. It refreshes the managed tabs
  in a single request. Other tabs are left in place. Do personal analysis in a separate tab
  because the backup tabs are refreshed from Neon.

## Install Or Refresh

The agent reads the database directly with the deployed backend's credential, matching
whichever `DATA_PROVIDER` is active (see `docs/DATA_PROVIDERS.md`). On a database with accounts,
add `--library-id` with your library's UUID to each command below, or the install fails.

```bash
# Supabase (default)
.venv/bin/python -m sync.launchd install \
  --supabase-url "https://PROJECT_REF.supabase.co" \
  --publishable-key "sb_publishable_REPLACE_ME" \
  --secret-key "sb_secret_REPLACE_ME" \
  --python-path "$PWD/.venv/bin/python"

# Neon
.venv/bin/python -m sync.launchd install \
  --supabase-url "https://PROJECT_REF.supabase.co" \
  --publishable-key "sb_publishable_REPLACE_ME" \
  --data-provider neon \
  --database-url "postgresql://REPLACE_ME" \
  --python-path "$PWD/.venv/bin/python"
```

`--supabase-url`/`--publishable-key` stay required either way (kept for a clean fallback to
Supabase without reinstalling), but only the credential matching `--data-provider` is actually
used to read. The explicit virtual-environment path must remain unresolved so launchd uses
installed Python dependencies. Installation writes the local config, reloads the LaunchAgent, and
triggers the catch-up check.

## Validate A Recovery Copy

Work on a copy, not the latest file:

```bash
RESTORE_DIR="$(mktemp -d)"
cp data/concert_tracker.sqlite3 "$RESTORE_DIR/restored.sqlite3"
cp data/exports/concerts-latest.xlsx "$RESTORE_DIR/restored.xlsx"

sqlite3 -readonly "$RESTORE_DIR/restored.sqlite3" \
  "PRAGMA integrity_check; SELECT COUNT(*) FROM concerts;"
unzip -t "$RESTORE_DIR/restored.xlsx"
```

`PRAGMA integrity_check` must return `ok`, and the workbook ZIP test must report no errors.
Counts and checksums are available in `sync_metadata` and the workbook's Sync Metadata sheet.

## Cloud Restoration

There is intentionally no automatic restore-to-cloud command. Review the selected recovery copy,
take a fresh cloud backup, and use the approved idempotent migration/import path. This prevents a
stale local copy from overwriting newer shared data.

## Uninstall

```bash
.venv/bin/python -m sync.launchd uninstall
```

Uninstalling removes the LaunchAgent but preserves config, logs, and all recovery copies.
