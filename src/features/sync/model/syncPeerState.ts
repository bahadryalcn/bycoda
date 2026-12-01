import { canonicalizeJsonText, canonicalJson } from "./canonicalJson";
import { readPeerCheckpoint, removePeerCheckpoints, writePeerCheckpoint } from "./syncPeerDatabase";
import type {
  SyncOp,
  SyncPushResult,
  SyncRecord,
  SyncRecordValue,
  SyncTable,
} from "./syncProtocol";

type OutboxEntry = {
  table: SyncTable;
  id: string;
  baseRev: number;
  value: SyncRecordValue | null;
  /** Local only, never sent: the owner did not make this change. */
  automatic?: true;
};
type PeerState = {
  rev: number;
  /** A pull from this peer has completed at least once. */
  pulled: boolean;
  recordRevs: Record<string, number>;
  /** Canonical JSON per record; entries written by older builds may not be canonical yet. */
  recordValues: Record<string, string>;
  outbox: OutboxEntry[];
  /** The host environment these revisions came from. */
  environmentId?: string;
  supportsWorkspaceLayout?: boolean;
};

// Versioned: everything cached for the older name-based project ids is dropped,
// which makes the next cycle a first contact (pull before push).
const keyFor = (machineId: string) => `bycoda.sync.peer.v2:${machineId}`;
const recordKey = (table: SyncTable, id: string) => `${table}:${id}`;

type Capture = { state: PeerState; changed: boolean };
const captures = new Map<string, Capture>();
const checkpoints = new Map<string, Capture>();

/** Batch the outbox changes from one synchronous projection of the local library. */
export function batchLocalChanges(machineId: string, capture: () => void): void {
  if (captures.has(machineId)) {
    capture();
    return;
  }
  const batch: Capture = { state: load(machineId), changed: false };
  captures.set(machineId, batch);
  try {
    capture();
  } finally {
    captures.delete(machineId);
    if (batch.changed) save(machineId, batch.state);
  }
}

function emptyState(): PeerState {
  return {
    rev: 0,
    pulled: false,
    recordRevs: {},
    recordValues: {},
    outbox: [],
  };
}

function parseState(parsed: unknown): PeerState {
  if (!parsed || typeof parsed !== "object") return emptyState();
  const raw = parsed as Partial<PeerState>;
  const rev = typeof raw.rev === "number" ? raw.rev : 0;
  return {
    rev,
    pulled: typeof raw.pulled === "boolean" ? raw.pulled : rev > 0,
    recordRevs: raw.recordRevs && typeof raw.recordRevs === "object" ? raw.recordRevs : {},
    recordValues: raw.recordValues && typeof raw.recordValues === "object" ? raw.recordValues : {},
    outbox: Array.isArray(raw.outbox) ? raw.outbox : [],
    ...(typeof raw.environmentId === "string" ? { environmentId: raw.environmentId } : {}),
    ...(raw.supportsWorkspaceLayout === true ? { supportsWorkspaceLayout: true } : {}),
  };
}

function loadLegacy(machineId: string): PeerState {
  try {
    return parseState(JSON.parse(localStorage.getItem(keyFor(machineId)) ?? "null"));
  } catch {
    return emptyState();
  }
}

function load(machineId: string): PeerState {
  return (
    captures.get(machineId)?.state ?? checkpoints.get(machineId)?.state ?? loadLegacy(machineId)
  );
}

function save(machineId: string, state: PeerState): boolean {
  const checkpoint = checkpoints.get(machineId);
  if (checkpoint) {
    checkpoint.state = state;
    checkpoint.changed = true;
    return true;
  }
  try {
    localStorage.setItem(keyFor(machineId), JSON.stringify(state));
    return true;
  } catch (error) {
    console.warn("Library sync peer storage write failed", error);
    return false;
  }
}

/** Hydrate once per cycle. The sync window owner is the only desktop writer. */
export async function openPeerState(
  machineId: string,
  requireCurrent: () => void,
): Promise<() => void> {
  const key = keyFor(machineId);
  let state: PeerState;
  try {
    const stored = await readPeerCheckpoint(machineId);
    requireCurrent();
    const legacy = localStorage.getItem(key);
    state = stored === undefined ? parseState(JSON.parse(legacy ?? "null")) : parseState(stored);
    if (legacy !== null) {
      if (stored === undefined) await writePeerCheckpoint(machineId, state);
      requireCurrent();
      if (localStorage.getItem(key) === legacy) localStorage.removeItem(key);
    }
  } catch (error) {
    requireCurrent();
    console.warn("Library sync peer storage could not be opened", error);
    throw new Error("Library sync progress could not be saved in this app. Retry sync.", {
      cause: error,
    });
  }
  const checkpoint = { state, changed: false };
  checkpoints.set(machineId, checkpoint);
  return () => {
    if (checkpoints.get(machineId) === checkpoint) checkpoints.delete(machineId);
  };
}

export async function commitPeerState(machineId: string): Promise<void> {
  const checkpoint = checkpoints.get(machineId);
  if (!checkpoint?.changed) return;
  try {
    await writePeerCheckpoint(machineId, checkpoint.state);
    checkpoint.changed = false;
  } catch (error) {
    console.warn("Library sync peer storage write failed", error);
    throw new Error("Library sync progress could not be saved in this app. Retry sync.", {
      cause: error,
    });
  }
}

function knownCanonical(state: PeerState, key: string): string | undefined {
  const stored = state.recordValues[key];
  return typeof stored === "string" ? canonicalizeJsonText(stored) : undefined;
}

/** Every per-machine sync key: this peer cache and the seen/owned sets kept beside it. */
const PER_MACHINE_PREFIXES = [
  "bycoda.sync.peer.v2:",
  "bycoda.sync.seenAppearance.v2:",
  "bycoda.sync.seenAssignments.v2:",
  "bycoda.sync.filings:",
  "bycoda.sync.seenGroups:",
  "bycoda.sync.railOwned.v2:",
];

/**
 * Drops the sync state of machines no longer saved on this computer. Removing a machine left
 * its whole cache behind (hundreds of KB each); a machine added again starts as a first
 * contact. An empty list proves nothing (a failed read), so nothing is removed then.
 */
export function forgetRemovedSyncMachines(savedMachineIds: readonly string[]): number {
  if (!savedMachineIds.length) return 0;
  const saved = new Set(savedMachineIds);
  const stale: string[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    const prefix = key && PER_MACHINE_PREFIXES.find((candidate) => key.startsWith(candidate));
    if (prefix && !saved.has(key.slice(prefix.length))) stale.push(key);
  }
  for (const key of stale) localStorage.removeItem(key);
  return stale.length;
}

export async function forgetRemovedPeerCheckpoints(
  savedMachineIds: readonly string[],
): Promise<void> {
  if (!savedMachineIds.length || typeof indexedDB === "undefined") return;
  const saved = new Set(savedMachineIds);
  await removePeerCheckpoints((id) => saved.has(id) || checkpoints.has(id));
}

/** This machine's full cached state for one peer, mainly for tests/debugging. */
export function loadPeerState(machineId: string): PeerState {
  return load(machineId);
}

export function peerRev(machineId: string): number {
  return load(machineId).rev;
}

/** Advances the pull watermark (never backwards). Only a pull may call this. */
export function setPeerRev(machineId: string, rev: number): void {
  const state = load(machineId);
  if (rev <= state.rev) return;
  state.rev = rev;
  save(machineId, state);
}

/** Whether this machine has ever completed a pull from the peer. Until it
 * has, it cannot know what the host holds, so whole-list records (rail
 * layout, group order) must not be pushed. */
export function hasPulled(machineId: string): boolean {
  return load(machineId).pulled;
}

/**
 * Forgets what one peer told us after its history restarted: the machine's
 * host was replaced or its database recreated, so its revisions start over.
 * Unsent local edits stay queued, rebased onto "never seen" (baseRev 0), and
 * the next pull is a first contact again.
 */
export function resetPeerHistory(machineId: string): boolean {
  const state = load(machineId);
  return save(machineId, {
    ...emptyState(),
    outbox: state.outbox.map((entry) => ({ ...entry, baseRev: 0 })),
    ...(state.environmentId ? { environmentId: state.environmentId } : {}),
  });
}

/**
 * Ties this peer's cached revisions to the host environment that produced
 * them. A machine whose host was replaced keeps its id but answers as a new
 * environment, whose revisions may be higher or lower than ours: either way
 * they are unrelated, so the cache starts over. Older caches without an
 * environment just record the current one.
 */
export function adoptPeerEnvironment(machineId: string, environmentId: string): boolean {
  const state = load(machineId);
  if (state.environmentId === environmentId) return true;
  if (state.environmentId === undefined) return save(machineId, { ...state, environmentId });
  return save(machineId, {
    ...emptyState(),
    outbox: state.outbox.map((entry) => ({ ...entry, baseRev: 0 })),
    environmentId,
  });
}

export function markPullCompleted(machineId: string): void {
  const state = load(machineId);
  if (state.pulled) return;
  state.pulled = true;
  save(machineId, state);
}

/**
 * Queues a local edit. A record this peer has never shown us gets baseRev
 * 0; otherwise the last revision we saw for it. A second edit to the same
 * record before it is pushed keeps the *original* baseRev — it still
 * describes what the host last showed us, not what we last wrote. Queuing the
 * same value again as the owner's makes an automatic change theirs.
 */
export function queueLocalChange(
  machineId: string,
  table: SyncTable,
  id: string,
  value: SyncRecordValue | null,
  automatic = false,
): void {
  const state = load(machineId);
  const key = recordKey(table, id);
  const json = canonicalJson(value);
  const index = state.outbox.findIndex((entry) => entry.table === table && entry.id === id);
  if (index === -1) {
    if (json === knownCanonical(state, key)) return;
    const baseRev = state.recordRevs[key] ?? 0;
    state.outbox = [
      ...state.outbox,
      { table, id, baseRev, value, ...(automatic ? { automatic } : {}) },
    ];
  } else {
    const { baseRev, value: queued, automatic: wasAutomatic } = state.outbox[index];
    if (canonicalJson(queued) === json && (automatic || !wasAutomatic)) return;
    const next = { table, id, baseRev, value, ...(automatic ? { automatic } : {}) };
    state.outbox = state.outbox.map((entry, i) => (i === index ? next : entry));
  }
  const capture = captures.get(machineId);
  if (capture) capture.changed = true;
  else save(machineId, state);
}

/** The unsent change to a record, if any. */
export function pendingLocalChange(
  machineId: string,
  table: SyncTable,
  id: string,
): Readonly<OutboxEntry> | undefined {
  return load(machineId).outbox.find((entry) => entry.table === table && entry.id === id);
}

export function hasPendingOp(machineId: string, table: SyncTable, id: string): boolean {
  return load(machineId).outbox.some((entry) => entry.table === table && entry.id === id);
}

/** Ids of a table's records the host is known to hold with a non-null value. */
export function knownRecordIds(machineId: string, table: SyncTable): string[] {
  const prefix = `${table}:`;
  return Object.entries(load(machineId).recordValues).flatMap(([key, json]) =>
    key.startsWith(prefix) && json !== "null" ? [key.slice(prefix.length)] : [],
  );
}

/** The value the host is last known to hold for a record (`undefined` when never seen). */
export function knownRecordValue(machineId: string, table: SyncTable, id: string): unknown {
  const stored = load(machineId).recordValues[recordKey(table, id)];
  if (typeof stored !== "string") return undefined;
  try {
    return JSON.parse(stored);
  } catch {
    return undefined;
  }
}

export function takeOutbox(machineId: string): SyncOp[] {
  return load(machineId).outbox.map(({ table, id, baseRev, value }) => ({
    table,
    id,
    baseRev,
    value,
  }));
}

/** Records a batch of records this peer just told us about: advances the
 * peer's revision watermark and each record's own last-known revision. */
export function markPulled(
  machineId: string,
  records: readonly SyncRecord[],
  page?: { rev: number; complete: boolean; supportsWorkspaceLayout?: boolean },
): boolean {
  const state = load(machineId);
  const previousRev = state.rev;
  const previouslyPulled = state.pulled;
  const previouslySupportedLayout = state.supportsWorkspaceLayout === true;
  for (const record of records) {
    state.recordRevs[recordKey(record.table, record.id)] = record.rev;
    state.recordValues[recordKey(record.table, record.id)] = canonicalJson(record.value);
    state.rev = Math.max(state.rev, record.rev);
  }
  if (page) state.rev = Math.max(state.rev, page.rev);
  if (page?.supportsWorkspaceLayout === true) state.supportsWorkspaceLayout = true;
  if (page?.supportsWorkspaceLayout === false) delete state.supportsWorkspaceLayout;
  state.pulled ||= page?.complete !== false;
  if (
    !records.length &&
    state.rev === previousRev &&
    state.pulled === previouslyPulled &&
    (state.supportsWorkspaceLayout === true) === previouslySupportedLayout
  )
    return true;
  return save(machineId, state);
}

/**
 * Settles a push: applied ops update this peer's record revisions and
 * leave the outbox; rejected ops are dropped from the outbox too (retrying
 * them unchanged would just be rejected again) and returned so the caller
 * can apply the host's current value locally instead.
 */
export function applyPushResult(
  machineId: string,
  result: SyncPushResult,
  sent: SyncOp[],
): SyncRecord[] {
  const state = load(machineId);
  // Index once: scanning and rebuilding the entire outbox for each accepted
  // record makes a large sync quadratic on the renderer thread.
  const sentByKey = new Map(sent.map((op) => [recordKey(op.table, op.id), op]));
  const pendingByKey = new Map(state.outbox.map((op) => [recordKey(op.table, op.id), op]));
  for (const entry of result.applied) {
    const key = recordKey(entry.table, entry.id);
    const sentOp = sentByKey.get(key);
    if (!sentOp) continue;
    const sentJson = canonicalJson(sentOp.value);
    const pending = pendingByKey.get(key);
    if (pending) {
      if (canonicalJson(pending.value) === sentJson) pendingByKey.delete(key);
      else pendingByKey.set(key, { ...pending, baseRev: entry.rev });
    }
    state.recordRevs[key] = entry.rev;
    state.recordValues[key] = sentJson;
  }
  const adopted: SyncRecord[] = [];
  for (const entry of result.rejected) {
    const key = recordKey(entry.table, entry.id);
    const sentOp = sentByKey.get(key);
    const pending = pendingByKey.get(key);
    state.recordRevs[key] = entry.current.rev;
    state.recordValues[key] = canonicalJson(entry.current.value);
    if (pending && sentOp && canonicalJson(pending.value) !== canonicalJson(sentOp.value)) {
      pendingByKey.set(key, { ...pending, baseRev: entry.current.rev });
      continue;
    }
    pendingByKey.delete(key);
    adopted.push(entry.current);
  }
  state.outbox = [...pendingByKey.values()];
  save(machineId, state);
  return adopted;
}
