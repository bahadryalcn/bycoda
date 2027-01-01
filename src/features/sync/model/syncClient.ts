import {
  getRoomPrivacyStatus,
  roomPrivacyScopeReader,
  settleHeldRoomPrivacyProjection,
  whileRoomPrivacyUnchanged,
  withRoomPrivacyMutation,
} from "../../group-lock/public/roomPrivacy";
import { readSavedHiddenGroupIds } from "../../group-lock/public/hiddenGroups";
import { readProjectKinds } from "../../projects/public/projectKinds";
import { applyRemoteAppearanceRecords, captureLocalAppearanceChanges } from "./syncAppearance";
import {
  applyRemoteGroupRecords,
  captureLocalGroupChanges,
  rememberOwnerChoices,
} from "./syncGroups";
import { applyRemoteHiddenGroupRecords, captureLocalHiddenGroupChanges } from "./syncHiddenGroups";
import {
  applyRemoteLockRecords,
  captureLocalLockChanges,
  currentLockRecord,
  isUnreadableLock,
} from "./syncLock";
import { applyRemoteProjectKindRecords, captureLocalProjectKindChanges } from "./syncProjectKinds";
import {
  applyRemoteProjectRecords,
  captureLocalProjectChanges,
  followArchivedPins,
  localHostEnvironmentId,
  localProjectIdsByPath,
  syncStorageError,
} from "./syncProjects";
import {
  applyRemoteSessionAppearanceRecords,
  captureLocalSessionAppearanceChanges,
  localSessionPresets,
} from "./syncSessionAppearance";
import { saveSeenKeys } from "./syncSeenKeys";
import { localValues, settleRecords } from "./syncSettle";
import { sameValue } from "./syncMerge";
import { sendableChanges } from "./syncPrivacy";
import {
  adoptLocalProjects,
  autoAddRemoteProjects,
  nameAutoAddedProjects,
} from "./syncRemoteProjects";
import {
  applyPushResult,
  batchLocalChanges,
  commitPeerState,
  endFirstContact,
  hasPulled,
  hasPendingOp,
  hostSupportsTable,
  knownRecordValue,
  markInvalidOps,
  markPulled,
  adoptPeerEnvironment,
  offersUnreadTables,
  openPeerState,
  peerRev,
  refusedReasons,
  rememberFirstContact,
  resetPeerHistory,
  retryInvalidOpsOnce,
  takeOutbox,
  takePushableOutbox,
} from "./syncPeerState";
import type { FirstContact, RebasedChange } from "./syncPeerState";
import {
  nativeConnectionFailureCode,
  remoteErrorText,
} from "../../connections/model/remoteFailure";
import { t } from "../../../shared/i18n";
import { syncOwnerFailureText } from "./nativeSyncCompletion";
import { ROOM_PRIVACY_NOT_CONFIRMED } from "../../connections/model/syncSummary";
import { isBackgroundPollingSuspended } from "../../connections/public/remoteHealth";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { parseSyncRecord, SYNC_TABLES, syncPushBatches } from "./syncProtocol";
import type { SyncOp, SyncPushResult, SyncRecord, SyncTable } from "./syncProtocol";

const mergedListeners = new Set<() => void>();

/** Fires when a push was rejected and the host's value replaced a local edit. */
export function subscribeSyncMerged(listener: () => void): () => void {
  mergedListeners.add(listener);
  return () => void mergedListeners.delete(listener);
}

export const SYNC_MERGED_MESSAGE = "This change was merged with an update from your other machine.";
export const SYNC_UNSUPPORTED_MESSAGE = "Update the host on this machine";

export type SyncState = "idle" | "syncing" | "ok" | "error" | "unsupported" | "unlinked";
export type SyncStatus = {
  state: SyncState;
  lastSyncAt?: number;
  lastError?: string;
  pendingOps: number;
  /** Why the Host refuses some of the pending changes, while everything else syncs. */
  refused?: string;
  /** Some changes waited for more than one round for the Host to confirm what protects them. */
  held?: boolean;
};

/** The changes that the privacy rule held back in the last round, by machine. */
const heldChanges = new Map<string, ReadonlySet<string>>();

const NOT_STARTED: SyncStatus = { state: "idle", pendingOps: 0 };
const statuses = new Map<string, SyncStatus>();
const statusListeners = new Set<() => void>();

/** Returns the same object until the status changes, so it is safe as a useSyncExternalStore snapshot. */
export function getSyncStatus(machineId: string): SyncStatus {
  return statuses.get(machineId) ?? NOT_STARTED;
}

export function subscribeSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => void statusListeners.delete(listener);
}

/** Merges a change into a machine's status; lastSyncAt and lastError carry over unless overridden. */
export function recordSyncStatus(
  machineId: string,
  patch: Partial<SyncStatus> & { state: SyncState },
): void {
  statuses.set(machineId, { ...getSyncStatus(machineId), ...patch });
  for (const listener of Array.from(statusListeners)) listener();
}

function pendingCount(machineId: string): number {
  try {
    return takeOutbox(machineId).length;
  } catch {
    return 0;
  }
}

export type SyncRequest = (method: string, params: unknown) => Promise<unknown>;

let syncWriteDepth = 0;

/** True while sync itself is touching local library state (capturing it or
 * applying host records). Change events fired in that window are sync's own
 * echo and must not schedule another cycle. */
export function isApplyingRemote(): boolean {
  return syncWriteDepth > 0;
}

function duringSyncWrite<T>(run: () => T): T {
  syncWriteDepth += 1;
  try {
    return run();
  } finally {
    syncWriteDepth -= 1;
  }
}

function requireCurrent(current: () => boolean): void {
  if (!current()) throw new Error("SYNC_STOPPED");
}

/**
 * Queues what changed on this computer since the last capture. Call it only from `syncLibrary`: it
 * may also file projects here, so it runs inside the fence or where nothing is left to file.
 */
function captureLibrary(machineId: string, withFilings: boolean): void {
  batchLocalChanges(machineId, () => {
    const supports = (table: SyncTable) => hostSupportsTable(machineId, table);
    captureLocalProjectChanges(machineId);
    const projectIds = localProjectIdsByPath();
    captureLocalGroupChanges(machineId, projectIds, supports("workspaceLayout"), withFilings);
    if (supports("hiddenGroup")) captureLocalHiddenGroupChanges(machineId);
    captureLocalAppearanceChanges(machineId, projectIds);
    if (supports("projectKind")) captureLocalProjectKindChanges(machineId, projectIds);
    if (supports("sessionAppearance")) captureLocalSessionAppearanceChanges(machineId);
    applyRemoteLockRecords(machineId, captureLocalLockChanges(machineId));
  });
}

/**
 * What the last capture inside the fence ended on, by machine. A capture may file projects or place
 * a workspace, but on the same inputs it has nothing left to write here, so it needs no fence.
 */
const settledCaptures = new Map<string, { inputs: string; scope: string }>();

/** What decides, besides the privacy scope, whether a capture writes to this library. */
function captureInputs(machineId: string): string {
  return JSON.stringify([
    localHostEnvironmentId() ?? null,
    ...SYNC_TABLES.filter((table) => hostSupportsTable(machineId, table)),
  ]);
}

/**
 * One step of a round: queues what changed on this computer (`capture`), writes the `incoming`
 * records it leaves to write, then runs `done`. Before records are written the capture runs once
 * more, so an edit made while the requests were in flight is pending and not overwritten. It runs
 * inside the privacy fence, except when nothing here can change: `known` tells after the capture
 * that this library already holds every incoming record.
 */
async function syncLibrary(
  machineId: string,
  current: () => boolean,
  capture: boolean,
  done: () => void | Promise<void>,
  incoming?: () => readonly SyncRecord[],
  known?: () => boolean,
): Promise<void> {
  const settled = capture ? settledCaptures.get(machineId) : undefined;
  if (settled && settled.inputs === captureInputs(machineId)) {
    let finished = false;
    await whileRoomPrivacyUnchanged(settled.scope, () =>
      duringSyncWrite(() => {
        requireCurrent(current);
        captureLibrary(machineId, !incoming);
        if (incoming && !known?.()) return;
        finished = true;
        return done();
      }),
    );
    requireCurrent(current);
    if (finished) return;
  }
  const scope = await roomPrivacyScopeReader();
  requireCurrent(current);
  await withRoomPrivacyMutation(() =>
    duringSyncWrite(() => {
      requireCurrent(current);
      settledCaptures.delete(machineId);
      if (capture) captureLibrary(machineId, !incoming);
      const records = incoming?.() ?? [];
      if (records.length > 0) {
        // They may give any machine's next capture something to file or place.
        settledCaptures.clear();
        requireReadableStores(records);
        // Privacy first: a group must not show before its hiding or password is known here.
        applyRemoteHiddenGroupRecords(machineId, records);
        applyRemoteLockRecords(machineId, records);
        applyRemoteProjectRecords(machineId, records);
        applyRemoteGroupRecords(machineId, records);
        applyRemoteAppearanceRecords(machineId, records);
        applyRemoteProjectKindRecords(machineId, records);
        applyRemoteSessionAppearanceRecords(machineId, records);
      } else if (capture && !incoming) {
        const now = scope();
        if (now !== undefined)
          settledCaptures.set(machineId, { inputs: captureInputs(machineId), scope: now });
      }
      return done();
    }),
  );
  requireCurrent(current);
}

/** Runs before the first write, so a store that cannot be read leaves nothing half applied. */
function requireReadableStores(records: readonly SyncRecord[]): void {
  const has = (table: SyncTable) => records.some((record) => record.table === table);
  if (
    (has("hiddenGroup") && !readSavedHiddenGroupIds()) ||
    (has("projectKind") && !readProjectKinds()) ||
    (has("sessionAppearance") && !localSessionPresets())
  )
    throw syncStorageError();
  // Its groups would show unlocked here.
  if (records.some(isUnreadableLock) && !currentLockRecord())
    throw new Error(
      "Library sync stopped because this app cannot read the password of the app lock.",
    );
}

/** Before the first pull from a Host: nothing here has met its records yet. */
async function beginFirstContact(machineId: string, current: () => boolean): Promise<void> {
  await withRoomPrivacyMutation(() => {
    requireCurrent(current);
    rememberOwnerChoices(machineId);
    rememberFirstContact(machineId, localValues());
    // Left by an earlier Host at this address: they would let a record clear fields set only here.
    for (const prefix of [
      "bycoda.sync.seenAppearance.v2:",
      "bycoda.sync.seenProjectKinds.v1:",
      "bycoda.sync.seenSessionAppearance.v1:",
      "bycoda.sync.heldSessionDeletions.v1:",
    ] as const)
      saveSeenKeys(prefix, machineId, {});
  });
  // Saved now: the next attempt of a pull that fails must still know what was edited during it.
  await commitPeerState(machineId);
  requireCurrent(current);
}

function asObject(result: unknown, method: string): Record<string, unknown> {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error(`${method} returned a malformed result`);
  }
  return result as Record<string, unknown>;
}

function parsePushResult(result: unknown): SyncPushResult {
  const raw = asObject(result, "sync.push");
  const applied = (Array.isArray(raw.applied) ? raw.applied : []).flatMap((entry) => {
    const record = parseSyncRecord({ ...(entry as object), value: null });
    return record ? [{ table: record.table, id: record.id, rev: record.rev }] : [];
  });
  const rejected = (Array.isArray(raw.rejected) ? raw.rejected : []).flatMap((entry) => {
    const current = parseSyncRecord((entry as { current?: unknown } | null)?.current);
    return current ? [{ table: current.table, id: current.id, current }] : [];
  });
  const invalid = Array.isArray(raw.invalid)
    ? (raw.invalid as SyncPushResult["invalid"])
    : undefined;
  return {
    rev: Number.isInteger(raw.rev) ? (raw.rev as number) : 0,
    applied,
    rejected,
    invalid,
  };
}

let postSyncTail: Promise<unknown> = Promise.resolve();

function exclusivePostSync(run: () => Promise<void>): Promise<void> {
  const result = postSyncTail.then(run, run);
  postSyncTail = result.catch(() => undefined);
  return result;
}

/** One push-then-pull round for a single peer (pull first on first contact,
 * so local state never overwrites host state this machine has not read).
 * Project/rail capture always runs before group capture, so an assignment
 * for a path captured in this same cycle is queued immediately. */
export async function runSyncCycle(
  machineId: string,
  request: SyncRequest,
  environmentId?: string,
  current: () => boolean = () => true,
  enqueuedAt = monotonicNow(),
  cycleTimeout?: AbortSignal,
  onUncertainEffect?: () => void,
): Promise<void> {
  requireCurrent(current);
  recordSyncStatus(machineId, { state: "syncing" });
  // The log names the request that failed, how long it ran and how many preceded it.
  const cycleStartedAt = monotonicNow();
  let requests = 0;
  let last = { method: "none", startedAt: cycleStartedAt };
  let lastCallId: string | undefined;
  const logCall = (
    method: string,
    callId: string,
    queuedAt: number,
    sentAt: number,
    host: unknown,
    deadline: string,
    error?: unknown,
  ) => {
    console.warn(
      `[sync] ${JSON.stringify({
        machineId,
        method,
        callId,
        ...(error === undefined ? {} : { error: remoteErrorText(error) }),
        cycleQueueMs: elapsedSince(enqueuedAt, cycleStartedAt),
        enqueueToSendMs: elapsedSince(queuedAt, sentAt),
        sendToSettlementMs: elapsedSince(sentAt),
        totalMs: elapsedSince(queuedAt),
        transportDefaultDeadlineMs: 30_000,
        cycleDeadlineMs: SYNC_CYCLE_DEADLINE_MS,
        effectiveDeadlineMs: deadline === "cycle" ? SYNC_CYCLE_DEADLINE_MS : 30_000,
        deadline,
        host,
      })}`,
    );
  };
  const tracked: SyncRequest = async (method, params) => {
    requests += 1;
    const callId = `${SYNC_CALL_PREFIX}-${++syncCallSequence}`;
    // SyncRequest enters native IPC here. Native admission and wire time are in settlement.
    const sentAt = monotonicNow();
    const queuedAt = requests === 1 ? enqueuedAt : sentAt;
    last = { method, startedAt: sentAt };
    const logCycleTimeout = () => logCall(method, callId, queuedAt, sentAt, "no response", "cycle");
    cycleTimeout?.addEventListener("abort", logCycleTimeout, { once: true });
    try {
      const result = await request(method, {
        ...(params as Record<string, unknown>),
        syncCallId: callId,
      });
      // The threshold is the request itself; time spent waiting for the cycle is only a field.
      if (!cycleTimeout?.aborted && elapsedSince(sentAt) >= 2_000) {
        const timings =
          result && typeof result === "object" && "timings" in result ? result.timings : undefined;
        logCall(method, callId, queuedAt, sentAt, timings ?? "unavailable", "none reached");
      }
      return result;
    } catch (error) {
      const wsDeadline = nativeConnectionFailureCode(error) === "RPC_WS_DEADLINE";
      const httpDeadline = /\[RPC_TIMEOUT\]/.test(remoteErrorText(error));
      if (!cycleTimeout?.aborted && (wsDeadline || httpDeadline || elapsedSince(sentAt) >= 2_000)) {
        lastCallId = callId;
        logCall(
          method,
          callId,
          queuedAt,
          sentAt,
          "no response",
          wsDeadline ? "ws" : httpDeadline ? "http" : "unknown",
          error,
        );
      }
      throw error;
    } finally {
      cycleTimeout?.removeEventListener("abort", logCycleTimeout);
    }
  };
  let releasePeer: (() => void) | undefined;
  let holding = false;
  try {
    if (typeof indexedDB !== "undefined")
      releasePeer = await openPeerState(machineId, () => requireCurrent(current));
    requireCurrent(current);
    if (environmentId) {
      if (!adoptPeerEnvironment(machineId, environmentId))
        throw new Error("Library sync progress could not be saved in this app. Retry sync.");
      await commitPeerState(machineId);
      requireCurrent(current);
    }
    // A held privacy failure (say a Host deadline while it restarted) refuses every local
    // write until an explicit retry. A cycle is that retry, so one stale outage cannot
    // pause sync until the app restarts.
    if (getRoomPrivacyStatus().error) {
      await settleHeldRoomPrivacyProjection();
      requireCurrent(current);
    }
    holding = await runSyncCycleInner(machineId, tracked, current, onUncertainEffect);
  } catch (caught) {
    const pendingOps = pendingCount(machineId);
    releasePeer?.();
    if (!current()) throw caught;
    const held = getRoomPrivacyStatus().error;
    // The held privacy text is a Host error of its own; naming it here keeps the
    // machine row from blaming this machine's connection.
    const error = held
      ? new Error(`${ROOM_PRIVACY_NOT_CONFIRMED}: ${remoteErrorText(caught)}`)
      : caught;
    if (!lastCallId)
      console.warn(
        "[sync]",
        machineId,
        `method=${last.method} requestMs=${Math.round(elapsedSince(last.startedAt))} cycleMs=${Math.round(elapsedSince(cycleStartedAt))} requests=${requests} pending=${pendingOps}`,
        error,
      );
    recordSyncStatus(machineId, {
      state: "error",
      lastError: remoteErrorText(error),
      pendingOps,
    });
    throw error;
  }
  // Needs the records just pulled; an unreachable machine is retried later
  // and never fails the cycle.
  // One machine at a time: these add rail entries and open remote folders, so
  // two machines' cycles running them together would repeat each other's work.
  try {
    await exclusivePostSync(async () => {
      requireCurrent(current);
      const adopted = await adoptLocalProjects(undefined, current).catch(() => []);
      requireCurrent(current);
      const added = await autoAddRemoteProjects(undefined, current).catch(() => []);
      requireCurrent(current);
      // After this cycle's apply step, so a label that came with it wins.
      duringSyncWrite(() => nameAutoAddedProjects(machineId, [...adopted, ...added]));
    });
    requireCurrent(current);
    recordSyncStatus(machineId, {
      state: "ok",
      lastSyncAt: Date.now(),
      lastError: undefined,
      pendingOps: pendingCount(machineId),
      refused: refusedReasons(machineId).join("; ") || undefined,
      held: holding || undefined,
    });
  } finally {
    releasePeer?.();
  }
}

/** Changes the Host refused because another computer's newer value is there. */
type RefusedPush = { rejected: SyncPushResult["rejected"]; sent: SyncOp[] };

/**
 * Pages of a pull that has not finished. Nothing in them is written or known yet, so no group can
 * show before the hiding or password that a later page carries.
 */
type StagedPull = {
  /** The finished revision this pull goes on from. */
  start: number;
  /** Where the next page starts. */
  rev: number;
  /** It reads the Host's whole history, so it also covers tables this build did not know before. */
  full: boolean;
  records: Readonly<Record<string, SyncRecord>>;
  /** The Host history that the pages came from; its `environmentId` is absent on older Hosts. */
  source?: { environmentId: string | undefined };
};

/**
 * Interrupted pulls to go on with, in memory only: the pages may be larger than what this app can
 * store. Only pages of a named history are kept, because a recreated Host reuses revision numbers.
 */
const interruptedPulls = new Map<string, StagedPull>();

function startPull(machineId: string): StagedPull {
  const start = hasPulled(machineId) ? peerRev(machineId) : 0;
  return { start, rev: start, full: start === 0, records: {} };
}

/**
 * Reads every page first and writes them in one step, together with the Host's values for refused
 * changes. `baseline` is what was set here before the first request of this cycle.
 */
async function pullAndApply(
  machineId: string,
  request: SyncRequest,
  current: () => boolean,
  baseline: FirstContact | undefined,
  refused: RefusedPush = { rejected: [], sent: [] },
): Promise<void> {
  const unsaved = () =>
    new Error("Library sync progress could not be saved in this app. Retry sync.");
  let staged = startPull(machineId);
  const interrupted = interruptedPulls.get(machineId);
  if (interrupted?.start === staged.start) staged = interrupted;
  else interruptedPulls.delete(machineId);
  let untilRev: number | undefined;
  // Pages leave out a record that changed while they were read, for example a new password. One
  // answer that is not split shows what changed since them at a single moment, however much another
  // computer writes meanwhile.
  let paginated = true;
  const readFrom = (next: StagedPull) => {
    staged = next;
    untilRev = undefined;
    paginated = true;
  };
  let restarted = false;
  let restartedPages = false;
  let supportsWorkspaceLayout = false;
  let supportedTables: string[] | undefined;
  for (;;) {
    const sinceRev = staged.rev;
    const pullRaw = asObject(
      await request("sync.pull", {
        sinceRev,
        ...(paginated ? { paginated: true } : {}),
        ...(untilRev === undefined ? {} : { untilRev }),
      }),
      "sync.pull",
    );
    requireCurrent(current);
    if (!Number.isSafeInteger(pullRaw.rev))
      throw new Error("sync.pull returned an invalid revision");
    const rev = Number(pullRaw.rev);
    const more = pullRaw.more === true;
    const environmentId =
      typeof pullRaw.environmentId === "string" ? pullRaw.environmentId : undefined;
    if (staged.source && staged.source.environmentId !== environmentId) {
      if (restartedPages) throw new Error("sync.pull changed its history while it was read");
      restartedPages = true;
      interruptedPulls.delete(machineId);
      readFrom(startPull(machineId));
      continue;
    }
    if (rev < sinceRev || (!more && rev < peerRev(machineId))) {
      // The machine's host was replaced or its database recreated: its
      // revisions restarted below what this desktop last saw. Start over once
      // as a first contact instead of refusing to sync with it forever.
      if (restarted || !resetPeerHistory(machineId))
        throw new Error("sync.pull returned an invalid revision");
      await beginFirstContact(machineId, current);
      restarted = true;
      interruptedPulls.delete(machineId);
      refused = { rejected: [], sent: [] };
      readFrom(startPull(machineId));
      continue;
    }
    if (more && rev <= sinceRev) throw new Error("sync.pull did not advance its cursor");
    if (
      more &&
      (!Number.isSafeInteger(pullRaw.untilRev) ||
        Number(pullRaw.untilRev) < rev ||
        (untilRev !== undefined && Number(pullRaw.untilRev) !== untilRev))
    )
      throw new Error("sync.pull returned an invalid page boundary");
    supportsWorkspaceLayout = pullRaw.workspaceLayout === true;
    supportedTables = Array.isArray(pullRaw.tables)
      ? pullRaw.tables.filter((table): table is string => typeof table === "string")
      : undefined;
    if (!staged.full && offersUnreadTables(machineId, supportedTables, supportsWorkspaceLayout)) {
      // An earlier build skipped these tables' records but moved past their revisions, or the Host
      // has just learned them. Reading its history again also reaches those; pending edits stay.
      rememberFirstContact(machineId, baseline ?? localValues());
      await commitPeerState(machineId);
      requireCurrent(current);
      readFrom({ start: staged.start, rev: 0, full: true, records: {} });
      continue;
    }
    const records = { ...staged.records };
    for (const entry of Array.isArray(pullRaw.records) ? pullRaw.records : []) {
      const record = parseSyncRecord(entry);
      if (record) records[`${record.table}:${record.id}`] = record;
    }
    staged = { ...staged, rev, records, source: { environmentId } };
    if (!more && untilRev === undefined) break;
    paginated = more;
    untilRev = more ? Number(pullRaw.untilRev) : undefined;
    if (environmentId) interruptedPulls.set(machineId, staged);
  }

  // What the Host holds now: the pages, and its values for refused changes when those are newer.
  const received = new Map(Object.entries(staged.records));
  for (const { current: record } of refused.rejected) {
    const key = `${record.table}:${record.id}`;
    if ((received.get(key)?.rev ?? -1) < record.rev) received.set(key, record);
  }
  const refusedKeys = new Set(refused.rejected.map((entry) => `${entry.table}:${entry.id}`));
  const refusedOps = refused.sent.filter((op) => refusedKeys.has(`${op.table}:${op.id}`));
  let rebased: RebasedChange[] = [];
  let lost = false;
  const finish = () => {
    const saved = markPulled(
      machineId,
      [...received.values()],
      {
        rev: staged.rev,
        complete: true,
        supportsWorkspaceLayout,
        ...(supportedTables !== undefined ? { supportedTables } : {}),
      },
      rebased,
    );
    if (!saved) throw unsaved();
  };
  const settle = (): SyncRecord[] => {
    const layout = received.get("railLayout:rail");
    if (layout) followArchivedPins(knownRecordValue(machineId, "railLayout", "rail"), layout.value);
    // The outbox changes only in `finish`: if writing fails, the next cycle joins the same values.
    const settled = settleRecords(machineId, [...received.values()], refusedOps);
    ({ rebased, lost } = settled);
    return settled.write;
  };
  // A push comes back in the pull that follows it. Without an unsent change to the same record this
  // library holds the value already, as the capture just before found no difference.
  const echoed = () =>
    refusedOps.length === 0 &&
    [...received.values()].every(({ table, id, value }) => {
      const known = knownRecordValue(machineId, table, id);
      return known !== undefined && !hasPendingOp(machineId, table, id) && sameValue(known, value);
    });
  if (received.size > 0)
    // On first contact the records decide: a local value is not newer just because it is here.
    await syncLibrary(machineId, current, hasPulled(machineId), finish, settle, echoed);
  else finish();
  await commitPeerState(machineId);
  requireCurrent(current);
  interruptedPulls.delete(machineId);
  if (lost) for (const listener of Array.from(mergedListeners)) listener();
}

/** Returns whether the privacy rule holds a change that it held in the last round as well. */
async function runSyncCycleInner(
  machineId: string,
  request: SyncRequest,
  current: () => boolean,
  onUncertainEffect?: () => void,
): Promise<boolean> {
  retryInvalidOpsOnce(machineId);
  // The Host may offer tables this computer has not read yet. What is set here now counts as older
  // than their records; an edit made from the first request on does not.
  const baseline = SYNC_TABLES.every((table) => hostSupportsTable(machineId, table))
    ? undefined
    : localValues();
  if (!hasPulled(machineId)) {
    await beginFirstContact(machineId, current);
    await pullAndApply(machineId, request, current, baseline);
  }

  await syncLibrary(machineId, current, true, () => {
    endFirstContact(machineId);
    return commitPeerState(machineId);
  });

  const accepted = (op: SyncOp) => hostSupportsTable(machineId, op.table);
  const quarantine = (entries: NonNullable<SyncPushResult["invalid"]>, sent: SyncOp[]): void => {
    if (!markInvalidOps(machineId, entries, sent)) return;
    const reasons = new Set(entries.map((entry) => `${entry.table}: ${entry.error}`));
    console.warn(
      `[sync] ${machineId} refused ${entries.length} change(s), kept here as pending until edited or the next app start (${[...reasons].join("; ")})`,
    );
  };
  const refused: RefusedPush = { rejected: [], sent: [] };
  const push = async (ops: readonly SyncOp[]): Promise<void> => {
    const { batches, invalid } = syncPushBatches(ops);
    if (invalid.length > 0) {
      quarantine(
        invalid.map((op) => ({
          table: op.table,
          id: op.id,
          error: "Sync op exceeds the batch transfer limit",
        })),
        invalid,
      );
      await commitPeerState(machineId);
      requireCurrent(current);
    }
    for (const batch of batches) {
      let pushRaw: unknown;
      try {
        pushRaw = await request("sync.push", { ops: batch });
      } catch (error) {
        const provenLocal =
          error !== null &&
          typeof error === "object" &&
          "uncertain" in error &&
          (error as { uncertain?: unknown }).uncertain === false;
        if (!provenLocal) onUncertainEffect?.();
        throw error;
      }
      let pushResult: SyncPushResult;
      try {
        pushResult = parsePushResult(pushRaw);
      } catch (error) {
        onUncertainEffect?.();
        throw error;
      }
      requireCurrent(current);
      applyPushResult(machineId, pushResult, batch);
      if (pushResult.invalid?.length) quarantine(pushResult.invalid, batch);
      await commitPeerState(machineId);
      requireCurrent(current);
      refused.rejected.push(...pushResult.rejected);
      refused.sent.push(...batch);
    }
  };
  // Each accepted change may be the protection that others wait for. Every record goes once a cycle.
  const keyOf = (op: SyncOp) => `${op.table}:${op.id}`;
  const tried = new Set<string>();
  let waiting: SyncOp[];
  for (;;) {
    waiting = takePushableOutbox(machineId).filter((op) => accepted(op) && !tried.has(keyOf(op)));
    const ready = sendableChanges(machineId, waiting);
    if (ready.length === 0) break;
    for (const op of ready) tried.add(keyOf(op));
    await push(ready);
  }
  const before = heldChanges.get(machineId);
  heldChanges.set(machineId, new Set(waiting.map(keyOf)));
  // Refused invalid ops stay pending (protecting the local value from overwrite) without
  // throwing or blocking unrelated outgoing or incoming edits on subsequent cycles.
  await pullAndApply(machineId, request, current, baseline, refused);
  return waiting.some((op) => before?.has(keyOf(op)));
}

export const CYCLE_INTERVAL_MS = 30_000;

/** Rounds never start closer together than this; requests inside the window collapse into one trailing round. */
export const MIN_CYCLE_SPACING_MS = 3_000;
/** At most this many machines sync at once, so one slow host cannot hold the rest back. */
export const MAX_PARALLEL_SYNCS = 3;
export const SYNC_BACKOFF_BASE_MS = 60_000;
export const SYNC_BACKOFF_MAX_MS = 10 * 60_000;
/** A machine's cycle that has not settled by then is abandoned: it frees its slot and counts as a failure. */
export const SYNC_CYCLE_DEADLINE_MS = 2 * 60_000;
/** Correlates one sync call across client and Host logs; unique per app run, never secret. */
const SYNC_CALL_PREFIX = Date.now().toString(36);
let syncCallSequence = 0;
/** Shutdown waits this long for running cycles before giving up and keeping ownership. */
export const SYNC_STOP_DRAIN_MS = 10_000;

class SyncDeadlineError extends Error {
  constructor() {
    super("SYNC_CYCLE_DEADLINE");
  }
}

/** Settles like `operation`, or rejects with a deadline error once `ms` passes. The operation
 * itself is not cancelled; its handlers stay attached, so a late outcome is never unhandled. */
function withDeadline<T>(operation: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SyncDeadlineError()), ms);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Resolves with `drain`, or `false` after `ms`: `false` means "not proven settled", so window
 * ownership stays held. A drain that rejects is also `false`. */
export function boundedDrain(
  drain: Promise<boolean>,
  ms: number = SYNC_STOP_DRAIN_MS,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    drain.then(
      (settled) => {
        clearTimeout(timer);
        resolve(settled);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

/** How long a machine is left out of background rounds after its nth
 * consecutive failed sync: exponential with a cap, +-20% jitter so machines
 * that failed together do not retry together. */
export function syncBackoffMs(failures: number, random: () => number = Math.random): number {
  if (failures <= 0) return 0;
  const base = Math.min(SYNC_BACKOFF_MAX_MS, SYNC_BACKOFF_BASE_MS * 2 ** (failures - 1));
  return Math.min(SYNC_BACKOFF_MAX_MS, Math.round(base * (0.8 + random() * 0.4)));
}

let activeSyncNow: ((machineId?: string) => Promise<void>) | undefined;

/** Syncs now through the running loop (all machines, or one); resolves once a
 * sync of each requested machine that started after this call has finished.
 * No-op if the loop isn't started. A machine the loop does not sync is marked
 * unsupported instead of being left with whatever status it showed before. */
export function syncNow(machineId?: string): Promise<void> {
  return activeSyncNow ? activeSyncNow(machineId) : Promise.resolve();
}

type SyncJob = {
  enqueuedAt: number;
  promise: Promise<void>;
  resolve: () => void;
  /** A user asked for it: ignores the machine's failure backoff and the spacing. */
  explicit: boolean;
};

type MachineSlot = {
  id: string;
  phase: "idle" | "queued" | "running";
  /** The sync waiting for a free slot, or the one running. */
  job?: SyncJob;
  /** At most one follow-up, for requests that arrived while a sync was running. */
  next?: SyncJob;
  failures: number;
  /** Background rounds skip the machine until then. */
  nextAt: number;
  endedAt: number;
};

function makeJob(explicit: boolean): SyncJob {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve, explicit, enqueuedAt: monotonicNow() };
}

/**
 * Syncs every currently known peer, on an interval and whenever `nudge()`
 * (returned alongside the stop function) is called. Each machine has its own
 * in-flight guard and failure backoff, and up to `MAX_PARALLEL_SYNCS` machines
 * sync at once. Interval ticks and nudges respect `MIN_CYCLE_SPACING_MS`; an
 * explicit `syncNow` does not.
 */
export function startSyncLoop(
  listMachineIds: () => readonly string[],
  requestFor: (machineId: string, cycleId?: string) => SyncRequest,
  environmentFor?: (machineId: string) => string | undefined,
  shouldRunAutomatically: () => boolean = () => true,
  beforeExplicitSync?: () => Promise<void>,
  beginCycle?: (machineId: string, cycleId: string) => Promise<void>,
  completeCycle?: (machineId: string, cycleId: string, signal: AbortSignal) => Promise<void>,
): { stop: () => Promise<boolean>; nudge: () => void; recover: (machineId: string) => void } {
  let stopped = false;
  // Aborts a completion that is still waiting for the native owner when the loop stops.
  const stopSignal = new AbortController();
  let uncertain = false;
  let stoppedResult: Promise<boolean> | undefined;
  const running = new Set<Promise<void>>();
  // Cycles abandoned at their deadline whose request or native begin has not settled yet. Each
  // may still have taken effect on the host, so shutdown keeps ownership until they settle.
  const lateCycles = new Set<Promise<void>>();
  // Spacing and backoff use the monotonic clock: a wall-clock change must not stall rounds.
  let lastRoundAt = Number.NEGATIVE_INFINITY;
  let lastEndedAt = Number.NEGATIVE_INFINITY;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let active = 0;
  const waiting: MachineSlot[] = [];
  const slots = new Map<string, MachineSlot>();

  const slotFor = (id: string): MachineSlot => {
    let slot = slots.get(id);
    if (!slot) {
      slot = { id, phase: "idle", failures: 0, nextAt: 0, endedAt: 0 };
      slots.set(id, slot);
    }
    return slot;
  };

  const pump = (): void => {
    while (!stopped && active < MAX_PARALLEL_SYNCS && waiting.length > 0) {
      const slot = waiting.shift() as MachineSlot;
      // A tunnel may close while the cycle waits behind other peers.
      if (!slot.job?.explicit && isBackgroundPollingSuspended(environmentFor?.(slot.id))) {
        slot.phase = "idle";
        slot.job?.resolve();
        slot.job = undefined;
        continue;
      }
      void runSlot(slot);
    }
  };

  const enqueue = (slot: MachineSlot, job: SyncJob): void => {
    slot.phase = "queued";
    slot.job = job;
    waiting.push(slot);
    pump();
  };

  const runSlot = async (slot: MachineSlot): Promise<void> => {
    const job = slot.job as SyncJob;
    slot.phase = "running";
    running.add(job.promise);
    active += 1;
    // The widened types keep flow analysis from fixing these at their initial values, because the
    // attempt below assigns them from inside an async closure.
    let cycleId = undefined as string | undefined;
    let began = false as boolean;
    let failed = false;
    // Set at the deadline: a response that arrives later is dropped by the cancellation guards.
    let abandoned = false;
    let timedOut = false;
    const cycleTimeout = new AbortController();
    const attempt = (async () => {
      cycleId = beginCycle ? crypto.randomUUID() : undefined;
      if (cycleId) {
        await beginCycle!(slot.id, cycleId);
        began = true;
      }
      if (!stopped && !abandoned)
        await runSyncCycle(
          slot.id,
          requestFor(slot.id, cycleId),
          environmentFor?.(slot.id),
          () => !stopped && !abandoned && shouldRunAutomatically(),
          job.enqueuedAt,
          cycleTimeout.signal,
          () => {
            if (!cycleId) uncertain = true;
          },
        );
    })();
    try {
      await withDeadline(attempt, SYNC_CYCLE_DEADLINE_MS);
    } catch (error) {
      failed = true;
      if (error instanceof SyncDeadlineError) {
        timedOut = true;
        abandoned = true;
        cycleTimeout.abort();
        // The slot is freed now, but the request may still land. Ownership stays held until it
        // settles, and a native cycle is completed only then, never while its request is in flight.
        const late: Promise<void> = attempt
          .then(
            () => undefined,
            () => undefined, // abandoned: neither applied nor shown
          )
          .then(async () => {
            if (!began || !cycleId) return;
            try {
              await completeCycle!(slot.id, cycleId, stopSignal.signal);
            } catch {
              uncertain = true;
            }
          })
          .finally(() => void lateCycles.delete(late));
        lateCycles.add(late);
        recordSyncStatus(slot.id, {
          state: "error",
          lastError: "Library sync timed out. It will retry later.",
          pendingOps: pendingCount(slot.id),
        });
      } else {
        // Proven local/read failures leave no remote effect in doubt; uncertain sync.push
        // outcomes are marked directly by `onUncertainEffect` above.
        if (!began)
          recordSyncStatus(slot.id, {
            state: "error",
            lastError: syncOwnerFailureText(error),
          });
      }
    }
    if (began && cycleId && !timedOut) {
      try {
        await completeCycle!(slot.id, cycleId, stopSignal.signal);
      } catch (error) {
        uncertain = true;
        failed = true;
        recordSyncStatus(slot.id, {
          state: "error",
          lastError: syncOwnerFailureText(error, t("Sync completion is unconfirmed")),
        });
      }
    }
    if (failed) {
      slot.failures += 1;
      slot.nextAt = monotonicNow() + syncBackoffMs(slot.failures);
    } else {
      slot.failures = 0;
      slot.nextAt = 0;
    }
    active -= 1;
    slot.endedAt = lastEndedAt = monotonicNow();
    slot.phase = "idle";
    slot.job = undefined;
    job.resolve();
    running.delete(job.promise);
    const next = slot.next;
    slot.next = undefined;
    if (next) {
      if (stopped || (!next.explicit && monotonicNow() < slot.nextAt)) {
        next.resolve();
      } else {
        const wait = next.explicit
          ? 0
          : Math.max(0, slot.endedAt + MIN_CYCLE_SPACING_MS - monotonicNow());
        if (wait === 0) enqueue(slot, next);
        else {
          // Queued meanwhile, so a request now joins this follow-up.
          slot.phase = "queued";
          slot.job = next;
          setTimeout(() => {
            if (stopped) {
              slot.phase = "idle";
              slot.job = undefined;
              next.resolve();
            } else {
              waiting.push(slot);
              pump();
            }
          }, wait);
        }
      }
    }
    pump();
  };

  /** Resolves when a sync of the machine that started after this call is done. */
  const request = (id: string, explicit: boolean): Promise<void> => {
    if (stopped) return Promise.resolve();
    const slot = slotFor(id);
    if (slot.phase === "queued" && slot.job) {
      if (explicit) slot.job.explicit = true;
      return slot.job.promise;
    }
    if (slot.phase === "running") {
      if (!slot.next) slot.next = makeJob(explicit);
      else if (explicit) slot.next.explicit = true;
      return slot.next.promise;
    }
    if (!explicit && monotonicNow() < slot.nextAt) return Promise.resolve();
    const job = makeJob(explicit);
    enqueue(slot, job);
    return job.promise;
  };

  const round = (): void => {
    lastRoundAt = monotonicNow();
    if (trailing !== undefined) {
      clearTimeout(trailing);
      trailing = undefined;
    }
    const eligible = listMachineIds();
    for (const [id, slot] of slots) {
      if (slot.phase === "idle" && !eligible.includes(id)) slots.delete(id);
    }
    for (const id of eligible) void request(id, false);
  };
  const schedule = (): void => {
    if (stopped || trailing !== undefined) return;
    const wait = Math.max(
      0,
      Math.max(lastRoundAt, lastEndedAt) + MIN_CYCLE_SPACING_MS - monotonicNow(),
    );
    trailing = setTimeout(() => {
      trailing = undefined;
      requestRun();
    }, wait);
  };
  const requestRun = (): void => {
    if (stopped || !shouldRunAutomatically()) return;
    if (elapsedSince(Math.max(lastRoundAt, lastEndedAt)) < MIN_CYCLE_SPACING_MS) schedule();
    else round();
  };
  const runNow = async (only?: string): Promise<void> => {
    if (stopped) return;
    if (!shouldRunAutomatically()) {
      for (const id of only ? [only] : listMachineIds())
        recordSyncStatus(id, {
          state: "error",
          lastError: "Sync ownership is unavailable in this window.",
        });
      return;
    }
    await beforeExplicitSync?.();
    if (stopped || !shouldRunAutomatically()) return;
    if (!only && trailing !== undefined) {
      clearTimeout(trailing);
      trailing = undefined;
    }
    const eligible = listMachineIds();
    if (only && !eligible.includes(only)) {
      const state = getSyncStatus(only).state;
      if (state !== "unsupported" && state !== "unlinked") {
        recordSyncStatus(only, {
          state: "unsupported",
          lastError: SYNC_UNSUPPORTED_MESSAGE,
        });
      }
    }
    const targets = only ? eligible.filter((id) => id === only) : eligible;
    return Promise.all(targets.map((id) => request(id, true))).then(() => undefined);
  };
  // Ownership, explicit syncs and local-change nudges are independent of the periodic fallback.
  const polling = startForegroundPolling(requestRun, CYCLE_INTERVAL_MS);
  activeSyncNow = runNow;
  return {
    stop: () => {
      if (stoppedResult) return stoppedResult;
      stopped = true;
      stopSignal.abort();
      polling.stop();
      if (trailing !== undefined) clearTimeout(trailing);
      trailing = undefined;
      if (activeSyncNow === runNow) activeSyncNow = undefined;
      for (const slot of waiting.splice(0)) {
        slot.phase = "idle";
        slot.job?.resolve();
        slot.job = undefined;
      }
      for (const slot of slots.values()) {
        slot.next?.resolve();
        slot.next = undefined;
        if (slot.phase === "queued") {
          slot.job?.resolve();
          slot.job = undefined;
          slot.phase = "idle";
        }
      }
      // Late cycles join the wait once their running slot has released; the wait is bounded so a
      // transport that never answers cannot hang teardown, and then ownership stays held.
      stoppedResult = boundedDrain(
        Promise.all(running)
          .then(() => Promise.all(lateCycles))
          .then(() => !uncertain && lateCycles.size === 0),
      );
      return stoppedResult;
    },
    nudge: requestRun,
    recover: (id) => {
      if (stopped || !listMachineIds().includes(id)) return;
      const slot = slots.get(id);
      if (slot) {
        slot.failures = 0;
        slot.nextAt = 0;
      }
      // A verified host recovery supersedes failure backoff, while retaining
      // normal coalescing, spacing and the per-machine in-flight guard.
      requestRun();
    },
  };
}
