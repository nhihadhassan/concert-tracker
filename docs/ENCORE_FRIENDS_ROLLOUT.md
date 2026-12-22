# Encore Friends rollout runbook

Preparation only. No invitations, provider changes, migrations, deployments, or billing actions are authorized by this document. Billing stays off. Default decision is **HOLD** until the applicable evidence is recorded by an owner.

## Scope and staged gates

1. **Local candidate:** complete the checks and isolated database/media rehearsal in [Commercial Preview](ENCORE_COMMERCIAL_PREVIEW.md#verification) and [Release Readiness](ENCORE_RELEASE_READINESS.md#isolated-release-rehearsal). Record candidate SHA and results. The Dec 18 local checks are historical evidence; rerun for the exact release candidate.
2. **Protected hosted rehearsal:** use a separate Vercel preview project, isolated Neon database, Clerk development instance, and private `encore-friends-preview-photos` bucket. Keep public bucket access, public development URL, custom domain, and CORS disabled. Run `python scripts/encore_release_preflight.py hosted-friends`; apply only the ordered preview migrations in this isolated target. Verify deployment protection, edge limits, server-side bucket-scoped credentials, uploads/reads/deletion, access revocation, `no-store`, reconciliation, restore, rollback, and SHA/flags. Do not infer hosted behavior from local evidence.
3. **Household rehearsal:** only after hosted rehearsal passes, verify the two real household identities independently (enrollment, recovery, shared library, own-review edits), then a separate empty account and all privacy, export/closure, media removal, cancellation/reschedule, and support/recovery checks in Release Readiness. No outside invites yet.
4. **Small friends pilot:** only after household checks, approvals, named support/moderation/incident owners, recovery, export, and deletion/retention gates pass. Invite a small, explicitly approved cohort. Predeclare measures; roadmap target is three friend groups with at least two completing a second show or album activity in a later event cycle. Review before widening.
5. **Production cutover / commercial:** separate decision after pilot evidence, provider and rights approvals, deletion/retention operations, moderation, name/link migration plan, unit economics and acquisition evidence. This runbook does not authorize cutover or commercial beta. Billing remains disabled; any future billing requires a separate sandbox and approval gate.

## Household rehearsal

1. Sign in with each household account in a separate browser session. Confirm the expected shared library and independently attributed reviews. Test recovery using each owner's own inbox and record whether the same library and identity return.
2. In the protected rehearsal, pick a sample show and open a concert room. Have one owner set a meetup and poll and the other RSVP. Confirm the new date needs host approval if the show is rescheduled.
3. Open an album room, set a listening time, and each submit a score. Check that the reveal stays unavailable until the room's reveal conditions are met. Check that the album review and concert recap land in the right Diary.
4. Upload a compact test photo as private. Confirm each deliberate audience change and withdrawal. Use a separate test account to verify that a direct link cannot expose the shared journal, drafts, or private photo. Remove the test upload after checking it.

Use synthetic concerts, album records, and media for writes in the protected environment. Use the live library for read-only household parity checks. The separate rehearsal does not use the live journal database. Record outcomes and dates with account labels only.

## Provision approved invitees

For a new friend, an account listed in `ENCORE_MODERATOR_IDS` opens Friends and uses **Invite someone to Encore**. The link works for one person for seven days. They enter their own email, and Clerk sends the sign-up message there. This needs the `20261222140000_encore_invite_links.sql` migration. The command below remains for household members.

The [invitation command](../scripts/encore_auth_invite.py) takes its database, Clerk instance, and redirect origin from the configured environment. Verify all three against the intended release target before issuing an invitation.

- Use `--member` with a reviewed member UUID for a household member so the sign-in attaches to that member's existing history.
- Use `--friend-email` and `--display-name` for a new pilot member. The command creates a separate empty library with that person as the sole owner. An email already assigned to a member stops the command.
- Use `--private-link` with a private local output path for a rehearsal link. Use `--send` after the recipient and delivery are approved. The invitation expires after two days.

After redemption, verify the invitee's account and empty journal. Members can add each other through Friends, where the recipient can accept or decline the connection request. Record invitation delivery and redemption with account labels.

## Close a friend's account

The [closure command](../scripts/encore_account_close.py) removes one friend who alone owns their library; it refuses shared household libraries. Run it with `--email` first: this is a dry run that prints row counts. To delete, add `--apply --confirm` with the same email. It needs a closure request filed in the app, or `--received-outside-app` if they asked you directly. Set the media storage variables when they uploaded photos. Afterwards delete the user in the Clerk dashboard. Deletion cannot be undone apart from a database restore, and the privacy page promises it normally happens within 30 days.

## Invite drafts (unsent)

**Household rehearsal:** “Encore Friends is ready for a private account and sharing check. Please use the preview link I send separately to sign in, confirm your journal looks right, and try sharing or withdrawing one concert or album post. This is a test environment; please do not add other people or sensitive information. Tell me if anything looks wrong, and stop if you see someone else’s private data.”

**Small pilot:** “I’m inviting you to try Encore with a small group of concertgoing friends. You can keep your journal private and choose what to share. We’re testing finding shows, making plans, and keeping concert and album memories together. This is an early pilot, so please message me directly about any problem. Participation is optional; https://encore.nhihadhassan.ca/privacy.html explains how to export or request account closure.”

Do not send either draft until the relevant gate passes, the preview/production destination and support contact are verified, and the recipient list is explicitly reviewed. Do not include credentials or private account data.

## Cutover order and go/no-go

- Freeze the release candidate and record repository, branch, commit SHA, feature flags, migration checksums, deployment, database and bucket labels. Confirm target identity twice; stop if any target could be production during rehearsal.
- Take isolated database and media snapshots; restore into a fresh isolated target and compare counts, representative records, and media hashes. Record rollback operator and recovery steps before proceeding.
- Deploy to the protected preview with invites disabled. Verify anonymous denial and signed-in flows; capture local, protected hosted, and production evidence separately. Rotate/revoke rehearsal credentials afterward.
- Complete household rehearsal and record signed-off evidence, issues, owners, and dates. Explicitly choose **Hold** or **Proceed to limited pilot**; blank/pending evidence means Hold.
- Before a later production cutover, rehearse domain/auth/email/deep-link migration and rollback in isolation, confirm backups and incident coverage, and obtain a separate release decision. Production migration must have a tested forward plan and restore strategy; do not improvise destructive down-migrations. If migration is partial or uncertain, stop writes/traffic, preserve logs and snapshots, and recover from verified backups or the isolated environment. Resume only after parity and data-loss review.
- After pilot, assess repeat use, privacy reports, support burden, catalog coverage and operating cost before widening. Keep billing, referrals, public profiles and clips off absent their independent approvals and evidence.

## Data boundaries

Use synthetic accounts for local/hosted rehearsal. In evidence, record account labels rather than email addresses; never copy credentials, private review text, messages, or media. Pilot measurement is aggregate counts and timings only. Keep household library/journal identifiers and existing Stage/Classic links intact. Sharing is opt-in and audience-scoped; do not expose seat, price, ticket, private-note, exact-location, draft, or room data. Export/restore manifests and provider credentials stay in approved secure operator storage, never this document or the repository.

## Evidence record

| Gate | Result / evidence reference | Owner | Date | Decision |
| --- | --- | --- | --- | --- |
| Local candidate SHA and checks | `7f09c11`; 177 backend and 99 frontend tests, plus lint, types and build | ____ | 2026-12-18 | Pass |
| Isolated hosted setup, deployment controls, migration and restore | See protected preview checkpoint and remaining hosted checks below | ____ | 2026-12-18 | Hold |
| Household identity/privacy/reliability | ____ | ____ | ____ | Hold |
| Rights, support, moderation, deletion and recovery | ____ | ____ | ____ | Hold |
| Limited pilot measures and review | ____ | ____ | ____ | Hold |
| Separate production cutover approval | ____ | ____ | ____ | Hold |

## December 18 protected preview checkpoint

- Candidate `7f09c11fbd0d29d7480c482c210ada01d34d4bbf` passed 177 backend tests and 99 frontend tests, lint, type checking, and the frontend build. The historical Stage migration test was skipped because its private backups are outside Git.
- Vercel marked the [isolated preview with the commercial and chat flags enabled](https://encore-private-preview-86k9qgdnj-nhihadhassan-2432s-projects.vercel.app/?view=home) Ready. Anonymous requests redirect to Vercel sign-in. Two reserved Clerk owner accounts independently signed in and saw the same two fixture concerts. A separate reserved visitor account opened an empty library and the direct photo-recap link omitted the owner's concert title. The source was uploaded directly to the preview project from the local candidate, then redeployed with the Preview settings.
- Applied the ten December 16–17 migrations together to `encore-private-preview-db`. Existing fixture records matched before and after. At the final checkpoint, a hosted export restored into a fresh local PostgreSQL database with all 60 public tables and 34 rows matching. A managed Neon recovery rehearsal remains pending.
- The dedicated `encore-friends-preview-photos` R2 bucket has its public development URL disabled, no custom domain or CORS policy, and a one-day abort rule for incomplete multipart uploads. A 30-day, bucket-scoped Object Read & Write credential is stored in the project's Preview secrets. A signed-in synthetic owner uploaded a compact private JPEG, the app loaded its bytes, and Cloudflare listed the object. Removing it in Encore also removed the R2 object. A separate browser file-save confirmation remains pending.
- The preview project's Vercel Firewall has an active fixed-window limit of 120 requests per 60 seconds per IP for the `/api/v1/encore/media` prefix, with HTTP 429 configured above the limit. Confirm enforcement in the hosted check.
- Household enrollment, real inbox delivery and recovery, full account and sharing checks for the real household, rate-limit enforcement, and verified account retention and deletion are still open. No invitations went out and no production or billing changes were applied.

See [commercial roadmap](ENCORE_COMMERCIAL_ROADMAP.md) for product and pilot criteria and [release readiness](ENCORE_RELEASE_READINESS.md) for detailed evidence requirements. Billing is off throughout this runbook.
