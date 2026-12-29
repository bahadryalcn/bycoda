import { t } from "../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../shared/lib/productIdentity";
import { serverTerminalRestoreState } from "../../features/connections/model/serverTerminalRestoreState";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { prepareEditorsToClose } from "../../features/files/model/editorClose";
import { confirmCloseTerminals } from "../../features/terminal/model/terminalClose";
import {
  bindHarnessSession,
  forgetHarnessSession,
  isLiveHarness,
} from "../../integrations/harness/core/registry";
import { forgetWindowChildren } from "../../integrations/harness/core/child";
import { finishDictations } from "../../features/voice/model/dictationActivity";
import {
  hasInFlightSessions,
  isInFlightSession,
  markTurnInterrupted,
  workspaceFromResumed,
  type ResumedWorkspace,
} from "../../features/sessions/model/inFlight";
import { closeLeaf, leafIds, type WorkspaceTab } from "../../features/workspace/model/layout";
import {
  abortRestoredSession,
  claimRestoredSessions,
  remoteSessionOwnershipKey,
} from "./sessionWindowOwnership";
import { remoteSessionProjectKey } from "../../features/connections/model/sessionMachineTarget";
import { parseRemotePath } from "../../features/connections/model/remoteProjects";
import { remoteSessionFor } from "../../features/connections/model/connections";
import { subscribeLocalHost } from "../../features/connections/model/localHostState";
import {
  isBundledHostUpgradeActive,
  type BundledHostStatus,
} from "../../features/connections/public/bundledHostStatus";
import { isTransientTransportError } from "../../features/connections/model/remoteFailure";
import { elapsedSince, monotonicNow } from "../../shared/lib/time/timestamps";
import { killPty } from "../../platform/tauri/pty";
import {
  projectTerminalFileIds,
  type DockSide,
  type ProjectTerminalDock,
} from "../../features/projects/model/projectTerminal";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import {
  getSession,
  listDeletedSessionIds,
  isSessionDeleted,
  listSessionsByProject,
  loadWorkspaceSnapshot,
  isPrimaryWorkspaceWindow,
  trackPrimaryWorkspaceWindow,
  saveWorkspaceSnapshot,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import {
  collectWorkspaceSnapshot,
  hydrateWorkspaceSnapshot,
  parseWorkspaceSnapshot,
} from "../../features/workspace/model/workspaceSnapshot";
import { flushComposerDrafts } from "../../features/sessions/data/composerDraftStore";
import { flushAssistantDrafts } from "../../features/assistant/model/assistantDraftFlush";
import { loadWindowTransfer } from "./windowTransferBootstrap";
import type { WindowTransferPayload } from "./windowTransfer";
import {
  lastProjectPath,
  looksLikeProject,
  normalizeProjectPath,
  sameProjectPath,
} from "../../features/projects/model/recents";
import { workspaceTabCwd } from "../../features/workspace/model/workspaceTabGroups";
import { showBootRestoreNotice } from "./bootRestoreNotice";
import { quitConfirmMessage, type QuitConfirmPayload } from "./quitConfirmMessage";
import type { ProjectReturnMemory } from "../../features/projects/model/projectReturn";
import { appName } from "../../shared/lib/appName";
import { platformConfirm } from "../../shared/model/appConfirm";
import { readToolWindow } from "./toolWindows";
import { setSessions } from "../../features/sessions/model/sessionsStore";

export type { ResumedWorkspace };
import {
  captureSessionRecovery,
  dropRecoverySessions,
  parseSessionRecovery,
  setSessionRecovery,
} from "../../features/workspace/model/sessionRecovery";
import {
  isUnsentRemoteChat,
  isUnsentRemoteShell,
} from "../../features/workspace/model/remoteEmptyChats";
import { remoteShellState } from "../../features/connections/model/remoteShellState";
export { hasInFlightSessions };

export type BootWorkspace = {
  windowTransfer: WindowTransferPayload | null;
  resumed: ResumedWorkspace | null;
  /** Ready sidebar rows; slow history is refreshed by the mounted workspace. */
  history: SessionSummary[];
  historyCwd: string | null;
};

let resumedPromise: Promise<ResumedWorkspace | null> | null = null;
/**
 * The saved workspace could not be read at launch. What the window shows is then
 * a seed layout, not the person's layout, so it must not be saved over the
 * stored one until they accept it ("Start fresh") or a retry restores it.
 */
let snapshotReadFailed = false;
let blankWorkspaceAccepted = false;
const SNAPSHOT_READ_ATTEMPTS = 3;
const SNAPSHOT_READ_RETRY_MS = 300;
const BOOT_LOCAL_HOST_RETRY_DELAYS_MS = [500, 1_000, 2_000];

function isTransientBootHostError(error: unknown): boolean {
  if (isTransientTransportError(error)) return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.includes("This computer's Host is unavailable.");
}

async function listDeletedSessionIdsForBoot(sessionIds: string[]): Promise<string[]> {
  if (!sessionIds.length) return [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await listDeletedSessionIds(sessionIds);
    } catch (error) {
      const delay = BOOT_LOCAL_HOST_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isTransientBootHostError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** True while the workspace snapshot must not be written because its boot read failed. */
export function workspaceSnapshotWriteBlocked(): boolean {
  return snapshotReadFailed && !blankWorkspaceAccepted;
}

/** The person chose to work in the seed layout: saving the workspace resumes. */
export function acceptBlankWorkspace(): void {
  blankWorkspaceAccepted = true;
}

/** Check that the reads needed for restoration can now succeed. */
async function canReadWorkspaceSnapshot(deletionCandidates?: string[]): Promise<boolean> {
  try {
    await loadWorkspaceSnapshot();
    if (deletionCandidates) await listDeletedSessionIds(deletionCandidates);
    return true;
  } catch (error) {
    console.warn("appLifecycle workspace snapshot retry failed", error);
    return false;
  }
}

/** Transient store errors (a busy database) usually pass; only then is it "unreadable". */
async function readWorkspaceSnapshot(): Promise<{ ok: boolean; raw: unknown }> {
  for (let attempt = 1; attempt <= SNAPSHOT_READ_ATTEMPTS; attempt += 1) {
    try {
      return { ok: true, raw: await loadWorkspaceSnapshot() };
    } catch (error) {
      console.warn(`appLifecycle workspace snapshot read failed (attempt ${attempt})`, error);
      if (attempt < SNAPSHOT_READ_ATTEMPTS)
        await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_READ_RETRY_MS * attempt));
    }
  }
  return { ok: false, raw: null };
}
let bootPromise: Promise<BootWorkspace> | null = null;
let quitting = false;
let quitDialogOpen = false;
let bootingResumed: ResumedWorkspace | null = null;
/** One hidden chat's history read; `timedOut` publishes the retryable error state. */
type DeferredBootRead = {
  run: (allowRetry: boolean) => Promise<"done" | "updating">;
  timedOut: () => void;
};
let deferredBootReads: DeferredBootRead[] = [];
/** A single stuck history read must not hold up the rest of the queue. */
const BOOT_READ_TIMEOUT_MS = 10_000;
/** Bounded wait when a local Host upgrade interrupts deferred hidden-tab hydration. */
const BOOT_READ_UPDATE_WAIT_MS = 20_000;
const BOOT_READ_UPDATE_POLL_MS = 300;
const HISTORY_LOAD_ERROR = "Earlier messages could not be loaded. Reopen this chat to retry.";
let deferredUpdateWait: Promise<void> | null = null;

function isLocalHostUpdateInterruption(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return (
    text.includes("bycoda Host on this computer is being updated") ||
    isTransientBootHostError(error)
  );
}

/** Pause deferred local hydration briefly while a local Host upgrade settles, never indefinitely. */
function waitForLocalHostUpdateSettlement(): Promise<void> {
  if (deferredUpdateWait) return deferredUpdateWait;
  deferredUpdateWait = (async () => {
    const started = monotonicNow();
    while (!quitting && elapsedSince(started) < BOOT_READ_UPDATE_WAIT_MS) {
      if (isTauri()) {
        const [bundle, status] = await Promise.all([
          invoke<BundledHostStatus | null>("local_host_bundle_status").catch(() => null),
          invoke<{ state?: string } | null>("local_host_status").catch(() => null),
        ]);
        if (!isBundledHostUpgradeActive(bundle) && status?.state !== "updating") {
          return;
        }
      } else {
        // Non-Tauri / test environment: yield once so a transient update mock can settle.
        await new Promise((resolve) => setTimeout(resolve, BOOT_READ_UPDATE_POLL_MS));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, BOOT_READ_UPDATE_POLL_MS));
    }
  })().finally(() => {
    deferredUpdateWait = null;
  });
  return deferredUpdateWait;
}

const BOOT_PUBLISH_BATCH_MS = 16;
const pendingBootPublishes = new Map<string, { original: Session; hydrated: Session }>();
let bootPublishTimer: ReturnType<typeof setTimeout> | undefined;
let activeBootWorkers = 0;

function flushPendingBootSessions(): void {
  if (bootPublishTimer !== undefined) {
    clearTimeout(bootPublishTimer);
    bootPublishTimer = undefined;
  }
  if (pendingBootPublishes.size === 0) return;
  const batch = new Map(pendingBootPublishes);
  pendingBootPublishes.clear();
  if (quitting) return;
  const apply = (session: Session): Session => {
    const entry = batch.get(session.id);
    if (!entry) return session;
    const { original, hydrated } = entry;
    if (session.busy || session.blocks !== original.blocks) return session;
    if (session.queuedMessages === original.queuedMessages) return hydrated;
    // A restored/edited queue invalidates the snapshot, but the same history
    // placeholder still needs a retry state. Keep the newer queue intact.
    return session.historyLoading ? { ...session, historyLoadError: HISTORY_LOAD_ERROR } : session;
  };
  const applyList = (sessions: Session[]): Session[] => {
    let changed = false;
    const next = sessions.map((session) => {
      const updated = apply(session);
      if (updated !== session) changed = true;
      return updated;
    });
    return changed ? next : sessions;
  };
  if (bootingResumed) bootingResumed.sessions = applyList(bootingResumed.sessions);
  if (liveWorkspace) setSessions(applyList);
}

function publishBootSession(original: Session, hydrated: Session): void {
  if (quitting) return;
  pendingBootPublishes.set(original.id, { original, hydrated });
  if (bootPublishTimer === undefined) {
    bootPublishTimer = setTimeout(flushPendingBootSessions, BOOT_PUBLISH_BATCH_MS);
  }
}

function startDeferredBootReads(): void {
  const jobs = deferredBootReads;
  deferredBootReads = [];
  const runBounded = async (
    job: DeferredBootRead,
    allowRetry: boolean,
  ): Promise<"done" | "updating" | "timeout"> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      job.run(allowRetry).catch((error: unknown) => {
        console.warn("appLifecycle boot hydration failed", error);
        return "done" as const;
      }),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), BOOT_READ_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    return outcome;
  };
  const worker = async () => {
    activeBootWorkers += 1;
    try {
      while (jobs.length && !quitting) {
        if (deferredUpdateWait) await deferredUpdateWait;
        if (quitting) break;
        const job = jobs.shift()!;
        let outcome = await runBounded(job, true);
        if (outcome === "updating" && !quitting) {
          await waitForLocalHostUpdateSettlement();
          if (quitting) {
            jobs.unshift(job);
            break;
          }
          outcome = await runBounded(job, false);
        }
        if (outcome === "timeout" || outcome === "updating") {
          console.warn("appLifecycle boot hydration timed out; continuing with the next chat");
          job.timedOut();
        }
      }
      // A quit that was called off must not leave the unread chats stuck loading.
      if (jobs.length) deferredBootReads = [...jobs.splice(0), ...deferredBootReads];
    } finally {
      activeBootWorkers = Math.max(0, activeBootWorkers - 1);
      if (activeBootWorkers === 0) flushPendingBootSessions();
    }
  };
  // Earlier-page hydration shares native storage. Avoid flooding it with all
  // hidden tabs at once, and never start before the workspace owns live state.
  void worker();
  void worker();
}
type LiveWorkspace = {
  sessions: () => Session[];
  tabs: () => WorkspaceTab[];
  activeTabId: () => string;
  projectCwd: () => string;
  projectTerminals: () => ProjectTerminalDock[];
  projectReturnMemory: () => ProjectReturnMemory;
  lastDockSide: () => DockSide | null;
  keepTab?: (tab: WorkspaceTab) => boolean;
  flush: () => void;
};
let liveWorkspace: LiveWorkspace | null = null;
/** Once this window ran a live workspace, its launch-time copy is stale and is never saved again. */
let workspaceWasLive = false;

export function isAppQuitting(): boolean {
  return quitting;
}

export function setQuitWorkspace(
  sessions: () => Session[],
  tabs: () => WorkspaceTab[],
  activeTabId: () => string,
  projectCwd: () => string,
  projectTerminals: () => ProjectTerminalDock[],
  projectReturnMemory: () => ProjectReturnMemory,
  flush: () => void,
  lastDockSide: () => DockSide | null = () => null,
  keepTab?: (tab: WorkspaceTab) => boolean,
): () => void {
  workspaceWasLive = true;
  liveWorkspace = {
    sessions,
    tabs,
    activeTabId,
    projectCwd,
    projectTerminals,
    projectReturnMemory,
    lastDockSide,
    keepTab,
    flush,
  };
  // Hydration that finished after the workspace read its initial state but before
  // this registration only reached the booting copy; carry it into live state.
  flushPendingBootSessions();
  const booted = bootingResumed;
  bootingResumed = null;
  if (booted) {
    const hydratedById = new Map(
      booted.sessions.filter((session) => !session.historyLoading).map((s) => [s.id, s]),
    );
    setSessions((current) =>
      current.some((session) => !session.busy && session.historyLoading)
        ? current.map((session) => {
            const hydrated = hydratedById.get(session.id);
            return hydrated && hydrated !== session && !session.busy && session.historyLoading
              ? hydrated
              : session;
          })
        : current,
    );
  }
  startDeferredBootReads();
  return () => {
    if (liveWorkspace?.sessions === sessions) liveWorkspace = null;
  };
}

/**
 * Persist this window for a quit the coordinator has already confirmed.
 * Exiting is `confirm_quit`'s job, once every window has reported ready.
 */
export async function handleQuitRequested(commitId?: number): Promise<boolean> {
  if (liveWorkspace) {
    // The last spoken words must be in the draft before it is saved.
    const dictation = finishDictations();
    if (dictation) await dictation;
    liveWorkspace.flush();
    quitting = true;
    try {
      const withDialog =
        commitId === undefined
          ? undefined
          : async <T>(show: () => Promise<T>): Promise<T> => {
              await invoke("quit_commit_dialog", { id: commitId, open: true });
              try {
                return await show();
              } finally {
                await invoke("quit_commit_dialog", { id: commitId, open: false });
              }
            };
      const prepared = await prepareWindowToClose(
        liveWorkspace.tabs(),
        liveWorkspace.projectTerminals(),
        withDialog,
      );
      if (!prepared) {
        quitting = false;
        return false;
      }
      await persistQuitState(
        liveWorkspace.sessions(),
        liveWorkspace.tabs(),
        liveWorkspace.activeTabId(),
        liveWorkspace.projectCwd(),
        liveWorkspace.projectReturnMemory(),
        "quit",
        liveWorkspace.projectTerminals(),
        liveWorkspace.lastDockSide() ?? undefined,
        liveWorkspace.keepTab,
      );
      return true;
    } catch (error) {
      quitting = false;
      // Abort the native coordinator before opening an error dialog, otherwise
      // its watchdog could exit while the user is reading the failure.
      if (commitId !== undefined) {
        try {
          await invoke("quit_ready", { id: commitId, persisted: false });
        } catch (abortError) {
          console.warn("Aborting quit failed", abortError);
          return false;
        }
      }
      await reportCloseFailure(error);
      return false;
    }
  }
  // The app unmounted after running (full-window crash screen): the periodic sync already saved
  // the newest layout, and the launch-time copy would overwrite it.
  if (workspaceWasLive) {
    quitting = true;
    return true;
  }
  const { resumed } = await loadBootWorkspace();
  flushPendingBootSessions();
  const pending = resumed ?? bootingResumed;
  quitting = true;
  if (!pending) return true;
  try {
    await persistBootingResume(pending);
    return true;
  } catch {
    quitting = false;
    return false;
  }
}

/** Each window counts its own live turns; Rust sums them into one decision. */
export async function reportQuitPoll(id: number): Promise<void> {
  let inFlight = 0;
  if (liveWorkspace) {
    liveWorkspace.flush();
    // Every running turn, not just the resumable ones `inFlightRefs` keeps:
    // an Inbox Ask still counts as work nobody agreed to throw away.
    inFlight = liveWorkspace.sessions().filter(isInFlightSession).length;
  }
  await invoke("quit_poll_reply", { id, inFlight }).catch((error) => {
    console.warn("appLifecycle operation failed", error);
  });
}

/** The one quit dialog, shown by whichever window the coordinator picked. */
export async function askQuitConfirmation(
  id: number,
  inFlight: number,
  host: Omit<QuitConfirmPayload, "id" | "inFlight"> = {},
): Promise<void> {
  let confirmed = false;
  if (!quitDialogOpen) {
    quitDialogOpen = true;
    try {
      confirmed = await platformConfirm({
        title: appName(),
        message: quitConfirmMessage({ id, inFlight, ...host }),
        confirmLabel: t("Quit"),
        tone: "danger",
      });
    } catch {
      confirmed = false;
    } finally {
      quitDialogOpen = false;
    }
  }
  await invoke("quit_decision", { id, confirmed }).catch((error) => {
    console.warn("appLifecycle operation failed", error);
  });
}

export async function commitQuit(id: number): Promise<void> {
  const persisted = await handleQuitRequested(id);
  await invoke("quit_ready", { id, persisted }).catch((error) => {
    console.warn("appLifecycle operation failed", error);
  });
}

/**
 * A quit that stopped part-way because another window could not save. This
 * window is staying open, so it must go back to persisting on unload.
 */
let transferredWindowState:
  | { live: LiveWorkspace | null; boot: ResumedWorkspace | null }
  | undefined;

export function abortQuit(): void {
  quitting = false;
  if (transferredWindowState) {
    liveWorkspace = transferredWindowState.live;
    bootingResumed = transferredWindowState.boot;
    transferredWindowState = undefined;
  }
  if (liveWorkspace && deferredBootReads.length) startDeferredBootReads();
}

/** A successfully drained pop-out must not save a stale workspace on unload. */
export function beginTransferredWindowClose(): void {
  transferredWindowState = { live: liveWorkspace, boot: bootingResumed };
  quitting = true;
}

export function relinquishTransferredWindow(): void {
  quitting = true;
  liveWorkspace = null;
  bootingResumed = null;
}

/** Confirm and stop this window's work without terminating other windows. */
export async function closeBusyWindow(): Promise<void> {
  if (!liveWorkspace) return;
  liveWorkspace.flush();
  await confirmAndCloseWindow(
    liveWorkspace.sessions(),
    liveWorkspace.tabs(),
    liveWorkspace.activeTabId(),
    liveWorkspace.projectCwd(),
    liveWorkspace.projectReturnMemory(),
    liveWorkspace.projectTerminals(),
    liveWorkspace.lastDockSide() ?? undefined,
    liveWorkspace.keepTab,
  );
}

export function loadResumedWorkspace(): Promise<ResumedWorkspace | null> {
  if (!resumedPromise) resumedPromise = loadResumedWorkspaceOnce();
  return resumedPromise;
}

/** Transfer and restore run once; callers share the same promise. */
export function loadBootWorkspace(): Promise<BootWorkspace> {
  if (!bootPromise) {
    bootPromise = (async () => {
      // Tool surfaces read session owners too, but must not restore the main workspace.
      if (readToolWindow()) {
        return { windowTransfer: null, resumed: null, history: [], historyCwd: null };
      }
      const windowTransfer = await loadWindowTransfer();
      if (windowTransfer) {
        // The transfer already contains everything needed to paint its tab.
        // Workspace.refreshHistory loads the sidebar after mounting.
        return {
          windowTransfer,
          resumed: null,
          history: [],
          historyCwd: null,
        };
      }
      // Only the primary window restores the shared snapshot. An unavailable
      // native identity is not permission to recover another window's turns.
      // Wait for the primary label first: a boot before the lookup settles would
      // read the default "main" and could restore another window's turns.
      try {
        await trackPrimaryWorkspaceWindow();
      } catch {
        // Keep the default label; isPrimaryWorkspaceWindow() decides as before.
      }
      if (!isPrimaryWorkspaceWindow()) {
        return { windowTransfer: null, resumed: null, history: [], historyCwd: null };
      }
      const hintedCwd = lastProjectPath();
      const resumed = await loadResumedWorkspace();
      // The local index is only useful when this hint owns the restored sidebar.
      // A remote pane reads its history from its own Host after mount.
      const listed =
        hintedCwd && resumed && sameProjectPath(resumed.projectCwd, hintedCwd)
          ? await listProjectHistory(hintedCwd)
          : null;
      return {
        windowTransfer: null,
        resumed,
        history: listed?.rows ?? [],
        historyCwd: listed?.cwd ?? null,
      };
    })();
  }
  return bootPromise;
}

async function listProjectHistory(
  cwd: string | null | undefined,
): Promise<{ cwd: string; rows: SessionSummary[] } | null> {
  if (!cwd || cwd === "~" || parseRemotePath(cwd)) return null;
  try {
    const rows = await listSessionsByProject(cwd);
    return { cwd: normalizeProjectPath(cwd), rows };
  } catch {
    return null;
  }
}

/**
 * The sidebar, files and Git follow the active tab, while the saved `projectCwd`
 * can have drifted from it (a file opened from another project, rail history).
 * Restoring both independently opened the app on a project nobody chose, so the
 * tab that was on screen decides.
 */
function reconcileRestoredProject(workspace: ResumedWorkspace): void {
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeTabId);
  const tabCwd = activeTab ? workspaceTabCwd(activeTab, workspace.sessions) : null;
  console.info("[boot] restored workspace", {
    activeTabId: workspace.activeTabId,
    projectCwd: workspace.projectCwd,
    activeTabProject: tabCwd,
    tabs: workspace.tabs.length,
  });
  if (!tabCwd || !looksLikeProject(tabCwd) || sameProjectPath(tabCwd, workspace.projectCwd)) return;
  console.warn("[boot] saved project differs from the active tab's project; following the tab", {
    savedProjectCwd: workspace.projectCwd,
    activeTabProject: tabCwd,
  });
  workspace.projectCwd = normalizeProjectPath(tabCwd);
}

async function loadResumedWorkspaceOnce(): Promise<ResumedWorkspace | null> {
  let serverRestoreOwner = false;
  try {
    serverRestoreOwner = getCurrentWindow().label === "main";
  } catch {
    // No desktop window authority: leave this optional state uninitialized.
  }
  if (serverRestoreOwner) serverTerminalRestoreState.beginLoad();
  const snapshotResult = await readWorkspaceSnapshot();
  // This computer's Host runs every turn and keeps it running across an app restart, so no
  // turn is ever interrupted by the window closing.
  const savedRefs: { sessionId: string; cwd: string }[] = [];
  const snapshotRaw = snapshotResult.raw;
  if (!snapshotResult.ok) {
    snapshotReadFailed = true;
    console.error(
      "[boot] the saved workspace could not be read; it is kept as it is and not overwritten",
    );
    showBootRestoreNotice({ canRead: canReadWorkspaceSnapshot, startFresh: acceptBlankWorkspace });
  }
  if (serverRestoreOwner && snapshotResult.ok) {
    serverTerminalRestoreState.initialize(
      snapshotRaw && typeof snapshotRaw === "object" && "serversRestore" in snapshotRaw
        ? snapshotRaw.serversRestore
        : undefined,
    );
  } else if (serverRestoreOwner) {
    serverTerminalRestoreState.loadFailed();
  }
  let snapshot = parseWorkspaceSnapshot(snapshotRaw);
  const paneIds = new Set(
    snapshot?.tabs.flatMap((tab) =>
      [...tab.editorPanes, ...(tab.terminalPanes ?? [])].map((pane) => pane.id),
    ) ?? [],
  );
  const claimIds = new Set(snapshot?.sessions.map((session) => session.id) ?? []);
  const remoteShellIds = new Set<string>();
  const remoteKeys = new Map<string, string>();
  for (const stub of snapshot?.sessions ?? []) {
    const project = remoteSessionProjectKey(stub);
    if (!parseRemotePath(project)) continue;
    remoteShellIds.add(stub.id);
    const remoteId = stub.remoteSessionId ?? remoteSessionFor(stub.id);
    if (remoteId) remoteKeys.set(stub.id, remoteSessionOwnershipKey(project, remoteId));
  }
  for (const tab of snapshot?.tabs ?? [])
    for (const id of leafIds(tab.layout)) if (!paneIds.has(id)) claimIds.add(id);
  for (const ref of savedRefs) claimIds.add(ref.sessionId);
  const savedRecovery = parseSessionRecovery(
    snapshotRaw && typeof snapshotRaw === "object" && "sessionRecovery" in snapshotRaw
      ? snapshotRaw.sessionRecovery
      : null,
  );
  const deletionCandidates = new Set(claimIds);
  for (const stub of savedRecovery?.workspace.sessions ?? []) deletionCandidates.add(stub.id);
  let deleted: Set<string>;
  try {
    deleted = new Set(await listDeletedSessionIdsForBoot([...deletionCandidates]));
  } catch (error) {
    // Unknown deletion status cannot authorize recreating saved layout shells.
    snapshotReadFailed = true;
    console.warn("[boot] deleted conversations could not be verified", error);
    showBootRestoreNotice({
      canRead: () => canReadWorkspaceSnapshot([...deletionCandidates]),
      startFresh: acceptBlankWorkspace,
      subscribeRecovery: subscribeLocalHost,
    });
    return null;
  }
  for (const id of deleted) claimIds.delete(id);
  const foreign = new Set<string>();
  const claimed = new Set<string>();
  try {
    // Local ids first, then the remote Host key of each one this window won, so
    // a remote key is never claimed for a conversation another window owns.
    for (const id of await claimRestoredSessions(claimIds)) foreign.add(id);
    const keyOwners = new Map<string, string[]>();
    for (const id of claimIds) {
      if (foreign.has(id)) continue;
      claimed.add(id);
      const remoteKey = remoteKeys.get(id);
      if (remoteKey) keyOwners.set(remoteKey, [...(keyOwners.get(remoteKey) ?? []), id]);
    }
    const foreignKeys = await claimRestoredSessions([...keyOwners.keys()]);
    for (const [key, owners] of keyOwners) {
      if (foreignKeys.has(key)) {
        for (const id of owners) {
          foreign.add(id);
          claimed.delete(id);
          await abortRestoredSession(id);
        }
      } else claimed.add(key);
    }
  } catch (error) {
    // Unknown ownership cannot safely paint or rewrite the saved workspace.
    snapshotReadFailed = true;
    console.warn("[boot] conversation ownership could not be verified", error);
    showBootRestoreNotice({
      canRead: canReadWorkspaceSnapshot,
      startFresh: acceptBlankWorkspace,
      subscribeRecovery: subscribeLocalHost,
    });
    await Promise.all([...claimed].map((id) => abortRestoredSession(id).catch(() => {})));
    return null;
  }
  const refs = savedRefs.filter(
    (ref) => !foreign.has(ref.sessionId) && !deleted.has(ref.sessionId),
  );
  const interrupted = new Set(refs.map((ref) => ref.sessionId));
  if (snapshot && (foreign.size || deleted.size)) {
    const tabs = snapshot.tabs.flatMap((original) => {
      let tab: WorkspaceTab | null = original;
      for (const id of leafIds(original.layout))
        if (foreign.has(id) || deleted.has(id)) tab = tab && closeLeaf(tab, id);
      return tab ? [tab] : [];
    });
    snapshot = {
      ...snapshot,
      tabs,
      sessions: snapshot.sessions.filter(
        (session) => !foreign.has(session.id) && !deleted.has(session.id),
      ),
    };
  }
  // Entries saved before a remote chat was ever sent are not recoverable history.
  const unsentRecoveryIds: string[] = [];
  for (const stub of savedRecovery?.workspace.sessions ?? []) {
    if (
      isUnsentRemoteShell(
        stub,
        await remoteShellState(stub, { bound: !!stub.remoteSessionId, hasDraft: false }),
      )
    )
      unsentRecoveryIds.push(stub.id);
  }
  const previousRecovery =
    savedRecovery && dropRecoverySessions(savedRecovery, [...deleted, ...unsentRecoveryIds]);
  setSessionRecovery(previousRecovery);

  const ids = new Set<string>();
  if (snapshot) {
    for (const stub of snapshot.sessions) ids.add(stub.id);
    for (const tab of snapshot.tabs) {
      for (const id of leafIds(tab.layout)) ids.add(id);
    }
  }
  for (const ref of refs) ids.add(ref.sessionId);

  const activeIds = new Set(
    snapshot?.tabs
      .filter((tab) => tab.id === snapshot.activeTabId)
      .flatMap((tab) => leafIds(tab.layout)) ?? [],
  );
  const savedIds = new Set(snapshot?.sessions.map((session) => session.id));
  // References absent from the saved layout still need an authoritative record
  // to reconstruct their tabs. Known inactive tabs can recover after mount.
  for (const id of interrupted) if (!savedIds.has(id)) activeIds.add(id);
  // A workspace without a saved layout still needs its recovered references.
  if (!snapshot) for (const id of ids) activeIds.add(id);
  const loaded = new Map<string, Session>();
  await Promise.all(
    [...activeIds].map(async (id) => {
      if (paneIds.has(id) || remoteShellIds.has(id)) return;
      const record = await getSession(id).catch(() => null);
      if (isSessionDeleted(id)) {
        deleted.add(id);
        interrupted.delete(id);
      }
      if (record) loaded.set(id, record);
    }),
  );

  let workspace = snapshot
    ? hydrateWorkspaceSnapshot(snapshot, loaded, interrupted, deleted)
    : null;
  if (
    !workspace &&
    snapshot &&
    snapshot.tabs.length === 0 &&
    snapshot.projectTerminals.length > 0
  ) {
    workspace = {
      tabs: [],
      sessions: [],
      activeTabId: "",
      projectCwd: snapshot.projectCwd,
      projectTerminals: snapshot.projectTerminals,
    };
  }
  if (workspace) reconcileRestoredProject(workspace);
  if (!workspace && refs.length > 0) {
    const sessions: Session[] = [];
    for (const ref of refs) {
      const record = loaded.get(ref.sessionId);
      if (!record) continue;
      sessions.push(markTurnInterrupted(record));
    }
    workspace = workspaceFromResumed(sessions);
  }

  if (workspace) {
    workspace.sessions = workspace.sessions.map((session) => {
      if (activeIds.has(session.id) || remoteShellIds.has(session.id) || !ids.has(session.id))
        return session;
      const placeholder = { ...session, historyLoading: true };
      const owns = () =>
        !!(liveWorkspace?.sessions() ?? bootingResumed?.sessions)?.some(
          (value) =>
            value.id === placeholder.id &&
            !value.busy &&
            value.blocks === placeholder.blocks &&
            value.queuedMessages === placeholder.queuedMessages,
        );
      const failed = () =>
        publishBootSession(placeholder, { ...placeholder, historyLoadError: HISTORY_LOAD_ERROR });
      deferredBootReads.push({
        timedOut: failed,
        run: async (allowRetry) => {
          if (!owns()) {
            failed();
            return "done";
          }
          try {
            const record = await getSession(session.id);
            publishBootSession(placeholder, record ?? { ...placeholder, historyLoading: false });
            return "done";
          } catch (error) {
            if (allowRetry && isLocalHostUpdateInterruption(error)) return "updating";
            failed();
            return "done";
          }
        },
      });
      return placeholder;
    });
    // Normally the mounting workspace starts these. If it never mounts, still hydrate.
    if (deferredBootReads.length)
      setTimeout(() => {
        if (!liveWorkspace)
          console.warn("appLifecycle starting boot hydration without a workspace");
        startDeferredBootReads();
      }, BOOT_READ_TIMEOUT_MS);
    // Progressive callbacks can finish while interrupted sessions are being
    // recovered. Publish into this same object rather than restoring an older
    // non-interrupted tail after that await.
    if (!liveWorkspace && !quitting) bootingResumed = workspace;
  }

  const paintedIds = new Set(workspace?.tabs.flatMap((tab) => leafIds(tab.layout)) ?? []);
  for (const id of paintedIds) {
    const key = remoteKeys.get(id);
    if (key) paintedIds.add(key);
  }
  await Promise.all(
    [...claimed]
      .filter((id) => !paintedIds.has(id))
      .map((id) => abortRestoredSession(id).catch(() => {})),
  );
  if (!liveWorkspace && !quitting) bootingResumed = workspace;
  if (workspace) {
    // Recovery is for work the app closed in the middle of, not for every open chat.
    // Remote chats keep running on their Host, so they enter only when the in-flight
    // list names them. A still-loading placeholder is kept when its id was in flight.
    const recoverable: Session[] = [];
    for (const session of workspace.sessions) {
      if (
        interrupted.has(session.id) &&
        !session.inboxAsk &&
        !session.orchestrationLeadId &&
        !isUnsentRemoteChat(session, await remoteShellState(session, { hasDraft: false }))
      )
        recoverable.push(session);
    }
    if (recoverable.length) {
      setSessionRecovery(
        captureSessionRecovery(
          previousRecovery,
          collectWorkspaceSnapshot(
            workspace.tabs,
            recoverable,
            workspace.activeTabId,
            workspace.projectCwd,
            workspace.projectReturnMemory ?? new Map(),
          ),
        ),
      );
      // Freeze recovery before the first app paint can replace the workspace.
      if (!workspaceSnapshotWriteBlocked()) {
        await saveWorkspaceSnapshot(
          snapshotRaw ??
            collectWorkspaceSnapshot(
              workspace.tabs,
              workspace.sessions,
              workspace.activeTabId,
              workspace.projectCwd,
              workspace.projectReturnMemory ?? new Map(),
              workspace.projectTerminals,
              workspace.lastDockSide,
            ),
        ).catch((error) => console.warn("Could not persist session recovery", error));
      }
    }
  }
  return workspace;
}

export function bindResumedSessions(sessions: Session[]): void {
  for (const session of sessions) {
    if (session.worktreeRemoved || !session.providerSessionId || !isLiveHarness(session.harness))
      continue;
    bindHarnessSession(
      session.harness,
      session.id,
      session.providerSessionId,
      sessionWorkCwd(session),
      session.providerAccountId,
      session.blocks,
    );
  }
}

export async function hideCurrentWindow(): Promise<void> {
  await invoke("hide_window");
}

export async function closeCurrentWindow(): Promise<void> {
  await invoke("destroy_window");
}

export async function confirmReload(
  hasUnsavedFiles: boolean,
  hasRunningChats = false,
): Promise<boolean> {
  if (!hasUnsavedFiles && !hasRunningChats) return true;
  // The native dialog cannot hang behind page state while the window is going away.
  return platformConfirm({
    title: t("Reload {p0}?", { p0: PRODUCT_IDENTITY.displayName }),
    message: hasRunningChats
      ? hasUnsavedFiles
        ? t(
            "Running chats will be interrupted and unsaved changes in open files will be discarded.",
          )
        : t("Running chats will be interrupted.")
      : t("Unsaved changes in open files will be discarded."),
    confirmLabel: t("Reload"),
    tone: "danger",
  });
}

/** Only composer drafts are kept by this window; the Host holds every transcript. */
export async function persistLiveTranscripts(_sessions: Session[]): Promise<void> {
  await flushComposerDrafts().catch((error) => {
    console.warn("appLifecycle operation failed", error);
  });
}

export async function persistQuitState(
  sessions: Session[],
  tabs: WorkspaceTab[],
  activeTabId: string,
  projectCwd: string,
  memory: ProjectReturnMemory,
  mode: "quit" | "unload" = "quit",
  projectTerminals: ProjectTerminalDock[] = [],
  lastDockSide?: DockSide,
  keepTab?: (tab: WorkspaceTab) => boolean,
): Promise<void> {
  // A quit ends the process, so a swallowed write is work that never comes
  // back: let it reject and let the caller call the quit off. An unload is a
  // reload, where best effort is enough and failing loudly helps nobody.
  const write = <T>(pending: Promise<T>): Promise<T | null> =>
    mode === "quit" ? pending : pending.catch(() => null);

  // Drafts wait on a short timer; the quit must not.
  await write(flushComposerDrafts());
  await write(flushAssistantDrafts());
  // A window whose saved layout was unreadable keeps the stored one.
  if (!workspaceSnapshotWriteBlocked())
    await write(
      saveWorkspaceSnapshot(
        collectWorkspaceSnapshot(
          tabs,
          sessions,
          activeTabId,
          projectCwd,
          memory,
          projectTerminals,
          lastDockSide,
          keepTab,
        ),
      ),
    );
}

async function persistBootingResume(workspace: ResumedWorkspace): Promise<void> {
  if (!workspaceSnapshotWriteBlocked())
    await saveWorkspaceSnapshot(
      collectWorkspaceSnapshot(
        workspace.tabs,
        workspace.sessions,
        workspace.activeTabId,
        workspace.projectCwd,
        workspace.projectReturnMemory ?? new Map(),
        workspace.projectTerminals ?? [],
        workspace.lastDockSide,
      ),
    ).catch((error) => {
      console.warn("appLifecycle operation failed", error);
    });
}

async function confirmAndCloseWindow(
  sessions: Session[],
  tabs: WorkspaceTab[],
  activeTabId: string,
  projectCwd: string,
  memory: ProjectReturnMemory,
  projectTerminals: ProjectTerminalDock[] = [],
  lastDockSide?: DockSide,
  keepTab?: (tab: WorkspaceTab) => boolean,
): Promise<void> {
  if (quitDialogOpen) return;
  quitDialogOpen = true;
  try {
    if (hasInFlightSessions(sessions)) {
      const ok = await platformConfirm({
        title: t("Close window and stop running chats?"),
        message: t("Running chats in this window stop. Other windows stay open."),
        confirmLabel: t("Close window"),
        tone: "danger",
        reveal: true,
      });
      if (!ok) return;
    }
    quitting = true;
    try {
      if (!(await prepareWindowToClose(tabs, projectTerminals))) {
        quitting = false;
        return;
      }
      await persistQuitState(
        sessions,
        tabs,
        activeTabId,
        projectCwd,
        memory,
        "quit",
        projectTerminals,
        lastDockSide,
        keepTab,
      );
      await reapWindowRuntime(sessions, tabs, projectTerminals);
      await closeCurrentWindow();
    } catch (error) {
      quitting = false;
      await reportCloseFailure(error);
    }
  } finally {
    quitDialogOpen = false;
  }
}

async function prepareWindowToClose(
  tabs: WorkspaceTab[],
  docks: ProjectTerminalDock[],
  withDialog?: <T>(show: () => Promise<T>) => Promise<T>,
): Promise<boolean> {
  const files = [
    ...tabs.flatMap((tab) =>
      [...tab.editorPanes, ...(tab.terminalPanes ?? [])].flatMap((pane) => pane.files),
    ),
    ...docks.flatMap((dock) => dock.pane.files.filter((file) => !dock.remoteRuns?.[file.id])),
  ];
  const hostShells = new Set(docks.flatMap((dock) => Object.keys(dock.hostShells ?? {})));
  const unique = [
    ...new Map(files.filter((file) => file.terminal).map((file) => [file.id, file])).values(),
  ];
  // Native dialog: the window is going away, so page state must not be able to hide the ask.
  const confirm = withDialog
    ? (request: Parameters<typeof platformConfirm>[0]) => withDialog(() => platformConfirm(request))
    : platformConfirm;
  if (
    !(await confirmCloseTerminals(
      unique,
      confirm,
      undefined,
      hostShells.size > 0 ? hostShells : undefined,
    ))
  )
    return false;
  return prepareEditorsToClose(withDialog);
}

async function reportCloseFailure(error: unknown): Promise<void> {
  console.warn("Persisting close state failed", error);
  await message(
    t(
      "Could not save before closing. The window remains open. Retry closing to try again.\n\n{p0}",
      { p0: String(error) },
    ),
    {
      title: appName(),
      kind: "error",
    },
  ).catch((dialogError) => console.warn("Showing close failure failed", dialogError));
}

export async function reapWindowRuntime(
  sessions: Session[],
  tabs: WorkspaceTab[],
  projectTerminals: ProjectTerminalDock[] = [],
): Promise<void> {
  await forgetSessionChildren(sessions);
  await Promise.all(
    [...terminalFileIds(tabs), ...projectTerminalFileIds(projectTerminals)].map((id) =>
      killPty(id),
    ),
  );
  // Catalog probes, title generators and usage reads run in the Host as operations the window
  // polls: the Host cancels one when its window stops polling, so nothing is left to kill here.
}

/**
 * Page unload. Unlike `reapWindowRuntime` this leaves terminals running: a
 * reload (or macOS restarting a crashed web process) restores them under the
 * same ids and reattaches, and the backend reaps them when the window itself
 * is destroyed.
 */
export async function reapUnloadRuntime(_sessions: Session[]): Promise<void> {
  // Native page retirement owns physical child cleanup. Never stop Host turns
  // or another window's processes from a renderer unload.
  forgetWindowChildren();
}

async function forgetSessionChildren(sessions: Session[]): Promise<void> {
  await Promise.all(
    sessions.map((session) =>
      Promise.all(
        sessionChildHarnesses(session).map((harness) => forgetHarnessSession(harness, session.id)),
      ),
    ),
  );
}

function terminalFileIds(tabs: WorkspaceTab[]): string[] {
  const ids: string[] = [];
  for (const tab of tabs) {
    for (const pane of [...tab.editorPanes, ...(tab.terminalPanes ?? [])]) {
      for (const file of pane.files) {
        if (file.terminal) ids.push(file.id);
      }
    }
  }
  return ids;
}
