import {
  remotePendingWorktree,
  remoteSessionFor,
} from "../../../features/connections/model/connections";
import { isBlankSession } from "../../../features/projects/model/projectReturn";
import {
  sessionNeedsInput,
  type HarnessId,
  type Session,
} from "../../../features/sessions/model/session";
import { waitStillWorking, type SessionWait } from "../../../features/sessions/model/sessionWait";
import { terminalTabLabel } from "../../../features/terminal/model/terminalTab";
import {
  firstLeafId,
  focusedFileTab,
  isFilesystemTab,
  isSubagentTab,
  isTerminalTab,
  leafIds,
  previewWorkspaceFile,
  removePane,
  siblingLeafId,
  subagentTabKey,
  type EditorPane,
  type FilePaneTab,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { basename } from "../../../platform/tauri/fs";
import { projectName } from "../../../shared/lib/paths";
import { releaseNotesTitle } from "../../model/releaseNotes";
import { type Tab as TitleTab } from "../../shell/TitleBar";
import { conversationTitle } from "./sessionHelpers";

export function filesInWorkspaceTabs(tabs: readonly WorkspaceTab[]): FilePaneTab[] {
  return tabs.flatMap((tab) => [
    ...tab.editorPanes.flatMap((pane) => pane.files),
    ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
  ]);
}

export function titleTabsEqual(a: TitleTab[], b: TitleTab[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((tab, index) => {
    const other = b[index];
    return (
      other != null &&
      tab.id === other.id &&
      tab.project === other.project &&
      tab.title === other.title &&
      tab.sessionCount === other.sessionCount &&
      tab.dirty === other.dirty &&
      tab.more.join("\u0000") === other.more.join("\u0000") &&
      tab.harnesses.join("\u0000") === other.harnesses.join("\u0000") &&
      tab.busyHarnesses.join("\u0000") === other.busyHarnesses.join("\u0000") &&
      (tab.waitingHarnesses ?? []).join("\u0000") ===
        (other.waitingHarnesses ?? []).join("\u0000") &&
      (tab.doneHarnesses ?? []).join("\u0000") === (other.doneHarnesses ?? []).join("\u0000") &&
      tab.files.join("\u0000") === other.files.join("\u0000") &&
      tab.multiPane === other.multiPane &&
      tab.fileFocused === other.fileFocused &&
      tab.blank === other.blank &&
      tab.terminal === other.terminal &&
      tab.hasTerminal === other.hasTerminal &&
      tab.pendingWindowMove === other.pendingWindowMove &&
      tab.movingWindow === other.movingWindow &&
      tab.previewFileId === other.previewFileId &&
      tab.previewSessionId === other.previewSessionId &&
      tab.groupId === other.groupId
    );
  });
}

const sessionIndexes = new WeakMap<Session[], Map<string, Session>>();

/** Id → session for one sessions array, built once per array; the first match wins, as `find` did. */
function sessionsById(sessions: Session[]): Map<string, Session> {
  let index = sessionIndexes.get(sessions);
  if (!index) {
    index = new Map();
    for (const session of sessions) if (!index.has(session.id)) index.set(session.id, session);
    sessionIndexes.set(sessions, index);
  }
  return index;
}

export function isBlankWorkspaceTab(tab: WorkspaceTab, sessions: Session[]): boolean {
  if (tab.editorPanes.some((pane) => pane.files.length > 0)) return false;
  if ((tab.terminalPanes ?? []).some((pane) => pane.files.length > 0)) return false;
  const ids = leafIds(tab.layout);
  if (ids.length !== 1) return false;
  if (remoteSessionFor(ids[0]) || remotePendingWorktree(ids[0])) return false;
  return isBlankSession(sessionsById(sessions).get(ids[0]));
}

export function toTitleTab(
  tab: WorkspaceTab,
  sessions: Session[],
  dirtyFiles: Set<string>,
  unseenFinishedIds: ReadonlySet<string>,
  pendingWindowMove = false,
  /** The rail's Waiting map, so a turn that ended with delegated work still running shows it. */
  sessionWaits: ReadonlyMap<string, SessionWait> = new Map(),
): TitleTab {
  const paneIds = leafIds(tab.layout);
  const multiPane = paneIds.length > 1;
  const byId = sessionsById(sessions);
  const tabSessions = paneIds
    .map((id) => byId.get(id))
    .filter((session): session is Session => session != null);
  const sessionFocused = tabSessions.some((session) => session.id === tab.focusedId);
  const fileFocused =
    !sessionFocused &&
    (tab.editorPanes.some((pane) => pane.id === tab.focusedId) ||
      (tab.terminalPanes ?? []).some((pane) => pane.id === tab.focusedId));
  const focused = byId.get(tab.focusedId) ?? tabSessions[0];

  const seen = new Set<HarnessId>();
  const harnesses: HarnessId[] = [];
  const busySeen = new Set<HarnessId>();
  const busyHarnesses: HarnessId[] = [];
  const waitingSeen = new Set<HarnessId>();
  const waitingHarnesses: HarnessId[] = [];
  const doneSeen = new Set<HarnessId>();
  const doneHarnesses: HarnessId[] = [];
  const ordered = focused
    ? [focused, ...tabSessions.filter((session) => session.id !== focused.id)]
    : tabSessions;
  for (const session of ordered) {
    const needsInput = sessionNeedsInput(session);
    const wait = needsInput ? undefined : sessionWaits.get(session.id);
    // Same split as session rows: the turn's own background work is working, delegated
    // children and wake sources are a wait.
    const working = (session.busy && !needsInput) || waitStillWorking(wait);
    if (working && !busySeen.has(session.harness)) {
      busySeen.add(session.harness);
      busyHarnesses.push(session.harness);
    } else if (!working && wait && !waitingSeen.has(session.harness)) {
      waitingSeen.add(session.harness);
      waitingHarnesses.push(session.harness);
    }
    if (unseenFinishedIds.has(session.id) && !doneSeen.has(session.harness)) {
      doneSeen.add(session.harness);
      doneHarnesses.push(session.harness);
    }
    if (seen.has(session.harness)) continue;
    seen.add(session.harness);
    harnesses.push(session.harness);
  }

  const files: string[] = [];
  const seenKeys = new Set<string>();
  const pushFile = (file: FilePaneTab) => {
    const key = file.terminal
      ? `terminal:${file.id}`
      : isSubagentTab(file)
        ? subagentTabKey(file.subagent)
        : file.plan
          ? `plan:${file.plan.blockId}`
          : file.releaseNotes
            ? `release-notes:${file.releaseNotes.version}`
            : file.path;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    files.push(
      isSubagentTab(file)
        ? file.subagent.title.trim() || file.path
        : file.plan?.title?.trim() ||
            (file.releaseNotes
              ? releaseNotesTitle(file.releaseNotes.version)
              : file.terminal
                ? terminalTabLabel(file)
                : basename(file.path)),
    );
  };
  const focusedPane =
    tab.editorPanes.find((pane) => pane.id === tab.focusedId) ??
    (tab.terminalPanes ?? []).find((pane) => pane.id === tab.focusedId);
  const otherPanes = [
    ...tab.editorPanes.filter((pane) => pane.id !== focusedPane?.id),
    ...(tab.terminalPanes ?? []).filter((pane) => pane.id !== focusedPane?.id),
  ];
  const panes = focusedPane ? [focusedPane, ...otherPanes] : otherPanes;
  for (const pane of panes) {
    const active = pane.files.find((file) => file.id === pane.activeFileId);
    if (active) pushFile(active);
  }
  for (const pane of panes) {
    for (const file of pane.files) pushFile(file);
  }

  const more = tabSessions
    .filter((session) => session.id !== focused?.id)
    .map(conversationTitle)
    .filter(Boolean);

  const hasTerminal = (tab.terminalPanes ?? []).some((pane) => pane.files.some(isTerminalTab));
  const focusedFile = focusedFileTab(tab);

  return {
    id: tab.id,
    project: focused
      ? projectName(focused.cwd)
      : focusedFile && !focusedFile.external
        ? projectName(focusedFile.projectCwd ?? focusedFile.cwd)
        : "~",
    title: focused ? conversationTitle(focused) : "",
    more,
    sessionCount: tabSessions.length,
    focusedPaneId: tab.focusedId,
    paneIds: [...paneIds, ...filesInWorkspaceTabs([tab]).map((file) => file.id)],
    fileDragId:
      paneIds.length === 1 &&
      tab.editorPanes.length === 1 &&
      tab.editorPanes[0].files.length === 1 &&
      isFilesystemTab(tab.editorPanes[0].files[0])
        ? tab.editorPanes[0].files[0].id
        : undefined,
    harnesses,
    busyHarnesses,
    waitingHarnesses,
    doneHarnesses,
    files,
    multiPane,
    fileFocused,
    blank: isBlankWorkspaceTab(tab, sessions),
    dirty: tab.editorPanes.some((pane) =>
      pane.files.some((file) => isFilesystemTab(file) && dirtyFiles.has(file.id)),
    ),
    terminal: hasTerminal && harnesses.length === 0,
    hasTerminal,
    pendingWindowMove: pendingWindowMove || undefined,
    previewFileId: previewWorkspaceFile(tab)?.id,
    previewSessionId: tab.previewSessionId,
    groupId: tab.groupId,
  };
}

export function dropOpenFiles(
  tab: WorkspaceTab,
  shouldDrop: (path: string) => boolean,
): WorkspaceTab {
  let layout = tab.layout;
  let focusedId = tab.focusedId;
  const editorPanes: EditorPane[] = [];
  for (const pane of tab.editorPanes) {
    const files = pane.files.filter((file) => !isFilesystemTab(file) || !shouldDrop(file.path));
    if (files.length === 0) {
      const sibling = siblingLeafId(layout, pane.id);
      const withoutPane = removePane(layout, pane.id);
      if (withoutPane) {
        layout = withoutPane;
        if (focusedId === pane.id) focusedId = sibling ?? firstLeafId(withoutPane);
      }
      continue;
    }
    editorPanes.push({
      ...pane,
      files,
      activeFileId: files.some((file) => file.id === pane.activeFileId)
        ? pane.activeFileId
        : files[0].id,
    });
  }
  return { ...tab, layout, focusedId, editorPanes };
}
