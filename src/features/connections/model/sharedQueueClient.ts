import { t } from "../../../shared/i18n";
import { persistableQueue } from "../../sessions/public/queuePersistence";
import { cachedRemoteCapabilities, remoteRequest } from "./connections";
import {
  ATTACHMENT_OWNERSHIP_CAPABILITY,
  attachmentOwnerId,
  attachmentOwnershipScope,
  retireClosedAttachmentOwners,
  type AttachmentOwnership,
} from "./attachmentOwnership";
import { globalDesktopAttachmentInventory } from "./desktopAttachmentInventory";
import { uploadRemoteAttachments } from "./remoteAttachments";
import {
  leaseLive,
  mergeQueueChange,
  sameQueueValue,
  type DrainLease,
  type SharedQueue,
} from "./sharedQueue";
import { desktopInstanceId } from "./desktopInstance";
import {
  DurableStoreConflictError,
  durableClientStore,
  type DurableClientStore,
  type DurableVersion,
} from "./durableClientStore";
import { queuePayloads } from "./sharedQueuePayloads";
import {
  forgetRefusedRow,
  keepRefusedRow,
  nextQueueStep,
  queueRefusalReason,
  refusesQueueChange,
  showQueueRefusal,
  undoneNotice,
} from "./queueRefusal";
import type { RemoteQueue } from "./remoteQueue";
import { finishQueueAcknowledgement, type SendJournal } from "./sharedQueueAcknowledgement";

export type QueueTransport = <T>(method: string, params: Record<string, unknown>) => Promise<T>;
export const queueClientId = `remote:${crypto.randomUUID()}`;
/** One identity per desktop window, kept across restarts: a restarted app reclaims its queues. */
export const desktopQueueClientId = `desktop:${desktopInstanceId()}`;

/** The host's refusal of a change that competes with another computer's. */
const CHANGE_CONFLICT =
  /changed on another computer|order changed|state changed|being sent|Queued message ID/;
const isConflict = (error: unknown): boolean => CHANGE_CONFLICT.test(String(error));
/** The host's refusal of a claim made against an outdated queue revision. */
const CLAIM_RACE = /shared queue changed/i;
/** Another window holds the drain lease, or the lease moved on while asking. */
export const LEASE_HELD = /drain lease/i;
/** The host's refusal of a conversation it does not store: nothing was read or changed. */
const SESSION_UNKNOWN = /\bSession not found on this machine\b/;
const CLAIM_RACE_RETRIES = 3;
/** How many rows removed here are remembered, to recognize them when Undo adds them back. */
const MAX_REMOVED = 100;
/** A pasted payload the payload store refused stays inline in the saved record up to this size. */
const MAX_INLINE_PAYLOAD_CHARS = 512 * 1024;
/** How often an active editor renews its edit on the Host so it does not expire while open. */
export const QUEUE_EDIT_RENEW_MS = 30_000;
/** The host answered that it has no `sessions.queue.release`. */
let releaseUnsupported = false;
/** An older WebSocket Host's strict schema rejected the optional `editToken` field. */
const UNRECOGNIZED_EDIT_TOKEN = /unrecognized key.*editToken|editToken.*unrecognized/i;

/** What a merge compares of a queue: rows, status and the row being edited. */
const queueFields = (queue: RemoteQueue): RemoteQueue => ({
  messages: queue.messages,
  status: queue.status,
  editingId: queue.editingId,
});

/** Structural equality for JSON-shaped queue values without serialization or allocation. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let leftDefined = 0;
  for (const key in left) {
    if (!Object.prototype.hasOwnProperty.call(left, key)) continue;
    const value = left[key];
    if (value === undefined) continue;
    leftDefined++;
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!sameValue(value, right[key])) return false;
  }
  let rightDefined = 0;
  for (const key in right) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) continue;
    if (right[key] !== undefined) rightDefined++;
  }
  return leftDefined === rightDefined;
}

/**
 * Compares two shared queue snapshots while ignoring wire-only `hostTime`, which
 * advances on every Host read even when the queue itself did not change.
 */
function sameSharedQueue(a: SharedQueue, b: SharedQueue): boolean {
  if (a === b) return true;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let leftDefined = 0;
  for (const key in left) {
    if (key === "hostTime" || !Object.prototype.hasOwnProperty.call(left, key)) continue;
    const value = left[key];
    if (value === undefined) continue;
    leftDefined++;
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!sameValue(value, right[key])) return false;
  }
  let rightDefined = 0;
  for (const key in right) {
    if (key === "hostTime" || !Object.prototype.hasOwnProperty.call(right, key)) continue;
    if (right[key] !== undefined) rightDefined++;
  }
  return leftDefined === rightDefined;
}

/** Recognizes a removed row's text, or its files when it has none. */
const textKey = (row: RemoteQueue["messages"][number]): string =>
  row.text.trim() || JSON.stringify(row.attachments.map((file) => file.id));

/** One durable key of this client: its version, the last value queued for it, its last write. */
type DurableSlot = {
  key: string;
  version?: DurableVersion;
  queued?: string;
  last: Promise<void>;
};

export class SharedQueueClient {
  private base: SharedQueue = { messages: [], revision: 0 };
  private desired: RemoteQueue = this.base;
  private listeners = new Set<() => void>();
  private running?: Promise<void>;
  private syncGeneration = 0;
  private reading = false;
  private takeOwnership = false;
  /** Take the lease from a live holder (an explicit Resume), not only when it is free. */
  private takeover = false;
  /** The host grants leases (an older host names a permanent `consumer`). */
  private leased?: boolean;
  /** Host clock minus this clock, to judge a lease expiry. */
  private skew = 0;
  private conflict = false;
  private missing = false;
  private hasBaseline = false;
  /** Row id this client itself placed into edit mode, its per-open-editor identity, and last renewal time. */
  private localEditingId?: string;
  private localEditToken?: string;
  private localEditRegistered = false;
  private localEditRenewedAt = 0;
  /** Token of a local edit being closed, sent on the outgoing change so another open editor stays live. */
  private closingEditToken?: string;
  private editTokenUnsupported = false;
  private state: {
    queue: SharedQueue;
    loaded: boolean;
    error?: string;
    recovery?: string;
    /** The author of the row under recovery. Such a row is never sent again or kept. */
    recoveryAuthor?: SharedQueue["messages"][number]["author"];
    /** Why this window paused the queue itself (a conflicting edit), for the queue banner. */
    notice?: string;
  } = {
    queue: this.base,
    loaded: false,
  };
  private emittedAuthority?: {
    leased: boolean | undefined;
    dirty: boolean;
    holder: string | undefined;
    canDrain: boolean;
    canSendSelected: boolean;
    heldByOther: boolean;
  };
  private recordSavedBase?: SharedQueue;
  private notice?: string;
  /**
   * The unsent copy of each row whose change was refused and is not undone yet. Saved with the
   * change, so a later attempt uses the same copy and removes it if the Host takes the change.
   */
  private copies = new Map<string, string>();
  /** Rows added back by Undo. The Host may know them as an agent's, which clients can't see. */
  private restored = new Set<string>();
  private removedTexts = new Set<string>();
  /** The owner id of this queue's pasted payloads in the payload store. */
  private readonly storageKey: string;
  private readonly record: DurableSlot;
  private readonly journalSlot: DurableSlot;
  /** The unsettled send journal, mirrored in memory; this window is its only writer. */
  private journalState?: SendJournal;
  /** Serial chain of durable writes: each waits for the one before it. */
  private durableChain: Promise<void> = Promise.resolve();
  private durableLoad?: Promise<void>;
  private recovery?: string;
  private recoveryAuthor?: SharedQueue["messages"][number]["author"];
  private attachmentScope?: AttachmentOwnership;
  private recoveredAttachmentOwners = false;
  private recoveredSources: Record<string, string[]> = {};
  private attachmentWrites = Promise.resolve();
  /** Pasted payloads this client knows are in the payload store, so polling rewrites nothing. */
  private storedPayloads = new Set<string>();
  private payloadWrites = Promise.resolve();
  private payloadsLoading?: Promise<void>;
  /** Pasted payloads the payload store refused, kept inside the saved record instead. */
  private inlinePayloads = new Set<string>();
  private attachmentFingerprint?: string;
  private attachments() {
    if (!cachedRemoteCapabilities(this.environmentId)?.includes(ATTACHMENT_OWNERSHIP_CAPABILITY))
      return undefined;
    return (this.attachmentScope ??= attachmentOwnershipScope(
      this.machineId,
      this.environmentId,
      attachmentOwnerId("desktop-queue", this.sessionId),
      this.request,
    ));
  }
  constructor(
    readonly machineId: string,
    readonly environmentId: string,
    readonly sessionId: string,
    readonly clientId = queueClientId,
    private readonly request: QueueTransport = (method, params) =>
      remoteRequest(machineId, method, params),
    private readonly upload = uploadRemoteAttachments,
    private readonly store: DurableClientStore = durableClientStore("shared-queue.v3"),
    private readonly refused = {
      keep: keepRefusedRow,
      forget: forgetRefusedRow,
      show: showQueueRefusal,
    },
  ) {
    const desktop = clientId.startsWith("desktop:");
    // Every desktop window keeps its own saved queue and send journal: windows share
    // one origin, and a second window must not read the first one's pending edits.
    const tuple = JSON.stringify([environmentId, sessionId, desktop ? clientId : "remote"]);
    // shortcut: the payload store keys on these exact strings (the old record keys), kept as the owner id.
    this.storageKey = desktop
      ? `bycoda:shared-queue:v2:${tuple}`
      : `bycoda:shared-queue:v1:${tuple}`;
    this.record = { key: tuple, last: Promise.resolve() };
    this.journalSlot = { key: `${tuple}:send`, last: Promise.resolve() };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  hold(error: unknown) {
    this.emit(false, String(error).replace(/^Error: /, ""));
  }
  /**
   * A request of this queue has not answered in time. The queue stays loaded and its
   * request keeps running (a late answer is still applied, and clears this reason);
   * until then nothing counts the queue as settled, so nothing is sent from it.
   */
  noteStalled(message: string) {
    this.emit(this.state.loaded, message);
  }
  private authority(loaded: boolean, error?: string) {
    const dirty = this.dirty();
    const holder = this.holder();
    const settled = loaded && !error && !dirty && !this.base.claim;
    const canDrain =
      settled &&
      (this.leased
        ? this.mayHold() && holder === this.clientId
        : this.base.consumer === this.clientId);
    const canSendSelected = !this.leased
      ? canDrain
      : settled && (!holder || holder === this.clientId);
    const heldByOther = !!this.leased && !!holder && holder !== this.clientId;
    return {
      leased: this.leased,
      dirty,
      holder,
      canDrain,
      canSendSelected,
      heldByOther,
    };
  }
  private emit(loaded = this.state.loaded, error?: string) {
    if (this.desired.status !== "paused") this.notice = undefined;
    const prev = this.state;
    const nextError = error || undefined;
    const nextRecovery = this.recovery;
    const nextRecoveryAuthor =
      nextRecovery && this.recoveryAuthor ? this.recoveryAuthor : undefined;
    const nextNotice = this.notice && this.desired.status === "paused" ? this.notice : undefined;
    const nextQueue: SharedQueue =
      this.base === this.desired ? this.base : { ...this.base, ...this.fields(this.desired) };
    const sameQueue = sameSharedQueue(prev.queue, nextQueue);
    const nextAuthority = this.authority(loaded, nextError);
    const prevAuthority = this.emittedAuthority;
    const sameAuthority =
      !!prevAuthority &&
      prevAuthority.leased === nextAuthority.leased &&
      prevAuthority.dirty === nextAuthority.dirty &&
      prevAuthority.holder === nextAuthority.holder &&
      prevAuthority.canDrain === nextAuthority.canDrain &&
      prevAuthority.canSendSelected === nextAuthority.canSendSelected &&
      prevAuthority.heldByOther === nextAuthority.heldByOther;
    if (
      sameQueue &&
      sameAuthority &&
      prev.loaded === loaded &&
      prev.error === nextError &&
      prev.recovery === nextRecovery &&
      sameValue(prev.recoveryAuthor, nextRecoveryAuthor) &&
      prev.notice === nextNotice
    ) {
      return;
    }
    this.emittedAuthority = nextAuthority;
    this.state = {
      queue: sameQueue ? prev.queue : this.base === this.desired ? { ...this.base } : nextQueue,
      loaded,
      ...(nextError ? { error: nextError } : {}),
      recovery: nextRecovery,
      ...(nextRecoveryAuthor ? { recoveryAuthor: nextRecoveryAuthor } : {}),
      ...(nextNotice ? { notice: nextNotice } : {}),
    };
    this.listeners.forEach((listener) => listener());
  }
  private needsEditRegistration(): boolean {
    return (
      !!this.localEditingId &&
      !!this.localEditToken &&
      !this.localEditRegistered &&
      this.desired.editingId === this.localEditingId &&
      this.desired.messages.some((row) => row.id === this.localEditingId)
    );
  }
  private dirty() {
    if (this.takeOwnership || this.needsEditRegistration()) return true;
    if (this.base === this.desired) return false;
    return (
      this.base.status !== this.desired.status ||
      this.base.editingId !== this.desired.editingId ||
      !sameValue(this.base.messages, this.desired.messages)
    );
  }
  private fields(queue: RemoteQueue): RemoteQueue {
    return queueFields(queue);
  }
  /** A row still waiting for its pasted payload (saved with a marker, bytes not loaded yet). */
  private awaitsPayload = (file: RemoteQueue["messages"][number]["attachments"][number]) =>
    file.externalPayload === true && !file.data && !file.path && !file.missing;
  /**
   * Loads the pasted payloads saved outside localStorage back into the queue. A row
   * is marked missing only when the store answered and the payload is gone; a store
   * that cannot be read fails this call so nothing is uploaded without its bytes.
   */
  private async loadPayloads(): Promise<void> {
    // A marker-only row can arrive later (a restored legacy queue): look again until
    // none waits, sharing one read between callers.
    for (let round = 0; round < 3; round++) {
      if (!this.desired.messages.some((row) => row.attachments.some(this.awaitsPayload))) return;
      await (this.payloadsLoading ??= this.hydratePayloads().finally(() => {
        this.payloadsLoading = undefined;
      }));
    }
  }
  private async hydratePayloads(): Promise<void> {
    const wanted = this.desired.messages.flatMap((row) =>
      row.attachments.filter(this.awaitsPayload).map((file) => file.id),
    );
    if (!wanted.length) return;
    await this.payloadWrites;
    const found = await queuePayloads().read(this.storageKey, wanted);
    this.desired = {
      ...this.desired,
      messages: this.desired.messages.map((row) => ({
        ...row,
        attachments: row.attachments.map((file) => {
          if (!this.awaitsPayload(file)) return file;
          const data = found.get(file.id);
          return data
            ? { ...file, data, externalPayload: undefined }
            : { ...file, externalPayload: undefined, missing: true as const };
        }),
      })),
    };
    for (const id of found.keys()) this.storedPayloads.add(id);
    this.emit();
  }
  /**
   * Writes the pasted payloads of the saved queue to the payload store and drops the
   * ones this client wrote that no row refers to any more (sent, removed, or uploaded
   * to the host). It runs after the localStorage record, so a crash in between leaves
   * a marker whose payload never arrived: that row is marked missing on restore. A
   * store that refuses a small payload gets it back inline in the record instead.
   */
  private savePayloads() {
    const keep = new Set<string>();
    const fresh: [string, string][] = [];
    for (const row of this.desired.messages)
      for (const file of row.attachments) {
        if (file.path || file.missing || this.inlinePayloads.has(file.id)) continue;
        if (file.data) {
          keep.add(file.id);
          if (!this.storedPayloads.has(file.id)) fresh.push([file.id, file.data]);
        } else if (file.externalPayload) keep.add(file.id);
      }
    const stale = [...this.storedPayloads].filter((id) => !keep.has(id));
    if (!fresh.length && !stale.length) return;
    const owner = this.storageKey;
    this.payloadWrites = this.payloadWrites.then(async () => {
      // The record that names these payloads is durable first (a failed write never rejects here).
      await this.durableChain;
      const store = queuePayloads();
      try {
        for (const [id, data] of fresh) {
          await store.put(owner, id, data);
          this.storedPayloads.add(id);
        }
        // Only what this client wrote: panes of one origin can share a record key.
        if (stale.length) await store.remove(owner, stale);
        for (const id of stale) this.storedPayloads.delete(id);
      } catch (error) {
        const small = fresh.filter(
          ([id, data]) => !this.storedPayloads.has(id) && data.length <= MAX_INLINE_PAYLOAD_CHARS,
        );
        for (const [id] of small) this.inlinePayloads.add(id);
        try {
          if (!small.length) throw error;
          this.persist();
        } catch {
          this.emit(
            this.state.loaded,
            `Could not keep a pasted image of a queued message on this device: ${String(error).replace(/^Error: /, "")}`,
          );
        }
      }
    });
  }
  /** Reads the saved record and send journal once; the queue is not loaded before this. */
  private loadDurable(): Promise<void> {
    return (this.durableLoad ??= this.readDurable().catch((error) => {
      this.durableLoad = undefined;
      throw error;
    }));
  }
  private async readDurable(): Promise<void> {
    const [stored, journal] = await Promise.all([
      this.store.read<{
        base: SharedQueue;
        desired: RemoteQueue;
        takeOwnership?: boolean;
        copies?: [string, string][];
        restored?: string[];
      }>(this.record.key),
      this.store.read<SendJournal>(this.journalSlot.key),
    ]);
    this.record.version = stored?.version;
    this.journalSlot.version = journal?.version;
    // What is stored is what was last written: an absent key counts as a written delete.
    this.journalSlot.queued = journal ? JSON.stringify(journal.value) : "null";
    this.record.queued = stored ? JSON.stringify(stored.value) : "null";
    if (journal) this.journalState = journal.value;
    const value = stored?.value;
    if (!value) return;
    if (Array.isArray(value.base?.messages) && Array.isArray(value.desired?.messages)) {
      this.base = value.base;
      this.hasBaseline = true;
      // No UI edit dialog survives a process restart: never push a stale local edit mark on startup.
      this.desired =
        value.desired.editingId !== value.base.editingId
          ? { ...value.desired, editingId: value.base.editingId }
          : value.desired;
      this.takeOwnership = !!value.takeOwnership;
      this.copies = new Map(value.copies);
      this.restored = new Set(value.restored);
      this.state = { queue: { ...this.base, ...this.fields(this.desired) }, loaded: false };
      this.emittedAuthority = undefined;
      this.recordSavedBase = undefined;
    }
  }
  /**
   * Queues one durable write behind the earlier ones. A value equal to the last one
   * queued writes nothing (every native write syncs to disk and tells all windows), and
   * returns the earlier write so a caller still waits for it.
   */
  private write(slot: DurableSlot, value: unknown): Promise<void> {
    const serial = value === null ? "null" : JSON.stringify(value);
    if (serial === slot.queued) return slot.last;
    slot.queued = serial;
    const step = this.durableChain.then(async () => {
      try {
        try {
          slot.version = await this.store.write(slot.key, value, slot.version);
        } catch (error) {
          if (!(error instanceof DurableStoreConflictError)) throw error;
          // Another pane of this origin shares the key: the last writer wins, as before.
          slot.version = (await this.store.read(slot.key))?.version;
          slot.version = await this.store.write(slot.key, value, slot.version);
        }
      } catch (error) {
        // Forget the value so the next persist or sync writes it again.
        if (slot.queued === serial) slot.queued = undefined;
        throw error;
      }
    });
    this.durableChain = step.catch(() => {});
    slot.last = step;
    return step;
  }
  /**
   * The saved record is also the baseline a restarted window diffs its saved transcript
   * against (which rows were consumed, which are new), so it is kept once written, not
   * deleted when it matches the host. Only changes are written.
   * shortcut: only clean records of dead hidden windows are pruned (`pruneDeadWindowQueues`);
   * records of conversations that are gone stay, add a delete when a session is removed.
   */
  private recordValue(): unknown {
    // Pasted bytes never go into the record: it keeps a marker for them.
    const desiredRows = this.desired.messages.map((row) => ({
      ...row,
      attachments: row.attachments.map((file) =>
        file.data && !file.path && !this.inlinePayloads.has(file.id)
          ? { ...file, data: undefined, externalPayload: true as const }
          : file,
      ),
    }));
    return {
      // The host's copy needs no attachment bytes or previews: only what a merge compares.
      base: {
        // The lease, its expiry and the host clock change on every reply and are learned again
        // from the first one after a restart; keeping them would make every poll a write.
        ...this.base,
        drain: undefined,
        hostTime: undefined,
        leased: undefined,
        messages: (persistableQueue(this.base.messages) ?? []).map((row) => ({
          ...row,
          attachments: row.attachments.map(({ data: _data, ...file }) => file),
        })),
      },
      desired: {
        ...this.fields(this.desired),
        messages: persistableQueue(desiredRows) ?? [],
      },
      takeOwnership: this.takeOwnership,
      ...(this.copies.size ? { copies: [...this.copies] } : {}),
      ...(this.restored.size ? { restored: [...this.restored] } : {}),
    };
  }
  /** Writes the record now; resolves when it (and every earlier write) is durable. */
  private saveRecord(): Promise<void> {
    const savedBase =
      this.base === this.desired &&
      !this.takeOwnership &&
      !this.copies.size &&
      !this.restored.size &&
      !this.inlinePayloads.size
        ? this.base
        : undefined;
    const write = this.write(this.record, this.recordValue());
    this.recordSavedBase = savedBase;
    return write.catch((error) => {
      if (this.recordSavedBase === savedBase) this.recordSavedBase = undefined;
      throw new Error(`Could not save the queued message: ${String(error)}`, { cause: error });
    });
  }
  /** Write-behind: a failed write holds the queue with its reason, and the next sync retries it. */
  private persistRecord() {
    void this.saveRecord().catch((error) =>
      this.emit(this.state.loaded, String(error).replace(/^Error: /, "")),
    );
  }
  /**
   * `strict` (the journal before a claim request): memory changes only once the write is
   * durable, so a failure leaves no send that never started. Otherwise the verdict is known
   * and kept in memory first, so a failed write cannot turn it back into "unknown".
   */
  private async setJournal(value: SendJournal, strict = false): Promise<void> {
    if (!strict) this.journalState = value;
    await this.write(this.journalSlot, value);
    this.journalState = value;
    this.persistRecord();
  }
  /** A settled send leaves no journal. A failed delete only means a replay of a settled send. */
  private async clearJournal(): Promise<void> {
    this.journalState = undefined;
    this.persistRecord();
    // A failed delete is retried by the next sync (see `flushJournal`).
    await this.write(this.journalSlot, null).catch(() => {});
  }
  /** Retries a journal write or delete that failed: the slot forgets its value on failure. */
  private async flushJournal(): Promise<void> {
    if (this.journalSlot.queued !== undefined) return;
    await this.write(this.journalSlot, this.journalState ?? null).catch(() => {});
  }
  private persist(skipRecord = false) {
    if (!skipRecord) this.persistRecord();
    this.hasBaseline = true;
    this.savePayloads();
    if (this.attachmentScope) {
      const scope = this.attachmentScope;
      const savedSources = {
        queue: this.desired.messages.flatMap((row) => row.attachments.map((file) => file.id)),
        cache: this.base.messages.flatMap((row) => row.attachments.map((file) => file.id)),
      };
      this.attachmentWrites = this.attachmentWrites
        .catch(() => {})
        .then(async () => {
          const fingerprint = JSON.stringify(
            Object.values(savedSources).map((ids) => [...new Set(ids)].sort()),
          );
          if (
            this.attachmentFingerprint === fingerprint &&
            !Object.values(this.recoveredSources).some((ids) => ids.length)
          ) {
            await scope.retry();
            return;
          }
          if (
            !this.recoveredAttachmentOwners ||
            Object.values(this.recoveredSources).some((ids) => ids.length)
          ) {
            let inventory: Record<string, string[]> | undefined;
            const readInventory = async () => {
              if (inventory) return inventory;
              const global = await globalDesktopAttachmentInventory(
                this.sessionId,
                this.environmentId,
              );
              inventory = Object.fromEntries(
                Object.entries(global).map(([key, ids]) => [`recovered:${key}`, ids]),
              );
              return inventory;
            };
            if (!this.recoveredAttachmentOwners) {
              await retireClosedAttachmentOwners(
                this.machineId,
                this.environmentId,
                scope,
                readInventory,
                this.request,
              );
            }
            // Recovered sources only ever shrink: keep the ids this ledger already adopted
            // that some durable reference still needs, never newer global references.
            const adopted = await scope.sourceIds((source) => source.startsWith("recovered:"));
            const recovered = adopted.size ? await readInventory() : {};
            this.recoveredSources = Object.fromEntries(
              Object.entries(recovered).map(([key, ids]) => [
                key,
                ids.filter((id) => adopted.has(id)),
              ]),
            );
            this.recoveredAttachmentOwners = true;
          }
          await scope.reconcileDurable({ ...savedSources, ...this.recoveredSources });
          this.attachmentFingerprint = fingerprint;
        });
      void this.attachmentWrites.catch(() => {});
    }
  }
  /** Registers an open edit dialog in this client instance with a fresh ephemeral edit identity. */
  beginLocalEdit(id: string): void {
    if (this.localEditingId === id && this.localEditToken) return;
    this.localEditingId = id;
    this.localEditToken = crypto.randomUUID();
    this.localEditRegistered = false;
    this.localEditRenewedAt = Date.now();
    this.closingEditToken = undefined;
    if (this.state.loaded && !this.conflict && !this.base.claim) {
      if (this.desired.editingId !== id) this.desired = { ...this.desired, editingId: id };
      this.emit();
      void this.sync().catch(() => {});
    }
  }
  /** Ends this client instance's open edit dialog, carrying its token once so other editors stay live. */
  endLocalEdit(id?: string): void {
    if (!this.localEditingId || (id && this.localEditingId !== id)) return;
    if (this.localEditToken && this.localEditRegistered) {
      this.closingEditToken = this.localEditToken;
    }
    this.localEditingId = undefined;
    this.localEditToken = undefined;
    this.localEditRegistered = false;
    this.localEditRenewedAt = 0;
  }
  update(change: (queue: RemoteQueue) => RemoteQueue, takeOwnership = false): boolean {
    if (!this.state.loaded || this.conflict || this.base.claim) return false;
    const before = this.desired;
    this.desired = change(before);
    if (this.desired.editingId && this.desired.editingId !== before.editingId) {
      if (this.localEditingId !== this.desired.editingId || !this.localEditToken) {
        this.localEditingId = this.desired.editingId;
        this.localEditToken = crypto.randomUUID();
        this.localEditRegistered = false;
        this.localEditRenewedAt = Date.now();
        this.closingEditToken = undefined;
      }
    } else if (
      !this.desired.editingId &&
      before.editingId &&
      this.localEditingId === before.editingId
    ) {
      this.endLocalEdit(before.editingId);
    }
    this.trackRows(before);
    if (takeOwnership) this.takeover = true;
    this.takeOwnership ||=
      takeOwnership || (this.mayHold() && !this.holder() && !!this.desired.messages.length);
    // Write-behind: the row is accepted now; a failed write holds the queue with its reason.
    this.persist();
    this.emit();
    void this.sync().catch(() => {});
    return true;
  }
  /** Notes which rows the owner removed and which ones Undo added back. */
  private trackRows(before: RemoteQueue): void {
    const rows = this.desired.messages;
    for (const row of before.messages) {
      if (row.author || rows.some(({ id }) => id === row.id)) continue;
      const key = textKey(row);
      this.removedTexts.delete(key);
      this.removedTexts.add(key);
      if (this.removedTexts.size > MAX_REMOVED)
        for (const oldest of [...this.removedTexts].slice(0, -MAX_REMOVED))
          this.removedTexts.delete(oldest);
      // Its copy is the only one left, so it stays in the unsent messages.
      this.copies.delete(row.id);
      this.restored.delete(row.id);
    }
    for (const row of rows)
      if (
        !row.author &&
        !before.messages.some(({ id }) => id === row.id) &&
        this.removedTexts.has(textKey(row))
      )
        this.restored.add(row.id);
  }
  /**
   * Call this when the Host has this window's whole queue. Any copy left is of a change it took
   * after all. A failed removal is tried again by the next sync.
   */
  private async forgetCopies(): Promise<void> {
    for (const [rowId, commandId] of Array.from(this.copies))
      try {
        await this.refused.forget(this.environmentId, commandId);
        this.copies.delete(rowId);
        this.persistRecord();
      } catch (error) {
        console.warn("The copy of a queued message could not be removed", error);
      }
  }
  /** A desktop can change while a poll is in flight. Preserve its delta before painting the host result. */
  mergeLocal(before: RemoteQueue, after: RemoteQueue, takeOwnership = false): boolean {
    const canonical = (queue: RemoteQueue): RemoteQueue => ({
      ...queue,
      messages: queue.messages.map((row) => ({
        ...row,
        attachments: row.attachments.map((file) => {
          const shared = this.desired.messages
            .find((entry) => entry.id === row.id)
            ?.attachments.find((entry) => entry.id === file.id);
          return shared?.hostEnvironmentId
            ? {
                ...file,
                path: shared.path,
                hostEnvironmentId: shared.hostEnvironmentId,
                data: undefined,
                previewUrl: undefined,
                missing: undefined,
              }
            : file;
        }),
      })),
    });
    try {
      return this.update(
        (queue) =>
          mergeQueueChange(
            { ...this.base, ...queue },
            { before: canonical(before), after: canonical(after) },
          ),
        takeOwnership,
      );
    } catch (error) {
      const changed = after.messages.filter(
        // A row with an author is the Host's, so it takes no new copy of one.
        (row) =>
          !row.author &&
          !sameQueueValue(
            before.messages.find((entry) => entry.id === row.id),
            row,
          ),
      );
      this.desired = {
        ...this.desired,
        messages: [
          ...this.desired.messages,
          ...changed.map((row) => ({ ...row, id: crypto.randomUUID() })),
        ],
        status: "paused",
        editingId: undefined,
      };
      this.conflict = true;
      this.notice = t(
        "Another computer changed a queued message you also changed. Your version was kept as a new message.",
      );
      this.persist();
      this.emit(true, String(error).replace(/^Error: /, ""));
      return true;
    }
  }
  /**
   * The host does not store this conversation, so it keeps no queue for it: the
   * conversation's own queue is all there is. Never with a send journal, whose
   * claim still has an outcome to settle.
   */
  absent(): boolean {
    return this.missing;
  }
  async initialize(legacy?: RemoteQueue): Promise<void> {
    this.missing = false;
    try {
      await this.loadDurable();
      // A store that cannot be read fails again where a row is uploaded, with the reason shown.
      await this.loadPayloads().catch(() => {});
      await this.recoverAcknowledgement();
      let fetched = false;
      if (!this.dirty()) {
        const previous = this.hasBaseline ? this.base : undefined;
        const value = await this.call<SharedQueue>("get");
        fetched = true;
        this.base = value;
        this.desired = value;
        if (this.localEditingId && value.editingId !== this.localEditingId) {
          this.localEditingId = undefined;
          this.localEditToken = undefined;
          this.localEditRegistered = false;
        }
        // A nonzero revision includes an empty, previously consumed queue.
        // Old device backups must never resurrect those messages.
        if (!value.revision && legacy?.messages.length) {
          this.desired = { ...legacy, status: legacy.status ?? "paused" };
          this.takeOwnership = true;
          this.persist();
        } else if (previous && legacy && this.clientId.startsWith("desktop:")) {
          this.emit(true);
          // The saved transcript is not a delivery decision. A stale or missing
          // desktop row must not clear a hold recorded by the Host.
          const messages = [...legacy.messages];
          for (const [index, held] of value.messages.entries()) {
            if (!held.deliveryUnknown) continue;
            const local = messages.findIndex((row) => row.id === held.id);
            if (local < 0) messages.splice(index, 0, held);
            else messages[local] = held;
          }
          this.mergeLocal(
            { ...previous, status: value.status, editingId: value.editingId },
            {
              messages,
              status: value.status ?? legacy.status,
              editingId: value.editingId,
            },
          );
        }
      }
      if (fetched && !this.dirty() && !this.conflict && !this.journal()) {
        // The Host just answered `sessions.queue.get` and nothing local needs pushing:
        // settle ownership and persistence directly instead of issuing a second read.
        if (this.leased && this.mayHold() && this.wantsLease(this.base))
          this.base = this.desired = await this.acquire(this.base, false);
        this.restored.clear();
        this.persist();
        this.emit(true);
        await this.forgetCopies();
      } else {
        this.emit(true);
        await this.sync();
      }
    } catch (error) {
      const message = String(error).replace(/^Error: /, "");
      this.missing = SESSION_UNKNOWN.test(message) && !this.journal();
      this.emit(this.state.loaded, message);
    }
  }
  private async call<T>(
    action: string,
    params: Record<string, unknown> = {},
    current = () => true,
  ): Promise<T> {
    const scope = this.attachments();
    const claimId = scope ? await scope.cacheClaimId() : undefined;
    const send = (payload: Record<string, unknown>) =>
      this.request<T>(`sessions.queue.${action}`, {
        sessionId: this.sessionId,
        clientId: this.clientId,
        leaseAware: true,
        ...(scope ? { ownerId: scope.ownerId, claimId } : {}),
        ...payload,
      });
    let payload = params;
    if (this.editTokenUnsupported && "editToken" in payload) {
      const { editToken: _ignored, ...rest } = payload;
      payload = rest;
    }
    let result: T;
    try {
      result = await send(payload);
    } catch (error) {
      if ("editToken" in payload && UNRECOGNIZED_EDIT_TOKEN.test(String(error))) {
        this.editTokenUnsupported = true;
        const { editToken: _ignored, ...rest } = payload;
        result = await send(rest).catch((retryError) => {
          this.attachmentFingerprint = undefined;
          throw retryError;
        });
      } else {
        this.attachmentFingerprint = undefined;
        throw error;
      }
    }
    this.learn(result);
    if (!current()) {
      if (scope) {
        // The host may have exported attachment claims with this old view.
        // Reconcile those against the current durable inventory, never adopt
        // the stale view as the current cache source.
        this.attachmentFingerprint = undefined;
        this.persist();
      }
      return result;
    }
    if (scope && claimId) {
      try {
        await scope.adoptClaimed(
          "cache",
          (result as SharedQueue).messages.flatMap((row) => row.attachments.map((file) => file.id)),
          claimId,
        );
      } catch (error) {
        // The queue read succeeded: a ledger that cannot be saved must not fail it. The next
        // persist reconciles the ledger again; an upload that needs a claim still fails visibly.
        this.attachmentFingerprint = undefined;
        console.warn("Could not record the queue's attachment claims", error);
      }
    }
    return result;
  }
  private async wire(queue: RemoteQueue): Promise<RemoteQueue> {
    const messages = [];
    for (const row of queue.messages) {
      // Never upload a row without the pasted bytes its marker stands for.
      if (row.attachments.some(this.awaitsPayload))
        throw new Error("A pasted image of a queued message is still loading.");
      const refs = await this.upload(this.machineId, row.attachments, {
        ownership: this.attachments(),
        ownershipSource: `queue-upload:${row.id}`,
        environmentId: this.environmentId,
        resumable: true,
      });
      messages.push({
        ...row,
        attachments: refs.map((file) => ({
          ...file,
          hostEnvironmentId: this.environmentId,
          externalPayload: undefined,
        })),
      });
    }
    return { ...this.fields(queue), messages };
  }
  async sync(interactive = false): Promise<void> {
    // Only a background read may be overtaken. Writes and acknowledgement
    // recovery must finish before another operation can touch the queue.
    if (this.running && !(interactive && this.reading)) return this.running;
    const generation = ++this.syncGeneration;
    const current = () => generation === this.syncGeneration;
    this.reading = false;
    const task = async () => {
      try {
        await this.loadDurable();
        await this.flushJournal();
        await this.recoverAcknowledgement();
        // A conflict is not a place to stay: this window's competing edits are kept
        // as new messages, the queue pauses with the reason shown, and syncing goes on.
        if (this.conflict) await this.resolveConflict();
        for (;;) {
          while (this.dirty()) {
            await this.loadPayloads();
            // Persist first: nothing reaches the host before the record that can resend it is
            // durable. A failed write stops here with its reason and is retried by the next sync.
            await this.saveRecord();
            const sent = this.desired;
            const ownership = this.takeOwnership;
            const registerEdit = this.needsEditRegistration();
            const wired = await this.wire(sent);
            const after =
              registerEdit && this.localEditingId && wired.editingId !== this.localEditingId
                ? { ...wired, editingId: this.localEditingId }
                : wired;
            const takeover = this.takeover;
            const previousEditingId = this.base.editingId;
            const editTokenToSend =
              after.editingId && after.editingId === this.localEditingId && this.localEditToken
                ? this.localEditToken
                : !after.editingId && this.closingEditToken
                  ? this.closingEditToken
                  : undefined;
            let value: SharedQueue;
            try {
              value =
                this.leased &&
                !registerEdit &&
                !this.closingEditToken &&
                sameQueueValue(this.fields(this.base), this.fields(after))
                  ? this.base // only the lease is wanted
                  : await this.call<SharedQueue>("change", {
                      before: this.fields(this.base),
                      after,
                      takeOwnership: ownership,
                      ...(editTokenToSend ? { editToken: editTokenToSend } : {}),
                    });
            } catch (error) {
              if (!refusesQueueChange(error) || isConflict(error)) throw error;
              if (!(await this.dropRefusedChange())) throw error;
              continue;
            }
            if (editTokenToSend && editTokenToSend === this.closingEditToken)
              this.closingEditToken = undefined;
            this.trackLocalEdit(previousEditingId, after.editingId, value.editingId);
            if (ownership && this.leased && this.mayHold())
              value = await this.acquire(value, takeover);
            // Edits made while the request was in flight are applied after its result.
            const pending = {
              before: after,
              after: this.desired === sent ? after : await this.wire(this.desired),
            };
            this.desired = mergeQueueChange(value, pending);
            this.base = value;
            if (ownership) this.takeOwnership = false;
            if (takeover) this.takeover = false;
            for (const row of after.messages)
              this.attachmentScope?.finishJob(`queue-upload:${row.id}`);
            this.persist();
            this.emit(true);
          }
          const before = this.base;
          this.reading = !interactive;
          const activeEditToken =
            this.localEditingId &&
            this.localEditToken &&
            this.localEditRegistered &&
            this.base.editingId === this.localEditingId
              ? this.localEditToken
              : undefined;
          const value = await this.call<SharedQueue>(
            "get",
            activeEditToken ? { editToken: activeEditToken } : {},
            () => {
              if (!current()) return false;
              this.reading = false;
              return true;
            },
          );
          if (!current()) return;
          this.reading = false;
          if (this.dirty()) {
            this.desired = mergeQueueChange(value, { before, after: this.desired });
            this.base = value;
            if (this.localEditingId) {
              if (value.editingId === this.localEditingId) this.localEditRenewedAt = Date.now();
              else {
                this.localEditingId = undefined;
                this.localEditToken = undefined;
                this.localEditRegistered = false;
              }
            }
            continue;
          }
          const cleanBefore = this.base === this.desired ? before : undefined;
          this.base = value;
          this.desired = value;
          if (this.localEditingId) {
            if (value.editingId === this.localEditingId) this.localEditRenewedAt = Date.now();
            else {
              this.localEditingId = undefined;
              this.localEditToken = undefined;
              this.localEditRegistered = false;
            }
          }
          // Work waits and nobody holds the queue: this desktop takes the lease
          // so it, not the host, drains. A live holder is left alone.
          if (this.leased && this.mayHold() && this.wantsLease(value))
            this.base = this.desired = await this.acquire(value, false);
          const hadRestored = this.restored.size > 0;
          this.restored.clear();
          const recordUnchanged =
            !!cleanBefore &&
            !hadRestored &&
            this.recordSavedBase === cleanBefore &&
            this.record.queued !== undefined &&
            !this.takeOwnership &&
            !this.copies.size &&
            !this.inlinePayloads.size &&
            sameSharedQueue(cleanBefore, this.base);
          if (recordUnchanged) this.recordSavedBase = this.base;
          this.persist(recordUnchanged);
          this.emit(true);
          await this.forgetCopies();
          break;
        }
      } catch (error) {
        if (!current()) return;
        const message = String(error).replace(/^Error: /, "");
        this.conflict = isConflict(error);
        this.emit(this.state.loaded, message);
        throw error;
      }
    };
    this.running = task().finally(() => {
      if (current()) {
        this.running = undefined;
        this.reading = false;
      }
    });
    return this.running;
  }
  /**
   * The Host refused this window's changes as a whole. Sending them again would block everything
   * after them, also after a restart, so each goes out on its own and only a refused one is
   * undone. The owner's text in it is saved first. An unclear answer undoes nothing. A queue that
   * runs is paused before its rows change, and stays paused when such a change is undone. Returns
   * false when no single change is left that could explain the refusal.
   */
  private async dropRefusedChange(): Promise<boolean> {
    // This answer also shows that the connection and sign-in work: the change was refused.
    const fresh = await this.call<SharedQueue>("get");
    this.desired = mergeQueueChange(fresh, { before: this.base, after: this.desired });
    this.base = fresh;
    let progress = false;
    for (;;) {
      await this.loadPayloads();
      await this.saveRecord();
      const sent = this.desired;
      const target = await this.wire(sent);
      const before = this.fields(this.base);
      const step = nextQueueStep(before, target);
      if (!step) break;
      progress = true;
      let value: SharedQueue;
      const stepEditToken =
        step.after.editingId && step.after.editingId === this.localEditingId && this.localEditToken
          ? this.localEditToken
          : undefined;
      try {
        value = await this.call<SharedQueue>("change", {
          before,
          after: step.after,
          takeOwnership: false,
          ...(stepEditToken ? { editToken: stepEditToken } : {}),
        });
      } catch (error) {
        if (!step.undo || !refusesQueueChange(error) || isConflict(error)) throw error;
        const reason = queueRefusalReason(error);
        // The local row still has its files. The uploaded copies belong to the refused change.
        const row = step.ownerRow && sent.messages.find(({ id }) => id === step.ownerRow?.id);
        if (row) {
          const edited = before.messages.some(({ id }) => id === row.id);
          const commandId = this.copies.get(row.id) ?? (edited ? crypto.randomUUID() : row.id);
          this.copies.set(row.id, commandId);
          // Its id first, so a restart finds the copy again.
          await this.saveRecord();
          await this.refused.keep(this.environmentId, this.sessionId, row, {
            commandId,
            reason,
            ...(this.restored.has(row.id) ? { agentText: true as const } : {}),
          });
        }
        // Changed again meanwhile: the newer change is tried first.
        if (this.desired !== sent) continue;
        this.desired = step.undo(sent);
        if (this.localEditingId && this.desired.editingId !== this.localEditingId) {
          this.localEditingId = undefined;
          this.localEditToken = undefined;
          this.localEditRegistered = false;
        }
        if (step.holds) this.notice = undoneNotice(reason);
        // The copy is all that is left of the change. It is saved together with the undo.
        if (row) this.copies.delete(row.id);
        if (row) this.attachmentScope?.finishJob(`queue-upload:${row.id}`);
        this.persist();
        this.emit(true);
        this.refused.show(this.sessionId, reason, !!row);
        continue;
      }
      const pending = {
        before: step.after,
        after: this.desired === sent ? target : await this.wire(this.desired),
      };
      this.desired = mergeQueueChange(value, pending);
      this.base = value;
      this.trackLocalEdit(before.editingId, step.after.editingId, value.editingId);
      for (const row of step.after.messages)
        this.attachmentScope?.finishJob(`queue-upload:${row.id}`);
      this.persist();
      this.emit(true);
    }
    return progress || !this.dirty() || this.leased === true;
  }
  async retry(): Promise<void> {
    if (this.running) {
      try {
        await this.sync(true);
        return;
      } catch {}
    }
    if (this.conflict) await this.resolveConflict();
    this.emit(true);
    await this.sync(true);
  }
  /**
   * Another computer changed a row this window also changed. The host copy wins
   * for every row; what this window changed on its own is kept as a new message,
   * and the queue pauses so nothing is sent until the owner has looked. The
   * reason is shown with the pause.
   */
  private async resolveConflict(): Promise<void> {
    const value = await this.call<SharedQueue>("get");
    // A dropped connection can lose the reply of a write the host did apply: the
    // retry then looks like a conflict, but the host already holds exactly this
    // window's queue. Nothing was changed by anyone else, so nothing is paused.
    // Compared by what the upload keeps (ids, order, text, status), not by the local
    // bytes or previews that the host copy replaces with its own file reference.
    const shape = (queue: RemoteQueue) => ({
      ...this.fields(queue),
      messages: queue.messages.map((row) => ({
        ...row,
        attachments: row.attachments.map((file) => file.id),
      })),
    });
    if (sameQueueValue(shape(value), shape(this.desired))) {
      this.base = value;
      this.desired = value;
      this.conflict = false;
      this.persist();
      this.emit(true);
      return;
    }
    const kept: typeof value.messages = [];
    let duplicated = false;
    for (const row of this.desired.messages) {
      // The Host's copy of a row with an author always wins. It takes no new one.
      if (row.author) continue;
      const before = this.base.messages.find((old) => old.id === row.id);
      const remote = value.messages.find((old) => old.id === row.id);
      if (!before && !remote) kept.push(row); // new here, not yet sent
      else if (sameQueueValue(remote, row) || (before && sameQueueValue(before, row))) continue;
      else {
        const id = crypto.randomUUID();
        const copy = this.copies.get(row.id);
        if (copy) this.copies.set(id, copy);
        this.copies.delete(row.id);
        if (this.restored.has(row.id)) this.restored.add(id);
        kept.push({ ...row, id });
        duplicated = true;
      }
    }
    this.base = value;
    this.desired = {
      ...value,
      messages: [...value.messages, ...kept],
      status: "paused",
      editingId: undefined,
    };
    this.localEditingId = undefined;
    this.localEditToken = undefined;
    this.localEditRegistered = false;
    this.conflict = false;
    this.notice = duplicated
      ? t(
          "Another computer changed a queued message you also changed. Your version was kept as a new message.",
        )
      : t("Another computer changed the queue. Check it, then resume.");
    this.persist();
    this.emit(true);
  }
  /** The owner pressed Stop: with a send still unsettled, the queue pauses once it settles. */
  noteStop(): void {
    const prior = this.journal();
    if (!prior || prior.stopped) return;
    this.journalState = { ...prior, stopped: true };
    void this.write(this.journalSlot, this.journalState).catch((error) =>
      this.emit(this.state.loaded, String(error).replace(/^Error: /, "")),
    );
  }
  /**
   * An explicit "Take over": this window becomes the drainer even though another
   * window's lease is still live (a new epoch fences the old holder). Nothing in
   * the queue changes.
   */
  async takeOver(): Promise<void> {
    await this.retry();
    if (!this.update((queue) => queue, true))
      throw new Error(this.state.error ?? "The queue is being sent elsewhere. Wait and try again.");
    await this.sync(true);
    if (!this.canDrain())
      throw new Error(this.state.error ?? "The queue could not be taken over. Try again.");
  }
  /** Whether this client may send the head now: it holds the drain lease. */
  canDrain(): boolean {
    return (
      this.settled() &&
      (this.leased
        ? this.mayHold() && this.holder() === this.clientId
        : this.base.consumer === this.clientId)
    );
  }
  /** A row the person picked to send now: allowed unless another window holds the queue. */
  canSendSelected(): boolean {
    if (!this.leased) return this.canDrain();
    const holder = this.holder();
    return this.settled() && (!holder || holder === this.clientId);
  }
  private settled(): boolean {
    return this.state.loaded && !this.state.error && !this.dirty() && !this.base.claim;
  }
  /** Only a desktop window holds the drain lease; other computers edit and the host drains. */
  private mayHold(): boolean {
    return this.leased === false || this.clientId.startsWith("desktop:");
  }
  /** Who drains this queue now: the live lease holder (an older host: its consumer). */
  holder(): string | undefined {
    if (!this.leased) return this.base.consumer;
    return leaseLive(this.base.drain, Date.now(), this.skew) ? this.base.drain!.holder : undefined;
  }
  /** The queue is sent without this client: a desktop window or the home host drains it. */
  hostDrains(): boolean {
    return !!this.leased && !this.mayHold();
  }
  /** Another window holds the queue's drain lease right now. */
  heldByOther(): boolean {
    const holder = this.holder();
    return !!this.leased && !!holder && holder !== this.clientId;
  }
  /** When (this clock) another window's live lease on a queue that waits to be sent
   * runs out: the moment this window may take the queue over. */
  foreignLeaseEnds(): number | undefined {
    const drain = this.base.drain;
    if (
      !this.leased ||
      !drain ||
      drain.holder === this.clientId ||
      !this.mayHold() ||
      this.base.status !== "active" ||
      !this.base.messages.length
    )
      return undefined;
    const at = drain.expiresAt - this.skew;
    return at > Date.now() ? at : undefined;
  }
  /** A local mirror waiting for Host history should leave a free lease to the Host. */
  allowAutomaticLease = () => true;

  private wantsLease(queue: SharedQueue): boolean {
    return (
      queue.status === "active" &&
      queue.messages.length > 0 &&
      !leaseLive(queue.drain, Date.now(), this.skew) &&
      this.allowAutomaticLease()
    );
  }
  private learn(result: unknown) {
    const queue = result as Partial<SharedQueue> | undefined;
    if (!queue || typeof queue !== "object" || !Array.isArray(queue.messages)) return;
    this.leased = queue.leased === true;
    if (typeof queue.hostTime === "number") this.skew = queue.hostTime - Date.now();
  }
  /** Asks the host for the lease. Someone else's live one stays theirs (unless taken over). */
  private async acquire(value: SharedQueue, takeover: boolean): Promise<SharedQueue> {
    try {
      return await this.call<SharedQueue>("lease", { takeover });
    } catch (error) {
      if (!LEASE_HELD.test(String(error))) throw error;
      return value;
    }
  }
  private trackLocalEdit(
    beforeEditingId: string | undefined,
    requestedEditingId: string | undefined,
    storedEditingId: string | undefined,
  ) {
    if (
      requestedEditingId &&
      storedEditingId === requestedEditingId &&
      (requestedEditingId !== beforeEditingId || this.localEditingId === requestedEditingId)
    ) {
      this.localEditingId = storedEditingId;
      this.localEditToken ??= crypto.randomUUID();
      this.localEditRegistered = true;
      this.localEditRenewedAt = Date.now();
    } else if (!storedEditingId || storedEditingId !== this.localEditingId) {
      this.localEditingId = undefined;
      this.localEditToken = undefined;
      this.localEditRegistered = false;
    }
  }
  /** When (this clock) an active edit started by this client should be renewed on the Host. */
  editRenewAt(): number | undefined {
    if (
      !this.leased ||
      !this.localEditingId ||
      !this.localEditRegistered ||
      this.base.editingId !== this.localEditingId
    )
      return undefined;
    return this.localEditRenewedAt + QUEUE_EDIT_RENEW_MS;
  }
  /** The lease this client holds, to be kept alive by the desktop heartbeat. */
  heldLease(): { sessionId: string; epoch: number } | undefined {
    const drain = this.base.drain;
    return this.leased && drain?.holder === this.clientId && drain.expiresAt > 0
      ? { sessionId: this.sessionId, epoch: drain.epoch }
      : undefined;
  }
  /** The heartbeat's answer: the lease was extended, or lost (`null`). */
  noteLease(lease: DrainLease | null | undefined) {
    const drain = this.base.drain;
    if (lease === undefined || !drain || drain.holder !== this.clientId) return;
    if (lease && lease.epoch !== drain.epoch) return;
    this.base = { ...this.base, drain: { ...drain, expiresAt: lease ? lease.expiresAt : 0 } };
    this.emit(this.state.loaded);
  }
  /**
   * Gives the drain lease (and any edit this window owns) back (a closed window,
   * a conversation that moved away) so no other window waits for it to run out.
   * Best effort: it ends on its own when the heartbeat stops. A host that has no
   * such call is asked only once.
   */
  async releaseLease(): Promise<void> {
    const held = this.heldLease();
    const editing =
      this.clientId.startsWith("desktop:") &&
      !!this.localEditingId &&
      !!this.localEditRegistered &&
      this.base.editingId === this.localEditingId;
    if ((!held && !editing) || releaseUnsupported) return;
    const editToken = editing && !this.editTokenUnsupported ? this.localEditToken : undefined;
    try {
      await this.request("sessions.queue.release", {
        sessionId: this.sessionId,
        clientId: this.clientId,
        leaseAware: true,
        ...(held ? { epoch: held.epoch } : {}),
        ...(editToken ? { editToken } : {}),
      });
      const drain = this.base.drain;
      if (held && drain) this.base = { ...this.base, drain: { ...drain, expiresAt: 0 } };
      if (editing) {
        this.localEditingId = undefined;
        this.localEditToken = undefined;
        this.localEditRegistered = false;
      }
    } catch (error) {
      if (editToken && UNRECOGNIZED_EDIT_TOKEN.test(String(error))) {
        this.editTokenUnsupported = true;
        try {
          await this.request("sessions.queue.release", {
            sessionId: this.sessionId,
            clientId: this.clientId,
            leaseAware: true,
            ...(held ? { epoch: held.epoch } : {}),
          });
        } catch {
          // Best-effort cleanup on unload.
        }
        return;
      }
      if (/unknown method|not supported|unsupported|no such method/i.test(String(error)))
        releaseUnsupported = true;
    }
  }
  dispatch(id: string, selected = false) {
    const drain = this.base.drain;
    return {
      id,
      clientId: this.clientId,
      revision: this.base.revision,
      leaseAware: true,
      ...(drain?.holder === this.clientId ? { epoch: drain.epoch } : {}),
      ...(selected ? { selected: true } : {}),
    };
  }
  async claim(id: string, steer: boolean): Promise<string | undefined> {
    let value: SharedQueue | undefined;
    for (let attempt = 0; !value; attempt++) {
      await this.sync(true);
      if (!this.canDrain()) return undefined;
      // Write before the RPC: a committed claim with a lost reply must be recoverable.
      // No provider callback can run until this method returns its token.
      // `held: false`: if only the reply is lost, the claim is released as it was
      // and the queue is not paused for a send that never started.
      await this.setJournal({ id, clientId: this.clientId, accepted: false, held: false }, true);
      try {
        value = await this.call<SharedQueue>("claim", {
          id,
          revision: this.base.revision,
          steer,
          ...(this.base.drain?.holder === this.clientId ? { epoch: this.base.drain.epoch } : {}),
        });
      } catch (error) {
        // Another computer appended or edited a row between our read and the
        // claim. The host refused it, so nothing was claimed: read the queue
        // again and claim against its new revision instead of failing the send.
        if (attempt >= CLAIM_RACE_RETRIES || !CLAIM_RACE.test(String(error))) throw error;
      }
    }
    this.base = value;
    this.desired = value;
    this.emit(true);
    await this.setJournal({
      token: value.claim?.token,
      id,
      clientId: this.clientId,
      accepted: null,
    });
    return value.claim?.token;
  }
  /**
   * Settles a claimed send. `held` says whether this outcome holds the queue for
   * the owner (a refused send does; a delivered one and a wait for the host do
   * not). It is journaled, so a replay after a lost reply or a restart does what
   * the first attempt would have done instead of pausing a delivered send.
   */
  async finish(token: string, accepted: boolean, held = !accepted) {
    const prior = this.journal();
    await this.setJournal({
      ...(prior?.id ? { id: prior.id } : {}),
      token,
      clientId: this.clientId,
      accepted,
      held,
      ...(prior?.stopped ? { stopped: true } : {}),
    });
    await this.recoverAcknowledgement(false);
    // The Stop is written to the host now, not on some later read.
    if (prior?.stopped) await this.sync(true).catch(() => {});
  }
  private journal(): SendJournal | undefined {
    return this.journalState && { ...this.journalState };
  }
  private async recoverAcknowledgement(replay = true) {
    const pending = this.journal();
    if (!pending) return;
    if (!pending.token || pending.accepted === null) {
      const value = await this.call<SharedQueue>("get");
      this.base = value;
      this.desired = value;
      this.persist();
      this.emit(true);
      if (!pending.token) {
        if (value.claim?.clientId === pending.clientId && value.claim.id === pending.id) {
          pending.token = value.claim.token;
          try {
            await this.setJournal(pending);
          } catch {
            // The claim is found by id again if this note is lost; finishing it is not blocked.
          }
        } else if (!value.claim) {
          await this.clearJournal();
          return;
        } else
          throw new Error("A queued send belongs to another reservation. Refresh before recovery.");
      }
      if (pending.accepted === null) {
        // The host already moved on without a verdict from us: the row is gone
        // (consumed) or the host settled this very claim as delivered. Nothing is
        // left to decide, and nothing is held.
        const rowId = pending.id ?? value.claim?.id;
        const gone = !!rowId && !value.messages.some((row) => row.id === rowId);
        const delivered = value.settled?.token === pending.token && value.settled.accepted;
        if (!value.claim && (gone || delivered)) {
          await this.clearJournal();
          return;
        }
        const row = value.messages.find((entry) => entry.id === (pending.id ?? value.claim?.id));
        this.recovery = row?.text || "Queued message";
        this.recoveryAuthor = row?.author;
        throw new Error(
          "Delivery of a queued message is unknown. Review the conversation and resolve the held send.",
        );
      }
    }
    const { value, remove } = await finishQueueAcknowledgement(pending, (action, params) =>
      this.call<SharedQueue>(action, params),
    );
    this.base = value;
    this.desired = remove
      ? { ...this.fields(value), messages: value.messages.filter((row) => row.id !== remove) }
      : value;
    await this.clearJournal();
    this.recovery = undefined;
    // Retained work resumes on its own only after a send that ended well. A
    // refused or unconfirmed one holds the queue (journaled on the first attempt);
    // a delivered send, or a wait for the host, does not pause what is behind it.
    // A Stop pressed while the send was unsettled holds the queue whatever the
    // outcome was: a late success must not start draining against it.
    if ((replay && (pending.held ?? !pending.accepted)) || pending.stopped) {
      this.desired = {
        ...this.desired,
        status: this.desired.messages.length ? "paused" : undefined,
        editingId: undefined,
      };
      this.takeOwnership = true;
    }
    this.persist();
    this.emit(true);
  }
  /**
   * Whether a sent row is still unconfirmed. This replays the send journal, so it
   * must only run when no send is in flight: a live claim looks unconfirmed too.
   */
  async unconfirmed(): Promise<boolean> {
    if (!this.recovery) await this.sync(true).catch(() => {});
    return !!this.recovery;
  }
  /** Explicit owner reconciliation. Keeping a row pauses it; this never sends it. */
  async resolveRecovery(accepted: boolean) {
    if (this.running) await this.running.catch(() => {});
    if (!this.recovery) return;
    const pending = this.journal()!;
    // The owner decided on an unconfirmed send: the rest of the queue waits for them.
    await this.setJournal({ ...pending, accepted: pending.accepted ?? accepted, held: true });
    await this.recoverAcknowledgement();
    if (!accepted)
      this.update((queue) => ({
        ...queue,
        messages: queue.messages.map((row) =>
          row.id === pending.id && !row.author ? { ...row, deliveryUnknown: undefined } : row,
        ),
      }));
    await this.sync();
  }
}

const INSTANCE_PREFIX = "bycoda:desktop-instance:v1:";
/** Labels that come back every run: their saved queue is a baseline the next run still uses. */
const RECURRING_LABEL = /^(main|window-\d+)$/;

/**
 * Removes the saved queues of hidden windows that are gone. Each such window (a
 * `quick-session-*` label) mints a new instance id, so nothing reads its record again.
 * Only a record that is clean (the host holds everything in it) with no send journal goes,
 * and only when the open windows are known. The dead windows' instance ids go with them.
 */
export async function pruneDeadWindowQueues(
  openLabels: string[] | undefined,
  store: DurableClientStore = durableClientStore("shared-queue.v3"),
  storage: Storage = localStorage,
): Promise<number> {
  if (!openLabels) return 0;
  const live = new Set<string>([desktopInstanceId()]);
  const dead: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(INSTANCE_PREFIX)) continue;
    const label = key.slice(INSTANCE_PREFIX.length);
    const id = storage.getItem(key);
    if (openLabels.includes(label) || RECURRING_LABEL.test(label)) {
      if (id) live.add(id);
    } else dead.push(key);
  }
  const entries = await store.list<{
    base?: RemoteQueue;
    desired?: RemoteQueue;
    takeOwnership?: boolean;
  }>("");
  const journals = new Set(
    entries.map((entry) => entry.key).filter((key) => key.endsWith(":send")),
  );
  let removed = 0;
  for (const entry of entries) {
    if (entry.key.endsWith(":send") || journals.has(`${entry.key}:send`)) continue;
    let owner: unknown;
    try {
      owner = (JSON.parse(entry.key) as unknown[])[2];
    } catch {
      continue;
    }
    if (typeof owner !== "string" || !owner.startsWith("desktop:")) continue;
    if (live.has(owner.slice("desktop:".length))) continue;
    const { base, desired, takeOwnership } = entry.value;
    if (!base || !desired || takeOwnership) continue;
    if (!sameQueueValue(queueFields(base), queueFields(desired))) continue;
    try {
      await store.write(entry.key, null, entry.version);
      removed++;
    } catch {
      // A conflict means the record changed: leave it for the next run.
    }
  }
  for (const key of dead) storage.removeItem(key);
  return removed;
}
