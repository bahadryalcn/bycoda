# Project navigation decisions

## Group pinning and moving — 2026-11-11

Owner: "gruplar pinlenemesin" and "move to groupta seçilen group a bir daha tıklanırsa ungroup olması gerekiyor".

Only ungrouped projects offer pin actions. Groups and linked workspaces offer no pin action. Selecting the checked destination in Move to group removes the project or workspace from that group; no separate Ungrouped row is needed.

Legacy persisted group pins are ignored while preserving saved group order and other group data. Group and linked workspace menus retain available cached Git change summaries when hover actions replace row indicators.

## Groups, workspaces and projects — 2026-12-01

Owner: "Hepsi aynı hizada olmalı", "verdiğim Work etiketi altındakilere yansımalı" and "Grup olarak değil, en fazla grubun altındaki workspace olarak görünmeliler".

- A group holds workspaces and direct projects as aligned siblings; a workspace holds its own projects. `projectGroupTree` is the one order and naming for flat lists ("Group / workspace"). Pass it only the groups that may be shown, so a hidden or locked parent is never named.
- Personal or Work comes from the nearest explicit tag: the project's own, then its workspace's, then the group's. A workspace root belongs to its workspace. Stored tags are not rewritten. The tag never decides a lock or privacy state; those inherit from any locked parent.
