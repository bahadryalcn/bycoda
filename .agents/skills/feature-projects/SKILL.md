---
name: feature-projects
description: "Use when changing project rail, groups and project actions. Not for conversation lists; see feature-sessions-sidebar."
---

# Project navigation changes

Use for project rail/pickers, groups, add/rename/remove/archive, remote project navigation and project backgrounds. Conversation list behavior, execution-workspace policy and saved Appearance settings have separate owners.

## Source starts

- `src/app/shell/ProjectRail.tsx`, `src/app/shell/Sidebar.tsx`, `src/app/shell/useProjectMenu.tsx`: rail, compact flyouts and shell composition.
- `src/app/shell/AddProjectButton.tsx`: shared rail launch menu for local folders, workspaces, remote folders and session imports.
- `src/features/projects/`: project models, pickers, search, naming and removal dialogs.
- `src/features/projects/model/contribute*.ts`, `ui/ContributePrompt.tsx`: the contribute invitation (local use counters) and the clone-and-open flow; it opens the clone through the `OPEN_PROJECT_PATH_EVENT` handled in `useProjectOpen`.
- `src/features/connections/`: remote ownership and machine selection.
- `host/domains/projects/`, `src-tauri/src/`: follow project directory/browse/create/open and native file/lock gates.

## Preserve

- Mounted rail snapshots observe cross-window project and tab-group appearance storage keys, including removal/reset. Reuse unchanged collection identities while refreshing labels, colors and mascots.
- Project identity, selected workspace and actual execution directory are different. Preserve worktree/remote identity, full paths and duplicate-name context.
- Checkouts of one repository on different machines fold into one rail row (`model/projectRepositories.ts`, identity is the normalized `origin` remote read on the owning machine). Every copy stays its own entry in recents with its own sessions; the fold is a rail view, and same-machine clones never fold. The session machine picker switches between the copies. To the user it is one project: the session list is one list of every unlocked copy's rows whichever copy is open (`app/shell/linkedCopySessions.ts` collects the other copies, `linkedProjectList.ts` holds the pure rules; folders, manual order and collapsed state are kept per row path, `savedRowPath`), "New session" starts on this computer's copy (`app/workspace/tabs/newSessionProject.ts`), the tab strip and close-neighbor choice span the copies, while worktree focus, Explorer and Changes stay with the open copy's checkout.
- Retain groups, ordering/pinning, selection, drafts, keyboard/context menus, drag/drop and compact/wide navigation capabilities.
- Pins belong only to ungrouped projects. Groups and linked workspaces have no pin action; a grouped project is never pinned and its old pin is pruned.
- Removing a project counts and deletes exactly the conversations its list shows (`listedProjectSessionIds` over the Host session index in `src/features/sessions/data/sessionStore.ts`): ids only, each deleted through the Host (`sessions.delete`), stopping at the first failure with progress reported.
- Remove/archive/delete/open are distinct operations with their own dirty/busy/count/confirmation/lock gates. UI filtering grants no new operation scope.
- Compact flyout search filters that list without a second competing picker; keep per-project actions reachable.
- A working project row (`data-project-working`) shows a translucent active tint with a light sweep (`projectRailRow.css`, `--ui-working-row-*` in `src/styles/index.css`) above custom grounds and state fills, below content. Reduced motion and `data-performance-no-shimmer` keep the static tint; the spinner, tooltip and accessible name still say "Working".
- Project identity icon precedence: chosen logo, then the logo the project ships (detected natively and copied into the app logo directory; for a project on another computer its Host answers `detect_project_logo` and a small copy is kept here), then the unique automatic WCAG-readable monogram derived from the project or group name (`projectMonogram.ts`). Legacy code-art sigils remain only for Crews and session folders; the project and group menus edit only the chosen logo and color.
- Project background overrides, global fallback and separate removal/cancellation/native asset validation retain their owners. A preview is not saved-state proof.
- Project clones run as Host background jobs (`projects.clone.jobs.v1`) that outlive the request and connection; cancelling stops the job, cleans up only the claimed folder and releases any held draft.
- One folder is one Host project (`host/projects/`); see the owner decisions.

## Workflow

1. Identify project versus workspace/remote action target and all rail/picker/dialog callers.
2. Trace mutations through existing project/native/Host operation owners; preserve draft and permission state when reorganizing UI.
3. Exercise duplicate/long names, groups, compact flyouts, remote failure and cancelled/blocked removal; check sidebar consumers for shared changes.

## Focused checks

For shell identity/search changes, run `pnpm exec vitest run src/app/shell/SidebarRename.test.ts src/features/projects/ui/ProjectSearch.test.ts` plus affected project action/model tests.
Inspect compact/wide rail, keyboard context actions, full-path identity, hidden/locked projects and removal recovery using disposable data. Validate shared operation contracts at their Host/Native boundary when changed.

## References

- [Owner decisions](references/decisions.md) for group pinning and move toggles.

- [Workbench navigation](../../../docs/guides/workbench.md) for rail behavior.
- [Managed workspaces](../feature-managed-workspaces/SKILL.md), [Sidebar](../feature-sessions-sidebar/SKILL.md), [Archive](../feature-archive/SKILL.md) for their operation contracts.
- [Appearance](../feature-appearance/SKILL.md) and [Privacy](../feature-privacy-security/SKILL.md) when changing project background/visibility settings.
