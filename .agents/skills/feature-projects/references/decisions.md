# Project navigation decisions

## Group pinning and moving — 2026-11-11

Owner: "gruplar pinlenemesin" and "move to groupta seçilen group a bir daha tıklanırsa ungroup olması gerekiyor".

Only ungrouped projects offer pin actions. Groups and linked workspaces offer no pin action. Selecting the checked destination in Move to group removes the project or workspace from that group; no separate Ungrouped row is needed.

Legacy persisted group pins are ignored while preserving saved group order and other group data. Group and linked workspace menus retain available cached Git change summaries when hover actions replace row indicators.

## Groups, workspaces and projects — 2026-12-01

Owner: "Hepsi aynı hizada olmalı", "verdiğim Work etiketi altındakilere yansımalı" and "Grup olarak değil, en fazla grubun altındaki workspace olarak görünmeliler".

- A group holds workspaces and direct projects as aligned siblings; a workspace holds its own projects. `projectGroupTree` is the one order and naming for flat lists ("Group / workspace"). Pass it only the groups that may be shown, so a hidden or locked parent is never named.
- Personal or Work comes from the nearest explicit tag: the project's own, then that of the group or workspace it is filed in, then the group above. A workspace root follows where it is filed, not its own workspace's tag: an update or the rail order must never change which accounts a project may use. Stored tags are not rewritten. The tag never decides a lock or privacy state; those inherit from any locked parent.
- Lists show a workspace root under its workspace. If several workspaces share the root, only where it is filed decides.
- Importing a workspace file reuses only the workspace linked to that file, or the one open synced workspace without a local file that matches both its folder and its name. Filing by name uses only open, ordinary groups. A locked or hidden group is never reused, and its projects are not opened, renamed or moved by a workspace import.
- A phone grant for one group never shows a project that another locked or hidden group also protects, except the group's own parent.
- Importing a workspace file or sessions, and folders added by a linked workspace's sync, file only projects that are not filed anywhere and are not the root of an existing workspace. Filing a root moves its whole workspace, with the tag and lock its projects inherit. A workspace import is refused when its root is locked or hidden.
- A root shared by two locked workspaces stays off the phone, even with every grant: a concealed row depends on one group's grant and its parent's, so it cannot require both workspaces' grants.
- A linked workspace's sync never takes a project out, whether the workspace is locked, hidden or open: a project unfiled while it is open would stay visible when it locks. The notice names nothing, because notification history keeps its text. Removing a root's data keeps its filing; removing a whole group unfiles its projects on purpose. Adding a project to a group files only the picked folders, and checks the group and the folders again inside the mutation.
- Filings made by a workspace import, session import or linked sync are automatic, and are marked only on this computer (`markAutomaticFilings`). Every other filing is the owner's, including all that existed before the mark. Once this computer has read another computer's filing, an automatic one never replaces it: it takes that filing over, or waits unsent until its group exists here. Filing the project again, also in the same group, makes the filing the owner's, and it syncs. When two owner filings conflict, the normal revision check decides.
- Removing a project's data on one computer is not a choice to unfile it: one mutation (`purgeProject`) forgets its ids for every Host before the rail entry and the filing go. Renaming a workspace's root moves the workspace with its filing. A project that sync adds is filed before it appears on the rail.
- Limit: a linked sync can still add an open, unfiled project to a locked or hidden workspace. This hides it, but can change its tag and accounts.

## One project per folder — 2026-12-28

Owner: "başka sorunlarda olabilir bunlarıda bulurmusun bi hepsini bul", then approval to fix what was found.

- `host/projects/merge-duplicate-projects.ts` merges rows of the same folder when the Host starts, and a unique index refuses new ones. Compare two spellings only with `folderSpelling` or `workFolderKey`. Names that differ only in case merge only when the file system shows one folder.
- Every table or column that stores a project id is listed in `host/projects/project-references.ts`; its test fails until a new one is added.
- A merged id keeps resolving, so older clients and repeated requests still find their work. `project_merge_records` holds everything needed to undo a merge.
- A merged project is as protected as every folder merged into it (`store.mergedFolderProtected`).

## Moving an unsent chat — 2026-12-01

Owner: "Yazı alanındaki proje seçici ve içindeki "Yeni terminal"" and "Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz."

- Every local chat has a Host owner before its first send, so only a created or starting chat counts as started. A started chat never moves. Every pane reads one shared "send in progress" state, and the move reads it right before it changes anything.
- An unsent chat keeps its id when it moves. Its owner, workspace and folders come from the new project. Machine defaults never replace a target somebody chose (provider, model, settings and access), and the chat refuses to send what the Host does not offer.
- An account nobody chose is never saved: it comes from the project and computer the chat is in. A chosen account stays only on the same computer. An account that is still unknown is never sent as the default one. An advisor and helpers that nobody chose for a second opinion or handoff come from the same place; any choice, also Off, keeps all of them.
- A first message, and any other send that waits for a connection, account, helpers or budget, is saved as an unsent message before its first wait (`savedSend.ts`). The outbox uses the same message id, and the saved copy is removed before anything is dispatched. If saving fails, nothing starts. Each attempt holds a Web Lock, so no window offers Try again during it. After a restart, only the owner sends the message. (Coordinator, 2026-12-01.)
- Until a message is saved, the emptied composer draft must not replace the saved one. Take back and Stop work at once only during these waits; after that, the attempt ends itself. A saved `!command` never keeps the right to run. It only goes back to the message box.
- New terminal in a chat opens in the dock of that chat's project, also in a split.
