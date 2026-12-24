# Encore accounts, shared library, and friends feed

December 15, 2026 · Proposed implementation plan · [Letterboxd research and release plan](LETTERBOXD_RESEARCH_AND_RELEASE_PLAN.md)

## Release outcome

Nhihad and Rachel each sign in to their own Encore account and open the same existing concert library. Both can see the shows, shared details, and existing ratings they use today. Each controls their own attendance, ratings, reviews, and publication choices. Personal Stats, Live Recap, and Replay use the active member's history. Combined Stats remains available inside their shared library.

An invited friend starts with their own private library. Once a friendship is accepted, the two people can see the upcoming shows and concert reviews they each choose to share. Following the Letterboxd research, the diary is useful on its own, logging or rating a show is quick, and the feed gets content from actions people already take. Publishing is an explicit choice. The existing album shelf and drafts need account scoping in the first release. Album activity, media uploads, seat views, public profiles, comments, and recommendations can follow after the concert pilot.

## What Encore already has

| Area | Current checkout and implications |
| --- | --- |
| Session and attribution | The session endpoint returns one configured identity, and the Neon client writes that actor into audit fields. Replace both together so the verified member receives attribution on every write. [Identity](../backend/identity.py) · [Session endpoint](../backend/server.py) · [Neon client](../backend/neon_rest.py) |
| Existing library records | The database already has member UUIDs, per-member attendance, and one review per member per concert. The historical importer explicitly maps Rachel's attendance and legacy scores to her member UUID. Use the reviewer or attendee foreign key to establish ownership. Historical audit fields record who wrote the row, which may be a different person. The current library builder reads across the database. [Neon schema](../db/neon/schema.sql) · [Historical importer](../backend/domain/migration.py) · [Library API](../backend/library_routes.py) |
| Albums, exports, and restore | Albums are assembled with review and track notes, including draft data. Author-only draft access needs server enforcement. Exports, restore, Spotify connections, and automated backup also need appropriate account or service scopes. [Album API](../backend/album_routes.py) · [Restore API](../backend/backup_routes.py) · [Spotify API](../backend/spotify_routes.py) · [Backup data source](../sync/cloud.py) |
| Offline and navigation | The browser uses one IndexedDB snapshot and one mutation queue. Concert and album query keys are global. Stage and Classic share the library and its existing concert links, and Replay already uses the member ID. Preserve the routes and scope the data below them. [Offline storage](../frontend/src/lib/offline.ts) · [Library hook](../frontend/src/hooks/useConcertLibrary.ts) · [Album hook](../frontend/src/hooks/useAlbumLibrary.ts) · [Stage guide](STAGE_DESIGN.md) |

This assessment uses repository code and documentation. Production member mappings, record counts, provider configuration, and auth environment availability require verification during implementation.

## 1. Separate accounts with one shared library

### Identity and library model

- **Keep both internal member UUIDs.** Add a verified auth identity mapping keyed by the provider issuer and subject. Each owner receives a single-use invitation for the intended email and the preselected member UUID. Link the resulting verified identity to that member. A display name or matching email alone cannot claim an existing member. Store provider IDs separately from review ownership.
- **Add an explicit library and membership boundary.** Assign the current concert records and album shelf to one shared library with both owners as members. Give each invited friend a separate private library. Attach every legacy library query and mutation to its authorized library. Parent and child records must agree on library membership. A separate event reference can connect multiple personal or shared library records later without moving them.
- **Preserve existing collaboration.** Both owners can add and edit shared show facts and view their existing shared history, including reviews they already compare. Each owner edits their own attendance and rating. For a new joint show, add the event once and let the other owner confirm their own Going or Attended status. Retain previously recorded attendance. If both owners contributed to a show, give shared removal an explicit archive flow that preserves their contributions for recovery.
- **Respect drafts and exports.** Existing joint concert notes stay in the shared library and out of the feed. Newly designated personal drafts and notes are author-only. Album drafts and their track notes require author-only server responses, with existing published album reviews staying within the shelf audience. Personal Stats, Replay, Live Recap, and authorized exports should derive from scoped records before any aggregation. Keep rating rules, overrides, existing ranks, and the current 100-point concert display. [Product direction](../PRODUCT.md) · [Rating rules](../RATING_RULES.md)

### Sign-in and request authorization

Start with a staging test of **Supabase Auth in a dedicated Encore environment**, keeping Neon as the application database. The repository has a historical Supabase Auth integration to use as reference. Before selecting it, confirm isolated project capacity, invite delivery and recovery, and the cost of operating the intended tier. **Clerk** is the fallback if isolation or delivery makes Supabase impractical. This plan keeps the provider decision reversible until the staging test. [Prior auth architecture](../ARCHITECTURE.md#stage-2-authentication-boundary-removed) · [Supabase auth settings](https://supabase.com/docs/guides/auth/general-configuration) · [Supabase signing keys](https://supabase.com/docs/guides/auth/signing-keys) · [Clerk invitations](https://clerk.com/docs/guides/development/custom-flows/authentication/application-invitations)

1. Build invite-only sign-in, verified enrollment, recovery, and sign-out. Show the active member name in Encore's header. After sign-in, return the member to an authorized internal deep link if one started the flow.
2. Verify sessions on the FastAPI side, resolve the active internal member, and set that actor on the request's database operations. Require the applicable role, membership, or ownership for each resource and operation. Handle signed-out, expired, revoked, unlinked, and disabled sessions distinctly. Preserve public liveness checks that expose no library data. [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
3. Audit existing direct endpoints as well as the main library response. Cover reviews, attendees, edits, album reads and drafts, mutation results, version-conflict payloads, CSV/JSON/calendar exports, restore, and Spotify connections. Bind Spotify callbacks to the initiating verified account. Lock down or rate-limit provider-backed lookups before widening invitations. Confirm legacy deployment URLs with live credentials cannot still serve the old single-identity API.
4. Use a dedicated read-scoped service identity for the scheduled backup of the shared library. Give restore an explicit operator role, target-library checks, and contributor validation in the transaction. Rehearse the SQLite/XLSX and any configured private mirrors. Keep friends' data outside the household backup scope unless separate recovery is designed. [Backup guide](BACKUP_RESTORE.md)

### Offline boundary

Key React Query data and IndexedDB snapshots by member and library. Stamp both on every queued write. On sign-out or switch, stop flushes, cancel in-flight reads, clear rendered state, and guard against late responses rendering under a different account. Preserve pending writes in the original account's isolated queue. Resume them only after that same account is verified. A 401 pauses pending writes for sign-in. Lost permission requires a review or discard path. Preserve row versions, conflict handling, and idempotency.

The current legacy queue lacks trustworthy per-item ownership. Flush known pending edits before cutover or preserve an isolated local recovery copy for manual reconciliation. Quarantine unassigned items instead of replaying them under a new account. Clear the old unscoped cache after reconciliation. Continue offline journal work within a previously verified account context and define when it expires. The Friends feed and publication controls are online-only in the beta, so visibility changes take effect on the next authorized read.

## 2. Preserve and verify the library during cutover

| Step | Work and required evidence |
| --- | --- |
| **Inventory** | Read the authoritative environment through an authorized, read-only path. Identify the two member UUIDs from membership and corroborate with reviewer IDs, attendee IDs, and migration references. Produce a private manifest of active and deleted records, concerts, attendees, concert reviews, rating rules, albums, tracks, album and track reviews, and per-member result counts. Flag ambiguous ownership for private confirmation. |
| **Rehearse** | Verify a restorable backup. Use isolated staging and synthetic fixtures for routine testing. If parity requires production records, use a restricted environment. Apply additive identity and library migrations, backfill one shared library, and rerun to prove no duplicate memberships, records, or links. Preserve concert, review, and album IDs, original dates and time precision, rating inputs and overrides, notes, seats, companions, setlist references, legacy rank, and soft-deletion metadata. |
| **Compare** | Match original IDs and values against the pre-change snapshot, allowing only documented metadata additions. Compare both owners' attendance and review counts, calculated scores, paid amounts, rankings, Replay eligibility, album drafts, and deep links. Include a legacy review whose reviewer differs from its audit actor. Require zero feed publications from the backfill. |
| **Switch** | Reconcile outstanding offline work, briefly pause writes, take the final backup, validate the backfill, and enable auth and access controls together. Both owners check their own history and the same shared show. An independent test account verifies isolation before inviting friends. |
| **Recover** | Keep a rollback build that still enforces authentication and ownership. If validation fails, hold writes and recover using the rehearsed process. After writes resume, preserve the post-cutover delta before reverting data. A data provider switch requires separate reconciliation. [Provider rollback notes](DATA_PROVIDERS.md#rolling-back) |

A restored account link should reactivate access to the same stable member records. Account deletion or disconnection should follow an explicit ownership and retention process that preserves the other member's independent contributions. Define the user-facing deletion and export process before admitting outside friends.

## 3. Friends, shared shows, and publishing

### Audience and friendship rules

| Viewer | Shared library | Friends posts |
| --- | --- | --- |
| Nhihad or Rachel | Both can read the existing library. Each edits their own attendance and review, with shared editing permissions for event facts. | Can see intentionally shared posts after accepting the connection. The library remains accessible based on its separate membership. |
| Invited friend | Starts with their own private library. | Can see the author's shared Going posts and published reviews after both accept the connection. |
| Signed out, pending, removed, or blocked | Each library requires active membership. | Friend-only plans, reviews, direct links, and counts are unavailable. |

Use **mutual accepted friendships** for the pilot. Find people by opted-in handle or a one-time invite link, without exposing email addresses or importing contacts. Allow either member to remove the relationship. Blocking removes access in both directions and prevents new requests while active. Muting only changes the viewer's feed. Add a report action for a profile or post and assign responsibility for the review queue before widening invites.

Default to **Private**. The proposed **Friends** audience is current accepted friends, including people accepted after publication. Explain this at publish time so members can choose knowingly. Any member can withdraw their own post without deleting their underlying log or review. Recheck the audience on feed, profile, shared show, and direct-link reads. Keep exact seat, price, ticket barcode, personal notes, companion names, email, projected scores, rating components, and account identifiers out of social responses.

### Shared event identity

Create a small event directory separate from the private library record. Store only approved event facts such as artist, venue, city, local date, known start time and zone, event status, artwork reference, and provider references. Link a private record to an event when a member chooses to share or saves an already shared show. Preserve the existing concert UUID for private links.

Use an authorized provider ID where available. For manual entries, suggest matches by artist, venue, local date, and start time when known. Ask the member to choose when multiple shows could match, including early and late sets, repeat nights, and festivals. Leave an unknown show time blank. Keep manual creation usable even without a provider. Use reviewed merges and aliases so resolving duplicates preserves each member's attendance and review.

Keep the existing private detail link and introduce a separate authenticated social detail, for example an Encore link with a show query parameter. A friend can open the allowed show facts and visible posts, then choose **Save show** to add a private record to their own library. Repeated saves resolve to the same member-library record. The shared show page can link back to an existing private record only when the viewer has access.

### What the Friends tab shows

Use the shared Encore header and a lightweight Friends surface. Keep Stage as the default Concerts destination, including the logo link, and keep Classic and existing deep links working. Use original Encore styling and the established artwork helpers, native scrolling, focus handling, and reduced-motion preference. [Stage guide](STAGE_DESIGN.md)

- **Upcoming** displays intentionally shared Going plans, ordered by local event date and known time. Show the friend, artist, venue, city if known, and date. Combine multiple visible Going posts for the same show if useful, counting only people the viewer can see. A private save creates no feed item. Withdrawing a plan or cancelling a show removes it from Upcoming. Ask the author to reconfirm a rescheduled show before it reappears. Use the venue's local date for date-only shows. Passing the show date does not mark a member Attended.
- **Recent reviews** orders by publication time with a stable tie-breaker. Show the friend, show date, final score if shared, and preview of the approved review text. Support score-only, text-only, and a genuine zero rating. Use the Python rating result and the existing concert display scale. Members can mark Attended and save to the diary first, then select **Share with friends** and preview the fields friends will receive.
- **Updates** keep one active Going post and one active review post per author and show. Editing a private review leaves the shared version as last approved until the author updates it. Updating a published review changes it in place without sending it to the top of the feed. Allow an intentional historical share with the show date distinct from the publication date. Clear the post from friend surfaces when it is withdrawn or its source record is deleted.
- **Empty states** point to Invite a friend, open the next saved show, or log a past show. Preserve an authorized destination through sign-in. Show a reconnect state when the Friends feed is unavailable offline.

### API and publishing contract

| Surface | Proposed contract |
| --- | --- |
| **Account and connections** | Current account and library context, invitation redemption, opted-in handle lookup, request/accept/decline, and mute/remove/block/report. Each operation checks the actor and relationship. |
| **Library** | Existing library calls with verified membership and contribution-level permissions. Scope child rows, draft content, exports, restore, mutation responses, and conflict responses on the server. |
| **Share and withdraw** | Persist publication author, shared event, source attendance or review reference, type, audience, active state, first published time, and approved score/text. Unique keys prevent duplicate cards. Commit source-dependent changes and publication state consistently. Allow a member to withdraw regardless of the underlying log's age. |
| **Read feed and show** | Query posts against live relationships and the permitted audience. Use ordered cursor pagination for reviews and bounded date queries for upcoming events. Recheck on every page and every direct link. Apply a private cache policy and avoid embedding friend-only text in external link metadata. |

Build a dedicated social response with an explicit field list. For review text, store a snapshot of only the fields the author approved. This gives the member a practical separation between diary edits and what friends see. Revoke relevant posts when an account is closed, the author withdraws the share, or the underlying source is removed.

## Release sequence and verification

| Work package | Milestone | Gate |
| --- | --- | --- |
| **A. Inventory and staging** | Two identified legacy members and a recoverable rehearsal copy. | Owner mapping and parity verified. Provider invitation and recovery work in isolation. |
| **B. Two-owner accounts** | Nhihad and Rachel log in independently and reach the same Stage library. | Both confirm their history and one shared show. Each can edit their own review. The server denies editing the other's review. Scoped backup, restore preview, and exports still work. |
| **C. Separate invited member** | A third test account starts with an empty library and can add a private show. | No household access through direct URLs, album drafts, results, conflicts, export, or restore. Test same-browser switching, multiple tabs, expiration during a queued sync, and stale network responses. |
| **D. Friends vertical slice** | An accepted test friend sees one shared Going plan and one shared review for a synthetic show. | Verify invite, accept, save, share, reschedule, cancel, attend, review, edit, withdraw, remove friend, and block. Test no-history accounts, group counts, stable pagination, local midnight and time zones, zero ratings, and outages. |
| **E. Small live pilot** | A few invited friends use the feed across real shows. | Track accepted invites, first logs, shared plans and reviews, useful friend actions, duplicate or unmatched shows, and privacy reports. Validate the experience across more than one event weekend before expanding. |

Use these as release gates without setting public dates. Deliver the account foundation independently so Friends can be disabled while the private journal remains available. For implementation, add multi-account cases to the backend suites and run the complete backend suite. Run frontend lint, typecheck, tests, and build, then verify Stage and Classic across desktop and mobile with synthetic/read-only QA records. Check browser history, deep links, keyboard and touch, and reduced motion. [Library tests](../tests/test_library_api.py) · [Album tests](../tests/test_album_api.py) · [Frontend commands](../frontend/README.md#validate-changes) · [Stage acceptance checks](STAGE_DESIGN.md#acceptance-checks-for-future-changes)

### Account foundation checkpoint · December 15, 2026

- The read-only Neon inventory and local PostgreSQL rehearsal verified that the existing two members can be attached to a shared library with no row rewrites. The local restore matched both members' library responses and analytics. The comparison normalized attendee and review array order because those child queries have no explicit order.
- The additive migration creates library memberships, external identity associations, and links to existing concerts and album records. The backfill uses explicit IDs from the reviewed snapshot and rolls back on conflicting ownership or library assignments. Both ran twice in the rehearsal. A third member's library started empty, and a duplicate external subject failed. Album drafts and track scores were covered with synthetic data because the source had no album rows. [Foundation migration](../db/neon/migrations/20261215150000_account_library_foundation.sql) · [Backfill](../scripts/encore_account_backfill.py)
- The account foundation is still local. Before a cutover, exercise real invitation and recovery in a dedicated auth environment, wire verified sessions and route-level library permissions, and rerun the parity and isolation checks against the current source. The two visible Supabase projects are active. Check quota and ownership before assuming a dedicated free slot is available, and use the Clerk development-instance path if a separate Supabase project is unavailable. [Supabase project limits](https://supabase.com/docs/guides/platform/billing-faq) · [Clerk access modes](https://clerk.com/docs/guides/secure/restricting-access)

### Accounts and Friends implementation checkpoint · December 15, 2026

The isolated account branch adds a verified Clerk identity path, account-scoped Neon transactions, member-specific offline storage, and an independently enabled Friends tab. The existing shared library opening and private exports are retained. The Friends pilot supports handles, accepted requests, muting, blocking, report submission, private saves, shared Going plans, and explicit review publication and withdrawal. Matches initially use the concert that was shared and copies saved from its shared show page. Cross-provider deduplication and wider catalog matching are later work.

Local integration QA used real PostgreSQL with synthetic records and signed test JWTs. It covered verified email enrollment, wrong and expired claims, revoked sessions, separate ownership, album draft privacy, a third member with an empty journal, scoped backup, and publication revocation. The browser reviewed Friends, shared shows, Stage, and Classic using fixture sessions. These checks do not exercise a live Clerk application's invitation and recovery emails.

**Hosted staging configuration**

- Create a Clerk development application, select Invite-only access, then apply the account, enrollment, and Friends migrations in order to an isolated Neon database. Use synthetic records for provider and browser QA. Keep the live database URL out of staging. [Clerk access modes](https://clerk.com/docs/guides/secure/restricting-access)
- Backend settings are `ENCORE_AUTH_MODE=clerk`, `DATA_PROVIDER=neon`, `DATABASE_URL`, `CLERK_ISSUER`, `CLERK_SECRET_KEY`, and `CLERK_APP_ORIGIN`. The frontend requires `VITE_CLERK_PUBLISHABLE_KEY` at build time. The secret key belongs on the backend only. Use `ENCORE_FRIENDS_ENABLED=true` in staging for the social checks. Keep it disabled during the initial owner account rollout.
- Use the invitation script against staging with a reviewed member UUID. Its private-link mode disables email delivery and writes the returned link to a local file. Real invitation and recovery delivery need to be exercised with explicitly designated test inboxes. [Invitation script](../scripts/encore_auth_invite.py)
- Before admitting any outside accounts to the live database, configure the backup process with the shared library UUID and verify a scoped run. Integrate with the currently installed backup changes, including any configured mirrors. Resolve pending old browser changes and previous deployment aliases before applying the cutover.
- Run the Postgres integration suite with the local PostgreSQL binary directory set in `ENCORE_TEST_POSTGRES_BIN`. The fixture starts its own private Unix-socket database and needs no hosted secrets. [Integration tests](../tests/test_accounts_friends_postgres.py)

### Hosted preview checkpoint · December 16, 2026

The [private Vercel preview](https://encore-private-preview-m6uti3lim-nhihadhassan-2432s-projects.vercel.app/) uses a dedicated Clerk development instance in Invite-only mode and a separate Neon database seeded with synthetic records. The browser opened Stage as Preview Owner and showed both sample concerts. A direct unauthenticated request was redirected to Vercel authentication.

Clerk issued and accepted test invitations. Encore bound two author identities to the same sample library, and the separately enrolled friend opened an empty library. The invitation redirect includes a one-time Encore enrollment proof. The server accepts that proof only for the invited member's verified email. This covers the observed Clerk signup behavior where the user profile lacked the invitation metadata.

In the hosted recovery test, Clerk rejected the wrong code, accepted the test code, changed the synthetic account's password, rejected its old password, and accepted its new password. The recovered account reopened the same Encore member and concert records. These tests used Clerk's reserved test addresses and code. Inbox delivery is a separate verification step. [Clerk test-mode documentation](https://clerk.com/docs/guides/development/testing/test-emails-and-phones)

## Decisions to confirm before inviting people

The proposed permissions preserve existing two-person visibility and shared editing, give each person sole control of their new drafts and friend posts, and use private-by-default sharing with mutual acceptance. Confirm whether the Friends audience should include people accepted after publication. Confirm both owners' account emails privately through the invitation workflow. Keep addresses and the mapping manifest out of the repository.

The first implementation task is the read-only ownership inventory and rehearsal. The first feature milestone is both owners signing in separately and comparing the same real concert with both original ratings intact. Add the feed to that foundation as a separate release.
