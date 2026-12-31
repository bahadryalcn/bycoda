# Explorer and file content

The file path, save status, Blame toggle and Save sit in the toolbar above the code;
in a diff the same row also holds the change counts and change navigation.

With Blame enabled, drag the divider at the annotation column's right edge to resize
it between 72 and 320 pixels (120 by default). Focus the divider and use Left/Right
arrows (Shift for larger steps), Enter or double-click to reset, and Escape to cancel
a drag. Narrow editors limit the column to 45% of their width; widening the editor
restores the chosen width. The chosen width is remembered, and editors opened later
start at it.

Files opened from a conversation appear beside the conversation, with the viewer
chosen for the format: rendered HTML, PDF, Word (`.docx`), UYAP UDF (`.udf`) and
Markdown previews, or a source editor for text and code. Word documents are
view only; use **Open in default app** to edit one. `.udf` documents support
direct inline editing and saving (`Mod+S`) right in the side pane; saving an
electronically signed `.udf` warns before stripping the stale signature entry.
If a spreadsheet or `.udf` changed on disk after you opened it, saving stops,
your draft stays and **Reload from disk** loads the new version. Image links retain their image dialog; video links
open a media dialog with playback controls. The conversation and its composer
draft remain available. Opening a file beside the conversation again reuses its
pane. File opens outside the conversation continue to follow the saved file-tab
preference.

On desktop, **Open in Chrome** saves pending edits before opening an HTML file.
For a connected computer, it uses a private read-only URL on this computer.
Relative links to HTML pages, styles, scripts and images work inside the file’s
folder and its subfolders. Hidden paths, external scripts and requests outside
that folder are blocked. Keep the URL private. Reopen the file after 15 minutes
of inactivity, a connection change or an app restart.

HTML previews keep their live page while you read or switch to Source. Closing
the viewer releases its preview, including when the opening reply was lost.
Reloading or closing the desktop window retires its old preview capabilities;
another window cannot close a live preview it does not own. If opening fails,
the error and Reload preview action remain beside the original source.

The preview sandbox restricts external data requests and hidden files, including
secret configuration folders. Its information control explains these limits.
For a saved HTML file, **Open saved file in default app** explicitly opens that
file outside the app sandbox. It opens the saved bytes, not unsaved editor changes;
failure stays visible without closing the live preview. Inline-only content has
no external-file action. No network or file-access permission is relaxed.

When a reply names an output folder and then lists filenames, file links also
check that folder. A project-prefixed folder such as `ui-tests/investor-deck/`
works when the conversation already runs inside `ui-tests`. Existing direct
paths take precedence; fallback paths must exist on the conversation's owning
computer. This applies to HTML, PDF and Word links as well as other files.

Images, documents, audio and video on a connected machine are copied to this
computer before they open. The opening state shows received and total bytes and
a **Cancel** button that stops the copy; **Retry** starts it again. Images stop at
10 MB and documents at 25 MB. Local files open directly with nothing to cancel.

A text file too large to edit opens as a read-only preview with Previous and Next
pages, on this computer or on a connected machine. If that machine's Host is too old
to page files, the preview names the update to make and offers Copy path instead of
Retry, since retrying cannot succeed.

The Explorer header identifies the current tree root, which may be a worktree
branch rather than the project name. Its full path remains available separately
from workspace switching. Use the root control to collapse or expand the tree;
file and folder context menus retain their filesystem actions.

If you switch projects while a submitted file creation finishes, the file stays
in its original folder without opening over your current editor. IME candidate
confirmation in the tree does not open files or change the selection. The tree is a
single Tab stop: Tab enters it once on the selected row (or the nearest visible
parent, or the first row when nothing is selected) and the next Tab leaves it; use
the arrow keys, Home/End and typing to move between rows.

The compact header keeps New File, New Folder, Collapse All, search and refresh
as icon actions next to the root name; each has a name and a tooltip. In a narrow
pane Collapse All and search fold into the Explorer actions menu, whose first group
is New File and New Folder; reveal in the file manager and the excluded-files
preference follow in a separate group. The header creates beside the selected file
or inside the selected folder (the root when nothing is selected); the context
menus of the root, an empty area, a folder and a file name the folder they create
in. All of them open the same inline name field, which sits on the tree row grid
at the target folder's depth and shows what it creates and where. Collapse All keeps
the selection, the open editor and any name being typed. Creating is disabled, with
the reason, while another file operation runs; a rejected name stays editable on
its row. **Settings > Files and navigation > Explorer > Show excluded files** saves
this choice. Ignored files remain visually subordinate and retain their Git state.
Search stays inside the Explorer pane. Match case, whole word and regular
expression toggles sit inside the query field. The chevron opens the Replace row;
**Toggle Search Details** independently shows include/exclude fields, aligned
with the query. Saved path filters reveal those fields when search reopens.
The compact Reset action clears search options and keeps the query.

**Replace All** previews exact occurrence and file counts, then asks for
confirmation before changing files on the project’s owning computer (local or
connected Host). Regex replacement supports `$1` and `${1}` capture references;
plain replacement treats dollar signs literally. Replacement applies to matching
lines on the current search page, including every occurrence on those lines.
Limited search results therefore mean limited replacement scope. Files changed
since the confirmation preview are skipped and reported. Search refreshes after
replacement; failures remain visible alongside the completed counts.

Replacement preserves UTF-8 (including BOM) and existing line separators, uses
atomic writes, and skips binary, non-UTF-8 and over-512 KiB files. Include/exclude,
case and whole-word controls apply to replacement too. Open dirty editor buffers
remain intact: existing external-change handling blocks autosave and presents a
disk conflict for review; clean buffers reload through the same file watcher.
Per-file/per-match replacement and preserve-case are not available.

Selection scope is shown when selected entries are hidden by the current filter.
Review that scope before acting on multiple paths.

File and folder reads retry short interruptions while the view indicates it is
waiting. A sustained interruption shows a recovery action. Permission and
validation failures appear immediately. If the listing refresh after a filesystem
change fails, recovery rereads the listing. Moves, deletions, pastes and saves
require a new deliberate action before they run again. Empty, loading and failed
folders have distinct states.

Preview and Source keep their mounted document state when you switch modes.
Saving preserves the existing LF, CRLF or CR separators, including mixed files.
New line breaks use the file's most common separator; editing one line does not
normalize every other line. Draft recovery retains the same separator information.
If separators cannot be matched safely, saving stops and keeps the edited buffer
for review and retry instead of changing the rest of the file.

Saving a connected Host file checks that its contents, target and access permission
still match before replacing it. Unsupported text encodings, multiple hard links
or permissions that cannot be preserved stop the save and retain the editor text.
If replacement cannot be confirmed, the error names recovery candidates. Inspect
the saved file and those candidates before retrying; an uncertain result is not
a confirmed failed write.

The upper-right button shows the view you can switch to. Select the eye for
Preview or the code icon for Source. Markdown files opened from chat start in Preview and
reopen in the last selected mode during the app session. A chat link with a line
number reveals that line when Source is selected.

`.json` files open in a **Tree** view with search and expand-all and collapse-all. `.log` files open in a **Log** view that keeps terminal colors and line numbers. Use the code icon for **Raw** and the eye to return to **Tree** or **Log**. Opening a file at a line uses Raw.

In a Markdown preview, hold Ctrl and scroll the mouse wheel to zoom between 50%
and 200%, or use the minus and plus controls. Click
the percentage to reset to 100%. Preview zoom stays in that open viewer across
mode switches; source editors retain their separate code zoom.
Right-click source code (or press Shift+F10) to open editor actions: Undo, Redo,
Cut, Copy, Paste, Select All, Find, Format document and Save. Selected code also
offers Add to chat. The original side of a split diff retains reading actions;
editing actions are disabled for read-only documents. Format document uses the
same project formatter as Alt+Shift+F and changes the editor buffer; Save retains
the existing format-on-save preference. Clipboard errors appear in the editor,
and a delayed Cut or Paste does not overwrite newer edits or selections.

If formatting fails during Save, the editor still attempts to save your current
text. **Saved, but formatting failed** appears only after that save succeeds.
A failed save keeps its own error and unsaved edits; a format warning alone is
not proof that the file was saved. Editing again clears the saved claim.
Manual **Format document** changes the buffer without saving it.
Formatting uses whichever formatter the project installs (Oxfmt, Biome or
Prettier); bycoda does not bundle one. Projects without one, projects that
configure a formatter but have not installed it, and files the formatter
reports unsupported, skip formatting; Save still writes the file.
Actual syntax and execution failures still appear as format errors.

Inline syntax diagnostics use the editor's highlighting grammar, not the project's
type checker. Defaulted destructuring parameters in arrow functions are checked
with function-parameter grammar to avoid false `Unexpected "=>"` errors; invalid
parameters and syntax errors in the function body still receive diagnostics.

Editors open on the same file, such as its own tab and its Working Tree review tab,
share one document, like a file and its diff view in VS Code. An edit appears in
every one of them at once, and Undo/Redo (Ctrl/Cmd+Z, Ctrl+Y or Cmd+Shift+Z) in
any of them steps through the same history. The editor you typed in saves the
change; the others take that save as their own and do not report it as a change on
disk. An editor still holding other text, such as a recovered draft, joins again
once it is reloaded; typing into it starts a new shared history from its text.

Draft text, undo history, selection and scroll position keep their existing owners.
Closing Find returns keyboard focus to the preview's scroll region independently
of interface language. Word (.docx) previews support Ctrl/Cmd+F over their converted
text; the scroll position stays put unless the next match is off screen. PDF and
spreadsheet previews do not have Find yet; use Open in default app to search them. Code blocks and wide tables retain their own necessary
overflow; the file preview remains the document scroll owner.

Editor change ticks complement the document scrollbar. Inactive source editors
must not paint a competing ruler or receive input. PDF text layers keep their
glyphs transparent over the rendered page while selection uses the shared theme
roles. Native scrollbar, zoom, keyboard and selection behavior still depend on
the platform; this source change does not establish native acceptance.

### Search in split diffs

Ctrl/Cmd+F opens the compact search toolbar at the top of the focused pane. Both
panes keep their own query, match count and case, whole-word and regular-expression
options. Use the arrow buttons or Enter/Shift+Enter to navigate; Escape closes only
that pane’s search. Find from the application menu returns to the last focused visible
editor. The original pane remains read-only.
