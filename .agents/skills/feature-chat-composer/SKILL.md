---
name: feature-chat-composer
description: Use when changing message drafts, send, queue, steer and attachments. Not for chat preferences; see feature-chat-settings.
---

# Chat composer

Own input preparation and its UI state. Provider/account policy belongs to feature-providers; process and delivery authority to feature-host-runtime; current/worktree policy to feature-managed-workspaces. Dictation inserts unsent text through the composer boundary; voice owns recognition.

## Source starts

- `src/features/sessions/ui/Composer.tsx`
- `src/app/workspace/sessions/submit/`
- `src/features/sessions/data/composerDraftStore.ts`
- `src/features/connections/model/unsentMessageStore.ts`, `turnEnds.ts` there (a turn's end without a pane)
- `src/features/sessions/model/chatCitation.ts`, `src/features/sessions/ui/ComposerCitations.tsx`
- `src/features/sessions/ui/SessionPane.tsx` and `ComposerAction.tsx`: an owner-stopped turn resumes from the empty composer's primary action. `InterruptedNotice.tsx` handles app and Host interruptions.

## Workflow

1. Trace the action through normal, edited-send, queued and quick-composer producers. Search labels, shortcut commands, attachment producers and callers before choosing scope.
2. Follow the submit dispatcher, queue owner and session-owned draft store. For shortcut-only failures compare persisted keybinding, focus and suggestion-popover handling with the adjacent working action.
3. Change the initiating control and its pending/error/retry behavior together with the existing Host operation when needed. Use one accepted request identity across uncertain retries.
4. Exercise the affected send/queue/steer/stop paths, remount/account/model transitions, IME and attachment lifetime.

## Preserve

- The shared selection menu fits one row. Its rail scrolls on narrow screens without clearing selection. Page scrolling dismisses it.
- Drafts survive remount and provider/model/account changes; keep caret, selection, IME and shortcuts.
- A saved draft card offers Edit only for local chats: it removes the block and returns its text/files through composer recall. Host-bound drafts keep Send/Remove, because removing a host session's only draft discards that session.
- Preserve queue order, edit/reorder/cancel, held messages and lease ownership. Unknown delivery is held, never automatically resent.
- The unsent list holds only messages that never reached the outbox or that the Host refused for good; the outbox owns a saved message until then. Save before settling its request. Try again saves its id first and hands the row over before dispatch. After a restart only the owner resends, and a saved `!command` goes back to the composer, never through Try again. Rows live beside drafts (`UNSENT_ROW_PREFIX`).
- Save inline queue attachments natively before publishing (`queuedAttachmentStorage.ts`): validate paths, keep bytes on failure, reuse writes. Pending storage never bypasses shared claims.
- Queue write-through (`queuePersistenceSync.ts`) retries with bounded backoff, with one persistent notice after repeated failures. Only the newest queue is written; an edit, send or removal cancels the old retry, so a stale queue never brings back a delivered message.
- An accepted steer is a Host queue row, never handed back. While it waits (`queuedSteerIds`) the transcript shows it as a faded sent message, "Steers when ready" (`withWaitingSteers`), not the card; a row in doubt stays in the card. A Host refusal returns the text. No dispatcher sends it.
- Keep provider, model, reasoning, account and workspace choices independent, also for custom IDs and first-send errors.
- Handoff budgets may trim earlier history but keep an archive reference and the current request; optional handoff context never rejects a send.
- Keep attachment owning-Host identity, recovered context, permission gates and cleanup. Failed or cancelled handoffs settle their visible state and clean the source.
- Thumbnails, pasted/dropped blobs (path saved before admission, skipped names via `attachmentsFromFiles({ onSkipped })`), the total embed budget (`MAX_TOTAL_EMBED_BYTES`) and question-answer files follow [attachment contracts](references/attachments.md); never silently drop, reject or reorder a draft for them.
- Stop stays usable during preparation, visible at any size. Question drafts retain exact input and separate semantic lineages; bounded admission must not evict pending/unknown data.
- Keep citation snapshots in drafts through remount, rejection and retained input. Only `[quoteN]` tokens enter text (`citationTokens.ts`). Removal drops tokens and renumbers. A file comment or terminal result (`isChipCitation`) follows its last token, renumbers on save and survives undo/cut/paste. Providers get expanded input plus literal `ref` snapshots. Never expand files or skills in quotes.
- Reply appends the final answer reference. Selection inserts at caret. Reuse identical quotes and comments. Previews fit 6 words/80 graphemes.
- Drafts with a 16,000+ char line move from inline CodeMirror to the native field (`composerInlineLongLine.ts`, `composerInlineHistory.ts`), returning once all lines are under 8,000 after composition finishes.
- Drafts stay held while cloning a project (`projectMoveHeld`); cancel or dismiss always releases them.

## Focused checks

- Choose Composer keys/IME/draftOwnership/queueHeld, composerDraftStore and QuickComposer suites from the surface map; add submit/queue/attachment tests only for changed behavior.
- Use the project UI matrix. Send/lease/stop changes also need isolated Host/native runs; a layout fixture cannot prove delivery.

## References

- [Surface map](references/surfaces.md), [decisions](references/decisions.md); re-search callers before broad changes.
- [Handoff and attachment behavior](../../../docs/guides/chat-artifacts-and-connected-files.md)
- [Workspace authority](../../../docs/reference/managed-workspaces.md)
