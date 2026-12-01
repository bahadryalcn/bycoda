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
- `src/features/sessions/ui/InterruptedNotice.tsx`: interrupted-turn recovery; keep Continue beside the explanation without changing continuation admission or blocked reasons.

## Workflow

1. Trace the action through normal, edited-send, queued and quick-composer producers. Search labels, shortcut commands, attachment producers and callers before choosing scope.
2. Follow the submit dispatcher, queue owner and session-owned draft store. For shortcut-only failures compare persisted keybinding, focus and suggestion-popover handling with the adjacent working action.
3. Change the initiating control and its pending/error/retry behavior together with the existing Host operation when needed. Use one accepted request identity across uncertain retries.
4. Exercise the affected send/queue/steer/stop paths, remount/account/model transitions, IME and attachment lifetime.

## Preserve

- The shared text-selection menu sizes to its contents, with actions on one row in composer, transcript, preview and terminal. Its action rail scrolls on narrow viewports without dismissing the selection; page scrolling dismisses it.
- Drafts survive hibernation/remount and provider/model/account changes; preserve caret, selection, IME and configured shortcuts.
- A saved draft card offers Edit only for local chats: it removes the block and returns its text/files through composer recall. Host-bound drafts keep Send/Remove, because removing a host session's only draft discards that session.
- Preserve queue order, edit/reorder/cancel, held messages and lease ownership. Unknown delivery is held, never automatically resent.
- The unsent list holds only messages that never reached the outbox or that the Host refused for good; the outbox owns a saved message until then. Save before settling its request. Try again uses the normal submit and a new id. Rows live beside drafts (`UNSENT_ROW_PREFIX`).
- Before publishing legacy local queues, save inline attachments natively (`queuedAttachmentStorage.ts`). Validate paths, retain bytes on failure, reuse writes, keep concurrent edits. Pending storage never bypasses shared claims.
- Queue write-through (`queuePersistenceSync.ts`) retries with bounded backoff, with one persistent notice after repeated failures. Only the newest queue is written; an edit, send or removal cancels the old retry, so a stale queue never brings back a delivered message.
- An accepted steer is a Host queue row, never handed back: its row says "Steers when ready" (`queuedSteerIds`, from `steerWhenReady`) with no send or steer, but edit, reorder and remove. A real Host refusal returns the text. Its row and its pending/uncertain transcript block show as one; no dispatcher sends it.
- Keep provider, model, reasoning, account and workspace choices independent, also for custom IDs and first-send errors.
- Handoff budgets may trim earlier history/recap but keep an archive reference; keep the current request and never reject send only because optional handoff context does not fit.
- Retain attachment owning-Host identity, saved/recovered context, permission gates and resource cleanup. Failed/cancelled handoffs settle visible preparation state and keep original-source cleanup.
- Thumbnails, pasted/dropped blobs (path saved before admission, skipped names via `attachmentsFromFiles({ onSkipped })`), the total embed budget (`MAX_TOTAL_EMBED_BYTES`) and question-answer files follow [attachment contracts](references/attachments.md); never silently drop, reject or reorder a draft for them.
- Stop/cancel remains usable during preparation. Question drafts retain exact input and separate semantic lineages; bounded admission must not evict pending/unknown data.
- Citation snapshots persist with the draft outside the textarea, which holds only `[quoteN]` tokens (`citationTokens.ts`). Preserve them through remount, rejection and retained input; removing a quote drops its token and renumbers. A file comment or terminal result (`isChipCitation`) goes with its last token, renumbers on save and survives undo/cut/paste. Providers get expanded input plus literal snapshots tagged with `ref`, so quotes never trigger file or skill expansion.
- Citation previews: 6 words/80 graphemes.
- A draft with a line of 16,000+ characters moves from inline CodeMirror, which cannot measure it, to the native field (`composerInlineLongLine.ts`), with its undo/redo history (`composerInlineHistory.ts`). It returns when every line is under 8,000; a composition in the editor finishes first.

## Focused checks

- Choose Composer keys/IME/draftOwnership/queueHeld, composerDraftStore and QuickComposer suites from the surface map; add submit/queue/attachment tests only for changed behavior.
- Use the project UI matrix. Send/lease/stop changes also need isolated Host/native execution; a layout fixture cannot prove real-provider delivery.

## References

- [Surface map](references/surfaces.md), [decisions](references/decisions.md); re-search callers before broad changes.
- [Handoff and attachment behavior](../../../docs/guides/chat-artifacts-and-connected-files.md)
- [Workspace authority](../../../docs/reference/managed-workspaces.md)
