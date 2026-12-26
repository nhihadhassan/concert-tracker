# Encore release readiness

Operational scaffold for the isolated preview, household rehearsal, small friend pilot, and later commercial beta. The evidence matrix records the gates for release. Record dated evidence and the responsible person before changing a gate to **Pass**. Keep invitations and production changes on hold until the applicable rows pass.

Use the [Friends rollout runbook](ENCORE_FRIENDS_ROLLOUT.md) for household and pilot invitation drafts, cutover order, and rollback decisions.

## Evidence matrix

| Milestone | Required evidence | Status / evidence link / owner / date |
| --- | --- | --- |
| 1 · Album curation | Zero score, private drafts and track notes, per-account favorites, recap preview, date precision and source attribution | Pending · ____ |
| 2 · Home, Activity, onboarding | Three-show import/log journey, relevant next event, explicit concert and album shares; privacy, duplicate, timezone and sparse-chart checks | Pending · ____ |
| 3 · Recaps and groups | Mobile upload/retry, metadata stripping, authenticated reads/removal, revocation, membership removal, mute and private room checks | Pending · ____ |
| 4 · Seat views and clips | Venue configuration/obstruction labels, separate consent, recording/publication permission, takedown, playback and cost cap; each experiment separately gated | Pending · ____ |
| 5 · Small live pilot | Household account checks, recovery, scoped backup/restore and export; support/moderation/incident owners; second event cycle and cancellation rehearsal | Pending · ____ |
| 6 · Commercial beta | Repeat usage and acquisition evidence, rights/provider approvals, deletion/retention, moderation operations, name/link migration, billing/refund and unit economics | Pending · ____ |

## Isolated release rehearsal

1. Create a fresh disposable Postgres database and synthetic accounts. Confirm its host, database name, and record count; explicitly confirm it is not production. Keep production URLs and provider secrets out of the environment.
2. Apply `db/neon/schema.sql`, then the account, Friends, preview, and shared media budget migrations in filename order. Preview the ordered checksums with `python scripts/encore_migration_rehearsal.py`. Add `--postgres-bin` to run the scratch-cluster rehearsal. Record the timestamp, operator, and result. Stop on any mismatch or partial failure.
3. Run backend and frontend checks from the preview guide. Save command output and commit SHA. Rehearse the preview with flags off, then enable only the features being checked. Do not infer hosted behavior from local results.
4. Before any hosted rehearsal, snapshot the isolated database and media, verify the backup can be restored into a fresh isolated target, and compare account/library counts and representative records. Hold invitations if restore, export, or parity is uncertain.
5. For rollback, stop preview traffic, disable preview flags, preserve logs and an isolated backup, and restore the isolated database/media snapshot or recreate the disposable environment. Do not improvise destructive down-migrations. Document any data loss and recovery outcome before resuming.

| Rehearsal evidence | Result / link / date |
| --- | --- |
| Isolated target identity and synthetic-data confirmation | Local, December 25, 2026. A disposable socket-only PostgreSQL 18 cluster with synthetic records. No production connection was used. |
| Ordered migration list and checksums | Local, December 25, 2026. The schema and all 28 migrations applied in filename order. The rehearsal script now includes every file in `db/neon/migrations`; it previously left out the rating rule, release catalog, messages, show sharing, review sharing, show albums, and taste migrations. |
| Checks, commit SHA, and failures | Local, December 25, 2026, at `8a6a270`. 365 backend tests and 206 frontend tests passed, plus lint, type checking, and the production build. One historical migration test was skipped because its private backups are not in Git. |
| Backup and restore target comparison | Local, December 18, 2026. A custom-format `pg_dump` restored via `pg_restore --single-transaction` into an empty database in a disposable socket-only PostgreSQL cluster. Compared every row across 60 public tables, including 12 rows covering seed data and synthetic accounts, memberships, a concert, a room, an RSVP, and media metadata. All matched. Hosted database and media restoration remain pending. |
| Rollback/recovery rehearsal and operator | ____ |

## Real-account privacy and reliability

Use designated test accounts and records. Verify each item from the browser and API with the signed-in identity recorded, without copying credentials or private text into this document.

- [ ] Nhihad and Rachel independently authenticate, recover access, and see the expected shared journal; each edits only their own review.
- [ ] A separate member starts with an empty library. Direct URLs, albums, drafts, search results, errors/conflicts, exports, restore, and switching accounts/tabs reveal no household data.
- [ ] A friend sees only an explicitly shared Going plan/review. Test audience changes, withdrawal, unfriend, block, report, revoked access and cached/direct links.
- [ ] Album drafts, unpublished reviews, track notes, private profile/preferences, seat/price/ticket details, room content and media remain private to their intended audience.
- [ ] Test account export, account closure/deletion, retention behavior, and removal of owned media from storage and served paths.
- [ ] Rehearse a show cancellation or reschedule across discovery, diary and group planning; verify stale Going plans disappear pending author reconfirmation.
- [ ] Verify backup scope, restore, recovery instructions, and an identified incident contact. Assign moderation and support owner, response window, and escalation path.

Result / account labels (no email addresses) / evidence / owner / date: ____

## Hosted media and deployment controls

Run `python scripts/encore_release_preflight.py hosted-friends` against the intended settings. The script checks configuration format and flag dependencies. Record the following dashboard and real-account evidence independently. [Clerk invite-only access](https://clerk.com/docs/guides/secure/restricting-access) · [Vercel Firewall](https://vercel.com/docs/vercel-firewall) · [R2 token scope](https://developers.cloudflare.com/r2/api/tokens/)

- [ ] Use a dedicated preview project, isolated database, Clerk development instance, and separate private `encore-friends-preview-photos` bucket. The Mac fixture uses `encore-photos`. Keep bucket public access, public development URL, custom domain, and CORS disabled.
- [ ] Verify the live Neon connection is scoped to Production only. Verify the API fence on the main project's existing Git previews and the independent database connection on the protected rehearsal project.
- [ ] Verify R2 credentials are server-side, scoped to that bucket, least-privilege, expiration-dated, and rotated/revoked after rehearsal. Never put secrets in build-time frontend settings or logs.
- [ ] Confirm Vercel Deployment Protection blocks unauthenticated preview access; verify edge rate limits on media uploads and content reads. Exercise authenticated reads, friend revocation, deletion, request limits, and `no-store` behavior.
- [ ] Verify object reconciliation and media backup/restore, including legacy local files. Rehearse mobile upload, retry, deletion, and metadata stripping. Verify the shared storage, daily file-read, and per-minute transfer budgets across accounts with a disposable test database and small allowances. Record measured bytes, requests, and costs.
- [ ] Verify the deployed commit and environment flags before inviting anyone. Record local, protected hosted, and production verification independently.

For R2 recovery, securely export the database's active photo rows for the intended bucket as a JSON array of `storage_bucket`, `storage_key`, and `size_bytes`. Save a complete R2 list export with the same bucket in `Name` and `IsTruncated` set to false. Compare them with `python scripts/encore_media_reconcile.py --bucket NAME --manifest MANIFEST --inventory INVENTORY`. To verify a restored copy in an isolated directory, add recorded source `sha256` hashes to the manifest and pass `--backup-dir DIRECTORY`. The command reads local files and prints only counts. Verify legacy filesystem files from the original local media root separately.

Result / deployment and bucket labels / evidence / owner / date: ____

## Local security evidence

The local rehearsal covers the six milestone areas below. Use synthetic inputs for reproducible tests and record the separate release evidence above before any launch decision.

On December 18, 2026, the local candidate passed 177 backend tests and 99 frontend tests, plus lint, type checking, the production build, and the scratch PostgreSQL migration rehearsal. One historical migration test was skipped because its private backups were unavailable. The installed dependency audits reported zero known advisories. A 390 px browser check covered navigation, room history, seat views, and account closure controls. The R2 rehearsal checked private upload and download, inventory and recovery-copy hashes, and removal of the disposable photo. The existing Vercel preview redirected an anonymous request to Vercel sign-in. The latest local candidate still needs hosted verification.

On December 25, 2026, npm audit reported no known advisories. pip-audit reported none beyond the Pillow advisory already excluded in the validation workflow. Signed-out requests to the live library, albums, album suggestions, account export, and moderation addresses each returned 401. Album suggestions fit 320 px and 390 px browser windows using fixture data; a physical phone was not tested. Live setlist.fm and album lookups for three public shows returned the expected album. The checks that need real accounts, the hosted project, or a named owner remain open.

| Milestone | Local implementation and checks |
| --- | --- |
| Album curation | Private yearly recap, album and track favorites, dated listens, release precision and sources, and explicit review audience. |
| Home, Activity and onboarding | Four-tab shell, artwork-led Home and Activity, Diary, previewable private CSV import and undo, metro filters, and friend-plan recommendation visibility checks. |
| Photo recaps and groups | Private R2 photo round trip, compression and quota tests, RSVP, polls, meetup, album score reveal, member access, and rescheduling with host confirmation. |
| Household experiments | Reviewed seat-view gallery and consent-gated clip compression, playback, and quota tests. Real venue coverage and permissions remain release evidence. |
| Small release | Local account closure request and staff queue, privacy tests, offline preflight, isolated database rehearsal, media inventory and recovery-copy verification. |
| Commercial beta | Local supporter research, aggregate CAD scenario calculator, and provider, name migration, billing, and referral rehearsal steps. |

| Area | Local evidence | Hosted evidence pending |
| --- | --- | --- |
| Identity, privacy, and abuse limits | Synthetic Clerk-signed sessions exercised membership, blocked access, private profiles, and per-account request handling. | Two household identities, a separate account, invite and recovery delivery, Vercel edge rules. |
| Storage | Original R2 fixture round-trip and unsigned denial. Local tests exercise wrong-bucket read and delete refusal, metadata stripping, quotas, and closure request isolation. | Dedicated hosted bucket, token rotation, copy inventory and restore rehearsal. |
| Dependencies | npm audit and pip-audit checked the installed candidate after dependency updates. Ruff and the scratch migration rehearsal are available locally. | Run the validation workflow on the eventual GitHub candidate. |
| Configuration | Offline preflight and ordered migration checksums. | Real provider and deployment checks, operator access and response ownership. |

## Rights and provider approvals

| Source or use | Approval/terms to verify | Evidence / owner / date |
| --- | --- | --- |
| Ticketmaster event discovery | Provider terms, permitted caching/display, attribution, commercial access and referral approval if used | ____ |
| Spotify-linked shelf/metadata | Applicable developer/business terms, attribution, storage and commercial-use approval | ____ |
| Artwork, lyrics, setlists, recordings | Separate rights basis for each source and use; removal contact/workflow | ____ |
| User photos and seat views | Uploader rights, venue/contributor permission, distinct seat-view publication consent and takedown path | ____ |
| User clips | Recording and publication permissions, consent scope, takedown path; keep household-only until approved | ____ |
| Catalog ingestion | Approved sources, attribution, date precision/conflict handling and reconciliation owner | ____ |

No provider approval is implied by working API credentials or a successful test request.

## Manual pilot measures and operating costs

Collect counts and timings only. Do not put private review text, room messages, or media contents into analytics. Set the observation window and thresholds before invitations; the roadmap's initial qualitative gate is three friend groups, with at least two completing a second show or album activity.

| Measure | Window / definition | Baseline | Pilot result | Owner |
| --- | --- | --- | --- | --- |
| Invites sent, redeemed, and time to first meaningful action (target: within 5 min) | ____ | ____ | ____ | ____ |
| First real show posted; first review published/withdrawn; first group RSVP | ____ | ____ | ____ | ____ |
| Second use in a later event cycle; group-by-group return/drop-off | ____ | ____ | ____ | ____ |
| Low-coverage searches, unmatched/duplicate shows, privacy reports | ____ | ____ | ____ | ____ |
| Hosting/provider/email cost per active member | ____ | ____ | ____ | ____ |
| Photo/clip storage, upload, delivery cost per upload and view | ____ | ____ | ____ | ____ |
| Support and moderation time; response time | ____ | ____ | ____ | ____ |
| Retention/deletion schedule by diary, media, messages and backups; deletion verification | ____ | ____ | ____ | ____ |

Run `python scripts/encore_pilot_economics.py --help` for the aggregate JSON input and local CAD calculation.

Monthly contribution estimate supporter revenue ____ + approved referral commissions ____ − payment fees ____ − provider ____ − hosting ____ − media ____ − support/moderation ____ = ____.

## Name, URL, identity and commercial dry runs

### Name and migration rehearsal

- [ ] Shortlist names; check domains, app stores, social handles, and relevant-market trademarks with appropriate counsel. Record decision and clearance evidence before public naming.
- [ ] Inventory routes, deep links, email links, Clerk redirect/origin settings, OAuth callbacks, allowed origins, Vercel domains, analytics links, and support contacts.
- [ ] In an isolated environment, rehearse old-to-new URL redirects while preserving concert/album IDs and `view` parameters; verify sign-in, invitation, recovery, and return-to-destination flows.
- [ ] Define DNS cutover, certificate, rollback window, old-link retention, and owner. Do not change canonical URLs until the runbook and support message are reviewed.

### Supporter billing dry run

- [ ] Keep the existing supporter-interest form as research only. Before billing, choose a processor and confirm eligibility, tax/accounting treatment, privacy terms, cancellation, refunds, chargebacks, receipts and support ownership.
- [ ] Configure processor sandbox only. Exercise checkout, success/cancel/failure, duplicate webhook/idempotency, entitlement grant/removal, cancellation, refund and chargeback without real charges.
- [ ] Review free-tier boundaries and price wording with users; record willingness-to-pay evidence and monthly contribution model before enabling paid access.

### Ticket referral dry run

- [ ] Obtain written affiliate/provider approval and confirm disclosure, link format, attribution, ranking independence, prohibited placements, and reporting terms.
- [ ] In sandbox or with non-purchasable test links, verify clear disclosure, correct event destination, no private-data leakage, and fallback when links expire or tracking is unavailable.
- [ ] Record attribution and commission reconciliation method. Do not rank shows by commission or present referrals as approved before written terms are on file.

Billing/referral evidence, approver, owner, date: ____

## Release decision

Decision: **Hold / Proceed to isolated hosted rehearsal / Proceed to household rehearsal / Invite limited pilot / Commercial beta** (select one): ____

Unpassed gates and explicit exclusions: ____

Decision owner / date / evidence index: ____
