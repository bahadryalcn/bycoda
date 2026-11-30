# Notes document default

Historical provenance, not authority to change notes or send chat context.
Current explicit instructions and retained user choices take precedence.

Source recorded in the previous card: owner conversation
`0567326f-aade-4baa-89f3-b44c6256ae9e`, 2026-10-27.

> Make a single editable document the default (my recommendation) (translated)

This superseded the earlier Split fallback, not existing retained Source/Split
choices, explicit Save, canonical Markdown or selection/undo ownership. Inspect
the current mode store before changing persistence or claiming restart retention.

Owner request, 2026-11-12:

> Remove delete from here, keep only the note details and show them properly. While
> typing it shows "unsaved"; no need to say save or even show saved. (translated)

The library editor autosaves silently: no Save button, no saved/unsaved/saving
text; failures, conflicts and recovery still show. The header "..." popover shows
details only; deletion stays in the library context menu and selection mode.

Owner request, 2026-11-19:

> aşağıda saved yazıyor karşısında save yazıyor

The session dock keeps manual Save in the action bar and omits routine autosave
status. The Save control shows pending work, and errors still offer recovery.

# Note name follows the first heading

Owner decision, 2026-11-22: "notun adı = metnin ilk başlığı" (translated: the note's name is the first heading of its text).

When the body has a level-one heading outside code fences, `upsertNote` stores its text as the name, and renaming in the title field rewrites that heading, so the two always match. A body without one keeps its stored name (older notes keep theirs); the first-line fallback applies only to blank names.

# Blank notes and the editor actions menu

Owner decision, 2026-11-28: "evet senin dediğin gibi olsun" (translated: yes, do it as you proposed), approving automatic deletion of blank notes and replacing the editor's Details popover.

The Details popover is gone: the editor header has a Note actions menu (copy as Markdown, duplicate, delete) and a status line under the editor shows project, file, size, dates and save state. Delete from either menu opens the library confirmation. A note the user leaves (another selection, or closing the library) is deleted silently only when its stored title is empty or "Untitled", body is blank, it has no tags or session link, and it has no unsaved draft or save in flight. Selection supports Ctrl/Cmd and Shift clicks with bulk move, tag and delete.

# The save version sits beside the note, and linking is explicit

Owner request, 2026-11-30: "not filanda kaydedilmiyor sanki bunlarında düzeltilmesi gerekiyor" (translated: notes and the like don't seem to be saved either; these need fixing too).

`notes.upsert` takes `{ note, expectedUpdatedAt }`. The Host never reads a version inside `note`, and the contract no longer has that field, so strict callers are refused. The app builds every save in `saveOnHost`, and `notesRequests.test.ts` checks its requests against the real contract instead of a mock. An ordinary save keeps a note's session link; only `linkSession: true` with a `sourceSessionId` changes it.

# Closing a failed save notice keeps the draft

Owner request, 2026-11-30: "böyle hatalarda kapatılmıyor ve engelliyor beni. Bunlarda kapatılabiliro lması gerekiyor." (translated: errors like this can't be closed and they get in my way; it must be possible to close these too).

Closing "Could not save note" only sets `noticeClosed` on the library draft: its edits and error stay, and the Notes library still offers Recover draft, also for a note that was never stored. Every library save outcome goes through `setDraftError`, so the next failure shows the notice again, even with the same text. The input capacity notice stays closed until capacity returns.
