import { createHash, randomInt, randomUUID } from "node:crypto";
import type { StoreDatabase } from "../store-db";
import type { RemoteQueue } from "../../src/features/connections/model/remoteQueue";
import {
  mergeQueueChange,
  QUEUE_LEASE_TTL_MS,
  sameQueueValue,
  type DrainLease,
  type SharedQueue,
} from "../../src/features/connections/model/sharedQueue";
import { isSessionNotice } from "../../src/features/sessions/model/delegationNotice";
import { restoreQueuedMessages } from "../../src/features/sessions/model/queuePersistence";
import type { QueuedMessage } from "../../src/features/sessions/model/session";
import { canonicalJson } from "../../src/features/sync/model/canonicalJson";
import {
  isSubagentReport,
  rowsBesideReports,
} from "../../src/features/sessions/model/subagentReports";
import { parseRemoteAttachments } from "../attachments/attachments";
import { HostDomainRefusalError, refuseHost } from "../domains/context";

const invalidQueue = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);

/** Runs a check that only reads the client's input, so its failure is final. */
function checkInput<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    throw error instanceof Error
      ? refuseHost(error, "COMMAND_INVALID", "validation", false)
      : error;
  }
}

/**
 * The file references of a queued message. Only a malformed one is refused. A missing or
 * incomplete file is not, because the client uploads it again before its next attempt.
 */
export const parseQueueAttachments = (raw: unknown) =>
  checkInput(() => parseRemoteAttachments(raw));

/** The drain lease belongs to someone else, ended, or the epoch moved on. Nothing was sent. */
export class QueueLeaseError extends HostDomainRefusalError {
  constructor(
    message = "The queue drain lease changed. Refresh it before sending.",
    code: "QUEUE_LEASE_CHANGED" | "QUEUE_DRAIN_HELD" = "QUEUE_LEASE_CHANGED",
  ) {
    super(code, "conflict", true, message);
    this.name = "QueueLeaseError";
  }
}
/** What the asker of a send can prove. Older clients know no leases or epochs. */
export type SendAuthority = {
  epoch?: number;
  legacy?: boolean;
  claimToken?: string;
  /** A Steer of a queued row: the Host only marks the row. The caller compares the row itself. */
  joinsTurn?: boolean;
};
/**
 * A send in flight is never given up on at once: its sender may simply have no
 * lease (a steer, an older client) or have just lost it to a takeover. Past the
 * grace, a claim whose sender no longer holds the lease is reaped as unconfirmed.
 * A live lease retains its claim through long preparation and provider waits.
 * Claim age alone proves neither a lost sender nor an unknown delivery.
 */
export const CLAIM_GRACE_MS = 15000;
/** Older clients renew their lease only by calling in, and sends can be slow. */
export const CLAIM_LEGACY_GRACE_MS = 60000;
/**
 * A live lease is written again once this much of it is used. Short enough that
 * the slowest documented cadence (a throttled window, ~60 s) always renews with
 * time to spare; long enough that a fast heartbeat does not write per beat.
 */
export const QUEUE_RENEW_AFTER_MS = 15000;
/** An active queue edit expires this long after its editor stops renewing it. */
export const QUEUE_EDIT_TTL_MS = QUEUE_LEASE_TTL_MS;
/** The claimant of a parked steer the host promotes itself. */
export const HOST_STEER_CLIENT = "host:steer";
/** Fields the host keeps beyond the shared shape; clients that do not know them ignore them. */
type StoredClaim = NonNullable<SharedQueue["claim"]> & {
  at?: number;
  legacy?: true;
};
type StoredLease = DrainLease & {
  legacy?: true;
};
type StoredSettled = NonNullable<SharedQueue["settled"]> & {
  prior?: "active";
};
export type QueuedCompletionPart = {
  id: string;
  length: number;
  author: Extract<NonNullable<QueuedMessage["author"]>, { kind: "delegation" }>;
};

type StoredEditHolder = {
  clientId: string;
  /** Ephemeral identity minted per open editor; omitted by legacy/installed mobile clients. */
  token?: string;
  /** Drain lease epoch held by this client when the edit opened (used to fence stale releases). */
  epoch?: number;
  expiresAt: number;
};

type StoredQueue = SharedQueue & {
  /** Host-only identities and text lengths for sections of a batched completion. */
  completionParts?: Record<string, QueuedCompletionPart[]>;
  holdReason?: string;
  /**
   * Rows that may only steer the run they wait for, never run from the queue: steers that no
   * owner's client sent (delegation, assistant, Work). Host-only and durable. Without a write
   * to the provider such a row is removed for good; one that may have been written is held.
   */
  steerRunOnly?: string[];
  /**
   * Rows without an author that the owner did not write: an agent's steer that no longer only
   * steers. Host-only and durable, so a retry or an edit never makes such a row the owner's.
   */
  agentRows?: string[];
  /**
   * Rows the owner steered. Host-only: when their run ends first they are sent at once, while a
   * row the owner queued waits for the conversation's running subagents.
   */
  steeredRows?: string[];
  /** Active editors holding `editingId`; Host-only, never sent on the wire. */
  editingHolders?: StoredEditHolder[];
  /** Legacy single-editor fields kept optional for reading older rows before migrate/save. */
  editingClientId?: string;
  editingExpiresAt?: number;
};
const runOnlyRows = (queue: SharedQueue): string[] => (queue as StoredQueue).steerRunOnly ?? [];
const agentRows = (queue: SharedQueue): string[] => (queue as StoredQueue).agentRows ?? [];
const steeredRows = (queue: SharedQueue): string[] => (queue as StoredQueue).steeredRows ?? [];
/** Whether the owner wrote this stored row. Only then may commands and references in it act. */
const ownerWrote = (queue: SharedQueue, row: QueuedMessage): boolean =>
  !row.author &&
  !isSubagentReport(row) &&
  !runOnlyRows(queue).includes(row.id) &&
  !agentRows(queue).includes(row.id);
/**
 * Recognizes a removed agent's row that a client adds back (Undo) under a new id. With an author,
 * every field but the id must be the same. Without one, the same text is enough, so nothing else
 * that changed can make it the owner's. Only a hash is kept. A removed delegation notice never
 * comes back.
 */
const restoreKey = (row: QueuedMessage): string | undefined => {
  if (row.author?.kind === "delegation") return undefined;
  const [same] = restoreQueuedMessages([row]);
  if (!same) return undefined;
  const text = same.text.trim();
  const content = same.author
    ? { ...same, id: "" }
    : text || same.attachments.map((file) => file.id);
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
};
/**
 * A hold the Host set itself (a refused send, a turn that failed or was cut short). The owner's
 * pause has no reason: their app writes it, also for a Stop. The Host's record of a Stop is
 * `stopped`.
 */
const hostHeld = ({ status, holdReason }: StoredQueue): boolean =>
  status === "paused" && !!holdReason && holdReason !== "stopped";
/** Only delegation notices wait, and none is being sent, edited or unconfirmed. */
const onlyReports = (queue: SharedQueue): boolean =>
  queue.messages.length > 0 &&
  !rowsBesideReports(queue.messages).length &&
  !queue.claim &&
  !queue.editingId;
/** What the engine needs from the queue to hold, promote and release steers. */
export type SteerQueue = Pick<
  SessionQueues,
  | "park"
  | "markSteer"
  | "nextParked"
  | "settleParked"
  | "clearRun"
  | "withdrawRunOnly"
  | "get"
  | "rowSource"
>;

/** Attachment ids referenced by one stored queue payload; fails closed on any corrupt shape. */
function extractQueueAttachmentIds(payload: unknown): string[] {
  if (typeof payload !== "string") throw new Error("Invalid saved queue attachment inventory");
  const queue: unknown = JSON.parse(payload);
  if (!queue || typeof queue !== "object" || Array.isArray(queue))
    throw new Error("Invalid saved queue attachment inventory");
  const messages = (queue as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) throw new Error("Invalid saved queue attachment inventory");
  const ids = new Set<string>();
  for (const message of messages) {
    if (!message || typeof message !== "object" || Array.isArray(message))
      throw new Error("Invalid saved queue attachment inventory");
    const attachments = (message as { attachments?: unknown }).attachments;
    if (!Array.isArray(attachments)) throw new Error("Invalid saved queue attachment inventory");
    for (const file of attachments) {
      if (!file || typeof file !== "object" || Array.isArray(file))
        throw new Error("Invalid saved queue attachment inventory");
      const id = (file as { id?: unknown }).id;
      if (typeof id !== "string" || !id)
        throw new Error("Invalid saved queue attachment inventory");
      ids.add(id);
    }
  }
  return [...ids];
}

/** Separate durable state: provider snapshots cannot erase it. */
export class SessionQueues {
  /** Called after a queue was stored or deleted (not for lease renewals). */
  onChange?: (id: string) => void;
  /** When the host must look at a queue again (a lease ends, a claim becomes reapable), for its one timer. */
  private readonly leases = new Map<string, number>();
  /**
   * Cursors are `boot + n`: this run's `boot` is random, so the cursor of a
   * client that last spoke to another run (the host restarted) is outside
   * `[floor, sequence]` and gets `reset`, however few changes both runs saw.
   */
  readonly boot: string;
  private sequence: number;
  private floor: number;
  readonly ready: Promise<void>;
  constructor(
    private readonly db: StoreDatabase,
    private readonly now: () => number = Date.now,
    boot: number = randomInt(1, 2 ** 20) * 2 ** 32,
  ) {
    this.sequence = this.floor = boot;
    this.boot = boot.toString(16);
    this.ready = this.db.scope(async () => await this.initialize(this.db));
    void this.ready.catch(() => undefined);
  }
  private async initialize(db: StoreDatabase): Promise<void> {
    await db.exec(
      "CREATE TABLE IF NOT EXISTS session_queues (session_id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
    );
    await db.exec(
      "CREATE TABLE IF NOT EXISTS session_queue_removed (session_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(session_id, message_id))",
    );
    await db.exec(
      "CREATE TABLE IF NOT EXISTS session_queue_agent_removed (session_id TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(session_id, content))",
    );
    await this.migrate();
    for (const row of await this.db.prepare("SELECT session_id, payload FROM session_queues").all())
      this.schedule(String(row.session_id), JSON.parse(String(row.payload)) as SharedQueue);
  }
  /**
   * Rows written before leases carry a permanent `consumer` that died with its
   * process. They become unleased. A queue that was waiting on such an owner is
   * held for the owner's Resume instead of being sent without anyone asking:
   * `restored` is no longer a stored state either.
   */
  private async migrate(): Promise<void> {
    for (const row of await this.db
      .prepare("SELECT session_id, payload FROM session_queues")
      .all()) {
      const queue = JSON.parse(String(row.payload)) as SharedQueue;
      const owned = "consumer" in queue;
      // No run survives a restart, so a row waiting to steer one is an ordinary queued row.
      // A run-only steer that was never claimed was certainly not written: it is removed for good.
      // A claimed one waits for `reconcileSteerClaims` to learn what its block says.
      const marked = queue.steerWhenReady !== undefined || runOnlyRows(queue).length > 0;
      const staleEdit =
        queue.editingId !== undefined ||
        (queue as StoredQueue).editingHolders !== undefined ||
        (queue as StoredQueue).editingClientId !== undefined ||
        (queue as StoredQueue).editingExpiresAt !== undefined;
      if (!owned && queue.status !== "restored" && !marked && !staleEdit) continue;
      delete queue.steerWhenReady;
      // No UI edit dialog survives a Host restart.
      delete queue.editingId;
      delete (queue as StoredQueue).editingHolders;
      delete (queue as StoredQueue).editingClientId;
      delete (queue as StoredQueue).editingExpiresAt;
      // One that was given up on while it was being written may have been sent: it stays held,
      // as an agent's text, exactly as `settleParked` leaves it.
      const held = runOnlyRows(queue).filter((rowId) =>
        queue.messages.some((entry) => entry.id === rowId && entry.deliveryUnknown),
      );
      const gone = runOnlyRows(queue).filter(
        (rowId) => queue.claim?.id !== rowId && !held.includes(rowId),
      );
      if (held.length) (queue as StoredQueue).agentRows = [...agentRows(queue), ...held];
      for (const rowId of gone) await this.removed(String(row.session_id), rowId);
      queue.messages = queue.messages.filter((entry) => !gone.includes(entry.id));
      if (gone.includes(queue.editingId ?? "")) queue.editingId = undefined;
      (queue as StoredQueue).steerRunOnly = runOnlyRows(queue).filter(
        (rowId) => !held.includes(rowId) && queue.messages.some((entry) => entry.id === rowId),
      );
      if (!(queue as StoredQueue).steerRunOnly?.length) delete (queue as StoredQueue).steerRunOnly;
      if (!queue.messages.length) queue.status = undefined;
      if (owned || queue.status === "restored") {
        delete queue.consumer;
        if (!queue.messages.length) queue.status = undefined;
        else if (["active", "resuming", "restored"].includes(String(queue.status)))
          queue.status = "paused";
      }
      await this.db
        .prepare("UPDATE session_queues SET payload=? WHERE session_id=?")
        .run(JSON.stringify({ ...queue, revision: queue.revision + 1 }), row.session_id);
    }
  }
  /** Queues the host may have to look at: rows waiting that nobody has paused, or a send in flight. */
  async pending(): Promise<string[]> {
    return this.db.scope(async () => {
      await this.ready;
      const ids: string[] = [];
      for (const row of await this.db
        .prepare("SELECT session_id, payload FROM session_queues")
        .all()) {
        const queue = JSON.parse(String(row.payload)) as SharedQueue;
        if (queue.claim || queue.editingId || (queue.messages.length && queue.status === "active"))
          ids.push(String(row.session_id));
      }
      return ids;
    });
  }
  /** Whether the lease is live: only then does its holder, not the host, drain. */
  live(queue: SharedQueue): boolean {
    return !!queue.drain && queue.drain.expiresAt > this.now();
  }
  /** Earliest expiry of a live lease, for the host's single timer. */
  nextLeaseExpiry(): number | undefined {
    let earliest: number | undefined;
    for (const at of this.leases.values()) earliest = Math.min(earliest ?? at, at);
    return earliest;
  }
  /** Queues whose lease ended or whose claim became reapable; the next such moment is armed again. */
  async takeExpired(): Promise<string[]> {
    return this.db.scope(async () => {
      await this.ready;
      const ids: string[] = [];
      for (const [id, at] of Array.from(this.leases))
        if (at <= this.now()) {
          ids.push(id);
          this.leases.delete(id);
        }
      for (const id of ids) this.schedule(id, await this.get(id));
      return ids;
    });
  }
  /** The next moment after now that `queue` needs a look: its lease ends, its claim is reapable, or an edit expires. */
  private schedule(id: string, queue: SharedQueue): void {
    const times: number[] = [];
    if (this.live(queue) && queue.messages.length) times.push(queue.drain!.expiresAt);
    const deadline = this.claimDeadline(queue);
    if (deadline !== undefined && Number.isFinite(deadline)) times.push(deadline);
    const editDeadline = this.editDeadline(queue);
    if (editDeadline !== undefined && Number.isFinite(editDeadline)) times.push(editDeadline);
    const next = Math.min(...times.filter((at) => at > this.now()));
    if (Number.isFinite(next)) this.leases.set(id, next);
    else this.leases.delete(id);
  }
  private editHolders(queue: SharedQueue): StoredEditHolder[] {
    if (!queue.editingId) return [];
    const stored = queue as StoredQueue;
    if (Array.isArray(stored.editingHolders)) return stored.editingHolders;
    if (stored.editingClientId) {
      const expiresAt =
        stored.editingExpiresAt ??
        (queue.drain?.holder === stored.editingClientId
          ? this.live(queue)
            ? queue.drain.expiresAt
            : 0
          : this.now() + QUEUE_EDIT_TTL_MS);
      return [{ clientId: stored.editingClientId, expiresAt }];
    }
    return [];
  }
  private holderMatches(
    holder: StoredEditHolder,
    clientId: string | undefined,
    editToken: string | undefined,
  ): boolean {
    if (!clientId || holder.clientId !== clientId) return false;
    // Tokenized edits renew/match only with their exact open-editor token; legacy/mobile edits
    // have no token and match tokenless calls from the same client.
    if (editToken !== undefined) return holder.token === editToken;
    return holder.token === undefined;
  }
  /** From when an active edit may be reaped if all of its editors stop renewing. */
  private editDeadline(queue: SharedQueue): number | undefined {
    if (!queue.editingId) return undefined;
    const holders = this.editHolders(queue);
    if (!holders.length) return undefined;
    let latest = holders[0]!.expiresAt;
    for (let i = 1; i < holders.length; i++) latest = Math.max(latest, holders[i]!.expiresAt);
    return latest;
  }
  private editStale(queue: SharedQueue): boolean {
    const deadline = this.editDeadline(queue);
    return deadline !== undefined && this.now() >= deadline;
  }
  /** Whether the claim's sender holds the lease it claimed under. */
  private holds(queue: SharedQueue, claim: StoredClaim): boolean {
    return (
      this.live(queue) &&
      queue.drain!.holder === claim.clientId &&
      (claim.epoch === undefined || queue.drain!.epoch === claim.epoch)
    );
  }
  /** From when a claim may be given up on (`Infinity`: while its sender holds the lease). */
  private claimDeadline(queue: SharedQueue): number | undefined {
    const claim = queue.claim as StoredClaim | undefined;
    if (!claim) return undefined;
    const held = this.holds(queue, claim);
    // Claims stored before they carried a time are believed while their sender holds the lease.
    if (claim.at === undefined) return held ? Infinity : 0;
    return held ? Infinity : claim.at + (claim.legacy ? CLAIM_LEGACY_GRACE_MS : CLAIM_GRACE_MS);
  }
  /** What a client is told. A client that says it is `leaseAware` gets the lease;
   * an older one sees the live holder as its `consumer`, as it always did. */
  view(queue: SharedQueue, aware: boolean): SharedQueue {
    // Host-only, and not in the contract: a client would refuse the queue, or the Host its echo.
    const {
      steerRunOnly: _runOnly,
      agentRows: _agentRows,
      steeredRows: _steeredRows,
      completionParts: _completionParts,
      editingHolders: _editingHolders,
      editingClientId: _editingClientId,
      editingExpiresAt: _editingExpiresAt,
      ...shared
    } = queue as StoredQueue;
    if (aware) return { ...shared, leased: true, hostTime: this.now() };
    return this.live(queue) ? { ...shared, consumer: queue.drain!.holder } : shared;
  }
  /**
   * One queue call as the host serves it, after the caller checked who may ask.
   * Clients that say `leaseAware` get the lease. An older client is served as it
   * always was: it sees the live holder as `consumer`, owns the queue by asking
   * (a takeover), and every call it makes keeps its lease alive.
   */
  async serve(
    action: "get" | "change" | "claim" | "finish" | "lease" | "release",
    id: string,
    clientId: string,
    params: Record<string, unknown>,
    change?: {
      before: unknown;
      after: unknown;
    },
  ): Promise<SharedQueue> {
    const editToken =
      typeof params.editToken === "string" && params.editToken.length > 0
        ? params.editToken
        : undefined;
    if (action === "get" && params.leaseAware === true) {
      const queue = await this.get(id);
      if (
        queue.editingId &&
        !this.editStale(queue) &&
        this.editHolders(queue).some(
          (holder) =>
            holder.expiresAt > this.now() && this.holderMatches(holder, clientId, editToken),
        )
      )
        await this.renewEdit(id, clientId, editToken);
      return this.view(queue, true);
    }
    return this.db.scope(async () => {
      await this.ready;
      const aware = params.leaseAware === true;
      const epoch = Number.isSafeInteger(params.epoch) ? Number(params.epoch) : undefined;
      if (!aware) {
        await this.renew(id, clientId);
        await this.renewEdit(id, clientId, editToken);
      }
      let queue: SharedQueue;
      if (action === "get") queue = await this.get(id);
      else if (action === "lease") {
        if (!aware || !clientId.startsWith("desktop:"))
          throw new HostDomainRefusalError(
            "QUEUE_AUTHORITY",
            "validation",
            false,
            "Only a desktop that knows drain leases can hold one.",
          );
        queue = await this.acquire(id, clientId, params.takeover === true);
      } else if (action === "release") {
        // A closing window gives its lease back so nobody waits for it to run out.
        if (!aware || !clientId.startsWith("desktop:"))
          throw new HostDomainRefusalError(
            "QUEUE_AUTHORITY",
            "validation",
            false,
            "Only a desktop that knows drain leases can hold one.",
          );
        await this.release(id, clientId, epoch, editToken);
        queue = await this.get(id);
      } else if (action === "change") {
        await this.assertNoticesUntouched(id, change?.before, change?.after);
        queue = await this.change(
          id,
          change?.before,
          change?.after,
          // Only older clients ask for ownership while changing; the others take
          // the lease with `lease`.
          params.takeOwnership === true && !aware ? clientId : undefined,
          clientId,
          undefined,
          editToken,
        );
        // Mobile now asks the home host to drain. Give back only the legacy lease
        // this exact client acquired with an older queue action, never another
        // sender's authority or a row whose delivery is already in flight.
        if (
          aware &&
          clientId.startsWith("mobile:") &&
          queue.status === "active" &&
          !queue.claim &&
          !queue.editingId &&
          queue.drain?.holder === clientId &&
          (queue.drain as StoredLease).legacy === true
        ) {
          await this.release(id, clientId, queue.drain.epoch);
          queue = await this.get(id);
        }
      } else if (action === "claim") {
        if (!clientId.startsWith("desktop:"))
          throw new HostDomainRefusalError(
            "QUEUE_AUTHORITY",
            "validation",
            false,
            "Only the owning desktop claims local sends.",
          );
        queue = await this.claim(
          id,
          String(params.id ?? ""),
          clientId,
          Number(params.revision),
          params.steer === true,
          { epoch, legacy: !aware },
        );
      } else
        queue = await this.finish(id, String(params.token ?? ""), params.accepted === true, epoch);
      return this.view(queue, aware);
    });
  }
  /** Which queues changed, newest last, so a desktop that polls for it can
   * re-read exactly those instead of re-reading every idle queue on a timer. */
  private readonly changed = new Map<string, number>();
  /** Queue ids changed after `since`. A cursor this host never issued (it
   * restarted) or already forgot cannot be answered precisely: `reset`. */
  changesSince(since: unknown): {
    seq: number;
    ids: string[];
    boot: string;
    reset?: true;
  } {
    if (
      !Number.isSafeInteger(since) ||
      (since as number) > this.sequence ||
      (since as number) < this.floor
    )
      return { seq: this.sequence, ids: [], boot: this.boot, reset: true };
    const ids: string[] = [];
    for (const [id, seq] of this.changed) if (seq > (since as number)) ids.push(id);
    return { seq: this.sequence, ids, boot: this.boot };
  }
  private noteChange(id: string): void {
    this.changed.delete(id);
    this.changed.set(id, ++this.sequence);
    while (this.changed.size > 512) {
      const oldest = this.changed.entries().next().value!;
      this.changed.delete(oldest[0]);
      this.floor = Math.max(this.floor, oldest[1]);
    }
  }
  /** Attachment ids of the saved queues (all, or the named ones), a plain read: no lease, no reaping. */
  async attachmentIds(sessionIds?: readonly string[]): Promise<Record<string, string[]>> {
    await this.ready;
    const wanted = sessionIds ? [...new Set(sessionIds)] : undefined;
    return this.db.readScope(async () => {
      if (wanted && !wanted.length) return {};
      const rows =
        wanted === undefined
          ? await this.db.prepare("SELECT session_id, payload FROM session_queues").all()
          : wanted.length === 1
            ? await this.db
                .prepare("SELECT session_id, payload FROM session_queues WHERE session_id=?")
                .all(wanted[0]!)
            : await this.db
                .prepare(
                  "SELECT session_id, payload FROM session_queues WHERE session_id IN (SELECT value FROM json_each(?))",
                )
                .all(JSON.stringify(wanted));
      return Object.fromEntries(
        rows.map((row) => [String(row.session_id), extractQueueAttachmentIds(row.payload)]),
      );
    });
  }
  async get(id: string): Promise<StoredQueue> {
    await this.ready;
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare("SELECT payload FROM session_queues WHERE session_id=?")
        .get(id);
      return row ? (JSON.parse(String(row.payload)) as StoredQueue) : { messages: [], revision: 0 };
    });
  }
  private async save(id: string, queue: SharedQueue): Promise<SharedQueue> {
    const next = { ...queue, revision: queue.revision + 1 };
    // A reason belongs to one hold. Left behind, it would pass off the owner's next pause as the
    // Host's.
    if (next.status !== "paused") delete (next as StoredQueue).holdReason;
    // A mark lives and dies with its row: a removed or sent row is never promoted.
    if (next.steerWhenReady) {
      const kept = Object.entries(next.steerWhenReady).filter(([rowId]) =>
        next.messages.some((row) => row.id === rowId),
      );
      next.steerWhenReady = kept.length ? Object.fromEntries(kept) : undefined;
    }
    const runOnly = runOnlyRows(next).filter((rowId) =>
      next.messages.some((row) => row.id === rowId),
    );
    (next as StoredQueue).steerRunOnly = runOnly.length ? runOnly : undefined;
    const fromAgents = agentRows(next).filter((rowId) =>
      next.messages.some((row) => row.id === rowId),
    );
    (next as StoredQueue).agentRows = fromAgents.length ? fromAgents : undefined;
    const steered = steeredRows(next).filter((rowId) =>
      next.messages.some((row) => row.id === rowId),
    );
    (next as StoredQueue).steeredRows = steered.length ? steered : undefined;
    const completions = Object.entries((next as StoredQueue).completionParts ?? {}).filter(
      ([rowId]) => next.messages.some((row) => row.id === rowId),
    );
    (next as StoredQueue).completionParts = completions.length
      ? Object.fromEntries(completions)
      : undefined;
    // Nothing left to send: nobody needs to hold the queue.
    if (!next.messages.length && next.drain && next.drain.expiresAt > 0)
      next.drain = { ...next.drain, expiresAt: 0 };
    delete (next as StoredQueue).editingClientId;
    delete (next as StoredQueue).editingExpiresAt;
    if (!next.editingId) {
      delete (next as StoredQueue).editingHolders;
    } else if ((next as StoredQueue).editingHolders?.length === 0) {
      delete (next as StoredQueue).editingHolders;
    }
    await this.db
      .prepare(
        "INSERT INTO session_queues VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(id, JSON.stringify(next));
    this.db.afterCommit(() => {
      this.schedule(id, next);
      this.noteChange(id);
      this.onChange?.(id);
    });
    return next;
  }
  /** A lease for `holder`: a new epoch unless the holder already has a live one. */
  private grant(queue: SharedQueue, holder: string, legacy = false): DrainLease {
    const drain = queue.drain;
    if (drain && drain.holder === holder && this.live(queue))
      return { ...drain, expiresAt: this.now() + QUEUE_LEASE_TTL_MS };
    return {
      holder,
      epoch: (drain?.epoch ?? 0) + 1,
      expiresAt: this.now() + QUEUE_LEASE_TTL_MS,
      ...(legacy ? { legacy: true } : {}),
    } as StoredLease;
  }
  /** The holder gives its lease back (or the host takes it from a holder that makes no progress). */
  async release(id: string, holder: string, epoch?: number, editToken?: string): Promise<null> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const drain = queue.drain;
      const releaseDrain =
        !!drain &&
        drain.holder === holder &&
        (epoch === undefined || drain.epoch === epoch) &&
        this.live(queue);
      const staleEpoch =
        epoch !== undefined && !!drain && drain.holder === holder && drain.epoch !== epoch;
      const holders = this.editHolders(queue);
      const remaining = holders.filter((entry) => {
        if (entry.clientId !== holder) return true;
        if (editToken !== undefined) return entry.token !== editToken;
        // A release without an editToken never clears a tokenized edit, nor a newer epoch's edit.
        if (entry.token !== undefined) return true;
        if (epoch !== undefined && entry.epoch !== undefined) return entry.epoch !== epoch;
        if (staleEpoch) return true;
        return false;
      });
      const releasedEdit = remaining.length !== holders.length;
      const liveRemaining = remaining.filter((entry) => entry.expiresAt > this.now());
      const clearEdit = releasedEdit && liveRemaining.length === 0;
      if (releaseDrain || releasedEdit) {
        await this.save(id, {
          ...queue,
          ...(releaseDrain ? { drain: { ...drain, expiresAt: 0 } } : {}),
          ...(clearEdit
            ? { editingId: undefined, editingHolders: undefined }
            : releasedEdit
              ? { editingHolders: liveRemaining }
              : {}),
        });
      }
      return null;
    });
  }
  /**
   * A send whose sender is gone (its lease ended or moved on) has no
   * acknowledgement: the row is held as unconfirmed and the queue paused. It is
   * never sent again on its own; the sender may still settle it with its token.
   */
  async reapStale(id: string, uncertainToken?: string): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const claim = queue.claim;
      const staleClaim =
        !!claim && (claim.token === uncertainToken || this.now() >= this.claimDeadline(queue)!);
      const staleEdit = this.editStale(queue);
      if (!staleClaim && !staleEdit) return queue;
      if (!staleClaim) return await this.save(id, { ...queue, editingId: undefined });
      return await this.save(id, {
        ...queue,
        messages: queue.messages.map((row) =>
          row.id === claim.id ? { ...row, deliveryUnknown: true } : row,
        ),
        status: "paused",
        claim: undefined,
        ...(staleEdit ? { editingId: undefined } : {}),
        settled: {
          token: claim.token,
          clientId: claim.clientId,
          accepted: false,
          reaped: true,
          id: claim.id,
          // What the queue was before the doubt paused it, to restore it if the
          // sender comes back and says the row was delivered.
          ...(queue.status === "active" ? { prior: "active" } : {}),
        } as StoredSettled,
      });
    });
  }
  /**
   * Gives `holder` the drain lease. A live lease of someone else is refused
   * unless this is an explicit takeover (new epoch). The holder's own live lease
   * is only extended. A queue with nothing in it needs no holder.
   */
  async acquire(id: string, holder: string, takeover = false): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (!queue.messages.length) return queue;
      if (this.live(queue) && queue.drain!.holder !== holder && !takeover)
        throw new QueueLeaseError(
          "Another window holds this queue's drain lease.",
          "QUEUE_DRAIN_HELD",
        );
      if (this.live(queue) && queue.drain!.holder === holder) {
        await this.renew(id, holder, queue.drain!.epoch);
        return await this.get(id);
      }
      const current = await this.reapStale(id);
      return await this.save(id, { ...current, drain: this.grant(current, holder) });
    });
  }
  /**
   * Extends a live lease that `holder` still has at `epoch`. Returns the lease,
   * or null when it was lost (expired, taken over, or the queue is empty). The
   * stored expiry only moves once `RENEW_AFTER_MS` of it is used, so the
   * heartbeat costs a write every ~15 s per held queue, not one per beat, while
   * a hidden window that beats once a minute still finds a lease to renew.
   */
  async renew(id: string, holder: string, epoch?: number): Promise<DrainLease | null> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const drain = queue.drain;
      if (
        !drain ||
        drain.holder !== holder ||
        (epoch !== undefined && drain.epoch !== epoch) ||
        !queue.messages.length ||
        !this.live(queue)
      )
        return null;
      if (drain.expiresAt - this.now() >= QUEUE_LEASE_TTL_MS - QUEUE_RENEW_AFTER_MS) return drain;
      const renewed = { ...drain, expiresAt: this.now() + QUEUE_LEASE_TTL_MS };
      const next: StoredQueue = { ...queue, drain: renewed };
      await this.db
        .prepare("UPDATE session_queues SET payload=? WHERE session_id=?")
        .run(JSON.stringify(next), id);
      this.schedule(id, next);
      return renewed;
    });
  }
  /** Extends a live edit owned by `clientId` (and `editToken` when tokenized) once `QUEUE_RENEW_AFTER_MS` of it is used. */
  async renewEdit(id: string, clientId: string, editToken?: string): Promise<boolean> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (!queue.editingId || this.editStale(queue)) return false;
      const now = this.now();
      const holders = this.editHolders(queue);
      const match = holders.find(
        (entry) => entry.expiresAt > now && this.holderMatches(entry, clientId, editToken),
      );
      if (!match) return false;
      if (match.expiresAt - now >= QUEUE_EDIT_TTL_MS - QUEUE_RENEW_AFTER_MS) return true;
      const nextHolders = holders
        .filter((entry) => entry.expiresAt > now)
        .map((entry) =>
          entry === match ? { ...entry, expiresAt: now + QUEUE_EDIT_TTL_MS } : entry,
        );
      const next: StoredQueue = {
        ...queue,
        editingHolders: nextHolders,
      };
      delete next.editingClientId;
      delete next.editingExpiresAt;
      await this.db
        .prepare("UPDATE session_queues SET payload=? WHERE session_id=?")
        .run(JSON.stringify(next), id);
      this.schedule(id, next);
      return true;
    });
  }
  /**
   * The host's own hold: a send it started was refused or its turn failed, so the owner decides.
   * A pause keeps its reason, except that a Stop replaces the Host's own: it is the owner's now.
   */
  async hold(id: string, reason?: string): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (queue.status === "paused" && !(reason === "stopped" && hostHeld(queue))) return queue;
      return await this.save(id, {
        ...queue,
        status: "paused",
        ...(reason ? { holdReason: reason.slice(0, 500) } : {}),
      } as StoredQueue);
    });
  }
  /**
   * Lets a paused queue run again when only delegation notices wait in it. Its panel lists none
   * of them, so nobody could press Resume. After a `turn` that ended well only the Host's own hold
   * ends. The owner's pause or Stop ends with their next `message`: call it in the transaction
   * that accepts the message, so a pause made later is never undone. It sends nothing itself:
   * the drainer waits for the turn, and a failed turn holds the queue again.
   */
  async resumeReports(id: string, after: "turn" | "message"): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (queue.status !== "paused" || !onlyReports(queue) || this.live(queue)) return queue;
      if (after === "turn" && !hostHeld(queue)) return queue;
      return await this.save(id, { ...queue, status: "active" });
    });
  }
  /**
   * Makes room for a rewind: waiting subagent reports stay queued, held until the owner's next
   * message, so none starts a turn in the conversation being rewound. False, with nothing
   * changed, when the queue holds anything else.
   */
  async holdReports(id: string): Promise<boolean> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (!queue.messages.length) return true;
      if (!onlyReports(queue)) return false;
      await this.hold(id, "stopped");
      return true;
    });
  }
  /**
   * Removes the delegation notices that wait in a queue, for good: a Stop discards the results
   * of the children it stopped. A notice being sent right now is left to its claim. A session the
   * agent started is not stopped with it, so its report stays.
   */
  async dropNotices(id: string): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const dropped = queue.messages.filter(
        (row) =>
          row.author?.kind === "delegation" && !isSessionNotice(row) && row.id !== queue.claim?.id,
      );
      if (!dropped.length) return queue;
      for (const row of dropped) await this.removed(id, row.id);
      const messages = queue.messages.filter((row) => !dropped.includes(row));
      return await this.save(id, {
        ...queue,
        messages,
        // An emptied queue is not paused: a later message would start out paused.
        status: messages.length ? queue.status : undefined,
        editingId: dropped.some((row) => row.id === queue.editingId) ? undefined : queue.editingId,
      });
    });
  }
  /**
   * Host-authored rows (delegation notices) are never editable by an owner client and an
   * owner cannot author one; only removing such a row is allowed, and undoing that once for a
   * row that is not a delegation notice.
   */
  private async assertNoticesUntouched(id: string, before: unknown, after: unknown): Promise<void> {
    const current = await this.get(id);
    const old = new Map(this.parse(before).messages.map((row) => [row.id, row]));
    const incoming = new Map(this.parse(after).messages.map((row) => [row.id, row]));
    const refuse = () =>
      new HostDomainRefusalError(
        "QUEUE_AUTHORITY",
        "validation",
        false,
        "A system notice in the queue cannot be edited. Remove it or let it send.",
      );
    // Undo can arrive together with its removal, when the app was offline.
    const removing = new Set(
      current.messages.filter((row) => !incoming.has(row.id)).map(restoreKey),
    );
    const restored = new Set<string>();
    for (const row of incoming.values()) {
      if (!row.author) continue;
      const existing = current.messages.find((entry) => entry.id === row.id);
      if (existing) {
        if (!sameQueueValue(existing, row)) throw refuse();
        continue;
      }
      // Sent or removed here while the client still listed it (it missed that change): the
      // merge drops a removed or unchanged row and never adds it back.
      if (sameQueueValue(old.get(row.id), row) || (await this.wasRemoved(id, row.id))) continue;
      const key = restoreKey(row);
      if (
        key &&
        !restored.has(key) &&
        (removing.has(key) || (await this.removedFromAgent(id, key)))
      ) {
        restored.add(key);
        continue;
      }
      throw refuse();
    }
    for (const row of current.messages) {
      const next = incoming.get(row.id);
      if (row.author && next && !sameQueueValue(row, next)) throw refuse();
    }
  }
  /** `owner` asks to own the queue the way older clients do: a takeover. */
  async change(
    id: string,
    before: unknown,
    after: unknown,
    owner?: string,
    editor?: string,
    hostCompletions?: { parts: StoredQueue["completionParts"] },
    editToken?: string,
  ): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const current = await this.get(id);
      const old = this.parse(before);
      const incoming = this.parse(after);
      const accepted: typeof incoming.messages = [];
      for (const row of incoming.messages) {
        if (
          old.messages.some((entry) => entry.id === row.id) ||
          !(await this.wasRemoved(id, row.id))
        )
          accepted.push(row);
      }
      incoming.messages = accepted;
      const next = mergeQueueChange(current, { before: old, after: incoming }) as StoredQueue;
      if (hostCompletions) next.completionParts = hostCompletions.parts;
      const now = this.now();
      const existingHolders = this.editHolders(current).filter((entry) => entry.expiresAt > now);
      delete next.editingClientId;
      delete next.editingExpiresAt;
      if (!next.editingId) {
        // Cancelling an edit in one window keeps `editingId` live if another editor still holds it.
        const cancelOnly =
          !!current.editingId &&
          old.editingId === current.editingId &&
          !incoming.editingId &&
          sameQueueValue(old.messages, incoming.messages) &&
          next.messages.some((row) => row.id === current.editingId);
        if (cancelOnly && existingHolders.length > 0) {
          const remaining = existingHolders.filter(
            (entry) => !this.holderMatches(entry, editor, editToken),
          );
          if (remaining.length > 0 && remaining.length < existingHolders.length) {
            next.editingId = current.editingId;
            next.editingHolders = remaining;
          } else {
            delete next.editingHolders;
          }
        } else {
          delete next.editingHolders;
        }
      } else {
        const requestingEdit =
          !!editor &&
          incoming.editingId === next.editingId &&
          (next.editingId !== current.editingId ||
            old.editingId !== incoming.editingId ||
            editToken !== undefined);
        if (requestingEdit) {
          const baseHolders = next.editingId === current.editingId ? existingHolders : [];
          const currentEpoch =
            current.drain?.holder === editor && this.live(current)
              ? current.drain.epoch
              : undefined;
          const entry: StoredEditHolder = {
            clientId: editor,
            ...(editToken !== undefined ? { token: editToken } : {}),
            ...(currentEpoch !== undefined ? { epoch: currentEpoch } : {}),
            expiresAt: now + QUEUE_EDIT_TTL_MS,
          };
          const index = baseHolders.findIndex((holder) =>
            this.holderMatches(holder, editor, editToken),
          );
          next.editingHolders =
            index >= 0
              ? baseHolders.map((holder, idx) => (idx === index ? entry : holder))
              : [...baseHolders, entry];
        } else if (next.editingId === current.editingId && this.editStale(current)) {
          // A bystander's unrelated change must not resurrect an already-expired edit.
          next.editingId = undefined;
          delete next.editingHolders;
        } else if (existingHolders.length > 0) {
          next.editingHolders = existingHolders;
        }
      }
      // The queue was emptied meanwhile, so its status is gone, and both sides still name the same
      // one. A row without a status would never be sent, released or shown.
      if (next.messages.length && !next.status) next.status = incoming.status;
      // An older client owns the queue by asking, but never takes a live lease from
      // a window that holds it as a lease (that is an explicit takeover).
      const held = this.live(current) ? (current.drain as StoredLease) : undefined;
      if (owner && next.messages.length && (!held || held.holder === owner || held.legacy))
        next.drain = this.grant(current, owner, true);
      // The owner decided about the queue's state: a late acknowledgement's restore no longer
      // applies, and neither does a hold's reason (`save` drops it, a new pause never takes one).
      if (next.status !== "paused" || current.status !== "paused") delete next.holdReason;
      if ((current.settled as StoredSettled | undefined)?.prior && old.status !== incoming.status)
        next.settled = { ...next.settled!, prior: undefined } as StoredSettled;
      this.assertFits(next);
      for (const row of current.messages) {
        if (next.messages.some((entry) => entry.id === row.id)) continue;
        await this.removed(id, row.id);
        const key = ownerWrote(current, row) ? undefined : restoreKey(row);
        if (key)
          await this.db
            .prepare("INSERT OR IGNORE INTO session_queue_agent_removed VALUES (?, ?)")
            .run(id, key);
      }
      for (const row of next.messages) {
        if (current.messages.some((entry) => entry.id === row.id)) continue;
        const key = restoreKey(row);
        if (!key || !(await this.removedFromAgent(id, key))) continue;
        // A row with an author comes back only once, so nothing is delivered twice. Text without
        // one stays an agent's however often it is added back, also by a second client.
        if (row.author)
          await this.db
            .prepare("DELETE FROM session_queue_agent_removed WHERE session_id=? AND content=?")
            .run(id, key);
        else next.agentRows = [...agentRows(next), row.id];
      }
      return sameQueueValue(current, next) ? current : await this.save(id, next);
    });
  }
  /** Reads and changes a queue at once, so nothing sends or pauses a row in between. */
  async update(
    id: string,
    next: (queue: StoredQueue) => StoredQueue | undefined,
  ): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const after = next(queue);
      return after
        ? await this.change(id, queue, after, undefined, undefined, {
            parts: after.completionParts,
          })
        : queue;
    });
  }
  private assertFits(queue: SharedQueue): void {
    if (queue.messages.length > 100 || Buffer.byteLength(JSON.stringify(queue)) > 3 * 1024 * 1024)
      throw new HostDomainRefusalError("QUEUE_FULL", "validation", false, "Shared queue is full.");
  }
  /**
   * Accepts a steer as a queued row at the tail, waiting to steer `runId`. Without a run (its
   * turn is over) it is an ordinary row. A retry of an accepted steer (the row is queued, or was
   * sent or removed) changes nothing. `runOnly`: the row never runs from the queue (a steer no
   * owner's client sent). `agentText`: the owner did not write it, whoever sent it.
   */
  async park(
    id: string,
    runId: string | undefined,
    row: QueuedMessage,
    options: { runOnly?: boolean; agentText?: boolean } = {},
  ): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (
        queue.messages.some((entry) => entry.id === row.id) ||
        (await this.wasRemoved(id, row.id))
      )
        return;
      const next = {
        ...queue,
        messages: [...queue.messages, row],
        status: queue.status ?? "active",
        ...(runId === undefined
          ? {}
          : {
              steerWhenReady: { ...queue.steerWhenReady, [row.id]: runId },
              steeredRows: [...steeredRows(queue), row.id],
            }),
        ...(options.runOnly ? { steerRunOnly: [...runOnlyRows(queue), row.id] } : {}),
        ...(options.agentText ? { agentRows: [...agentRows(queue), row.id] } : {}),
      } as StoredQueue;
      this.assertFits(next);
      await this.save(id, next);
    });
  }
  /** A queued row the owner chose to steer: it steers `runId` as soon as that turn can take it. */
  async markSteer(id: string, rowId: string, runId: string): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (!queue.messages.some((entry) => entry.id === rowId))
        throw new HostDomainRefusalError(
          "QUEUE_CHANGED",
          "conflict",
          false,
          "The shared queue changed. Refresh it before sending.",
        );
      if (queue.steerWhenReady?.[rowId] === runId) return;
      await this.save(id, {
        ...queue,
        steerWhenReady: { ...queue.steerWhenReady, [rowId]: runId },
        steeredRows: [...new Set([...steeredRows(queue), rowId])],
      } as StoredQueue);
    });
  }
  /**
   * The first row waiting to steer `runId`, claimed for the host. `blocked` while its owner edits
   * the queue, another send is in flight or its delivery is in doubt; `none` when nothing waits.
   */
  async nextParked(
    id: string,
    runId: string,
  ): Promise<
    | { kind: "none" }
    | { kind: "blocked" }
    | { kind: "claimed"; row: QueuedMessage; token: string; ownerText: boolean }
  > {
    return this.db.scope(async () => {
      await this.ready;
      let queue = await this.get(id);
      if (this.editStale(queue)) queue = await this.reapStale(id);
      const row = queue.messages.find((entry) => queue.steerWhenReady?.[entry.id] === runId);
      if (!row) return { kind: "none" } as const;
      if (queue.claim || queue.editingId || row.deliveryUnknown)
        return { kind: "blocked" } as const;
      const token = randomUUID();
      await this.save(id, {
        ...queue,
        claim: { id: row.id, clientId: HOST_STEER_CLIENT, token, at: this.now() } as StoredClaim,
      });
      return { kind: "claimed", row, token, ownerText: ownerWrote(queue, row) } as const;
    });
  }
  /**
   * Who wrote a queued row, read from what the Host stored and never from the sender. A row that
   * is not there is nobody's, so nothing in it acts as the owner's.
   */
  async rowSource(
    id: string,
    rowId: string,
  ): Promise<{ owner: boolean; author?: QueuedMessage["author"] }> {
    const queue = await this.get(id);
    const row = queue.messages.find((entry) => entry.id === rowId);
    if (!row) return { owner: false };
    return { owner: ownerWrote(queue, row), ...(row.author ? { author: row.author } : {}) };
  }
  /**
   * What happened to the claimed steer. Delivered removes the row. Otherwise the whole batch of
   * its run ends: an owner's rows stay queued in place, unmarked, and run next; a run-only row
   * that certainly was not written is removed for good. A doubt holds the row and pauses the queue.
   * `own_turn`: the row cannot join any turn and was not written. Only its own mark is removed,
   * so the rest of the batch still steers and this row goes out after the turn.
   */
  async settleParked(
    id: string,
    token: string,
    outcome: "delivered" | "not_delivered" | "unknown" | "own_turn",
  ): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const rowId =
        queue.claim?.token === token
          ? queue.claim.id
          : queue.settled?.token === token
            ? queue.settled.id
            : undefined;
      const runId = rowId === undefined ? undefined : queue.steerWhenReady?.[rowId];
      const runOnly = rowId !== undefined && runOnlyRows(queue).includes(rowId);
      await this.settleSteer(id, token, outcome === "own_turn" ? "not_delivered" : outcome);
      if (outcome === "delivered") return;
      if (runOnly) {
        // Certainly not written: gone for good. In doubt: held, and never a run-only row again.
        if (outcome === "unknown") await this.clearRunOnly(id, rowId!);
        else await this.removeRows(id, [rowId!]);
      }
      if (outcome === "own_turn") {
        if (rowId !== undefined) await this.unmarkSteer(id, rowId);
      } else if (runId !== undefined) await this.clearRun(id, runId);
    });
  }
  /**
   * The run ended or can no longer take steers: its waiting rows stay queued as ordinary rows,
   * and its run-only rows are removed for good. A row being delivered right now is left to its
   * claim.
   */
  async clearRun(id: string, runId: string): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const runOnly = runOnlyRows(queue);
      // A run-only row in doubt is left to its settlement too: it may have been written.
      const held = (rowId: string) =>
        runOnly.includes(rowId) &&
        queue.messages.some((row) => row.id === rowId && row.deliveryUnknown);
      const waiting = Object.entries(queue.steerWhenReady ?? {}).filter(
        ([rowId, owner]) => owner === runId && queue.claim?.id !== rowId && !held(rowId),
      );
      if (!waiting.length) return;
      const dropped = waiting.map(([rowId]) => rowId).filter((rowId) => runOnly.includes(rowId));
      for (const rowId of dropped) await this.removed(id, rowId);
      const marks = Object.entries(queue.steerWhenReady ?? {}).filter(
        ([rowId]) => !waiting.some(([waitingId]) => waitingId === rowId),
      );
      const messages = queue.messages.filter((row) => !dropped.includes(row.id));
      await this.save(id, {
        ...queue,
        messages,
        status: messages.length ? queue.status : undefined,
        editingId: dropped.includes(queue.editingId ?? "") ? undefined : queue.editingId,
        steerWhenReady: marks.length ? Object.fromEntries(marks) : undefined,
      });
    });
  }
  /**
   * Takes a run-only steer back before the Host claimed it: the sender gave up waiting. Atomic with
   * the claim, so a row is withdrawn or delivered, never both. `claimed`: it is being written,
   * its outcome is unknown. `held`: it may have been written. `kept`: not a run-only row.
   */
  async withdrawRunOnly(
    id: string,
    rowId: string,
  ): Promise<"withdrawn" | "gone" | "claimed" | "held" | "kept"> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      const row = queue.messages.find((entry) => entry.id === rowId);
      if (!row) return "gone";
      if (queue.claim?.id === rowId) return "claimed";
      if (row.deliveryUnknown) return "held";
      if (!runOnlyRows(queue).includes(rowId)) return "kept";
      await this.removeRows(id, [rowId]);
      return "withdrawn";
    });
  }
  /** Removes rows that certainly were not written, and tombstones them so nothing adds them back. */
  private async removeRows(id: string, rowIds: readonly string[]): Promise<void> {
    const queue = await this.get(id);
    for (const rowId of rowIds) await this.removed(id, rowId);
    const messages = queue.messages.filter((row) => !rowIds.includes(row.id));
    await this.save(id, {
      ...queue,
      messages,
      status: messages.length ? queue.status : undefined,
      editingId: rowIds.includes(queue.editingId ?? "") ? undefined : queue.editingId,
    });
  }
  private async unmarkSteer(id: string, rowId: string): Promise<void> {
    const queue = await this.get(id);
    if (queue.steerWhenReady?.[rowId] === undefined) return;
    const marks = Object.entries(queue.steerWhenReady).filter(([entry]) => entry !== rowId);
    await this.save(id, {
      ...queue,
      steerWhenReady: marks.length ? Object.fromEntries(marks) : undefined,
    });
  }
  /** A held row stays for the owner to decide; it may run from the queue, but as an agent's text. */
  private async clearRunOnly(id: string, rowId: string): Promise<void> {
    const queue = await this.get(id);
    const next = runOnlyRows(queue).filter((entry) => entry !== rowId);
    if (next.length === runOnlyRows(queue).length) return;
    await this.save(id, {
      ...queue,
      steerRunOnly: next,
      agentRows: [...agentRows(queue), rowId],
    } as StoredQueue);
  }
  private async wasRemoved(id: string, messageId: string): Promise<boolean> {
    return !!(await this.db
      .prepare("SELECT 1 FROM session_queue_removed WHERE session_id=? AND message_id=?")
      .get(id, messageId));
  }
  private async removedFromAgent(id: string, key: string): Promise<boolean> {
    return !!(await this.db
      .prepare("SELECT 1 FROM session_queue_agent_removed WHERE session_id=? AND content=?")
      .get(id, key));
  }
  private parse(raw: unknown): RemoteQueue {
    if (!raw || typeof raw !== "object") throw invalidQueue("Invalid queue");
    const value = raw as RemoteQueue;
    if (!Array.isArray(value.messages) || value.messages.length > 100)
      throw invalidQueue("Invalid queue messages");
    const messages = checkInput(() => restoreQueuedMessages(value.messages));
    if (
      messages.length !== value.messages.length ||
      new Set(messages.map((row) => row.id)).size !== messages.length
    )
      throw invalidQueue("Invalid queued message");
    if (
      value.status !== undefined &&
      !["active", "paused", "restored", "resuming"].includes(value.status)
    )
      throw invalidQueue("Invalid queue status");
    if (
      value.editingId !== undefined &&
      (typeof value.editingId !== "string" || !messages.some((row) => row.id === value.editingId))
    )
      throw invalidQueue("Invalid queued edit");
    // A shared queue is never "restored": an owner's wait is a pause.
    return {
      messages,
      status: value.status === "restored" ? "paused" : value.status,
      editingId: value.editingId,
    };
  }
  async assertSend(
    id: string,
    rowId: string,
    clientId: string,
    revision: number,
    steer = false,
    authority: SendAuthority = {},
  ): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      // The host promotes a parked steer itself; nobody else may send it.
      if (queue.steerWhenReady?.[rowId])
        throw new HostDomainRefusalError(
          "QUEUE_ROW_PARKED",
          "conflict",
          false,
          "This message is waiting to steer the running turn.",
        );
      if (this.live(queue)) {
        const drain = queue.drain!;
        if (
          drain.holder !== clientId ||
          (authority.epoch !== undefined && drain.epoch !== authority.epoch)
        )
          throw new QueueLeaseError();
      } else if (!steer && !authority.legacy) throw new QueueLeaseError();
      // Marking a row never sends it, so the Host's write of another steer does not hold it. That
      // write also moves the revision, so a mark is fenced by the row's content instead.
      const joins = steer && authority.joinsTurn === true && !authority.claimToken;
      const hostWritesOther =
        joins && queue.claim?.clientId === HOST_STEER_CLIENT && queue.claim.id !== rowId;
      const activeEdit = !!queue.editingId && !this.editStale(queue);
      if (
        (!joins && queue.revision !== revision) ||
        (authority.claimToken
          ? !queue.claim ||
            queue.claim.token !== authority.claimToken ||
            queue.claim.id !== rowId ||
            queue.claim.clientId !== clientId ||
            (authority.epoch !== undefined && queue.claim.epoch !== authority.epoch)
          : !!queue.claim && !hostWritesOther) ||
        activeEdit ||
        (!steer && queue.status !== "active") ||
        !queue.messages.some((row) => row.id === rowId && !row.deliveryUnknown) ||
        (!steer && queue.messages[0]?.id !== rowId)
      )
        throw new HostDomainRefusalError(
          "QUEUE_CHANGED",
          "conflict",
          false,
          "The shared queue changed. Refresh it before sending.",
        );
      return queue;
    });
  }
  async claim(
    id: string,
    rowId: string,
    clientId: string,
    revision: number,
    steer = false,
    authority: SendAuthority = {},
  ): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.assertSend(id, rowId, clientId, revision, steer, authority);
      // An older client sends under a lease it never asked for: hold one for the send.
      const drain =
        authority.legacy && !this.live(queue) ? this.grant(queue, clientId, true) : queue.drain;
      const staleEdit = this.editStale(queue);
      return await this.save(id, {
        ...queue,
        ...(staleEdit ? { editingId: undefined } : {}),
        drain,
        claim: {
          id: rowId,
          clientId,
          token: randomUUID(),
          epoch: drain?.epoch,
          at: this.now(),
          ...(authority.legacy ? { legacy: true } : {}),
        } as StoredClaim,
      });
    });
  }
  async finish(id: string, token: string, accepted: boolean, epoch?: number): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (queue.settled?.token === token && queue.settled.accepted === accepted) return queue;
      const given = queue.settled?.token === token ? queue.settled : undefined;
      if (given?.reaped && given.id) {
        // The sender came back after its send was given up as unconfirmed.
        if (!accepted)
          return await this.save(id, { ...queue, settled: { ...given, accepted: false } });
        await this.removed(id, given.id);
        const messages = queue.messages.filter((row) => row.id !== given.id);
        // The doubt about this row is what paused the queue: with it settled, the
        // queue goes on as it was, unless its owner decided something meanwhile.
        const resume =
          (given as StoredSettled).prior === "active" &&
          queue.status === "paused" &&
          !queue.editingId &&
          !messages.some((row) => row.deliveryUnknown);
        return await this.save(id, {
          ...queue,
          messages,
          status: !messages.length ? undefined : resume ? "active" : queue.status,
          editingId: messages.length ? queue.editingId : undefined,
          settled: { ...given, accepted: true, prior: undefined } as StoredSettled,
        });
      }
      if (queue.claim?.token !== token)
        throw new HostDomainRefusalError(
          "QUEUE_LEASE_CHANGED",
          "conflict",
          true,
          "Queued send no longer belongs to this client.",
        );
      if (epoch !== undefined && queue.claim.epoch !== undefined && queue.claim.epoch !== epoch)
        throw new QueueLeaseError();
      const messages = accepted
        ? queue.messages.filter((row) => row.id !== queue.claim!.id)
        : queue.messages;
      if (accepted) await this.removed(id, queue.claim.id);
      return await this.save(id, {
        ...queue,
        messages,
        status: messages.length ? queue.status : undefined,
        settled: { token, clientId: queue.claim.clientId, accepted },
        claim: undefined,
      });
    });
  }
  async consumed(id: string, rowId: string, claimToken?: string): Promise<SharedQueue> {
    return this.db.scope(async () => {
      await this.ready;
      const queue = await this.get(id);
      if (claimToken) {
        if (queue.claim?.id !== rowId || queue.claim.token !== claimToken)
          throw new QueueLeaseError();
        return this.finish(id, claimToken, true, queue.claim.epoch);
      }
      const messages = queue.messages.filter((row) => row.id !== rowId);
      await this.removed(id, rowId);
      return await this.save(id, {
        ...queue,
        messages,
        status: messages.length ? queue.status : undefined,
      });
    });
  }
  /** Only this command's claim may change its row. Recovery can run after a manual resolution. */
  async settleSteer(
    id: string,
    token: string,
    outcome: "delivered" | "not_delivered" | "unknown",
  ): Promise<void> {
    const queue = await this.get(id);
    if (queue.claim?.token === token) {
      if (outcome === "unknown") await this.reapStale(id, token);
      else await this.finish(id, token, outcome === "delivered");
      return;
    }
    const settled = queue.settled as StoredSettled | undefined;
    if (
      settled?.token !== token ||
      !settled.reaped ||
      settled.accepted ||
      !queue.messages.some((row) => row.id === settled.id && row.deliveryUnknown)
    )
      return;
    if (outcome === "delivered") await this.finish(id, token, true);
    if (outcome === "not_delivered") {
      const messages = queue.messages.map((row) =>
        row.id === settled.id ? { ...row, deliveryUnknown: undefined } : row,
      );
      await this.save(id, {
        ...queue,
        messages,
        settled: { token, clientId: settled.clientId, accepted: false },
      });
    }
  }
  async delete(id: string): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      await this.db.prepare("DELETE FROM session_queues WHERE session_id=?").run(id);
      await this.db.prepare("DELETE FROM session_queue_removed WHERE session_id=?").run(id);
      await this.db.prepare("DELETE FROM session_queue_agent_removed WHERE session_id=?").run(id);
      this.db.afterCommit(() => {
        this.leases.delete(id);
        this.noteChange(id);
        this.onChange?.(id);
      });
    });
  }
  private async removed(id: string, rowId: string): Promise<void> {
    // Tombstones live as long as the conversation (`delete` clears them). A stale client's
    // retry (a lost reply, a saved offline edit) carries no deadline, no base revision and
    // its rows no creation time, so no age or count limit can tell a retry that must still
    // be refused from one that may be accepted: pruning lets an old mutation add a removed
    // row back. Named columns also fit a table that gained `removed_at` from an earlier build.
    await this.db
      .prepare("INSERT OR IGNORE INTO session_queue_removed (session_id, message_id) VALUES (?, ?)")
      .run(id, rowId);
  }
}
