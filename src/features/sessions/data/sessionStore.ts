import { errorText } from "../../../shared/lib/errors";
import { invoke } from "@tauri-apps/api/core";
import { readToolWindow } from "../../../app/model/toolWindows";
import { serverTerminalRestoreState } from "../../connections/public/serverTerminalRestoreState";
import { remoteRequest } from "../../connections/public/connections";
import {
  hostSessionBinding,
  type HostSessionBinding,
} from "../../connections/public/sessionExecutionBinding";
import {
  ensureLocalHost,
  forgetLocalHostSession,
  localHostRequest,
  localHostSessionRow,
  localHostSessionRows,
  patchLocalHostSession,
  refreshLocalHostSessions,
  whenLocalHostIndexed,
  localHostIncomplete,
  type LocalHostSessionRow,
} from "../../connections/public/localHost";
import { rendererPersistenceDrain } from "./persistenceDrain";
import {
  getSessionRecovery,
  hasInitializedSessionRecovery,
} from "../../workspace/model/sessionRecovery";
import { pathKey, sameProjectPath } from "../../../shared/lib/paths";
import { clearComposerDraft, clearUnsentRows, discardComposerDraft } from "../model/draftCache";
import { retireToolsDraftsForSession } from "../../host-tools/toolsDraftTransfer";
import { normalizeProjectPath } from "../../projects/public/recents";
import { removeSessionAdditionalDirs } from "../../projects/public/additionalDirs";
import type { HarnessId, LinkedWorkItem, RuntimeMode, Session } from "../model/session";
import { HARNESSES, newSession } from "../model/session";
import { listedSessionTurnStatus, type SessionTurnStatus } from "../model/sessionIssue";
import { listedInboxAsk } from "../../inbox/public/inboxCard";
import { isHiddenDiscussionRow } from "../model/discussionVisibility";
import { asRuntimeMode } from "./storedSessionFields";
import { assistantSessionManagement } from "../model/sessionProvenance";
import type { DelegationCollectionMetadata } from "../../../shared/model/host-contracts/delegation";
import { hasImportableMessages } from "../../../shared/model/host-contracts/session-import";
import type { OrchestrationSummary } from "../../orchestration/model/orchestrationSummary";

export type SessionSummary = DelegationCollectionMetadata & {
  /** Exact authority captured for Last Sessions pin actions. Null means unidentified. */
  recentPinTarget?: import("./sessionPinReceipts").PinTarget | null;
  interrupted?: boolean;
  lastActivityAt?: number;
  workedMs?: number;
  providerHistory?: import("../model/sessionProviderHistory").SessionProviderHistory;
  managedBy?: Session["managedBy"];
  issue?: SessionTurnStatus;
  transcriptRevision?: number;
  orchestrationLeadId?: string;
  orchestration?: OrchestrationSummary;
  /** The session whose agent started this one; display only. */
  startedBy?: string;
  id: string;
  cwd: string;
  harness: HarnessId;
  model: string;
  runtimeMode: RuntimeMode;
  title: string;
  providerSessionId?: string;
  branch?: string;
  worktreeCwd?: string;
  workspaceMode?: "current" | "worktree";
  workspaceId?: string;
  workspaceRevision?: number;
  worktreeRemoved?: boolean;
  repo?: string;
  additions?: number;
  deletions?: number;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  pinned?: boolean;
  draft?: boolean;
  /** Another machine's composer holds unsent text for this session (remote rows only). */
  unsentDraft?: boolean;
  linkedWorkItem?: LinkedWorkItem;
  automationId?: string;
};

/**
 * The renderer keeps no copy of any conversation: this computer's Host owns every transcript and
 * runs every turn, so no renderer write path exists. Callers that still ask get `false`.
 */
export function shouldPersistSession(_session: Session): boolean {
  return false;
}

/** Whether `value` is a plain id (no path separators). */
export function isPersistableId(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

export function sanitizeLinkedWorkItem(value: unknown): LinkedWorkItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const item = value as Partial<LinkedWorkItem>;
  const kind = item.kind;
  const repo = typeof item.repo === "string" ? item.repo.trim() : "";
  const number = item.number;
  if (
    (kind !== "issue" && kind !== "pr") ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ||
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number <= 0
  ) {
    return undefined;
  }
  return {
    kind,
    repo,
    number,
    url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  };
}

const deletedSessionListeners = new Set<() => void>();
let deletedSessionsRevision = 0;
function deletedSessionsChanged(): void {
  deletedSessionsRevision++;
  for (const listener of deletedSessionListeners) listener();
}
/** Observable so summaries this window cannot clear itself (another window's
 * Activity rows) disappear once a delete or a failed open confirms the loss. */
const deletedSessionIds = new (class extends Set<string> {
  override add(sessionId: string): this {
    if (this.has(sessionId)) return this;
    super.add(sessionId);
    deletedSessionsChanged();
    return this;
  }
  override delete(sessionId: string): boolean {
    const removed = super.delete(sessionId);
    if (removed) deletedSessionsChanged();
    return removed;
  }
})();

export function subscribeDeletedSessions(listener: () => void): () => void {
  deletedSessionListeners.add(listener);
  return () => {
    deletedSessionListeners.delete(listener);
  };
}

export function getDeletedSessionsRevision(): number {
  return deletedSessionsRevision;
}

/** Serializes workspace layout saves and lets the quit flow wait for them. */
const sessionPersistence = rendererPersistenceDrain.reuseModuleProducer("session-store");

/**
 * Store a conversation brought in from a provider's own history, keeping its original
 * timestamps so it sorts where it happened. Resolves to `null` when the conversation is already
 * stored: an import never replaces a session. Needs the Host RPC `sessions.import`. The caller
 * refreshes the session index once its whole batch is stored.
 */
export async function importSessionRecord(
  session: Session,
  times: { createdAt: number; updatedAt: number },
): Promise<SessionSummary | null> {
  if (!hasImportableMessages(session.blocks)) {
    throw new Error("The conversation has no messages to import");
  }
  if (!isPersistableId(session.id)) throw new Error("Invalid session id");
  const summary = await localHostRequest<SessionSummary | null>(
    "sessions.import",
    { session, ...times },
    true,
  );
  return summary ? normalizeSummary(summary) : null;
}

/** `harness:providerSessionId` of every stored session bound to a provider conversation, plus the ids earlier imports created. */
export function importedSessionKeys(): Promise<string[]> {
  return localHostRequest<string[]>("sessions.importKeys", {});
}

function summaryActivityAt(row: { updatedAt: number; lastActivityAt?: number }): number {
  return row.lastActivityAt ?? row.updatedAt;
}

/** The list row for a Host session summary. */
export function hostRowSummary(row: LocalHostSessionRow): SessionSummary {
  const summary = row.summary;
  return normalizeSummary({
    ...(summary as unknown as SessionSummary),
    id: summary.id,
    issue: listedSessionTurnStatus(summary),
    interrupted: summary.status === "interrupted",
    // The Host's own `cwd` is the folder the chat works in, which can be a worktree.
    cwd: row.cwd,
    worktreeCwd:
      summary.worktreeCwd ??
      (summary.cwd && !sameProjectPath(summary.cwd, row.cwd) ? summary.cwd : undefined),
    harness: summary.harness as SessionSummary["harness"],
    model: summary.model ?? "",
    title: summary.title,
    createdAt: summary.createdAt ?? summary.updatedAt,
    updatedAt: summary.updatedAt,
    lastActivityAt: summary.lastActivityAt ?? summary.updatedAt,
    // Local rows read unsent drafts from this computer's composer draft cache (hydrated from
    // `composer_drafts`), not from the Host's cross-device presence union; another device's
    // draft text does not travel here.
    unsentDraft: undefined,
  });
}

/** Whether a Host row is a user conversation. Delegated children, background work and what a crew
 * runs for itself are not, unless the owner pinned that, and an idle inbox discussion belongs to
 * its item. */
export function isConversationRow({ summary }: LocalHostSessionRow): boolean {
  return (
    !summary.delegationParent &&
    !summary.backgroundOwner &&
    (!summary.crewRunId || !!summary.pinned) &&
    !isHiddenDiscussionRow(summary)
  );
}

function hostConversationRows(): LocalHostSessionRow[] {
  return [...localHostSessionRows().values()].filter(isConversationRow);
}

export async function listSessionsByProject(cwd: string): Promise<SessionSummary[]> {
  if (!cwd) return [];
  await whenLocalHostIndexed(cwd);
  return hostConversationRows()
    .filter((row) => sameProjectPath(row.cwd, cwd))
    .map(hostRowSummary)
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) || summaryActivityAt(b) - summaryActivityAt(a),
    );
}

export async function listLinkedSessions(): Promise<SessionSummary[]> {
  await whenLocalHostIndexed();
  return hostConversationRows()
    .filter((row) => row.summary.linkedWorkItem)
    .map(hostRowSummary);
}

/** Newest sessions across every project, plus all pinned ones. No transcripts. */
export async function listRecentSessions(limit: number): Promise<SessionSummary[]> {
  await whenLocalHostIndexed();
  const combined = hostConversationRows()
    .map((row): SessionSummary => {
      const owner = hostSessionBinding({ id: row.summary.id, cwd: row.cwd });
      return {
        ...hostRowSummary(row),
        recentPinTarget: owner?.created
          ? {
              kind: "host",
              sessionId: owner.sessionId,
              machineId: owner.machineId,
              environmentId: owner.environmentId,
              projectId: owner.projectId,
              ...(owner.authorityGeneration === null
                ? {}
                : { authorityGeneration: owner.authorityGeneration }),
            }
          : null,
      };
    })
    .sort((a, b) => summaryActivityAt(b) - summaryActivityAt(a));
  return [
    ...combined.filter((entry) => entry.pinned),
    ...combined.filter((entry) => !entry.pinned).slice(0, limit),
  ];
}

export type SessionSearchHit = {
  kind: "conversation" | "message";
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  updatedAt: number;
  blockId?: string;
  role?: string;
  preview: string;
};

export type SessionSearchResult = {
  hits: SessionSearchHit[];
  truncated: boolean;
};

/** Conversation titles and messages that match `query`, searched by the Host. */
export async function searchSessions(options: {
  query: string;
  cwd?: string;
  includeArchived?: boolean;
}): Promise<SessionSearchResult> {
  const query = options.query.trim();
  if (!query) return { hits: [], truncated: false };
  const result = await localHostRequest<SessionSearchResult>("sessions.search", {
    query,
    ...(options.cwd && options.cwd !== "~" ? { cwd: normalizeProjectPath(options.cwd) } : {}),
    ...(options.includeArchived ? { includeArchived: true } : {}),
  });
  return {
    hits: Array.isArray(result?.hits) ? result.hits : [],
    truncated: !!result?.truncated,
  };
}

export type SessionContentHit = {
  blockId: string;
  role: string;
  /** Message excerpt around the match. */
  snippet: string;
  /** UTF-16 `[start, end)` offsets of the matched words inside `snippet`. */
  ranges: [number, number][];
};

export type SessionContentSession = {
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  titleRanges: [number, number][];
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  /** Messages that matched; `hits` carries the first few. */
  hitCount: number;
  hits: SessionContentHit[];
};

export type SessionContentResult = {
  sessions: SessionContentSession[];
  /** More sessions matched than are listed. */
  truncated: boolean;
  /** Sessions whose text is not indexed yet; searching again later finds more. */
  pending: number;
  /** Retained index failure; committed results remain usable, automatic polls stop. */
  indexError?: string;
};

/** Full-text search over the messages of every stored session, run by the Host. */
export async function searchSessionContent(options: {
  query: string;
  cwds?: string[];
  harness?: string;
  includeArchived?: boolean;
  since?: number;
  until?: number;
  retryIndex?: boolean;
}): Promise<SessionContentResult> {
  const query = options.query.trim();
  if (!query) return { sessions: [], truncated: false, pending: 0 };
  const result = await localHostRequest<SessionContentResult>("sessions.searchContent", {
    query,
    ...(options.retryIndex ? { retryIndex: true } : {}),
    ...(options.cwds?.length ? { cwds: options.cwds.map(normalizeProjectPath) } : {}),
    ...(options.harness ? { harness: options.harness } : {}),
    ...(options.includeArchived ? { includeArchived: true } : {}),
    ...(options.since != null ? { since: options.since } : {}),
    ...(options.until != null ? { until: options.until } : {}),
  });
  return {
    sessions: Array.isArray(result?.sessions) ? result.sessions : [],
    truncated: !!result?.truncated,
    pending: typeof result?.pending === "number" ? result.pending : 0,
    ...(typeof result?.indexError === "string" ? { indexError: result.indexError } : {}),
  };
}

/**
 * The tab shell of a session the Host lists: its metadata with an empty transcript. The pane reads
 * and pages the transcript from the Host itself. Null when the Host does not list the session.
 */
export async function getSession(sessionId: string): Promise<Session | null> {
  if (deletedSessionIds.has(sessionId)) return null;
  await whenLocalHostIndexed();
  let row = localHostSessionRow(sessionId);
  if (!row) {
    // A session another device just created is not in the index yet.
    await refreshLocalHostSessions();
    row = localHostSessionRow(sessionId);
  }
  if (!row) return null;
  const summary = hostRowSummary(row);
  return {
    ...newSession(summary.harness, summary.cwd, summary.model, summary.runtimeMode),
    id: summary.id,
    title: summary.title,
    ...(summary.providerSessionId ? { providerSessionId: summary.providerSessionId } : {}),
    ...(summary.branch ? { branch: summary.branch } : {}),
    ...(summary.worktreeCwd ? { worktreeCwd: summary.worktreeCwd } : {}),
    ...(summary.linkedWorkItem ? { linkedWorkItem: summary.linkedWorkItem } : {}),
    // Without it, the chat would open as an ordinary one, also for a Room.
    ...(row.summary.inboxAsk ? { inboxAsk: listedInboxAsk(row.summary.inboxAsk) } : {}),
    blocks: [],
  };
}

export function isSessionDeleted(sessionId: string): boolean {
  return deletedSessionIds.has(sessionId);
}

/** Check layout references without loading every inactive transcript (Host `sessions.deletedIds`). */
export async function listDeletedSessionIds(sessionIds: string[]): Promise<string[]> {
  // Nothing to check needs no Host: a layout without chats restores even before it starts.
  if (!sessionIds.length) return [];
  const deleted: string[] = [];
  const host = await ensureLocalHost();
  for (let offset = 0; offset < sessionIds.length; offset += 500) {
    const batch = sessionIds.slice(offset, offset + 500);
    const result = await remoteRequest<unknown>(
      host.machineId,
      "sessions.deletedIds",
      { sessionIds: batch },
      false,
      true,
      host.environmentId,
    );
    if (
      !Array.isArray(result) ||
      result.some((id) => typeof id !== "string" || !batch.includes(id))
    )
      throw new Error("Deleted conversation status could not be verified.");
    for (const id of result as string[]) {
      deletedSessionIds.add(id);
      deleted.push(id);
    }
  }
  return deleted;
}

/** Which of `paths` still exist on disk. */
export async function existingPaths(paths: string[]): Promise<Set<string>> {
  const infos = await invoke<{ path: string }[]>("inspect_paths", { paths });
  // `inspect_paths` expands `~` and normalizes separators, so match on what
  // came back rather than on what was sent.
  const present = new Set(infos.map((info) => pathKey(info.path)));
  return new Set(paths.filter((path) => present.has(pathKey(path))));
}

/**
 * The Host owner of a session that already exists there. A session that never reached the Host
 * (a blank tab, a send that was never accepted) has nothing to change or delete: null.
 */
async function hostedOwner(sessionId: string): Promise<HostSessionBinding | null> {
  await whenLocalHostIndexed().catch(() => undefined);
  const owner = hostSessionBinding({ id: sessionId });
  if (!owner) throw new Error("This conversation's Host is unavailable.");
  // Unknown here is not the same as never sent while one project's list could not be read.
  if (!owner.created && localHostIncomplete())
    throw new Error("This conversation's Host is unavailable.");
  return owner.created ? owner : null;
}

export async function deleteSession(sessionId: string): Promise<void> {
  const owner = await hostedOwner(sessionId);
  if (owner) {
    const { sessionAccessForMachine } = await import("../../connections/public/connections");
    await sessionAccessForMachine(owner.machineId, false, true, owner.environmentId).delete(
      owner.sessionId,
      owner.projectId,
      owner.authorityGeneration ?? undefined,
    );
  }
  deletedSessionIds.add(sessionId);
  forgetLocalHostSession(sessionId);
  removeSessionAdditionalDirs(sessionId);
  clearComposerDraft(sessionId);
  // Unsent messages use the Host's id, which can differ from this one.
  if (owner && owner.sessionId !== sessionId) clearUnsentRows(owner.sessionId);
  retireToolsDraftsForSession(sessionId);
}

/** Ids the Host lists for a local project. */
function listedProjectSessionIds(cwd: string): string[] {
  return [...localHostSessionRows().values()]
    .filter((row) => sameProjectPath(row.cwd, cwd))
    .map((row) => row.summary.id);
}

/** How many conversations `listSessionsByProject` would return, without loading them. */
export async function countSessionsByProject(cwd: string): Promise<number> {
  if (!cwd || cwd === "~") return 0;
  await whenLocalHostIndexed(cwd);
  return listedProjectSessionIds(cwd).length;
}

/**
 * Delete every conversation the Host lists for the project. Stops at the first failure and says
 * how far it got; what was deleted stays deleted, the rest is untouched, so the caller keeps the
 * project and can retry.
 */
export async function deleteSessionsByProject(cwd: string): Promise<number> {
  if (!cwd || cwd === "~") return 0;
  await whenLocalHostIndexed(cwd);
  const ids = listedProjectSessionIds(cwd);
  let deleted = 0;
  for (const id of ids) {
    try {
      await deleteSession(id);
    } catch (error) {
      throw new Error(
        `Deleted ${deleted} of ${ids.length} conversations; ${ids.length - deleted} could not be removed and the project was kept. ${errorText(error)}`,
        { cause: error },
      );
    }
    deleted += 1;
  }
  return deleted;
}

/** A blank tab has no stored record. Its unsent messages stay: only the saved draft was removed. */
export async function discardDraftSessionRecord(sessionId: string): Promise<void> {
  discardComposerDraft(sessionId);
}

/** Changes a session's title, archive, pin or linked work item on its Host. */
export async function updateOwnedSessionMetadata(
  sessionId: string,
  patch: {
    title?: string;
    archived?: boolean;
    pinned?: boolean;
    linkedWorkItem?: LinkedWorkItem | null;
  },
): Promise<boolean> {
  const owner = await hostedOwner(sessionId);
  if (!owner) throw new Error("Send the first message before changing this conversation.");
  const { sessionAccessForMachine } = await import("../../connections/public/connections");
  await sessionAccessForMachine(owner.machineId, false, true, owner.environmentId).update(
    owner.sessionId,
    {
      ...patch,
      projectId: owner.projectId,
      ...(owner.authorityGeneration === null
        ? {}
        : { authorityGeneration: owner.authorityGeneration }),
    },
  );
  patchLocalHostSession(sessionId, {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.linkedWorkItem !== undefined
      ? { linkedWorkItem: patch.linkedWorkItem ?? undefined }
      : {}),
  });
  return true;
}

export async function setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
  await updateOwnedSessionMetadata(sessionId, { archived });
}

export async function setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
  await updateOwnedSessionMetadata(sessionId, { pinned });
}

export async function setSessionLinkedWorkItem(
  sessionId: string,
  value: LinkedWorkItem | undefined,
): Promise<void> {
  const linkedWorkItem = sanitizeLinkedWorkItem(value);
  await updateOwnedSessionMetadata(sessionId, { linkedWorkItem: linkedWorkItem ?? null });
}

/**
 * `workspace_set_snapshot` runs off the main thread, so two saves could
 * otherwise finish out of order and keep an older layout.
 */
let workspaceWrite: Promise<unknown> = Promise.resolve();

import { isPrimaryWorkspaceWindow, trackPrimaryWorkspaceWindow } from "./primaryWorkspaceWindow";
export { isPrimaryWorkspaceWindow, trackPrimaryWorkspaceWindow };

void trackPrimaryWorkspaceWindow().catch((error: unknown) =>
  console.warn("Primary workspace window tracking failed", error),
);

export async function saveWorkspaceSnapshot(
  snapshot: unknown,
  recoveryReceipt?: string,
): Promise<void> {
  if (readToolWindow() || !isPrimaryWorkspaceWindow()) return;
  const durableSnapshot =
    snapshot && typeof snapshot === "object"
      ? {
          ...snapshot,
          ...(hasInitializedSessionRecovery() ? { sessionRecovery: getSessionRecovery() } : {}),
          ...(serverTerminalRestoreState.getSnapshot().initialized
            ? { serversRestore: serverTerminalRestoreState.getSnapshot().restore ?? null }
            : {}),
        }
      : snapshot;
  const run = sessionPersistence.run("profile", "workspace", (work) =>
    workspaceWrite
      .catch(() => undefined)
      .then(async () => {
        // Detached windows skip boot recovery. Do not let their quit snapshot
        // erase a journal captured by the primary window. A failed read aborts.
        if (
          durableSnapshot &&
          typeof durableSnapshot === "object" &&
          !("sessionRecovery" in durableSnapshot)
        ) {
          const saved = await loadWorkspaceSnapshot();
          if (saved && typeof saved === "object" && "sessionRecovery" in saved) {
            Object.assign(durableSnapshot, { sessionRecovery: saved.sessionRecovery });
          }
        }
        await invoke("workspace_set_snapshot", { snapshot: durableSnapshot, recoveryReceipt });
        work.confirmRecovery();
      }),
  );
  workspaceWrite = run;
  await run;
}

export async function loadWorkspaceSnapshot(): Promise<unknown | null> {
  const raw = await invoke<unknown | null>("workspace_get_snapshot");
  return raw ?? null;
}

export function normalizeSummary(summary: SessionSummary): SessionSummary {
  const linkedWorkItem = sanitizeLinkedWorkItem(summary.linkedWorkItem);
  const { managedBy: rawManagement, ...rest } = summary;
  const managedBy = assistantSessionManagement(rawManagement);
  return {
    ...rest,
    ...(managedBy ? { managedBy } : {}),
    harness: asHarness(summary.harness),
    runtimeMode: asRuntimeMode(summary.runtimeMode),
    ...(summary.providerSessionId ? { providerSessionId: summary.providerSessionId } : {}),
    ...(summary.branch ? { branch: summary.branch } : {}),
    ...(summary.repo ? { repo: summary.repo } : {}),
    additions: summary.additions ?? 0,
    deletions: summary.deletions ?? 0,
    archived: summary.archived || undefined,
    pinned: summary.pinned || undefined,
    draft: summary.draft || undefined,
    linkedWorkItem,
    ...(typeof summary.automationId === "string" && isPersistableId(summary.automationId)
      ? { automationId: summary.automationId }
      : {}),
  };
}

const LEGACY_GEMINI = "gemini";

function asHarness(value: string): HarnessId {
  if (value === LEGACY_GEMINI) return "antigravity";
  return (HARNESSES as string[]).includes(value) ? (value as HarnessId) : "cursor";
}
