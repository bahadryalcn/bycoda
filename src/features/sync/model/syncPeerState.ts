import { canonicalizeJsonText, canonicalJson } from "./canonicalJson";
import { readPeerCheckpoint, removePeerCheckpoints, writePeerCheckpoint } from "./syncPeerDatabase";
import { editRecord, type RecordReader } from "./syncMerge";
import { LEGACY_SYNC_TABLES, SYNC_MAX_ID_LENGTH, SYNC_TABLES } from "./syncProtocol";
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
  /** Local only, never sent: quarantined after rejection so it does not block other ops. */
  invalid?: string;
};
/** Values set on this computer when a first pull began, by table and local key. */
export type FirstContact = Partial<Record<SyncTable, Readonly<Record<string, object>>>>;
/** What is left to send of a change once `record` was read: nothing when both are the same. */
export type RebasedChange = { record: SyncRecord; value: SyncRecordValue | null };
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
  /** Tables that the Host advertised and this build knew when it last finished a pull. */
  supportedTables?: string[];
  firstContact?: FirstContact;
  /** That first pull has finished; its values are needed until the next capture. */
  firstContactRead?: true;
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
    // Older builds queued a long folder path as it is. No Host ever accepted such an id, and the
    // next capture queues the project under its short one.
    outbox: Array.isArray(raw.outbox)
      ? raw.outbox.filter((entry) => !(entry?.id?.length > SYNC_MAX_ID_LENGTH))
      : [],
    ...(typeof raw.environmentId === "string" ? { environmentId: raw.environmentId } : {}),
    ...(raw.supportsWorkspaceLayout === true ? { supportsWorkspaceLayout: true } : {}),
    ...(Array.isArray(raw.supportedTables)
      ? {
          supportedTables: raw.supportedTables.filter(
            (table): table is string => typeof table === "string" && table.length > 0,
          ),
        }
      : {}),
    ...(raw.firstContact ? { firstContact: raw.firstContact } : {}),
    ...(raw.firstContactRead ? { firstContactRead: true } : {}),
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
  "bycoda.sync.seenHiddenGroups:",
  "bycoda.sync.seenProjectKinds.v1:",
  "bycoda.sync.seenSessionAppearance.v1:",
  "bycoda.sync.heldSessionDeletions.v1:",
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
    outbox: state.outbox.map(({ invalid: _invalid, ...entry }) => ({ ...entry, baseRev: 0 })),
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
    outbox: state.outbox.map(({ invalid: _invalid, ...entry }) => ({ ...entry, baseRev: 0 })),
    environmentId,
  });
}

/** Remembers what was set here when a first pull began; an interrupted one keeps the earliest. */
export function rememberFirstContact(machineId: string, values: FirstContact): void {
  const state = load(machineId);
  if (!state.firstContact) save(machineId, { ...state, firstContact: values });
}

/** What was set here when the first pull began: `null` for nothing, `undefined` when not known. */
export function firstContactValue(
  machineId: string,
  table: SyncTable,
  localKey: string,
): object | null | undefined {
  const values = load(machineId).firstContact?.[table];
  return values && (values[localKey] ?? null);
}

/** Ends the first contact once its records are written and the joined values are queued. */
export function endFirstContact(machineId: string): void {
  const { firstContact: _values, firstContactRead, ...state } = load(machineId);
  if (firstContactRead) save(machineId, state);
}

/**
 * Queues a local edit. A record this peer has never shown us gets baseRev
 * 0; otherwise the last revision we saw for it. A second edit to the same
 * record before it is pushed keeps the *original* baseRev — it still
 * describes what the host last showed us, not what we last wrote. Queuing the
 * same value again as the owner's makes an automatic change theirs. `read` is
 * what this build keeps of the known record; what it does not keep stays there.
 */
export function queueLocalChange(
  machineId: string,
  table: SyncTable,
  id: string,
  local: SyncRecordValue | null,
  automatic = false,
  read?: RecordReader,
): void {
  const state = load(machineId);
  const key = recordKey(table, id);
  const value = editRecord(table, knownRecordValue(machineId, table, id), local, read);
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
    const { baseRev, value: queued, automatic: wasAutomatic, invalid } = state.outbox[index];
    const sameValue = canonicalJson(queued) === json;
    if (sameValue && (automatic || !wasAutomatic)) return;
    // Keeping the same value keeps any quarantine reason; a new value clears it so it retries.
    const next: OutboxEntry = {
      table,
      id,
      baseRev,
      value,
      ...(automatic ? { automatic } : {}),
      ...(sameValue && invalid ? { invalid } : {}),
    };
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

/** Every record the host is last known to hold or to have deleted (`null`), read once. */
export function knownRecordTables(machineId: string): Map<string, Map<string, unknown>> {
  const tables = new Map<string, Map<string, unknown>>();
  for (const [key, json] of Object.entries(load(machineId).recordValues)) {
    const table = key.slice(0, key.indexOf(":"));
    const records = tables.get(table) ?? new Map<string, unknown>();
    tables.set(table, records);
    try {
      records.set(key.slice(table.length + 1), JSON.parse(json));
    } catch {
      // Unreadable: the same as never seen, as for `knownRecordValue`.
    }
  }
  return tables;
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

/**
 * The value the Host holds once the unsent change to it arrives. That change, a removal too, is newer
 * than what the Host is known to hold, so an old look never comes back while it cannot be sent.
 */
export function newestRecordValue(machineId: string, table: SyncTable, id: string): unknown {
  const pending = pendingLocalChange(machineId, table, id);
  return pending ? pending.value : knownRecordValue(machineId, table, id);
}

export function takeOutbox(machineId: string): SyncOp[] {
  return load(machineId).outbox.map(({ table, id, baseRev, value }) => ({
    table,
    id,
    baseRev,
    value,
  }));
}

const retriedInThisRun = new Set<string>();

/** Sends refused changes again once per app start: the Host may have been updated since. */
export function retryInvalidOpsOnce(machineId: string): void {
  if (retriedInThisRun.has(machineId)) return;
  retriedInThisRun.add(machineId);
  const state = load(machineId);
  if (!state.outbox.some((entry) => entry.invalid)) return;
  state.outbox = withoutQuarantine(state.outbox);
  save(machineId, state);
}

function withoutQuarantine(outbox: readonly OutboxEntry[]): OutboxEntry[] {
  return outbox.map(({ invalid: _invalid, ...entry }) => entry);
}

/** Why the Host refuses changes that wait here, each reason once. */
export function refusedReasons(machineId: string): string[] {
  return [...new Set(load(machineId).outbox.flatMap((entry) => entry.invalid ?? []))];
}

/** Pending ops to send: refused ones wait for an edit, a Host with new tables or an app start. */
export function takePushableOutbox(machineId: string): SyncOp[] {
  return load(machineId)
    .outbox.filter((entry) => !entry.invalid)
    .map(({ table, id, baseRev, value }) => ({
      table,
      id,
      baseRev,
      value,
    }));
}

/** Quarantines rejected invalid ops whose value still matches what was sent, so one invalid op
 * cannot keep throwing or blocking unrelated ops on every sync cycle. */
export function markInvalidOps(
  machineId: string,
  entries: readonly { table: string; id: string; error: string }[],
  sent: readonly SyncOp[],
): boolean {
  if (!entries.length) return false;
  const state = load(machineId);
  const sentByKey = new Map(
    sent.map((op) => [recordKey(op.table, op.id), canonicalJson(op.value)]),
  );
  const reasons = new Map<string, string>();
  for (const entry of entries) {
    if (typeof entry.table === "string" && typeof entry.id === "string") {
      reasons.set(`${entry.table}:${entry.id}`, entry.error || "Invalid sync op");
    }
  }
  let changed = false;
  state.outbox = state.outbox.map((entry) => {
    const key = recordKey(entry.table, entry.id);
    const reason = reasons.get(key);
    const sentJson = sentByKey.get(key);
    if (!reason || sentJson === undefined || canonicalJson(entry.value) !== sentJson) return entry;
    if (entry.invalid === reason) return entry;
    changed = true;
    return { ...entry, invalid: reason };
  });
  if (changed) save(machineId, state);
  return changed;
}

/** Whether the peer's Host accepts records for `table`. Older Hosts omit `tables` on `sync.pull`. */
export function hostSupportsTable(machineId: string, table: SyncTable): boolean {
  if (LEGACY_SYNC_TABLES.has(table)) return true;
  const state = load(machineId);
  if (table === "workspaceLayout") {
    return (
      state.supportsWorkspaceLayout === true ||
      state.supportedTables?.includes("workspaceLayout") === true
    );
  }
  return state.supportedTables?.includes(table) === true;
}

/** Whether the Host offers a table whose earlier records this computer has never read. */
export function offersUnreadTables(
  machineId: string,
  tables: readonly string[] | undefined,
  workspaceLayout: boolean,
): boolean {
  return SYNC_TABLES.some(
    (table) =>
      !hostSupportsTable(machineId, table) &&
      (tables?.includes(table) || (workspaceLayout && table === "workspaceLayout")),
  );
}

/** Records a batch of records this peer just told us about: advances the
 * peer's revision watermark and each record's own last-known revision, and
 * in the same write puts the `rebased` unsent changes on top of them. */
export function markPulled(
  machineId: string,
  records: readonly SyncRecord[],
  page?: {
    rev: number;
    complete: boolean;
    supportsWorkspaceLayout?: boolean;
    supportedTables?: readonly string[];
  },
  rebased: readonly RebasedChange[] = [],
): boolean {
  const state = load(machineId);
  const previousRev = state.rev;
  const previouslyPulled = state.pulled;
  const previouslySupportedLayout = state.supportsWorkspaceLayout === true;
  const previousTables = state.supportedTables ? JSON.stringify(state.supportedTables) : "";
  for (const record of records) {
    state.recordRevs[recordKey(record.table, record.id)] = record.rev;
    state.recordValues[recordKey(record.table, record.id)] = canonicalJson(record.value);
    state.rev = Math.max(state.rev, record.rev);
  }
  if (rebased.length > 0) state.outbox = rebaseOutbox(state.outbox, rebased);
  if (page) state.rev = Math.max(state.rev, page.rev);
  if (page?.supportsWorkspaceLayout === true) state.supportsWorkspaceLayout = true;
  if (page?.supportsWorkspaceLayout === false) delete state.supportsWorkspaceLayout;
  let clearedInvalid = false;
  if (page?.supportedTables !== undefined) {
    const offered = new Set(page.supportedTables);
    const nextTables = SYNC_TABLES.filter((table) => offered.has(table));
    const nextTablesJson = JSON.stringify(nextTables);
    if (nextTablesJson !== previousTables) {
      state.supportedTables = nextTables;
      // An upgraded Host may now accept previously rejected ops.
      if (state.outbox.some((entry) => entry.invalid)) {
        state.outbox = withoutQuarantine(state.outbox);
        clearedInvalid = true;
      }
    }
  }
  let finishedFirstContact = false;
  if (page?.complete !== false) {
    state.pulled = true;
    if (state.firstContact && !state.firstContactRead) {
      state.firstContactRead = true;
      finishedFirstContact = true;
    }
  }
  const currentTables = state.supportedTables ? JSON.stringify(state.supportedTables) : "";
  if (
    !records.length &&
    !clearedInvalid &&
    !finishedFirstContact &&
    state.rev === previousRev &&
    state.pulled === previouslyPulled &&
    (state.supportsWorkspaceLayout === true) === previouslySupportedLayout &&
    currentTables === previousTables
  )
    return true;
  return save(machineId, state);
}

function rebaseOutbox(
  outbox: readonly OutboxEntry[],
  rebased: readonly RebasedChange[],
): OutboxEntry[] {
  const next = new Map(outbox.map((entry) => [recordKey(entry.table, entry.id), entry]));
  for (const { record, value } of rebased) {
    const { table, id, rev: baseRev } = record;
    const key = recordKey(table, id);
    const json = canonicalJson(value);
    if (json === canonicalJson(record.value)) {
      next.delete(key);
      continue;
    }
    const entry = next.get(key);
    const { invalid: _invalid, ...rest } = entry ?? {};
    // A quarantined change stays so only while its value is the one the Host refused.
    const kept = entry && canonicalJson(entry.value) === json ? entry : rest;
    next.set(key, { ...kept, table, id, baseRev, value });
  }
  return [...next.values()];
}

/**
 * Settles the applied part of a push: those ops update this peer's record
 * revisions and leave the outbox. Rejected ops stay queued with their old
 * revision until the pull that follows joins them with the host's values
 * (`settleRecords`); if that never finishes they are rejected again.
 */
export function applyPushResult(machineId: string, result: SyncPushResult, sent: SyncOp[]): void {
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
  state.outbox = [...pendingByKey.values()];
  save(machineId, state);
}
