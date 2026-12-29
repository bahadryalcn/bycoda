# Social contracts

Full invariant list for Social changes. The entry `../SKILL.md` keeps a summary; when a change
touches one of these rules, keep the rule's full meaning here.

## Docs that follow the screens

- A changed contract updates `docs/integrations/social.md` or `social-programs.md`.
- A changed screen or word updates `docs/guides/social-media.md` and the `social` article in `src/features/onboarding/model/wiki.json`.
- A new or changed agent action updates `host/app-skills/bycoda/references/inbox-social.md` and "Session tools" in `docs/integrations/social.md`. An owner action that an agent needs goes into `OWNER_CHAT_OPERATIONS`.

## Screens

- One home per setting: levels, limits, hours, project access and AI models in `ui/rules/` (What AI may do); the sending and AI switches in `ui/shell/`. Other screens show the value and link there.
- On-screen words differ from stored names (rule, message series, smart list; Only prepares, Asks me, By itself). Never rename stored ids to match; the table is in `docs/integrations/social.md`.

## Preserve

- Autonomy: every action has a level (`suggest` default, `approve`, `autonomous`), set per account and action. Only the owner sets `autonomous`. The owner principal never takes the autonomy path. An AI principal at `autonomous` runs within daily limits, working hours, suppression, the AI stop and the global send stop. Platform limits and the capability check still apply.
- Suppression is the single send gate for every outbound path. Resolve the target before comparing it with suppression records. A new outbound path must call that gate, not a copy of it.
- Consent is informational data. Do not add a per-contact consent gate to outreach. Imports and list changes never grant consent.
- `audience.import` caps decoded bytes, sheet range and contacts, parses spreadsheets only in `audience-sheet-worker.mjs` (a packaged sidecar, listed in `host/build.mjs`, `host/package.mjs` and `scripts/build/release-common.mjs`), and writes valid rows in transactions of at most 500 with suppression re-checked inside. A failed batch rolls back whole; earlier batches stay and the error states their count. Keep import idempotent so retry is safe.
- NEEDS_HUMAN: captcha, verification, suspicious-login and login screens are recognized and reported. No code path clicks, types or solves them, including the decision layer and the desktop layer. The desktop layer runs only when the owner is away on another computer and the step is not outreach.
- Browser windows are hidden by default; visibility is per account and owner-chosen. Live view stays capped and idle-stopped.
- Driver order: free official API first; browser only where no free API supports the operation, and only before a send is submitted. An uncertain API result is never retried through the browser.
- Program interval jitter includes stable program identity; previews of saved programs use that same identity. Accepted occurrences and publication receipts retain their existing identity.
- Feature-only Codex discovery coalesces its original pending probe and briefly caches a cloned snapshot. Explicit refresh remains available; generation capability and actual image generation retain fresh checks and existing authority gates.
- A view that draws jobs by `scheduledAt` (the Posts calendar) requests the `jobs` filter `scheduledFrom`/`scheduledTo`, a half-open epoch-ms window computed from local days, never newest-created pages; the Host orders that window by `scheduled_at,id` within the same account and project scope. Lists keep their creation-ordered pages.
- Query relevant Social jobs through indexed scopes or explicit pages. Preserve exact receipt and pending/unknown identities; legacy full-history calls and durable evidence need explicit migration or archival contracts before eviction.
- Per-conversation inbox operations (`inbox.replyOptions`, `inbox.setStatus`, `inbox.timeline`) read one thread by id or one person's threads through the store, then apply the same account and project visibility as the full view; only `inbox.unified` still scans every thread and contact. Status and tag writes merge against the stored record inside one store transaction.
- Retention prunes counter rows no reader can ask for again: `social_autonomy_counters` day/hour keys older than `SPENT_COUNTER_RETENTION_DAYS`. Besides stored metric samples (below), event dedupe, audit, AI action log, receipts, jobs, occurrences, approvals and audience data are never pruned by age. A limit that reads a window longer than the current day or hour raises that constant first.
- Meta/LinkedIn comment polling requests an indexed two-publication Host page only after its original pending comment batch drains. Persist its exact job-key continuation with provider cursors; never replace legacy pending post IDs or turn connection changes into accepted inbox data.
- `host/social/social-credentials.ts` preserves encrypted vault bytes on read/decrypt/schema failures. Sync ciphertext and exclusive Windows key creation before acknowledging persistence; a failed save may be retried after repair but never authorizes replacing unreadable credentials with an empty vault.
- Keep Host/account/project/thread identity, isolated queries, stale-result rejection, retained panels and independent drafts across navigation.
- Inbox and Content lists poll only their newest page (`useFirstPageRefresh`) and fold it into the loaded pages by id, so loaded pages and cursors survive and a poll never costs more after "Load more". Invalidation (explicit refresh, a save, Check now) still refetches every loaded page; a stale poll read is dropped.
- Project-independent Assistant account access is owner-granted per account and defaults to denied. Bind the real Room, Host, device, exact account and grant version; revoke or change invalidates issued access. Discovery exposes only read-granted account identity metadata. Account-scoped tools see only unassigned conversations on that account; personal drafts retain that account/thread and never use project facts.
- Account grant changes hold access denied while any retained voice generation is retired on its original device. Persist the requested permissions and held state across restart; retry needs signed exact-generation closure before the change commits.
- Capability, configured connection, verified account, project access, sending enabled, autonomy level and approval are distinct facts. Preserve their effective-policy gates and reason codes; do not show one adapter capability as universal provider support.
- Draft, AI suggestion and preview prepare content only. Sending, activating rules or programs, and changing autonomy require their existing explicit authority. Session tools never hold owner-only operations (people delete/export, audience import, autonomy set, policy save, program activation, browser workflow methods); `owner.run` proposes the ones listed in `OWNER_CHAT_OPERATIONS`.
- `owner.run`: one native `social.manage` question per request that no session mode or standing consent answers; the review shows exact input and stored records, which are read again after the answer. Never list an operation that carries a credential or a sign-in. File operations (`owner-file-actions.ts`) run only from `owner.run`, show the resolved path, refuse network paths, check media by content and never overwrite; an export returns no personal data to the conversation, and a preview address never enters a receipt.
- A `replyTo: "all"` rule may send AI-written text; keyword rules may send only the verified fact. Both keep the daily limit, opt-out, stop words and stops; the first also has an hourly limit per person.
- Keep exact consequence review, media/context identity, idempotent request IDs, partial batch successes and uncertain-result recovery; never resend blindly. Rate-limit retry exhaustion goes to review, not automatic resend.
- Recheck draft identity, account, policy and suppression after waits and before dispatch.
- An approval covers the full text, media, options and every target the owner saw. Review shows all of them before the approve action works.
- One inbound message gets one reply. `replies.send` reports `conflict` when another draft already answered; an approval records the cancelled sends it saw, and only a new approval with `retryApprovedAt` replaces a send that was cancelled before dispatch (`host/social/inbox/reply-recovery.ts`).
- Rules and series carry a `version`. Every write that an owner reviewed passes `expectedVersion`, and `owner.run` binds it from the reviewed record.
- Access is checked when a rule is turned on, not when it is saved. Turning a rule off needs no level. An update to a reply rule or follow-up rule leaves it off.
- `sequences.start` enrolls list members who are not in the series yet; `sequences.resume` adds nobody. A started series still obeys the account's levels, also when the owner started it.
- `accounts.changeAccess` changes one project's permissions and at most one level in one transaction, so a level is never saved without the access it needs. Lowering a level leaves permissions alone.
- Personal data: person delete and export are owner-only and go through the audience operations; delete keeps a minimal suppression record.
- YouTube API polling reserves a newest-thread read while historical pages or replies drain. Preserve the saved backlog cursor and bounded reply queue; repeated event IDs are deduplicated by Host ingest. A newest-page refresh is not complete reply-history coverage.
- Rescheduling moves only queued targets nothing was sent to, at the reviewed revision, and carries an approval over only when it matched the previous content exactly. Program posts move with `programs.reschedule`, only until they are queued.
- A first comment is approved content and is queued at most once per published job, in the transaction that stores the outcome; follow-ups recheck grants, approval or rule, pause and stops at dispatch.
- Follow-up rules are saved disabled, need an explicit confirmation of the reviewed rule to enable, are disabled by any change, and fire once per post within a daily cap.
- Feeds create drafts only, start from items published after the save, and fetch public HTTPS addresses with size and time limits.
- A preview link stores only a token hash and a snapshot of one revision; unknown, expired and revoked links answer alike, the page loads nothing external, and feedback (untrusted text) never changes a post.
- Threads, Bluesky and Pinterest are publish-only, use the official API and have no browser fallback.
- Clip source files are untrusted: FFmpeg gets local protocols only, temporary files do not outlive their job, and results enter the media library.
- Stored metric samples are the only analytics history pruned by age (400 days); reads stay under per-account daily limits and back off on errors.
- The phone decides posts through the same Host actions and revision checks as the desktop, and hides posts of locked projects.
