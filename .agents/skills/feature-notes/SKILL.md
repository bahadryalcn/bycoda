---
name: feature-notes
description: "Use when changing Notes library, editing, saves and images. Not for shared Markdown rendering; see feature-markdown-preview."
---

# Notes changes

Use for Notes library and session-note surfaces. Markdown rendering is shared selectively; session and library draft stores must be traced independently. Host storage and transport changes also require their runtime owner.

## Source starts

- `src/features/notes/ui/NotesView.tsx`, `src/features/notes/ui/NoteEditablePreview.tsx`, `src/features/notes/ui/SessionNotesPanel.tsx`: library, editor and session dock.
- `src/features/notes/`: library paging/search, Markdown commands, save queues, images and context.
- `src/app/workspace/layout/WorkspaceToolPanels.tsx`: workspace mounting/navigation.
- `src/features/notes/notes.ts` (`notes.*` Host RPC client), `host/domains/notes/`, `host/notes/` (`host-notes.ts` storage in `host.db`, `note-assets.ts` images), `mobile/`: the Host is the only note store; follow the RPC and mobile consumers when changing shared operations.

## Preserve

- Keep exact Markdown, unsupported syntax, selections and undo. Editable document is the fallback. Retained Source/Split choices and explicit Save (Ctrl/Cmd+S) remain available. The session dock opens a blank document ready to type and keeps manual Save in its footer. Routine autosave stays quiet in both editors. The library editor's actions menu and the library row menu both offer delete behind the shared confirmation; a note the library itself created this app session and left while still blank (no title, text, tags, images, draft, in-flight image or save, session-dock draft or session link) is removed without one, inside its save queue and only while it is still left; no other note is ever auto-deleted. Bulk move/tag/delete, the selected count, select-all and Ctrl+A act only on visible notes outside collapsed groups, and bulk move/tag skips a note whose editor or session dock holds unsaved edits. Delete removes a selection (not Backspace); the editor menu has no Duplicate because images belong to one note.
- Library grouping/search/paging and selected-note identity must survive filtering and asynchronous results; displayed counts describe their real scope.
- The Document editor owns one selection toolbar (formatting, Add to chat, Copy) and marks itself `data-own-selection-actions`, so `SurfaceSelection` never opens a second one over it. Document mode has no formatting row; Source and Split do, and Split routes it through `NoteDocumentHandle` while its Document pane is edited. Taking focus never moves the text.
- Keep serialized autosave/explicit-save queues, CAS/expectedUpdatedAt bases, in-flight edits and conflict/new-copy recovery. Clear only submitted fields still unchanged after completion.
- Images remain note-owned with partial-success and ambiguous-result recovery. Do not replay an uncertain image write or treat a published Markdown path as durability proof.
- Add to chat prepares exact context without sending or implicit relinking. The composer names the note a message takes (`noteCard` in its options) and detaches it; `RemoteSession` sends it, queues it instead of steering, and attaches a copy again when the message returns. The Host sends a queued note only if it equals its row's. Navigation, polling and deletion must not overwrite independent drafts.
- A saved row, session-local draft map or Host acknowledgement alone does not prove complete actor coverage, crash recovery or cross-device migration.

## Workflow

1. Identify library/session scope, actual visible editor and save/image operation owners before changing layout or callbacks.
2. Trace toolbar, block actions, Source/Split and session-dock callers; preserve separate queues, permission gates and conflict bases.
3. Exercise editing during saves, navigation/deletion, conflicts/new-copy and partial image failure; update the user guide only for actual behavior changes.

## Focused checks

Run `pnpm exec vitest run src/features/notes/ui/NotesView.test.ts src/features/notes/ui/NoteEditablePreview.test.ts src/features/notes/ui/SessionNotesPanel.test.ts` plus affected library/Markdown/save/image/context tests.
For storage contracts, include `host/notes/host-notes.test.ts` and actual Host/mobile consumers. Inspect complex Markdown, toolbar targeting after mode changes, IME/undo, deep search, large paged libraries and failed/conflicted saves. Distinguish fixture from isolated-Host/installed acceptance.

## References

- [Markdown](../feature-markdown-preview/SKILL.md) for shared visibility/scroll changes; [Host runtime](../feature-host-runtime/SKILL.md) for admission/transport work.
- [Editor recovery](../../../docs/guides/editor-draft-recovery.md) when changing retained file-copy behavior.
- [Document default decision](references/decisions.md) before changing the fallback editor mode.
