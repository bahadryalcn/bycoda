---
name: feature-messaging
description: "Use when changing email, Slack, Discord and Teams accounts and messages. Not for work-item accounts; see feature-inbox-settings."
---

# Messaging integrations

Inbox gives Mail and Slack separate sources. Native code owns credentials, provider
protocols and sending. The Messaging feature owns the reader and composer. Settings
owns account setup.

## Source starts

- Native: `src-tauri/src/messaging.rs` (module root), `src-tauri/src/messaging/commands.rs`
  (Tauri commands and dispatch), `src-tauri/src/messaging/store.rs` (accounts and secret files), `src-tauri/src/messaging/types.rs`
  (shared shapes), one module per provider (`src-tauri/src/messaging/email`, `slack`, `discord`, `src-tauri/src/messaging/teams`) and
  `src-tauri/src/messaging/microsoft.rs` (device-code OAuth shared by Teams and Outlook mail), `src-tauri/src/messaging/oauth.rs` (browser
  sign-in for Gmail and Slack).
- UI contract: `src/features/messaging/model/messagingTypes.ts`, `src/features/messaging/model/messagingApi.ts`; public
  exports in `src/features/messaging/index.ts`.
- Offered providers: `src/features/messaging/model/messagingProviders.ts`
  (`ENABLED_MESSAGING_PROVIDERS`) gates Settings cards, search and the Inbox connect menu;
  paused providers keep their code, and saved accounts keep their Inbox tab. Paused email
  presets live in `emailPresets.ts`.
- Messages view: `src/features/messaging/ui/`, hooks in `src/features/messaging/hooks/`,
  mounted from `src/features/inbox/ui/InboxView.tsx` with one source tab per service.
- Settings: `src/features/settings/ui/integrations/` (`BrowserSignIn.tsx` and
  `MicrosoftDeviceSignIn.tsx` run the sign-in flows), search entries in
  `src/features/settings/model/integrationsSettingsIndex.ts`.

## Workflow

1. Change a shape in `types.rs` and `messagingTypes.ts` together; both are the contract.
2. Add provider behaviour behind the five provider functions (`normalize_config`,
   `verify`, `list_threads`, `thread_messages`, and `reply` or email `send`); keep pure mapping functions
   separate from HTTP or socket I/O so tests stay offline.
3. Run the focused checks below; live provider behaviour needs a real test account.

## Preserve

- Secrets (passwords, bot tokens, OAuth tokens) stay native. The UI sees account views,
  threads and bounded message content. Errors never echo a secret.
- Saving validates before writing. A failed save keeps the previous account, secret
  and the user's draft; an empty secret field on edit keeps the stored value.
- Sign-in tokens (Microsoft device flow, browser sign-in) are read, not consumed, until an
  account save succeeds; the UI only passes the finished handle as `authHandle`. The UI
  opens the browser sign-in URL with `openExternal` and cancels a pending handle on
  cancel or unmount.
- Reading never changes server state: IMAP uses EXAMINE and BODY.PEEK; no read markers.
- Sends and replies are explicit user actions. One `requestId` per draft dedupes retries
  natively. Email validates recipients and attachments before using SMTP. Bcc is envelope-only.
- Native parsers decode MIME and supply both readable text and bounded email HTML. The UI
  projects approved HTML elements and attributes, keeps remote content blocked, and retains a
  plain-text disclosure. `email/repair.rs` makes cut or
  malformed mail decodable, and `slack/text.rs` renders blocks, mrkdwn, emoji and names.
- Parse mail bodies only through `repair` and its `Flat` result (`email/flat.rs`): it keeps
  nested messages closed and limits the parser's total work, or one mail can end the app.
  Text conversion must stay linear in the size of the message. Never hide plain text that
  the HTML may not have.
- `email/previews.rs` keeps list previews per account, UIDVALIDITY and UID, for the last
  load only. `messagingLockPurge.ts`, loaded at startup, clears it with the renderer
  caches. A load that started before a clear must never save its previews.
- `threadMessageItems.tsx` limits link and attachment elements; the rest stays text.
- `useMessageThreads` gets every account plus the shown provider; a partial account list
  would drop the other services' caches. Each account loads on its own. Search, filter and selection are kept per service.
- Thread ids are validated before they reach URLs or IMAP commands.
- Every network call has a deadline; rate limits are honoured once when short.
- Messages refresh only while the view is visible and the window is focused.
- A conversation is read in pages: `messaging_thread_messages` returns the newest page plus
  an opaque `earlier` cursor each provider validates before it reaches a URL or command; the
  cursor comes back as `before`. A refresh merges the newest page into the loaded messages
  (`threadMessages.ts`) and never drops opened earlier pages or a sent reply; only an
  explicit reload starts over. Chat uses `MessageTimeline windowed`. Mail uses
  `MailReader` with the same windowing hook and opens tall messages at the sender.
  Keep scroll anchoring and focus handling in `MessageThreadView` in step.
- Renderer caches (`model/messagingCache.ts`) belong to an account. Removing, saving or
  re-identifying an account, or a group lock engaging, drops its entries; a read that
  finishes after its account was dropped is discarded, never cached or shown.

## Focused checks

- `cargo test -p bycoda --lib messaging::`
- `pnpm exec vitest run src/features/messaging src/features/settings/ui/integrations src/features/inbox`
- `node scripts/i18n/check-locales.mjs`

## References

- [Provider setup and limits](references/providers.md) when changing auth, scopes or
  provider limits.
- [Decisions](references/decisions.md) before changing sources or content decoding.
- [Inbox settings](../feature-inbox-settings/SKILL.md) for the work-item provider cards
  that share the Integrations section.
