import { markTurnInterrupted, type ResumedWorkspace } from "../../sessions/model/inFlight";
import { isListedConversation } from "../../../shared/model/host-contracts/delegation";
import { withoutInternalWorkspaceSessions } from "./delegatedWorkspace";
import { findTabForProject, workspaceTabCwd } from "./workspaceTabGroups";
import {
  closeLeaf,
  isAgentTab,
  isSubagentTab,
  isTerminalTab,
  leafIds,
  newTab,
  type CommitTabSource,
  type EditorPane,
  type FilePaneTab,
  type LayoutNode,
  type PlanTabSource,
  type SessionChangesSource,
  type WorkspaceTab,
} from "./layout";
import type { ReleaseNotesTabSource } from "../../../app/model/releaseNotes";
import {
  clampDockSize,
  isDockSide,
  type DockSide,
  type ProjectTerminalDock,
} from "../../projects/model/projectTerminal";
import { normalizeProjectPath } from "../../projects/model/recents";
import { pathKey } from "../../../shared/lib/paths";
import { parseRecoveredEditorDraft } from "../../files/model/editorDraftRecovery";
import type { ServerTerminalRestore } from "../../connections/model/serverTerminalRestore";
import { serverTerminalRestoreState } from "../../connections/model/serverTerminalRestoreState";
import { parseRemotePath, remotePath } from "../../connections/model/remoteProjects";
import { remoteSessionProjectKey } from "../../connections/public/sessionMachineTarget";
import {
  cachedRemoteSessionSummary,
  rememberRemoteSession,
  remoteSessionFor,
  remoteShellBoundTo,
} from "../../connections/model/connections";
import {
  reconcileProjectReturn,
  type ProjectReturnMemory,
} from "../../projects/model/projectReturn";
import type { InboxAskContext } from "../../inbox/model/inboxAsk";
import { readInboxCard } from "../../inbox/public/inboxCard";
import { readNoteContext } from "../../notes/public/noteContext";
import { savedHandoffCard } from "../../sessions/public/handoffCard";
import {
  HARNESSES,
  RUNTIME_MODES,
  newDefaultSession,
  newSession,
  type HarnessId,
  type RuntimeMode,
  type Session,
} from "../../sessions/model/session";

export type WorkspaceSessionStub = {
  inboxAsk?: InboxAskContext;
  id: string;
  cwd: string;
  scratchWorkspace?: true;
  remoteExecutionEnvironmentId?: string;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  title: string;
  providerSessionId?: string;
  providerAccountId?: string;
  /** Host conversation identity; the local shell ID is a different ID. */
  remoteSessionId?: string;
  branch?: string;
  worktreeCwd?: string;
  worktreeRemoved?: boolean;
  /** Not sent yet, and only this window has them. */
  noteCard?: Session["noteCard"];
  inboxCard?: Session["inboxCard"];
  handoffCard?: Session["handoffCard"];
};

export type WorkspaceSnapshot = {
  serversRestore?: ServerTerminalRestore | null;
  tabs: WorkspaceTab[];
  sessions: WorkspaceSessionStub[];
  activeTabId: string;
  projectCwd: string;
  projectTerminals: ProjectTerminalDock[];
  projectReturnTargets?: {
    projectPath: string;
    tabId?: string;
    paneId?: string;
  }[];
  lastDockSide?: DockSide;
};

export function collectWorkspaceSnapshot(
  tabs: WorkspaceTab[],
  sessions: Session[],
  activeTabId: string,
  projectCwd: string,
  memory: ProjectReturnMemory,
  projectTerminals: ProjectTerminalDock[] = [],
  lastDockSide?: DockSide,
  keepTab?: (tab: WorkspaceTab) => boolean,
): WorkspaceSnapshot {
  // Tabs left out (another worktree's, say) do not reopen, and neither do
  // sessions that only they showed.
  const kept = keepTab ? tabs.filter(keepTab) : tabs;
  const keptIds = new Set(kept.flatMap((tab) => leafIds(tab.layout)));
  const droppedIds = new Set(
    tabs
      .filter((tab) => !kept.includes(tab))
      .flatMap((tab) => leafIds(tab.layout))
      .filter((id) => !keptIds.has(id)),
  );
  const snapshot = withoutInternalWorkspaceSessions({
    tabs: withoutTransientDocuments(kept)
      .map(sanitizeTab)
      .filter((tab): tab is WorkspaceTab => tab != null),
    sessions: sessions
      .filter((session) => !droppedIds.has(session.id))
      .map(sessionStub)
      .filter((stub): stub is WorkspaceSessionStub => stub != null),
    activeTabId,
    projectCwd: projectCwd.trim() || "~",
    projectTerminals: projectTerminals
      .map(sanitizeProjectTerminal)
      .filter((dock): dock is ProjectTerminalDock => dock != null),
    ...(serverTerminalRestoreState.getSnapshot().initialized
      ? { serversRestore: serverTerminalRestoreState.getSnapshot().restore ?? null }
      : {}),
    ...(isDockSide(lastDockSide) ? { lastDockSide } : {}),
  });
  return withProjectReturnTargets(
    { ...snapshot, activeTabId: savedWorkspaceTabId(snapshot) },
    memory,
  );
}

function savedWorkspaceTabId({
  tabs,
  sessions,
  activeTabId,
  projectCwd,
}: Pick<WorkspaceSnapshot, "tabs" | "activeTabId" | "projectCwd"> & {
  sessions: Pick<Session, "id" | "cwd">[];
}): string {
  if (tabs.some((tab) => tab.id === activeTabId)) return activeTabId;
  if (projectCwd === "~") return tabs.find((tab) => !workspaceTabCwd(tab, sessions))?.id ?? "";
  return findTabForProject(tabs, sessions, projectCwd)?.id ?? "";
}

function withProjectReturnTargets(
  snapshot: WorkspaceSnapshot,
  memory: ProjectReturnMemory,
): WorkspaceSnapshot {
  const valid = reconcileProjectReturn({
    ...snapshot,
    memory,
    activeTabId: "",
  });
  return {
    ...snapshot,
    projectReturnTargets: [...valid].map(([projectPath, paneId]) => ({
      projectPath,
      tabId: paneId,
    })),
  };
}

function parseProjectReturnTargets(raw: unknown): ProjectReturnMemory {
  const memory = new Map<string, string>();
  if (!Array.isArray(raw)) return memory;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    if (!("projectPath" in entry)) continue;
    const projectPath = (entry as { projectPath?: unknown }).projectPath;
    if (typeof projectPath !== "string" || !projectPath.trim()) continue;

    const remembered =
      (entry as { paneId?: unknown }).paneId ?? (entry as { tabId?: unknown }).tabId;
    if (typeof remembered !== "string" || !remembered.trim()) continue;

    memory.set(pathKey(projectPath), remembered.trim());
  }
  return memory;
}

/**
 * Agent and work-item tabs keep their current window's context. Dropping
 * them in `sanitizeFile` would strand an empty pane and
 * cost the whole workspace tab on restore, so the pane is closed here instead.
 */
function withoutTransientDocuments(tabs: WorkspaceTab[]): WorkspaceTab[] {
  const transient = (file: FilePaneTab) =>
    isAgentTab(file) || isSubagentTab(file) || !!file.integration;
  return tabs.flatMap((tab) => {
    if (!tab.editorPanes.some((pane) => pane.files.some(transient))) return [tab];
    let remaining: WorkspaceTab | null = tab;
    const panes: EditorPane[] = [];
    for (const pane of tab.editorPanes) {
      const files = pane.files.filter((file) => !transient(file));
      if (files.length === pane.files.length) {
        panes.push(pane);
      } else if (files.length === 0) {
        remaining = remaining && closeLeaf(remaining, pane.id);
      } else {
        panes.push({
          ...pane,
          files,
          activeFileId: files.some((file) => file.id === pane.activeFileId)
            ? pane.activeFileId
            : files[0].id,
        });
      }
    }
    return remaining ? [{ ...remaining, editorPanes: panes }] : [];
  });
}

export function parseWorkspaceSnapshot(raw: unknown, allowEmpty = false): WorkspaceSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {
    tabs?: unknown;
    sessions?: unknown;
    activeTabId?: unknown;
    projectCwd?: unknown;
    projectTerminals?: unknown;
    projectReturnTargets?: unknown;
    lastDockSide?: unknown;
  };
  if (!Array.isArray(value.tabs) || typeof value.activeTabId !== "string") {
    return null;
  }
  const tabs = value.tabs.map(sanitizeTab).filter((tab): tab is WorkspaceTab => tab != null);
  if (tabs.length === 0 && !allowEmpty) return null;
  const sessions = Array.isArray(value.sessions)
    ? value.sessions.map(sanitizeStub).filter((stub): stub is WorkspaceSessionStub => stub != null)
    : [];
  const projectCwd =
    typeof value.projectCwd === "string" && value.projectCwd.trim() ? value.projectCwd.trim() : "~";
  const projectTerminals = Array.isArray(value.projectTerminals)
    ? value.projectTerminals
        .map(sanitizeProjectTerminal)
        .filter((dock): dock is ProjectTerminalDock => dock != null)
    : [];
  const lastDockSide = isDockSide(value.lastDockSide) ? value.lastDockSide : undefined;
  const snapshot = withoutInternalWorkspaceSessions({
    tabs,
    sessions,
    activeTabId: value.activeTabId,
    projectCwd,
    projectTerminals,
    lastDockSide,
  });
  return snapshot.tabs.length > 0 || allowEmpty
    ? withProjectReturnTargets(
        { ...snapshot, activeTabId: savedWorkspaceTabId(snapshot) },
        parseProjectReturnTargets(value.projectReturnTargets),
      )
    : null;
}

export function workspaceSnapshotKey(snapshot: WorkspaceSnapshot): string {
  return JSON.stringify(snapshot);
}

/**
 * Reopen the saved tabs/panes. Transcripts come from `loaded` when the
 * session was persisted; blank tabs fall back to the stub.
 */
export function hydrateWorkspaceSnapshot(
  snapshot: WorkspaceSnapshot,
  loaded: Map<string, Session>,
  interruptedIds: ReadonlySet<string> = new Set(),
  deletedIds: ReadonlySet<string> = new Set(),
): ResumedWorkspace | null {
  const parsed = parseWorkspaceSnapshot(snapshot);
  if (!parsed) return null;

  const paneIds = new Set<string>();
  for (const tab of parsed.tabs) {
    for (const pane of [...tab.editorPanes, ...(tab.terminalPanes ?? [])]) {
      paneIds.add(pane.id);
    }
  }

  const stubs = new Map(parsed.sessions.map((stub) => [stub.id, stub]));
  const sessions = new Map<string, Session>();

  // Host session id -> the shell that holds it in this snapshot. One host session is
  // shown by one shell, so a second stub for the same id is a duplicate and is dropped.
  const claimedHostIds = new Map<string, string>();
  const excludedIds = new Set<string>();

  const take = (id: string): Session | null => {
    if (deletedIds.has(id)) return null;
    const existing = sessions.get(id);
    if (existing) return existing;
    if (excludedIds.has(id)) return null;
    const record = loaded.get(id);
    const stub = stubs.get(id);
    const restored = record ?? (stub ? sessionFromStub(stub) : null);
    const base = restored && stub ? { ...restored, ...unsentCards(stub) } : restored;
    if (!base || base.inboxAsk) return null;
    if (!isListedConversation(base)) {
      excludedIds.add(id);
      return null;
    }
    if (stub?.remoteSessionId && parseRemotePath(remoteSessionProjectKey(stub))) {
      const bound = remoteSessionFor(id);
      if (!bound) {
        // Decide before binding: binding takes the host id away from any other shell.
        const owner =
          remoteShellBoundTo(stub.remoteSessionId, id) ?? claimedHostIds.get(stub.remoteSessionId);
        if (owner && owner !== id) {
          excludedIds.add(id);
          return null;
        }
        rememberRemoteSession(id, stub.remoteSessionId);
      }
      claimedHostIds.set(bound ?? stub.remoteSessionId, id);
    }
    const next = interruptedIds.has(id) ? markTurnInterrupted(base) : { ...base, busy: false };
    sessions.set(id, next);
    return next;
  };

  for (const stub of parsed.sessions) take(stub.id);

  const tabs: WorkspaceTab[] = [];
  for (const parsedTab of parsed.tabs) {
    let tab: WorkspaceTab | null = parsedTab;
    for (const id of leafIds(parsedTab.layout)) {
      if (paneIds.has(id) || take(id)) continue;
      if (excludedIds.has(id) || deletedIds.has(id)) {
        // Internal or duplicate sessions stay out of this pane; preserve the tab's other panes.
        tab = tab && closeLeaf(tab, id);
        continue;
      }
      sessions.set(
        id,
        sessionFromStub({
          id,
          cwd: parsed.projectCwd,
          harness: "cursor",
          model: "",
          modelSettings: {},
          runtimeMode: "supervised",
          title: "",
        }),
      );
    }
    if (tab) tabs.push(tab);
  }

  for (const id of interruptedIds) {
    const session = take(id);
    if (!session || session.inboxAsk) continue;
    if (tabs.some((tab) => leafIds(tab.layout).includes(id))) continue;
    tabs.push(newTab(id));
  }

  if (tabs.length === 0) return null;
  const restoredSessions = [...sessions.values()];
  let activeTabId = savedWorkspaceTabId({
    ...parsed,
    tabs,
    sessions: restoredSessions,
  });
  let projectCwd = parsed.projectCwd;
  if (!activeTabId) {
    const session = newDefaultSession();
    const tab = newTab(session.id);
    restoredSessions.push(session);
    tabs.push(tab);
    activeTabId = tab.id;
    projectCwd = session.cwd;
  } else if (projectCwd === "~") {
    const activeTab = tabs.find((tab) => tab.id === activeTabId);
    if (activeTab) projectCwd = workspaceTabCwd(activeTab, restoredSessions) ?? "~";
  }

  return {
    tabs,
    sessions: restoredSessions,
    activeTabId,
    projectCwd,
    projectTerminals: parsed.projectTerminals,
    projectReturnMemory: reconcileProjectReturn({
      memory: parseProjectReturnTargets(parsed.projectReturnTargets),
      tabs,
      sessions: restoredSessions,
      activeTabId,
    }),
    lastDockSide: parsed.lastDockSide,
  };
}

function sessionStub(session: Session): WorkspaceSessionStub | null {
  if (!session.id) return null;
  const projectKey = remoteSessionProjectKey(session);
  const remoteSessionId = parseRemotePath(projectKey) ? remoteSessionFor(session.id) : undefined;
  const remote = remoteSessionId
    ? cachedRemoteSessionSummary(projectKey, remoteSessionId)
    : undefined;
  return {
    id: session.id,
    cwd: session.cwd || "~",
    ...(session.cwd === "~" && session.scratchWorkspace ? { scratchWorkspace: true } : {}),
    ...(session.cwd === "~" && session.remoteExecutionEnvironmentId
      ? { remoteExecutionEnvironmentId: session.remoteExecutionEnvironmentId }
      : {}),
    harness: remote?.harness ?? session.harness,
    model: session.model,
    modelSettings: { ...session.modelSettings },
    runtimeMode: session.runtimeMode,
    title: remote?.title || session.title,
    ...(remoteSessionId ? { remoteSessionId } : {}),
    ...(session.inboxAsk ? { inboxAsk: session.inboxAsk } : {}),
    ...(session.providerSessionId ? { providerSessionId: session.providerSessionId } : {}),
    ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
    ...(session.branch ? { branch: session.branch } : {}),
    ...(session.worktreeCwd ? { worktreeCwd: session.worktreeCwd } : {}),
    ...(session.worktreeRemoved ? { worktreeRemoved: true } : {}),
    ...unsentCards(session),
  };
}

type UnsentCards = Pick<WorkspaceSessionStub, "noteCard" | "inboxCard" | "handoffCard">;

function unsentCards({ noteCard, inboxCard, handoffCard }: UnsentCards): UnsentCards {
  return {
    ...(noteCard ? { noteCard } : {}),
    ...(inboxCard ? { inboxCard } : {}),
    ...(handoffCard ? { handoffCard } : {}),
  };
}

/** A damaged saved card is dropped, never sent. */
function savedCard<T>(value: unknown, read: (value: unknown) => T): T | undefined {
  try {
    return value === undefined ? undefined : read(value);
  } catch {
    return undefined;
  }
}

function sessionFromStub(stub: WorkspaceSessionStub): Session {
  const session = newSession(
    stub.harness,
    stub.cwd,
    stub.model,
    stub.runtimeMode,
    stub.modelSettings,
  );
  return {
    ...session,
    id: stub.id,
    scratchWorkspace: stub.scratchWorkspace,
    remoteExecutionEnvironmentId: stub.remoteExecutionEnvironmentId,
    // A snapshot is a saved choice, not a new conversation. Catalog discovery
    // and the current picker preferences must not replace its model.
    model: stub.model || session.model,
    modelSettings: { ...stub.modelSettings },
    title: stub.title,
    ...(stub.inboxAsk ? { inboxAsk: stub.inboxAsk } : {}),
    ...(stub.providerSessionId ? { providerSessionId: stub.providerSessionId } : {}),
    ...(stub.providerAccountId ? { providerAccountId: stub.providerAccountId } : {}),
    ...(stub.branch ? { branch: stub.branch } : {}),
    ...(stub.worktreeCwd ? { worktreeCwd: stub.worktreeCwd } : {}),
    ...(stub.worktreeRemoved ? { worktreeRemoved: true } : {}),
  };
}

function sanitizeStub(raw: unknown): WorkspaceSessionStub | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return null;
  const harness = asHarness(value.harness);
  const runtimeMode = asRuntimeMode(value.runtimeMode);
  if (!harness || !runtimeMode) return null;
  const remoteExecutionEnvironmentId =
    value.cwd === "~" &&
    typeof value.remoteExecutionEnvironmentId === "string" &&
    /^[A-Za-z0-9_-]{1,180}$/.test(value.remoteExecutionEnvironmentId)
      ? value.remoteExecutionEnvironmentId
      : undefined;
  const modelSettings =
    value.modelSettings &&
    typeof value.modelSettings === "object" &&
    !Array.isArray(value.modelSettings)
      ? Object.fromEntries(
          Object.entries(value.modelSettings as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  const cards = unsentCards({
    noteCard: savedCard(value.noteCard, readNoteContext),
    inboxCard: savedCard(value.inboxCard, readInboxCard),
    handoffCard: savedHandoffCard(value.handoffCard),
  });
  return {
    id: value.id,
    cwd: typeof value.cwd === "string" && value.cwd.trim() ? value.cwd.trim() : "~",
    ...(value.cwd === "~" && value.scratchWorkspace === true ? { scratchWorkspace: true } : {}),
    ...(remoteExecutionEnvironmentId ? { remoteExecutionEnvironmentId } : {}),
    harness,
    model: typeof value.model === "string" ? value.model : "",
    modelSettings,
    runtimeMode,
    title: typeof value.title === "string" ? value.title : "",
    ...((remoteExecutionEnvironmentId ||
      parseRemotePath(typeof value.cwd === "string" ? value.cwd : "")) &&
    typeof value.remoteSessionId === "string" &&
    value.remoteSessionId.trim()
      ? { remoteSessionId: value.remoteSessionId.trim() }
      : {}),
    ...(value.inboxAsk && typeof value.inboxAsk === "object"
      ? { inboxAsk: value.inboxAsk as InboxAskContext }
      : {}),
    ...(typeof value.providerSessionId === "string" && value.providerSessionId
      ? { providerSessionId: value.providerSessionId }
      : {}),
    ...(typeof value.providerAccountId === "string" &&
    /^[A-Za-z0-9_-]+$/.test(value.providerAccountId)
      ? { providerAccountId: value.providerAccountId }
      : {}),
    ...(typeof value.branch === "string" && value.branch.trim()
      ? { branch: value.branch.trim() }
      : {}),
    ...(typeof value.worktreeCwd === "string" && value.worktreeCwd.trim()
      ? { worktreeCwd: value.worktreeCwd.trim() }
      : {}),
    ...(value.worktreeRemoved === true ? { worktreeRemoved: true } : {}),
    ...cards,
  };
}

function sanitizeTab(raw: unknown): WorkspaceTab | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return null;
  const layout = sanitizeLayout(value.layout);
  if (!layout) return null;
  const editorResult = sanitizePanes(value.editorPanes);
  const terminalResult = sanitizePanes(value.terminalPanes);
  const invalidPaneIds = new Set([...editorResult.invalidIds, ...terminalResult.invalidIds]);
  if (leafIds(layout).some((id) => invalidPaneIds.has(id))) return null;
  const editorPanes = editorResult.panes;
  const terminalPanes = terminalResult.panes;
  const focusedId =
    typeof value.focusedId === "string" && value.focusedId ? value.focusedId : leafIds(layout)[0];
  if (!focusedId) return null;
  return {
    kind: "session",
    id: value.id,
    layout,
    focusedId,
    editorPanes,
    terminalPanes,
    ...(value.diffOpen === true ? { diffOpen: true } : {}),
    ...(value.diffFocused === true ? { diffFocused: true } : {}),
    ...(typeof value.groupId === "string" && value.groupId ? { groupId: value.groupId } : {}),
  };
}

function sanitizeLayout(raw: unknown): LayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.type === "leaf") {
    if (typeof value.id !== "string" || !value.id) return null;
    const tabIds = Array.isArray(value.tabIds)
      ? [...new Set(value.tabIds.filter((id): id is string => typeof id === "string" && !!id))]
      : [];
    if (tabIds.length && !tabIds.includes(value.id)) tabIds.unshift(value.id);
    return { type: "leaf", id: value.id, ...(tabIds.length > 1 ? { tabIds } : {}) };
  }
  if (value.type !== "split" || typeof value.id !== "string" || !value.id) {
    return null;
  }
  const dir = value.dir === "down" ? "down" : value.dir === "right" ? "right" : null;
  if (!dir || !Array.isArray(value.children) || value.children.length < 2) {
    return null;
  }
  const children = value.children
    .map(sanitizeLayout)
    .filter((node): node is LayoutNode => node != null);
  if (children.length < 2) return null;
  const sizes = Array.isArray(value.sizes)
    ? value.sizes.filter(
        (size): size is number => typeof size === "number" && Number.isFinite(size),
      )
    : [];
  const normalized =
    sizes.length === children.length ? sizes : children.map(() => 1 / children.length);
  return { type: "split", id: value.id, dir, children, sizes: normalized };
}

function sanitizePanes(raw: unknown): {
  panes: EditorPane[];
  invalidIds: string[];
} {
  if (!Array.isArray(raw)) return { panes: [], invalidIds: [] };
  const panes: EditorPane[] = [];
  const invalidIds: string[] = [];
  for (const entry of raw) {
    const pane = sanitizePane(entry);
    if (pane) {
      panes.push(pane);
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const id = (entry as Record<string, unknown>).id;
    if (typeof id === "string" && id) invalidIds.push(id);
  }
  return { panes, invalidIds };
}

function sanitizePane(raw: unknown): EditorPane | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return null;
  if (!Array.isArray(value.files)) return null;
  const files = value.files.map(sanitizeFile).filter((file): file is FilePaneTab => file != null);
  if (files.length === 0) return null;
  const activeFileId =
    typeof value.activeFileId === "string" && files.some((file) => file.id === value.activeFileId)
      ? value.activeFileId
      : files[0].id;
  return { id: value.id, files, activeFileId };
}

function sanitizeFile(raw: unknown): FilePaneTab | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if ("integration" in value || "workItem" in value) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (typeof value.path !== "string" || !value.path) return null;
  if (typeof value.cwd !== "string" || !value.cwd) return null;
  const recoveredEditorDraft = parseRecoveredEditorDraft(value.recoveredEditorDraft);
  if (
    "recoveredEditorDraft" in value &&
    (!recoveredEditorDraft || recoveredEditorDraft.documentId !== value.id)
  )
    return null;
  const plan = sanitizePlan(value.plan);
  const hasReleaseNotes = "releaseNotes" in value;
  const releaseNotes = sanitizeReleaseNotes(value.releaseNotes);
  const hasCommit = "commit" in value;
  const commit = sanitizeCommit(value.commit);
  const hasSessionChanges = "sessionChanges" in value;
  const sessionChanges = sanitizeSessionChanges(value.sessionChanges);
  const hasRemoteFile = "remoteFile" in value;
  const remoteFile = sanitizeRemoteFile(value.remoteFile);
  if (
    recoveredEditorDraft &&
    (value.plan != null ||
      hasReleaseNotes ||
      hasCommit ||
      hasSessionChanges ||
      hasRemoteFile ||
      value.terminal === true ||
      value.agent != null)
  )
    return null;
  if (hasReleaseNotes && !releaseNotes) return null;
  if (hasCommit && !commit) return null;
  if (hasSessionChanges && !sessionChanges) return null;
  if (hasRemoteFile && !remoteFile) return null;
  const remoteOwner =
    remoteFile && typeof value.projectCwd === "string"
      ? parseRemotePath(value.projectCwd)
      : undefined;
  if (remoteFile && !remoteOwner) return null;
  if (
    remoteFile &&
    (value.plan != null || releaseNotes || commit || sessionChanges || value.terminal === true)
  )
    return null;
  if (
    sessionChanges &&
    (value.plan != null ||
      releaseNotes != null ||
      commit != null ||
      value.changes === true ||
      value.terminal === true)
  ) {
    return null;
  }
  if (
    releaseNotes &&
    (value.plan != null ||
      value.review === true ||
      value.changes === true ||
      sessionChanges != null ||
      value.terminal === true ||
      commit != null)
  ) {
    return null;
  }
  if (
    commit &&
    (value.plan != null ||
      value.review === true ||
      value.changes === true ||
      sessionChanges != null ||
      value.terminal === true)
  ) {
    return null;
  }
  return {
    id: value.id,
    ...(recoveredEditorDraft ? { recoveredEditorDraft } : {}),
    path: remoteOwner ? remotePath(remoteOwner.environmentId, value.path) : value.path,
    cwd: remoteOwner ? remotePath(remoteOwner.environmentId, value.cwd) : value.cwd,
    ...(value.external === true ? { external: true } : {}),
    ...(typeof value.projectCwd === "string" && value.projectCwd
      ? { projectCwd: value.projectCwd }
      : {}),
    ...(plan ? { plan } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
    ...(commit ? { commit } : {}),
    ...(sessionChanges ? { sessionChanges, review: true } : {}),
    ...(value.review === true ? { review: true } : {}),
    ...(value.changes === true ? { changes: true, review: true } : {}),
    ...(value.changeKind === "staged" || value.changeKind === "unstaged"
      ? { changeKind: value.changeKind }
      : {}),
    ...(value.terminal === true ? { terminal: true } : {}),
    ...(value.terminal === true &&
    typeof value.shellProfile === "string" &&
    value.shellProfile &&
    value.shellProfile.length <= 1024
      ? { shellProfile: value.shellProfile }
      : {}),
    ...(value.preview === true ? { preview: true } : {}),
  };
}

function sanitizeRemoteFile(
  raw: unknown,
): { machineId: string; projectId: string; relativePath: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.machineId !== "string" ||
    !value.machineId ||
    typeof value.projectId !== "string" ||
    !value.projectId ||
    typeof value.relativePath !== "string" ||
    !value.relativePath
  )
    return null;
  return {
    machineId: value.machineId,
    projectId: value.projectId,
    relativePath: value.relativePath,
  };
}

function sanitizeSessionChanges(raw: unknown): SessionChangesSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const sessionId = (raw as Record<string, unknown>).sessionId;
  return typeof sessionId === "string" && sessionId.trim()
    ? { sessionId: sessionId.trim() }
    : undefined;
}

function sanitizeCommit(raw: unknown): CommitTabSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.sha !== "string" || !value.sha.trim()) return undefined;
  if (typeof value.shortSha !== "string" || !value.shortSha.trim()) {
    return undefined;
  }
  if (typeof value.subject !== "string") return undefined;
  return {
    sha: value.sha.trim(),
    shortSha: value.shortSha.trim(),
    subject: value.subject,
  };
}

function sanitizeReleaseNotes(raw: unknown): ReleaseNotesTabSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const version = (raw as Record<string, unknown>).version;
  if (typeof version !== "string" || !version.trim()) return undefined;
  return { version: version.trim() };
}

function sanitizeProjectTerminal(raw: unknown): ProjectTerminalDock | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.projectPath !== "string" || !value.projectPath.trim()) {
    return null;
  }
  if (parseRemotePath(value.projectPath)) return null;
  if (!isDockSide(value.side)) return null;
  const pane = sanitizePane(value.pane);
  if (!pane) return null;
  const files = pane.files.filter(isTerminalTab);
  if (files.length === 0) return null;
  const activeFileId = files.some((file) => file.id === pane.activeFileId)
    ? pane.activeFileId
    : files[0].id;
  const seenSplitIds = new Set<string>();
  const splitGroups = Array.isArray(value.splitGroups)
    ? value.splitGroups.flatMap((rawGroup: unknown) => {
        if (!Array.isArray(rawGroup)) return [];
        const group = rawGroup.filter((id: unknown): id is string => {
          if (
            typeof id !== "string" ||
            seenSplitIds.has(id) ||
            !files.some((file) => file.id === id)
          )
            return false;
          seenSplitIds.add(id);
          return true;
        });
        return group.length > 1 ? [group] : [];
      })
    : [];
  return {
    projectPath: normalizeProjectPath(value.projectPath),
    pane: { ...pane, files, activeFileId },
    side: value.side,
    size: clampDockSize(value.side, Number(value.size)),
    open: value.open !== false,
    ...(splitGroups.length ? { splitGroups } : {}),
  };
}

function sanitizePlan(raw: unknown): PlanTabSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.sessionId !== "string" || !value.sessionId) return undefined;
  if (typeof value.blockId !== "string" || !value.blockId) return undefined;
  if (typeof value.title !== "string") return undefined;
  return {
    sessionId: value.sessionId,
    blockId: value.blockId,
    title: value.title,
  };
}

function asHarness(value: unknown): HarnessId | null {
  return typeof value === "string" && (HARNESSES as string[]).includes(value)
    ? (value as HarnessId)
    : null;
}

function asRuntimeMode(value: unknown): RuntimeMode | null {
  return typeof value === "string" && (RUNTIME_MODES as string[]).includes(value)
    ? (value as RuntimeMode)
    : null;
}
