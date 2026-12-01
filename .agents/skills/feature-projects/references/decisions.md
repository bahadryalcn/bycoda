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
