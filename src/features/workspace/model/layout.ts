import type { ReleaseNotesTabSource } from "../../../app/model/releaseNotes";
import type { GitFileDiffKind } from "../../../platform/tauri/fs";
import {
  applyTerminalMeta,
  defaultTerminalTitle,
  type TerminalMetaPatch,
} from "../../terminal/model/terminalTab";
import type { HarnessId } from "../../sessions/model/session";
import { pathKey, rebasePath } from "../../../shared/lib/paths";
import {
  integrationLabel,
  type ChatIntegrationTarget,
} from "../../../shared/model/integrationLinks";

/**
 * Split tree for a tab. Same-direction splits share a group so
 * new panes divide space equally until the user drags a sash.
 * Panes can be dragged onto another pane's edge: same-axis
 * siblings reorder, a perpendicular edge nests a new split, and
 * a drop in another group relocates the leaf there. Session cards
 * from the sidebar use the same edges to open or move a chat into
 * that pane. cmd-d splits right, shift-cmd-d splits down,
 * cmd-opt-arrows move focus to the adjacent pane.
 */

export type SplitDir = "right" | "down";
export type FocusDir = "left" | "right" | "up" | "down";

export type LayoutNode =
  | { type: "leaf"; id: string; tabIds?: string[] }
  | {
      type: "split";
      id: string;
      dir: SplitDir;
      children: LayoutNode[];
      sizes: number[];
    };

export type PlanTabSource = {
  sessionId: string;
  blockId: string;
  title: string;
};

export type CommitTabSource = {
  sha: string;
  shortSha: string;
  subject: string;
};

/** One orchestration worker, opened for inspection beside its lead. */
export type AgentTabSource = {
  sessionId: string;
  leadId: string;
  harness: HarnessId;
};

/** One session subagent or advisor, opened like a file tab beside or above its chat. */
export type SubagentTabSource = {
  parentSessionId: string;
  childSessionId?: string;
  blockId?: string;
  title: string;
  harness?: HarnessId;
};

export type SessionChangesSource = {
  sessionId: string;
};

export type FilePaneTab = {
  /** Explicit local recovery target. Content stays in Native storage. */
  recoveredEditorDraft?: import("../../files/model/editorDraftRecovery").RecoveredEditorDraft;
  id: string;
  path: string;
  cwd: string;
  /** Owning project when cwd points at one of its linked worktrees. */
  projectCwd?: string;
  /** A standalone local document; its parent directory is not a project/worktree. */
  external?: boolean;
  plan?: PlanTabSource;
  releaseNotes?: ReleaseNotesTabSource;
  /** A provider document opened from chat. Its identity is live window state. */
  integration?: ChatIntegrationTarget;
  review?: boolean;
  /** Single working-tree review of every changed file (unified diff). */
  changes?: boolean;
  /** Which side of a staged/unstaged path was selected in source control. */
  changeKind?: GitFileDiffKind;
  /** Bumped when source control picks this file again. Live only — not persisted. */
  focusRequest?: number;
  /** Read-only diff built from one session's captured before/after snapshots. */
  sessionChanges?: SessionChangesSource;
  /** Historical commit review (unified diff, read-only). */
  commit?: CommitTabSource;
  /** Read-only transcript of an orchestration worker. Live only — not persisted. */
  agent?: AgentTabSource;
  /** Session subagent or advisor inspector tab. Live only — not persisted. */
  subagent?: SubagentTabSource;
  terminal?: boolean;
  /** Terminal profile the shell started in, so a restored terminal reopens in it. */
  shellProfile?: string;
  /** Foreground command when it isn't the shell. Live only — not persisted. */
  foreground?: string;
  /** Temporary tab: the next preview open in its pane replaces it. */
  preview?: boolean;
};

export type EditorPane = {
  id: string;
  files: FilePaneTab[];
  activeFileId: string;
};

export type SurfaceKind = "editor" | "terminal";

export type WorkspaceTab = {
  kind: "session";
  id: string;
  /** Browsing slot. Cleared as soon as the owner works in or keeps this session. */
  previewSessionId?: string;
  layout: LayoutNode;
  focusedId: string;
  editorPanes: EditorPane[];
  terminalPanes: EditorPane[];
  diffOpen?: boolean;
  diffFocused?: boolean;
  /** Explicit tab group; absent means ungrouped. */
  groupId?: string;
};

/** Floor for a pane's share of its split when the split's pixel size is unknown. */
export const MIN_PANE_RATIO = 0.04;
/** Narrowest a pane may be dragged to: wide enough for its tab strip, composer controls and Close. */
export const MIN_PANE_WIDTH_PX = 240;
/** Shortest a pane may be dragged to when panes stack. */
export const MIN_PANE_HEIGHT_PX = 120;

/**
 * A pane's smallest share of a split group `spanPx` long, from a pixel minimum. Where two minimum
 * panes do not fit, each keeps up to a third of the span so the sash still moves. Without a
 * measured span it is the plain ratio floor.
 */
export function minPaneRatio(spanPx: number, minPx: number): number {
  if (!(spanPx > 0)) return MIN_PANE_RATIO;
  const ratio = minPx / spanPx;
  return Math.max(MIN_PANE_RATIO, ratio > 0.5 ? 1 / 3 : ratio);
}

/**
 * The boundaries (0–1 of the group) the sash between `index` and `index + 1` may take so neither
 * neighbour drops under `minRatio`. A pair too small for two minimums keeps only its midpoint.
 */
export function sashBoundaryRange(
  sizes: readonly number[],
  index: number,
  minRatio: number,
): { min: number; max: number } {
  const before = sizes.slice(0, index).reduce((sum, n) => sum + n, 0);
  const pair = sizes[index] + sizes[index + 1];
  const min = Math.min(minRatio, pair / 2);
  return { min: before + min, max: before + pair - min };
}

export function leaf(sessionId: string): LayoutNode {
  return { type: "leaf", id: sessionId };
}

/** Select one member of a local pane tab group, preserving every other pane. */
export function selectPaneTab(node: LayoutNode, paneId: string): LayoutNode {
  if (node.type === "leaf") {
    return node.tabIds?.includes(paneId) ? { ...node, id: paneId } : node;
  }
  return { ...node, children: node.children.map((child) => selectPaneTab(child, paneId)) };
}

function groupAt(
  node: LayoutNode,
  targetId: string,
  incoming: LayoutNode,
  tabPosition?: PaneTabDropPosition,
): LayoutNode {
  if (node.type === "leaf") {
    if (!leafIds(node).includes(targetId)) return node;
    const incomingIds = leafIds(incoming);
    const existing = leafIds(node).filter((id) => !incomingIds.includes(id));
    const targetIndex = existing.indexOf(targetId);
    const insertAt =
      tabPosition && targetIndex >= 0
        ? targetIndex + (tabPosition === "after" ? 1 : 0)
        : existing.length;
    const tabIds = [
      ...new Set([...existing.slice(0, insertAt), ...incomingIds, ...existing.slice(insertAt)]),
    ];
    return { type: "leaf", id: firstLeafId(incoming), tabIds };
  }
  return {
    ...node,
    children: node.children.map((child) => groupAt(child, targetId, incoming, tabPosition)),
  };
}

export function newTab(sessionId: string): WorkspaceTab {
  return {
    kind: "session",
    id: crypto.randomUUID(),
    layout: leaf(sessionId),
    focusedId: sessionId,
    editorPanes: [],
    terminalPanes: [],
  };
}

/** Keep the tab's identity and group; replace its contents with one session leaf. */
export function resetTabToSession(tab: WorkspaceTab, sessionId: string): WorkspaceTab {
  return {
    ...tab,
    layout: leaf(sessionId),
    focusedId: sessionId,
    editorPanes: [],
    terminalPanes: [],
    diffOpen: false,
    diffFocused: false,
  };
}

export function newFileTab(
  path: string,
  cwd: string,
  review = false,
  changeKind?: GitFileDiffKind,
  projectCwd?: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path,
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    ...(review ? { review: true } : {}),
    ...(changeKind ? { changeKind } : {}),
  };
}

export function newChangesTab(
  cwd: string,
  focusPath?: string,
  focusKind?: GitFileDiffKind,
  projectCwd?: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path: focusPath || cwd,
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    review: true,
    changes: true,
    ...(focusKind ? { changeKind: focusKind } : {}),
  };
}

export function newSessionChangesTab(
  cwd: string,
  sessionId: string,
  focusPath?: string,
  projectCwd?: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path: focusPath || cwd,
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    review: true,
    sessionChanges: { sessionId },
  };
}

export function newCommitTab(
  cwd: string,
  commit: CommitTabSource,
  projectCwd?: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path: `commit:${commit.sha}`,
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    commit,
  };
}

export function newPlanTab(
  sessionId: string,
  blockId: string,
  title: string,
  cwd: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path: `plan:${blockId}`,
    cwd,
    plan: { sessionId, blockId, title },
  };
}

export function newIntegrationTab(integration: ChatIntegrationTarget, cwd: string): FilePaneTab {
  return { id: crypto.randomUUID(), path: integrationLabel(integration), cwd, integration };
}

export function newReleaseNotesWorkspaceTab(releaseNotes: ReleaseNotesTabSource): WorkspaceTab {
  const file: FilePaneTab = {
    id: crypto.randomUUID(),
    path: `release-notes:${releaseNotes.version}`,
    cwd: "~",
    releaseNotes,
  };
  const pane = newEditorPane(file);
  return {
    kind: "session",
    id: crypto.randomUUID(),
    layout: leaf(pane.id),
    focusedId: pane.id,
    editorPanes: [pane],
    terminalPanes: [],
  };
}

/** Create a top-level workspace tab whose first and only pane is this file. */
export function newEditorWorkspaceTab(file: FilePaneTab): WorkspaceTab {
  const pane = newEditorPane(file);
  return {
    kind: "session",
    id: crypto.randomUUID(),
    layout: leaf(pane.id),
    focusedId: pane.id,
    editorPanes: [pane],
    terminalPanes: [],
  };
}

/** The file of a top-level tab that holds nothing but one preview file. */
export function previewWorkspaceFile(tab: WorkspaceTab): FilePaneTab | undefined {
  const [pane] = tab.editorPanes;
  if (
    tab.layout.type !== "leaf" ||
    tab.layout.id !== pane?.id ||
    tab.editorPanes.length !== 1 ||
    (tab.terminalPanes ?? []).length > 0 ||
    pane.files.length !== 1
  ) {
    return undefined;
  }
  return pane.files[0].preview ? pane.files[0] : undefined;
}

/**
 * Workspace file-tab mode: focus the tab already showing `file`, else reuse
 * the project's preview tab, else insert `created`. Pure over `tabs` so it
 * runs inside a state updater and sees opens that have not rendered yet.
 */
export function openWorkspaceFile(
  tabs: WorkspaceTab[],
  file: FilePaneTab,
  created: WorkspaceTab,
  insert: (tabs: WorkspaceTab[], tab: WorkspaceTab) => WorkspaceTab[],
  pin = false,
): { tabs: WorkspaceTab[]; tabId: string; paneId?: string } {
  const key = editorTabKey(file);
  const project = pathKey(file.projectCwd ?? file.cwd);
  const existing = tabs
    .flatMap((tab) => tab.editorPanes.map((pane) => ({ tab, pane })))
    .find(({ pane }) => pane.files.some((open) => editorTabKey(open) === key));
  const hit =
    existing?.tab ??
    (pin
      ? undefined
      : tabs.find((tab) => {
          const open = previewWorkspaceFile(tab);
          return !!open && pathKey(open.projectCwd ?? open.cwd) === project;
        }));
  if (!hit) return { tabs: insert(tabs, created), tabId: created.id };
  return {
    tabs: tabs.map((tab) => (tab === hit ? openEditorTab(tab, file, { pin }) : tab)),
    tabId: hit.id,
    paneId: existing?.pane.id ?? hit.editorPanes[0].id,
  };
}

/** `path` carries the label: an agent tab has no file behind it. */
export function newAgentTab(title: string, cwd: string, agent: AgentTabSource): FilePaneTab {
  return { id: crypto.randomUUID(), path: title, cwd, agent };
}

/** `path` carries the label: a subagent tab inspects a live child session or block. */
export function newSubagentTab(
  cwd: string,
  subagent: SubagentTabSource,
  projectCwd?: string,
): FilePaneTab & { subagent: SubagentTabSource } {
  return {
    id: crypto.randomUUID(),
    path: subagent.title,
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    subagent,
  };
}

export function newTerminalFile(
  cwd: string,
  title?: string,
  projectCwd?: string,
  shellProfile?: string,
): FilePaneTab {
  return {
    id: crypto.randomUUID(),
    path: title ?? defaultTerminalTitle(cwd),
    cwd,
    ...(projectCwd && projectCwd !== cwd ? { projectCwd } : {}),
    terminal: true,
    ...(shellProfile ? { shellProfile } : {}),
  };
}

/**
 * A terminal whose folder moved: its `cwd`/`projectCwd` follow the folder (a missing cwd would
 * open the shell in the home directory), and a default title follows the new folder name.
 * Other tabs and terminals outside the moved folder are returned unchanged.
 */
export function rebaseTerminalFile(file: FilePaneTab, from: string, to: string): FilePaneTab {
  if (!isTerminalTab(file)) return file;
  const cwd = rebasePath(file.cwd, from, to);
  const projectCwd = file.projectCwd ? rebasePath(file.projectCwd, from, to) : undefined;
  if (cwd === file.cwd && projectCwd === file.projectCwd) return file;
  const path = file.path === defaultTerminalTitle(file.cwd) ? defaultTerminalTitle(cwd) : file.path;
  return { ...file, path, cwd, ...(projectCwd ? { projectCwd } : {}) };
}

export function newTerminalWorkspaceTab(file: FilePaneTab): WorkspaceTab {
  const pane = newEditorPane(file);
  return {
    kind: "session",
    id: crypto.randomUUID(),
    layout: leaf(pane.id),
    focusedId: pane.id,
    editorPanes: [],
    terminalPanes: [pane],
  };
}

export function nextTerminalTitleFromFiles(files: Iterable<FilePaneTab>, cwd: string): string {
  const base = defaultTerminalTitle(cwd);
  const taken = new Set<string>();
  for (const file of files) {
    if (isTerminalTab(file)) taken.add(file.path);
  }
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

export function nextTerminalTitle(tab: WorkspaceTab, cwd: string): string {
  return nextTerminalTitleFromFiles(
    (tab.terminalPanes ?? []).flatMap((pane) => pane.files),
    cwd,
  );
}

export function updateTerminalTab(
  tab: WorkspaceTab,
  fileId: string,
  patch: TerminalMetaPatch,
): WorkspaceTab {
  const panes = tab.terminalPanes ?? [];
  let changed = false;
  const terminalPanes = panes.map((pane) => {
    const files = pane.files.map((file) => {
      if (!file.terminal || file.id !== fileId) return file;
      const next = applyTerminalMeta(file, patch);
      if (next !== file) changed = true;
      return next;
    });
    return files === pane.files ? pane : { ...pane, files };
  });
  if (!changed) return tab;
  return withSurfacePanes(tab, "terminal", terminalPanes);
}

/**
 * A new terminal in `file`'s project folder to take its place once its own folder stopped being a
 * workspace. `null` when there is no other folder to fall back to, so a refusal never loops.
 */
export function projectTerminalReplacement(
  file: FilePaneTab,
  siblings: Iterable<FilePaneTab>,
  projectCwd = file.projectCwd,
): FilePaneTab | null {
  if (!file.terminal || !projectCwd || projectCwd === file.cwd) return null;
  const others = [...siblings].filter((entry) => entry.id !== file.id);
  return newTerminalFile(
    projectCwd,
    nextTerminalTitleFromFiles(others, projectCwd),
    undefined,
    file.shellProfile,
  );
}

/** `fileId` swapped for `next` in place, keeping its position and selection. */
export function replacePaneFile(pane: EditorPane, fileId: string, next: FilePaneTab): EditorPane {
  return {
    ...pane,
    files: pane.files.map((file) => (file.id === fileId ? next : file)),
    activeFileId: pane.activeFileId === fileId ? next.id : pane.activeFileId,
  };
}

/** Replaces a terminal whose folder is gone with a new one in its project folder. */
export function restartTerminalTabInProject(tab: WorkspaceTab, fileId: string): WorkspaceTab {
  const panes = tab.terminalPanes ?? [];
  const pane = panes.find((entry) => entry.files.some((file) => file.id === fileId));
  const file = pane?.files.find((entry) => entry.id === fileId);
  if (!pane || !file) return tab;
  const next = projectTerminalReplacement(
    file,
    panes.flatMap((entry) => entry.files),
  );
  if (!next) return tab;
  return withSurfacePanes(
    tab,
    "terminal",
    panes.map((entry) => (entry === pane ? replacePaneFile(entry, fileId, next) : entry)),
  );
}

export function surfacePanes(tab: WorkspaceTab, kind: SurfaceKind): EditorPane[] {
  return kind === "editor" ? tab.editorPanes : (tab.terminalPanes ?? []);
}

export function withSurfacePanes(
  tab: WorkspaceTab,
  kind: SurfaceKind,
  panes: EditorPane[],
): WorkspaceTab {
  return kind === "editor" ? { ...tab, editorPanes: panes } : { ...tab, terminalPanes: panes };
}

export function findSurfacePane(
  tab: WorkspaceTab,
  paneId: string,
): { kind: SurfaceKind; pane: EditorPane } | undefined {
  const editor = tab.editorPanes.find((pane) => pane.id === paneId);
  if (editor) return { kind: "editor", pane: editor };
  const terminal = (tab.terminalPanes ?? []).find((pane) => pane.id === paneId);
  if (terminal) return { kind: "terminal", pane: terminal };
}

export function isPlanTab(file: FilePaneTab): file is FilePaneTab & { plan: PlanTabSource } {
  return !!file.plan;
}

export function isReleaseNotesTab(
  file: FilePaneTab,
): file is FilePaneTab & { releaseNotes: ReleaseNotesTabSource } {
  return !!file.releaseNotes;
}

export function isCommitTab(file: FilePaneTab): file is FilePaneTab & { commit: CommitTabSource } {
  return !!file.commit;
}

export function isTerminalTab(file: FilePaneTab): boolean {
  return !!file.terminal;
}

export function isAgentTab(file: FilePaneTab): file is FilePaneTab & { agent: AgentTabSource } {
  return !!file.agent;
}

export function isSubagentTab(
  file: FilePaneTab,
): file is FilePaneTab & { subagent: SubagentTabSource } {
  return !!file.subagent;
}

export function isVirtualDocumentTab(file: FilePaneTab): boolean {
  return (
    !!file.integration ||
    isPlanTab(file) ||
    isReleaseNotesTab(file) ||
    isCommitTab(file) ||
    isAgentTab(file) ||
    isSubagentTab(file)
  );
}

export function isFilesystemTab(file: FilePaneTab): boolean {
  return !isTerminalTab(file) && !isVirtualDocumentTab(file) && !file.sessionChanges;
}

export function focusedFileTab(tab: WorkspaceTab): FilePaneTab | undefined {
  const pane =
    tab.editorPanes.find((entry) => entry.id === tab.focusedId) ??
    (tab.terminalPanes ?? []).find((entry) => entry.id === tab.focusedId);
  return pane?.files.find((file) => file.id === pane.activeFileId);
}

/** Move terminal tabs out of file panes so the two never share a tab strip. */
export function isolateTerminalPanes(tab: WorkspaceTab): WorkspaceTab {
  const existingTerminals = tab.terminalPanes ?? [];
  const mixed = tab.editorPanes.some((pane) => pane.files.some(isTerminalTab));
  if (!mixed && tab.terminalPanes) return tab;

  let layout = tab.layout;
  let focusedId = tab.focusedId;
  const editorPanes: EditorPane[] = [];
  const terminalPanes = [...existingTerminals];

  for (const pane of tab.editorPanes) {
    const files = pane.files.filter((file) => !isTerminalTab(file));
    const terminals = pane.files.filter(isTerminalTab);
    if (files.length > 0) {
      editorPanes.push({
        ...pane,
        files,
        activeFileId: files.some((file) => file.id === pane.activeFileId)
          ? pane.activeFileId
          : files[0].id,
      });
    }
    if (terminals.length === 0) continue;
    if (files.length === 0) {
      terminalPanes.push({ ...pane, files: terminals });
      continue;
    }
    const split: EditorPane = {
      id: crypto.randomUUID(),
      files: terminals,
      activeFileId: terminals.some((file) => file.id === pane.activeFileId)
        ? pane.activeFileId
        : terminals[0].id,
    };
    terminalPanes.push(split);
    layout = splitPane(layout, pane.id, "down", split.id);
    if (pane.id === tab.focusedId && split.activeFileId === pane.activeFileId) {
      focusedId = split.id;
    }
  }

  return { ...tab, layout, focusedId, editorPanes, terminalPanes };
}

export function isReviewTab(file: FilePaneTab): boolean {
  return !!file.review && !isVirtualDocumentTab(file);
}

export function isChangesTab(file: FilePaneTab): boolean {
  return !!file.changes && isReviewTab(file);
}

export function isSessionChangesTab(
  file: FilePaneTab,
): file is FilePaneTab & { sessionChanges: SessionChangesSource } {
  return !!file.sessionChanges && isReviewTab(file);
}

export function editorTabKey(file: FilePaneTab): string {
  const integration = file.integration;
  if (integration?.source === "integration-page") return "integration-page:" + integration.url;
  if (integration?.source === "message") {
    return (
      "message:" +
      JSON.stringify([
        integration.provider,
        integration.accountId,
        integration.revision,
        integration.threadId,
      ])
    );
  }
  if (integration) {
    const scope =
      integration.source === "url" ? [integration.scope, integration.repo, integration.kind] : [];
    return (
      "work-item:" +
      JSON.stringify([
        file.cwd,
        integration.provider,
        integration.source,
        integration.ref.toLowerCase(),
        ...scope,
      ])
    );
  }
  if (file.terminal) return `terminal:${file.id}`;
  if (file.agent) return `agent:${file.agent.sessionId}`;
  if (file.subagent) return subagentTabKey(file.subagent);
  if (file.plan) return `plan:${file.plan.blockId}`;
  if (file.releaseNotes) return `release-notes:${file.releaseNotes.version}`;
  if (file.commit) return `commit:${file.cwd}:${file.commit.sha}`;
  if (file.sessionChanges) return `session-changes:${file.cwd}:${file.sessionChanges.sessionId}`;
  if (file.changes) return `changes:${file.cwd}`;
  return file.review ? `review:${file.path}` : `file:${file.path}`;
}

export function newEditorPane(file: FilePaneTab): EditorPane {
  return {
    id: crypto.randomUUID(),
    files: [file],
    activeFileId: file.id,
  };
}

export type OpenEditorTabOptions = {
  /** Which side of the focused non-editor pane receives a new editor pane. */
  split?: "left" | "right";
  /** Open (or promote an existing tab) as permanent instead of preview. */
  pin?: boolean;
};

/** Tabs opened by browsing lists: files, per-file diffs, commits, session diffs. */
export function isPreviewableTab(file: FilePaneTab): boolean {
  return (
    !file.integration &&
    !file.terminal &&
    !file.agent &&
    !file.subagent &&
    !file.plan &&
    !file.releaseNotes &&
    !file.changes
  );
}

export function subagentTabKey(subagent: SubagentTabSource): string {
  return subagent.childSessionId
    ? `subagent:child:${subagent.childSessionId}`
    : `subagent:block:${subagent.parentSessionId}:${subagent.blockId ?? ""}`;
}

/**
 * Open a subagent tab inside a workspace tab. Focuses an existing tab for the same
 * subagent; otherwise, when `reuseParent` is set, switches an existing subagent tab
 * for the same parent session in place so browsing sibling subagents stays clean.
 */
export function openSubagentTab(
  tab: WorkspaceTab,
  file: FilePaneTab & { subagent: SubagentTabSource },
  options: { split?: "left" | "right"; reuseParent?: boolean } = {},
): WorkspaceTab {
  tab = isolateTerminalPanes(tab);
  const key = editorTabKey(file);
  const existingPane = tab.editorPanes.find((pane) =>
    pane.files.some((entry) => editorTabKey(entry) === key),
  );
  const existingFile = existingPane?.files.find((entry) => editorTabKey(entry) === key);
  if (existingPane && existingFile) {
    return {
      ...tab,
      layout: selectPaneTab(tab.layout, existingPane.id),
      focusedId: existingPane.id,
      diffFocused: false,
      editorPanes: tab.editorPanes.map((pane) =>
        pane.id === existingPane.id
          ? {
              ...pane,
              files: pane.files.map((entry) =>
                entry === existingFile
                  ? { ...entry, path: file.subagent.title, subagent: file.subagent }
                  : entry,
              ),
              activeFileId: existingFile.id,
            }
          : pane,
      ),
    };
  }
  if (options.reuseParent !== false) {
    const parentId = file.subagent.parentSessionId;
    const siblingPane =
      tab.editorPanes.find(
        (pane) =>
          pane.id === tab.focusedId &&
          pane.files.some((entry) => entry.subagent?.parentSessionId === parentId),
      ) ??
      tab.editorPanes.find((pane) =>
        pane.files.some((entry) => entry.subagent?.parentSessionId === parentId),
      );
    const siblingFile =
      siblingPane?.files.find(
        (entry) =>
          entry.id === siblingPane.activeFileId && entry.subagent?.parentSessionId === parentId,
      ) ?? siblingPane?.files.find((entry) => entry.subagent?.parentSessionId === parentId);
    if (siblingPane && siblingFile) {
      return {
        ...tab,
        layout: selectPaneTab(tab.layout, siblingPane.id),
        focusedId: siblingPane.id,
        diffFocused: false,
        editorPanes: tab.editorPanes.map((pane) =>
          pane.id === siblingPane.id
            ? {
                ...pane,
                files: pane.files.map((entry) =>
                  entry === siblingFile
                    ? { ...entry, path: file.subagent.title, subagent: file.subagent }
                    : entry,
                ),
                activeFileId: siblingFile.id,
              }
            : pane,
        ),
      };
    }
  }
  return openEditorTab(tab, file, { split: options.split ?? "right", pin: true });
}

/** Switch which subagent an open subagent tab displays, focusing an existing sibling tab if open. */
export function switchSubagentTab(
  tabs: WorkspaceTab[],
  fileId: string,
  next: SubagentTabSource,
): WorkspaceTab[] {
  const nextKey = subagentTabKey(next);
  let changed = false;
  const updated = tabs.map((tab) => {
    const pane = tab.editorPanes.find((entry) => entry.files.some((file) => file.id === fileId));
    if (!pane) return tab;
    const already = pane.files.find((file) => file.id !== fileId && editorTabKey(file) === nextKey);
    changed = true;
    return {
      ...tab,
      focusedId: pane.id,
      diffFocused: false,
      editorPanes: tab.editorPanes.map((entry) => {
        if (entry.id !== pane.id) return entry;
        if (already) {
          return {
            ...entry,
            files: entry.files.map((file) =>
              file === already ? { ...file, path: next.title, subagent: next } : file,
            ),
            activeFileId: already.id,
          };
        }
        return {
          ...entry,
          files: entry.files.map((file) =>
            file.id === fileId ? { ...file, path: next.title, subagent: next } : file,
          ),
          activeFileId: fileId,
        };
      }),
    };
  });
  return changed ? updated : tabs;
}

function withoutPreview(file: FilePaneTab): FilePaneTab {
  if (!file.preview) return file;
  const { preview: _preview, ...rest } = file;
  return rest;
}

/** Make a preview tab permanent. Returns `tab` unchanged when nothing matched. */
export function pinEditorFile(tab: WorkspaceTab, fileId: string): WorkspaceTab {
  let changed = false;
  const editorPanes = tab.editorPanes.map((pane) => {
    const file = pane.files.find((entry) => entry.id === fileId);
    if (!file?.preview) return pane;
    changed = true;
    return {
      ...pane,
      files: pane.files.map((entry) => (entry === file ? withoutPreview(entry) : entry)),
    };
  });
  return changed ? { ...tab, editorPanes } : tab;
}

/** Focus an existing editor tab, or open it in the focused editor pane / a new split. */
export function openEditorTab(
  tab: WorkspaceTab,
  file: FilePaneTab,
  options: OpenEditorTabOptions = {},
): WorkspaceTab {
  if (file.terminal) return openTerminalTab(tab, file);
  tab = isolateTerminalPanes(tab);

  const key = editorTabKey(file);
  const existingPane = tab.editorPanes.find((pane) =>
    pane.files.some((entry) => editorTabKey(entry) === key),
  );
  const existingFile = existingPane?.files.find((entry) => editorTabKey(entry) === key);
  if (existingPane && existingFile) {
    const integration = file.integration;
    return {
      ...tab,
      layout: integration ? selectPaneTab(tab.layout, existingPane.id) : tab.layout,
      focusedId: existingPane.id,
      diffFocused: false,
      editorPanes: tab.editorPanes.map((pane) =>
        pane.id === existingPane.id
          ? {
              ...pane,
              files:
                options.pin || file.review || integration
                  ? pane.files.map((entry) =>
                      entry === existingFile
                        ? {
                            ...(options.pin ? withoutPreview(entry) : entry),
                            ...(file.review ? { changeKind: file.changeKind } : {}),
                            ...(integration ? { integration } : {}),
                          }
                        : entry,
                    )
                  : pane.files,
              activeFileId: existingFile.id,
            }
          : pane,
      ),
    };
  }

  file = isPreviewableTab(file) && !options.pin ? { ...file, preview: true } : withoutPreview(file);
  const focusedPane = tab.editorPanes.find((pane) => pane.id === tab.focusedId);
  const targetPane =
    focusedPane ?? (file.integration ? editorPaneToRight(tab) : tab.editorPanes[0]);
  if (targetPane) {
    const previewIndex = file.preview ? targetPane.files.findIndex((entry) => entry.preview) : -1;
    const files =
      previewIndex >= 0
        ? targetPane.files.map((entry, index) => (index === previewIndex ? file : entry))
        : [...targetPane.files, file];
    return {
      ...tab,
      layout: file.integration ? selectPaneTab(tab.layout, targetPane.id) : tab.layout,
      focusedId: targetPane.id,
      diffFocused: false,
      editorPanes: tab.editorPanes.map((pane) =>
        pane.id === targetPane.id
          ? {
              ...pane,
              files,
              activeFileId: file.id,
            }
          : pane,
      ),
    };
  }

  const editorPane = newEditorPane(file);
  return {
    ...tab,
    layout: splitPaneRelative(
      tab.layout,
      tab.focusedId,
      "right",
      editorPane.id,
      options.split === "left",
    ),
    focusedId: editorPane.id,
    diffFocused: false,
    editorPanes: [...tab.editorPanes, editorPane],
  };
}

function editorPaneToRight(tab: WorkspaceTab): EditorPane | undefined {
  const leaves = layoutLeaves(tab.layout);
  const chat = leaves.find(
    (leaf) => leaf.id === tab.focusedId || leaf.tabIds?.includes(tab.focusedId),
  );
  if (!chat) return;
  const { x, y, h } = chat.rect;
  for (const leaf of leaves) {
    const rect = leaf.rect;
    if (rect.x <= x || rect.y >= y + h || rect.y + rect.h <= y) continue;
    const editor = tab.editorPanes.find(
      (pane) => pane.id === leaf.id || leaf.tabIds?.includes(pane.id),
    );
    if (editor) return editor;
  }
}

/** Focus this working copy's Changes tab, creating it if needed. */
export function openChangesTab(
  tab: WorkspaceTab,
  cwd: string,
  focusPath?: string,
  focusKind?: GitFileDiffKind,
  projectCwd?: string,
): WorkspaceTab {
  tab = isolateTerminalPanes(tab);
  const next = newChangesTab(cwd, focusPath, focusKind, projectCwd);
  const matches = (file: FilePaneTab) => editorTabKey(file) === editorTabKey(next);
  const existingPane = tab.editorPanes.find((pane) => pane.files.some(matches));
  const existingFile = existingPane?.files.find(matches);

  if (existingPane && existingFile) {
    const { changeKind: _previousKind, ...rest } = existingFile;
    const updated = {
      ...rest,
      ...(focusPath
        ? {
            path: focusPath,
            focusRequest: (existingFile.focusRequest ?? 0) + 1,
          }
        : {}),
      ...(focusKind ? { changeKind: focusKind } : {}),
    };
    return {
      ...tab,
      focusedId: existingPane.id,
      diffFocused: false,
      editorPanes: tab.editorPanes.map((pane) =>
        pane.id === existingPane.id
          ? {
              ...pane,
              files: dropPerFileReviewTabs(pane.files, cwd).map((file) =>
                file.id === updated.id ? updated : file,
              ),
              activeFileId: updated.id,
            }
          : pane,
      ),
    };
  }

  const opened = openEditorTab(tab, next);
  return {
    ...opened,
    editorPanes: opened.editorPanes.map((pane) =>
      pane.files.some(matches)
        ? {
            ...pane,
            files: dropPerFileReviewTabs(pane.files, cwd),
            activeFileId: pane.files.find(matches)?.id ?? pane.activeFileId,
          }
        : pane,
    ),
  };
}

/** Focus one session's exact captured diff, creating a tab if needed. */
export function openSessionChangesTab(
  tab: WorkspaceTab,
  cwd: string,
  sessionId: string,
  focusPath?: string,
  projectCwd?: string,
  pin = false,
): WorkspaceTab {
  const next = newSessionChangesTab(cwd, sessionId, focusPath, projectCwd);
  const key = editorTabKey(next);
  const existingPane = tab.editorPanes.find((pane) =>
    pane.files.some((file) => editorTabKey(file) === key),
  );
  const existingFile = existingPane?.files.find((file) => editorTabKey(file) === key);
  if (!existingPane || !existingFile) return openEditorTab(tab, next, { pin });

  const focused = focusPath ? { ...existingFile, path: focusPath } : existingFile;
  const updated = pin ? withoutPreview(focused) : focused;
  return {
    ...tab,
    focusedId: existingPane.id,
    diffFocused: false,
    editorPanes: tab.editorPanes.map((pane) =>
      pane.id === existingPane.id
        ? {
            ...pane,
            files: pane.files.map((file) => (file.id === updated.id ? updated : file)),
            activeFileId: updated.id,
          }
        : pane,
    ),
  };
}

/** Focus a historical commit's unified diff, creating the tab if needed. */
export function openCommitTab(
  tab: WorkspaceTab,
  cwd: string,
  commit: CommitTabSource,
  projectCwd?: string,
  pin = false,
): WorkspaceTab {
  return openEditorTab(tab, newCommitTab(cwd, commit, projectCwd), { pin });
}

function dropPerFileReviewTabs(files: FilePaneTab[], cwd: string): FilePaneTab[] {
  return files.filter(
    (file) =>
      file.cwd !== cwd || !isReviewTab(file) || isChangesTab(file) || isSessionChangesTab(file),
  );
}

/** Open a terminal in its own pane. Files never share this tab strip. */
export function openTerminalTab(
  tab: WorkspaceTab,
  file: FilePaneTab,
  occupyPaneId?: string,
): WorkspaceTab {
  tab = isolateTerminalPanes(tab);
  const occupying =
    occupyPaneId &&
    !tab.editorPanes.some((pane) => pane.id === occupyPaneId) &&
    !tab.terminalPanes.some((pane) => pane.id === occupyPaneId);
  if (occupying && occupyPaneId) {
    const pane = newEditorPane(file);
    return {
      ...tab,
      layout: replaceLeafId(tab.layout, occupyPaneId, pane.id),
      focusedId: pane.id,
      diffFocused: false,
      terminalPanes: [...tab.terminalPanes, pane],
    };
  }

  const focusedPane = tab.terminalPanes.find((pane) => pane.id === tab.focusedId);
  const targetPane = focusedPane ?? tab.terminalPanes[0];
  if (targetPane) {
    return {
      ...tab,
      focusedId: targetPane.id,
      diffFocused: false,
      terminalPanes: tab.terminalPanes.map((pane) =>
        pane.id === targetPane.id
          ? {
              ...pane,
              files: [...pane.files, file],
              activeFileId: file.id,
            }
          : pane,
      ),
    };
  }

  const pane = newEditorPane(file);
  return {
    ...tab,
    layout: splitPane(tab.layout, tab.focusedId, "down", pane.id),
    focusedId: pane.id,
    diffFocused: false,
    terminalPanes: [pane],
  };
}

function equalSizes(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n);
}

function normalize(sizes: number[]): number[] {
  const total = sizes.reduce((sum, n) => sum + n, 0);
  if (total <= 0) return equalSizes(sizes.length);
  return sizes.map((n) => n / total);
}

export function splitPane(
  node: LayoutNode,
  focusedId: string,
  dir: SplitDir,
  newSessionId: string,
): LayoutNode {
  return splitPaneRelative(node, focusedId, dir, newSessionId, false);
}

/** Keep the dragged content at its chosen edge, filling the other side with a new pane. */
export function splitPaneAtSelfEdge(
  node: LayoutNode,
  paneId: string,
  edge: PaneEdge,
  newPaneId: string,
): LayoutNode {
  if (edge === "center" || !leafIds(node).includes(paneId)) return node;
  const horizontal = edge === "left" || edge === "right";
  return splitPaneRelative(
    node,
    paneId,
    horizontal ? "right" : "down",
    newPaneId,
    edge === "right" || edge === "bottom",
  );
}

function splitPaneRelative(
  node: LayoutNode,
  focusedId: string,
  dir: SplitDir,
  newSessionId: string,
  before: boolean,
): LayoutNode {
  if (node.type === "leaf") {
    if (!leafIds(node).includes(focusedId)) return node;
    return {
      type: "split",
      id: crypto.randomUUID(),
      dir,
      children: before ? [leaf(newSessionId), node] : [node, leaf(newSessionId)],
      sizes: [0.5, 0.5],
    };
  }

  const direct = node.children.findIndex(
    (child) => child.type === "leaf" && leafIds(child).includes(focusedId),
  );

  if (direct >= 0) {
    if (node.dir === dir) {
      const insertAt = before ? direct : direct + 1;
      const children = [
        ...node.children.slice(0, insertAt),
        leaf(newSessionId),
        ...node.children.slice(insertAt),
      ];
      return { ...node, children, sizes: equalSizes(children.length) };
    }
    return {
      ...node,
      children: node.children.map((child, i) =>
        i === direct
          ? {
              type: "split",
              id: crypto.randomUUID(),
              dir,
              children: before ? [leaf(newSessionId), child] : [child, leaf(newSessionId)],
              sizes: [0.5, 0.5],
            }
          : child,
      ),
    };
  }

  return {
    ...node,
    children: node.children.map((child) =>
      splitPaneRelative(child, focusedId, dir, newSessionId, before),
    ),
  };
}

/** Swap one leaf id for another, keeping the split tree intact. */
export function replaceLeafId(node: LayoutNode, fromId: string, toId: string): LayoutNode {
  if (fromId === toId) return node;
  if (node.type === "leaf") {
    if (!leafIds(node).includes(fromId)) return node;
    return {
      ...node,
      id: node.id === fromId ? toId : node.id,
      ...(node.tabIds ? { tabIds: node.tabIds.map((id) => (id === fromId ? toId : id)) } : {}),
    };
  }
  return {
    ...node,
    children: node.children.map((child) => replaceLeafId(child, fromId, toId)),
  };
}

/** Drop a leaf. Parent splits collapse to the remaining child. */
export function removePane(node: LayoutNode, sessionId: string): LayoutNode | null {
  if (node.type === "leaf") {
    if (!leafIds(node).includes(sessionId)) return node;
    const remaining = leafIds(node).filter((id) => id !== sessionId);
    if (!remaining.length) return null;
    const id = node.id === sessionId ? remaining[0] : node.id;
    return remaining.length === 1 ? leaf(id) : { type: "leaf", id, tabIds: remaining };
  }

  const kept: { child: LayoutNode; size: number }[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const child = removePane(node.children[i], sessionId);
    if (child) kept.push({ child, size: node.sizes[i] ?? 0 });
  }
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0].child;
  return {
    ...node,
    children: kept.map((item) => item.child),
    sizes: normalize(kept.map((item) => item.size)),
  };
}

/**
 * Close one pane in a tab. Remaining chats, files, and terminals stay;
 * returns null only when this was the last leaf.
 */
export function closeLeaf(tab: WorkspaceTab, leafId: string): WorkspaceTab | null {
  const nextLayout = removePane(tab.layout, leafId);
  if (!nextLayout) return null;
  const nextFocus =
    tab.focusedId === leafId
      ? (siblingLeafId(tab.layout, leafId) ?? firstLeafId(nextLayout))
      : tab.focusedId;
  return { ...tab, layout: nextLayout, focusedId: nextFocus };
}

/** Close every pane of one surface kind. Returns null only when nothing remains. */
export function closeSurfacePanes(tab: WorkspaceTab, kind: SurfaceKind): WorkspaceTab | null {
  const remaining = surfacePanes(tab, kind).reduce<WorkspaceTab | null>(
    (acc, pane) => acc && closeLeaf(acc, pane.id),
    tab,
  );
  return remaining && withSurfacePanes(remaining, kind, []);
}

/** Move the sash between `index` and `index + 1` to `boundary` (0–1 of the group). */
export function setSplitRatio(
  node: LayoutNode,
  splitId: string,
  index: number,
  boundary: number,
): LayoutNode {
  if (node.type === "leaf") return node;
  if (node.id !== splitId) {
    return {
      ...node,
      children: node.children.map((child) => setSplitRatio(child, splitId, index, boundary)),
    };
  }
  if (index < 0 || index >= node.sizes.length - 1) return node;

  return { ...node, sizes: splitSizesAtBoundary(node.sizes, index, boundary) };
}

export function splitSizesAtBoundary(current: number[], index: number, boundary: number): number[] {
  if (index < 0 || index >= current.length - 1) return current;
  const sizes = [...current];
  const before = sizes.slice(0, index).reduce((sum, n) => sum + n, 0);
  const pair = sizes[index] + sizes[index + 1];
  const min = Math.min(MIN_PANE_RATIO, pair / 2);
  const first = Math.min(pair - min, Math.max(min, boundary - before));
  sizes[index] = first;
  sizes[index + 1] = pair - first;
  return sizes;
}

export function leafIds(node: LayoutNode): string[] {
  if (node.type === "leaf") return node.tabIds ?? [node.id];
  return node.children.flatMap(leafIds);
}

export function firstLeafId(node: LayoutNode): string {
  return node.type === "leaf" ? node.id : firstLeafId(node.children[0]);
}

export type LayoutRect = { x: number; y: number; w: number; h: number };

export type LayoutLeaf = {
  id: string;
  tabIds?: string[];
  rect: LayoutRect;
  axis: "x" | "y";
};

export type LayoutSash = {
  splitId: string;
  index: number;
  dir: SplitDir;
  group: LayoutRect;
  sizes: number[];
};

export function layoutLeaves(
  node: LayoutNode,
  rect: LayoutRect = { x: 0, y: 0, w: 1, h: 1 },
  parentDir?: SplitDir,
): LayoutLeaf[] {
  const axis = parentDir === "down" ? "y" : "x";
  if (node.type === "leaf") return [{ id: node.id, tabIds: node.tabIds, rect, axis }];
  const row = node.dir === "right";
  let offset = 0;
  const out: LayoutLeaf[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const size = node.sizes[i] ?? 0;
    const child: LayoutRect = row
      ? { x: rect.x + offset * rect.w, y: rect.y, w: size * rect.w, h: rect.h }
      : { x: rect.x, y: rect.y + offset * rect.h, w: rect.w, h: size * rect.h };
    offset += size;
    out.push(...layoutLeaves(node.children[i], child, node.dir));
  }
  return out;
}

export function layoutSashes(
  node: LayoutNode,
  rect: LayoutRect = { x: 0, y: 0, w: 1, h: 1 },
): LayoutSash[] {
  if (node.type === "leaf") return [];
  const row = node.dir === "right";
  let offset = 0;
  const out: LayoutSash[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const size = node.sizes[i] ?? 0;
    if (i > 0) {
      out.push({
        splitId: node.id,
        index: i - 1,
        dir: node.dir,
        group: rect,
        sizes: node.sizes,
      });
    }
    const child: LayoutRect = row
      ? { x: rect.x + offset * rect.w, y: rect.y, w: size * rect.w, h: rect.h }
      : { x: rect.x, y: rect.y + offset * rect.h, w: rect.w, h: size * rect.h };
    offset += size;
    out.push(...layoutSashes(node.children[i], child));
  }
  return out;
}

function leafRects(node: LayoutNode): LayoutLeaf[] {
  return layoutLeaves(node);
}

function rangeOverlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** Adjacent leaf in `dir`, preferring panes that share an edge. */
export function neighborLeafId(node: LayoutNode, focusedId: string, dir: FocusDir): string | null {
  const panes = leafRects(node);
  const current = panes.find((p) => p.id === focusedId);
  if (!current) return null;
  const c = current.rect;

  let best: { id: string; hit: number; gap: number; overlap: number } | null = null;
  for (const pane of panes) {
    if (pane.id === focusedId) continue;
    const r = pane.rect;
    let gap = Infinity;
    let perp = 0;
    if (dir === "left" && r.x + r.w <= c.x + 1e-6) {
      gap = c.x - (r.x + r.w);
      perp = rangeOverlap(c.y, c.y + c.h, r.y, r.y + r.h);
    } else if (dir === "right" && r.x >= c.x + c.w - 1e-6) {
      gap = r.x - (c.x + c.w);
      perp = rangeOverlap(c.y, c.y + c.h, r.y, r.y + r.h);
    } else if (dir === "up" && r.y + r.h <= c.y + 1e-6) {
      gap = c.y - (r.y + r.h);
      perp = rangeOverlap(c.x, c.x + c.w, r.x, r.x + r.w);
    } else if (dir === "down" && r.y >= c.y + c.h - 1e-6) {
      gap = r.y - (c.y + c.h);
      perp = rangeOverlap(c.x, c.x + c.w, r.x, r.x + r.w);
    } else {
      continue;
    }
    const hit = perp > 0 ? 0 : 1;
    if (
      !best ||
      hit < best.hit ||
      (hit === best.hit && gap < best.gap) ||
      (hit === best.hit && gap === best.gap && perp > best.overlap)
    ) {
      best = { id: pane.id, hit, gap, overlap: perp };
    }
  }
  return best?.id ?? null;
}

/** Session to focus after closing `sessionId` — a neighbor's first leaf. */
export function siblingLeafId(node: LayoutNode, sessionId: string): string | null {
  if (node.type === "leaf")
    return leafIds(node).includes(sessionId)
      ? (leafIds(node).find((id) => id !== sessionId) ?? null)
      : null;
  const group = node.children.find(
    (child) => child.type === "leaf" && child.tabIds?.includes(sessionId),
  );
  if (group) return leafIds(group).find((id) => id !== sessionId) ?? null;
  const index = node.children.findIndex((child) => child.type === "leaf" && child.id === sessionId);
  if (index >= 0) {
    const neighbor = node.children[index - 1] ?? node.children[index + 1];
    return neighbor ? firstLeafId(neighbor) : null;
  }
  for (const child of node.children) {
    const found = siblingLeafId(child, sessionId);
    if (found) return found;
  }
  return null;
}

export type PanePlace = "before" | "after";
export type PaneTabDropPosition = PanePlace;
export type PaneEdge = "left" | "right" | "top" | "bottom" | "center";

type SplitNode = Extract<LayoutNode, { type: "split" }>;

export function paneEdgeFromPoint(
  x: number,
  y: number,
  rect: { left: number; top: number; width: number; height: number },
): PaneEdge {
  const nx = rect.width <= 0 ? 0 : (x - rect.left) / rect.width - 0.5;
  const ny = rect.height <= 0 ? 0 : (y - rect.top) / rect.height - 0.5;
  if (rect.width > 0 && rect.height > 0 && Math.abs(nx) < 0.25 && Math.abs(ny) < 0.25)
    return "center";
  if (Math.abs(nx) > Math.abs(ny)) return nx < 0 ? "left" : "right";
  return ny < 0 ? "top" : "bottom";
}

function edgeSplit(edge: PaneEdge): { dir: SplitDir; place: PanePlace } {
  if (edge === "left") return { dir: "right", place: "before" };
  if (edge === "right") return { dir: "right", place: "after" };
  if (edge === "top") return { dir: "down", place: "before" };
  return { dir: "down", place: "after" };
}

function leafParent(
  node: LayoutNode,
  leafId: string,
): { parentId: string; index: number; dir: SplitDir } | null {
  if (node.type === "leaf") return null;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.type === "leaf" && leafIds(child).includes(leafId)) {
      return { parentId: node.id, index: i, dir: node.dir };
    }
    const found = leafParent(child, leafId);
    if (found) return found;
  }
  return null;
}

function reorderChild(
  split: SplitNode,
  fromIndex: number,
  toIndex: number,
  place: PanePlace,
): SplitNode {
  const n = split.children.length;
  if (fromIndex < 0 || fromIndex >= n || toIndex < 0 || toIndex >= n) {
    return split;
  }
  let insertAt = place === "after" ? toIndex + 1 : toIndex;
  insertAt = Math.max(0, Math.min(n, insertAt));
  if (fromIndex < insertAt) insertAt -= 1;
  if (fromIndex === insertAt) return split;
  const children = [...split.children];
  const sizes = [...split.sizes];
  const [child] = children.splice(fromIndex, 1);
  const [size] = sizes.splice(fromIndex, 1);
  children.splice(insertAt, 0, child);
  sizes.splice(insertAt, 0, size);
  return { ...split, children, sizes };
}

function reorderInSplit(
  node: LayoutNode,
  splitId: string,
  fromIndex: number,
  toIndex: number,
  place: PanePlace,
): LayoutNode {
  if (node.type === "leaf") return node;
  if (node.id === splitId) return reorderChild(node, fromIndex, toIndex, place);
  return {
    ...node,
    children: node.children.map((child) =>
      reorderInSplit(child, splitId, fromIndex, toIndex, place),
    ),
  };
}

function extractLeaf(
  node: LayoutNode,
  leafId: string,
): {
  tree: LayoutNode | null;
  leaf: Extract<LayoutNode, { type: "leaf" }>;
} | null {
  if (node.type === "leaf") {
    return leafIds(node).includes(leafId)
      ? { tree: removePane(node, leafId), leaf: { type: "leaf", id: leafId } }
      : null;
  }

  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  let leaf: Extract<LayoutNode, { type: "leaf" }> | null = null;

  for (let i = 0; i < node.children.length; i++) {
    const extracted = extractLeaf(node.children[i], leafId);
    if (!extracted) {
      children.push(node.children[i]);
      sizes.push(node.sizes[i] ?? 0);
      continue;
    }
    leaf = extracted.leaf;
    if (extracted.tree) {
      children.push(extracted.tree);
      sizes.push(node.sizes[i] ?? 0);
    }
  }

  if (!leaf) return null;
  if (children.length === 0) return { tree: null, leaf };
  if (children.length === 1) return { tree: children[0], leaf };
  return {
    tree: { ...node, children, sizes: normalize(sizes) },
    leaf,
  };
}

function insertBeside(
  node: LayoutNode,
  targetId: string,
  incoming: LayoutNode,
  place: PanePlace,
): LayoutNode {
  if (node.type === "leaf") return node;

  const index = node.children.findIndex(
    (child) => child.type === "leaf" && leafIds(child).includes(targetId),
  );
  if (index >= 0) {
    const insertAt = place === "before" ? index : index + 1;
    const children = [...node.children];
    const sizes = [...node.sizes];
    const share = (sizes[index] ?? 0) / 2;
    sizes[index] = share;
    children.splice(insertAt, 0, incoming);
    sizes.splice(insertAt, 0, share);
    return { ...node, children, sizes };
  }

  return {
    ...node,
    children: node.children.map((child) => insertBeside(child, targetId, incoming, place)),
  };
}

function wrapBeside(
  node: LayoutNode,
  targetId: string,
  incoming: LayoutNode,
  dir: SplitDir,
  place: PanePlace,
): LayoutNode {
  if (node.type === "leaf") {
    if (!leafIds(node).includes(targetId)) return node;
    return {
      type: "split",
      id: crypto.randomUUID(),
      dir,
      children: place === "before" ? [incoming, node] : [node, incoming],
      sizes: [0.5, 0.5],
    };
  }
  return {
    ...node,
    children: node.children.map((child) => wrapBeside(child, targetId, incoming, dir, place)),
  };
}

/**
 * Drag a leaf onto another pane's edge. Same-axis siblings keep their
 * sizes and only swap order; a perpendicular edge nests a new split
 * around the target; dropping onto a pane in another group of the
 * same axis relocates the leaf there.
 */
export function movePane(
  node: LayoutNode,
  fromId: string,
  toId: string,
  edge: PaneEdge,
  tabPosition?: PaneTabDropPosition,
): LayoutNode {
  if (fromId === toId) return node;
  if (edge === "center" || layoutLeaves(node).some((pane) => pane.tabIds?.includes(fromId))) {
    const extracted = extractLeaf(node, fromId);
    if (!extracted?.tree || !leafIds(extracted.tree).includes(toId)) return node;
    return placeLayout(extracted.tree, extracted.leaf, toId, edge, tabPosition);
  }
  const fromAt = leafParent(node, fromId);
  const toAt = leafParent(node, toId);
  if (!fromAt || !toAt) return node;

  const { dir, place } = edgeSplit(edge);
  if (toAt.dir === dir && fromAt.parentId === toAt.parentId) {
    return reorderInSplit(node, fromAt.parentId, fromAt.index, toAt.index, place);
  }

  const extracted = extractLeaf(node, fromId);
  if (!extracted?.tree) return node;
  if (!leafIds(extracted.tree).includes(toId)) return node;
  const targetAt = leafParent(extracted.tree, toId);
  if (targetAt?.dir === dir) {
    return insertBeside(extracted.tree, toId, extracted.leaf, place);
  }
  return wrapBeside(extracted.tree, toId, extracted.leaf, dir, place);
}

/**
 * Open `sessionId` on `toId`'s edge, or move it there when it is
 * already a leaf in this tree.
 */
export function placePane(
  node: LayoutNode,
  sessionId: string,
  toId: string,
  edge: PaneEdge,
  tabPosition?: PaneTabDropPosition,
): LayoutNode {
  if (sessionId === toId) return node;
  const ids = leafIds(node);
  if (!ids.includes(toId)) return node;
  if (ids.includes(sessionId)) return movePane(node, sessionId, toId, edge, tabPosition);

  return placeLayout(node, leaf(sessionId), toId, edge, tabPosition);
}

/** Place an intact layout tree beside one pane in another layout. */
export function placeLayout(
  node: LayoutNode,
  incoming: LayoutNode,
  toId: string,
  edge: PaneEdge,
  tabPosition?: PaneTabDropPosition,
): LayoutNode {
  if (!leafIds(node).includes(toId)) return node;

  if (edge === "center") return groupAt(node, toId, incoming, tabPosition);

  const { dir, place } = edgeSplit(edge);
  const targetAt = leafParent(node, toId);
  if (targetAt?.dir === dir) {
    return insertBeside(node, toId, incoming, place);
  }
  return wrapBeside(node, toId, incoming, dir, place);
}

/** Replace one pane with an intact layout tree. */
export function replacePaneWithLayout(
  node: LayoutNode,
  targetId: string,
  incoming: LayoutNode,
): LayoutNode {
  if (node.type === "leaf") {
    if (!leafIds(node).includes(targetId)) return node;
    const remaining = removePane(node, targetId);
    return remaining ? groupAt(remaining, firstLeafId(remaining), incoming) : incoming;
  }
  return {
    ...node,
    children: node.children.map((child) => replacePaneWithLayout(child, targetId, incoming)),
  };
}
