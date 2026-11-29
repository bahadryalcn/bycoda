---
name: feature-session-recovery
description: "Use when changing recovered conversations, the recovery panel, chat splits and journals. Not for archived conversations; see feature-archive."
---

# Session recovery

Own interrupted-conversation recovery, previous chat splits, attention/verification, selection and journal maintenance across workspace UI, session models and Host storage. File-copy recovery has separate source authority; opening recovered entries navigates without submitting a turn or deleting history.

## Source starts

- Dialog composition and file-copy sections: `src/app/workspace/layout/`; rail entry: `src/app/shell/`.
- Conversation actions/journal: `src/app/workspace/sessions/`; boot/retirement: `src/app/model/`; session state: `src/features/sessions/`.
- File-copy actions: `src/app/workspace/files/`, `src/features/files/`; conversation and deletion storage: `host/store.ts`, `host/sessions/`; editor copies: `host/editor-drafts/`. The saved layout is `src-tauri/src/workspace_snapshot.rs`; the desktop has no session database.

## Workflow

1. Trace dialog, action hooks, journal and status verification; separate conversation entries from file copies.
2. Compute eligible/all, selected/shown and hidden populations; recheck locks, identity and membership across preparation and tab insertion.
3. Retain successful opens while reporting remaining failures and journal-save/ack errors separately; retry without duplicate tabs or unknown writes.
4. Exercise restore, already-open, unavailable/read-error/stale-remote, partial success, close/save failure and independent copy search/open/retry.

## Preserve

- Boot captures only eligible in-flight interruptions, excluding inbox asks, orchestration leads and unsent remote chats; remote Host work remains running.
- The Host runs every provider turn and recovers its own interrupted work; the desktop only lists, opens and notes interrupted conversations, and never resumes a provider process itself. Live, pending and unknown owners stay protected.
- SSE teardown does not prove provider retirement or authorize local interruption/continuation; remote Host activity is independent of local page retirement.
- Auto-resolution removes only references confirmed Done/Idle. Loading, unreadable, unverified and unavailable remain unresolved; boot opens only for attention work.
- Each interruption note gets one launch that may continue it automatically; journal membership does not block or grant it. Cleanup neither stops work nor deletes history.
- A dead WebView2 browser process relaunches through native finalization with a crash-loop budget. A native dialog asks first when an owned Host, desktop agent or terminal would stop; only a dead main renderer reloads.- Owner Stop is terminal idle, including legacy interrupt notices and adjacent quit markers; retain transcript bytes and consistent Host list and recovery classification.
- Attention includes unknown/unavailable. Failed reads never prove absence; keep retry available.
- Open all/Restore includes eligible filter-hidden rows; selected actions intersect shown rows while retaining hidden selections.
- Restore saved chat splits without replacing unrelated work or recreating stale editor/terminal panes. Deduplicate aliases/tabs and retain exact remote identity, authored titles and provider context.
- Durable deletion fences late saves and imports and boot references across restart; unknown lookups retain retry and renderer guards never expire by timer.
- Serialize journal writes with rollback, duplicate guards and lock/privacy rechecks. Conversation maintenance cannot clear file copies; unknown effects keep their original identity.
- File-copy capture/recovery/checkpoint proof retains exact source, normalized text, digest and byte accounting; rejected capture cannot claim durable recovery or completed save.

## Focused checks

Select recovery model/action/panel/journal tests in `src/app/model/`, `src/app/workspace/sessions/`, `src/app/shell/` and `src/features/sessions/model/`. File-copy changes also need `src/app/workspace/files/` and `src/features/files/` suites; UI fixture: `tests/browser/sessions/session-recovery.spec.ts`. Cover partial/read/save failures. Live Host verification and restore need isolated integration evidence beyond fixtures.

## References

- [Source owners](references/surfaces.md): UI, journal, Host and test seams.
- [Recovery contracts](references/contracts.md): retirement receipts, eligibility, exact source and selection details.
- [Owner decisions](references/decisions.md): durable choice provenance.
- [Conversation recovery](../../../docs/guides/search-and-recovery.md): user-visible actions.
- [Editor draft recovery](../../../docs/guides/editor-draft-recovery.md): independent file copies.
- [Host runtime](../../../docs/reference/host-runtime.md): source authority.
- [Testing order](../../../docs/reference/testing.md): focused checks and evidence.
