# Encore commercial preview

The preview runs alongside Stage at `/` and Classic at `/?view=classic`. Preview routes require an active Clerk account and Neon library. The existing household library and journal identifiers carry over when the preview flag is off.

## Isolated setup

Use a fresh local Postgres database with synthetic accounts and records. Run `python scripts/encore_migration_rehearsal.py` for the ordered schema and migrations, including the shared media budget migration. The application test provides local signing keys and replaces the external identity provider with fixtures. Keep the production connection string and provider keys out of the test environment.

| Setting | Effect |
| --- | --- |
| `ENCORE_COMMERCIAL_ENABLED=true` | Exposes preview navigation and endpoints for signed-in accounts with Friends enabled. |
| `ENCORE_AUTOMATIC_RELEASES=0` | Turns off the automatic Upcoming Albums feed from the public ListenBrainz catalog. Automatic matching is enabled by default in the signed-in preview. |
| `ENCORE_GROUP_CHAT_ENABLED=true` | Enables the additional named chat and direct message prototypes. |
| `ENCORE_HOUSEHOLD_LIBRARY_ID` | Identifies the single isolated library permitted to use the two media experiments. |
| `ENCORE_SEAT_VIEWS_ENABLED=true` | Allows the identified household to submit and review seat photos. |
| `ENCORE_HOUSEHOLD_CLIPS_ENABLED=true` | Allows the identified household to upload and view consented clips. |
| `ENCORE_MEDIA_DIR` | Private local media directory. Use a disposable directory with synthetic media in the fixture preview. |
| `ENCORE_R2_BUCKET` | Optional locally. The default is `encore-photos`. Use `encore-friends-preview-photos` for hosted Friends rehearsal and reserve `encore-commercial-photos` for the later commercial environment. |
| `ENCORE_R2_ACCOUNT_ID`, `ENCORE_R2_ACCESS_KEY_ID`, `ENCORE_R2_SECRET_ACCESS_KEY` | Configure the server-side S3 client for the environment's dedicated private bucket. |
| `ENCORE_MODERATOR_IDS` | Comma-separated IDs of explicitly assigned preview moderators. |
| `TICKETMASTER_API_KEY` | Enables real nearby concert discovery. Tests stub provider results. |

## Product boundaries

- Toronto is the first supported metro. The release calendar combines the personal shelf and saved announcements with the public ListenBrainz release catalog. Members can import the music history and followed artists in their Spotify data export from the Release Calendar. The browser stores only artist names for the active account, and Encore uses them in release requests without saving the import on the server. Import a fresh export to update the snapshot. Conflicting dates stay visible.
- Popular this week uses visible Friends plans. Three distinct eligible friends must share an upcoming performance during the preceding seven days for it to appear. Concurrent tour dates and repeated source performance IDs retain separate journal identities.
- Recap photos and seat views can use private R2 storage. Recap audiences and household seat-view approval are checked by Encore before each file is served. Household clips use private local storage.
- Account export covers preview preferences and content authored by the account. The existing journal exports remain available in the header. Members can request closure or cancel a pending request. Staff can review the queue. Verified deletion, retention schedules, media restoration, an incident contact, and phone checks remain pilot gates.
- The supporter form records feature and price preferences. Billing, referrals, public sharing, and an eventual rename require the evidence and approvals in the [commercial roadmap](ENCORE_COMMERCIAL_ROADMAP.md). Keep invitations on hold until the household workflow and account isolation checks pass.

## Media storage

Use a separate bucket for each environment with public access disabled. Give Encore an R2 **Object Read & Write** credential scoped to that bucket alone. Store the three `ENCORE_R2_*` values in the API runtime's secret configuration. Apply the storage, request limit, and release boundary migrations with the preceding preview migrations before starting the API. Cloudflare documents the [bucket setup](https://developers.cloudflare.com/r2/buckets/create-buckets/) and [bucket-scoped S3 credentials](https://developers.cloudflare.com/r2/api/tokens/).

The preview credential is scoped to `encore-photos` and expires after 30 days. Keep the public development URL disabled and leave custom domains and CORS unset. The bucket aborts incomplete multipart uploads after one day. Completed photos follow Encore's normal removal flow. R2 has no configurable bucket byte quota. The concert and account limits are enforced by FastAPI and Postgres. [R2 limits](https://developers.cloudflare.com/r2/platform/limits/) · [Object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

New photos go to R2 when configured. The database records the bucket for each photo, and the storage client refuses to read or remove it with a different bucket configuration. Existing local media requires the original local media directory to serve or remove its files. The local preview can use its filesystem with no R2 settings. A partial R2 configuration disables new photo uploads. The app serves photos through its authenticated API with private, no-store responses and removes the R2 object when a member deletes their photo.

The storage budget is 100 MB across all media for a concert and 2 GB across all media an account owns. Across an environment, Encore allows 5 GB of active media storage. It measures processed file bytes, including seat views pending review, and releases usage on successful deletion. Reconcile storage inventory separately to find untracked objects. The concert and account limits also apply to reads per UTC day, and all accounts together can reserve 2 GB per UTC day. Encore reserves the recorded file size before contacting storage. A subsequent storage error still counts against that day's budget. Loading image and clip previews counts toward the read budget. File saves of already loaded media reuse those bytes.

Each authenticated account can attempt eight uploads and sixty file reads per minute. Across all accounts the environment allows forty upload attempts and 240 file-read attempts per minute after the per-account check. The upload allowance is shared across recaps, seat views, and clips. Postgres counts attempts before the API parses upload bodies or reads stored files, including attempts that later fail. Excess requests return HTTP 429 with a `Retry-After` header. These request limits apply in addition to the storage and daily read budgets. Each account can also send 15 room or chat messages, submit 8 reports across Encore media, activity and groups, and make 20 concert discovery requests per minute.

Photo profiles produce metadata-stripped JPEGs with a 1,600 px or 2,400 px maximum edge. The hosted API accepts photos below 4 MB after browser preparation, within the Vercel payload limit. [Vercel Functions limits](https://vercel.com/docs/functions/limitations)

Install `pip install -e '.[clips]'` or provide FFmpeg on `PATH` to enable household clip compression. Compact and High quality target 720p and 1080p, preserve aspect ratio and audio, accept inputs up to 100 MB, and produce private MP4s up to 50 MB. The original MP4 or WebM option accepts files up to 50 MB. Household clips have their own 100 MB per-account storage cap within the overall media budget.

## Verification

Use Python 3.12 as specified by `.python-version`. The updated image and web server packages require Python 3.11 or later. The scratch migration tool prints checksums by default and rehearses only against its own temporary database when given a local Postgres binary directory. The preflight CLI checks local configuration without contacting vendors or printing secrets.

```sh
python scripts/encore_release_preflight.py local-fixture
python scripts/encore_migration_rehearsal.py
python scripts/encore_migration_rehearsal.py --postgres-bin "$(pg_config --bindir)"
```

See the [release readiness runbook](ENCORE_RELEASE_READINESS.md) for hosted checks and the commercial dry run.


Set `ENCORE_TEST_POSTGRES_BIN` to a local Postgres binary directory before running `python -m pytest`. The suite applies the schema to disposable databases, signs fixture sessions, and exercises library and audience isolation, score-only album reviews, import replay and undo, room and chat access, and photo processing. The discovery integration uses synthetic [Ticketmaster Discovery API](https://developer.ticketmaster.com/products-and-docs/apis/discovery/v2/) responses. The [frontend checks](../frontend/README.md#validate-changes) cover the application build and test suite.

On December 17, 2026, the local preview used the private bucket to save, retrieve, and delete a synthetic recap photo. The browser download matched the authenticated API and R2 bytes, and R2 rejected the unsigned read.

## Before the friends pilot

- **Media delivery.** Use a separate bucket and server-side credential for the isolated hosted preview. Protect preview URLs with Vercel Deployment Protection and apply an IP-based edge limit on media uploads and content reads. Exercise real Clerk sessions, R2 uploads, revoked friend access and deletion there. [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection) · [Vercel WAF rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) Verify mobile upload, object reconciliation and media restoration. Confirm recording and publication permissions before expanding the household clip experiment.
- **Accounts and reliability.** Verify the actual household enrollment and isolation in a private hosted environment. Rehearse a cancellation across discovery, diary, and room planning, then verify backup/restore and export. Assign the moderation and incident owner and define account deletion and retention.
- **Catalog and rights.** Improve Toronto event and album coverage, link repeated performances and venue changes reliably, and confirm provider and artwork terms. Seat-view coverage needs venue contributions and the clip experiment needs recording/publication permissions.
- **Pilot and commercial launch.** Keep invitations limited until the household checks pass. Measure whether groups plan or attend a second show. Complete naming and link migration, then evaluate supporter billing and refunds and approved, disclosed ticket referrals.
