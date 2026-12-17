import { createHash, randomUUID } from "node:crypto";
import { requestedByName } from "../desktop/desktopCommand";
import type { StoreDatabase } from "../store-db";
import {
  inboxOperationWrites,
  isMessageOperation,
  REMOTE_INBOX_VERSION,
  safeInboxError,
  type DesktopInboxJob,
  type DesktopInboxPayload,
  type RemoteInboxAvailability,
  type RemoteInboxOperation,
  type RemoteInboxReceipt,
  type RemoteInboxTarget,
} from "../../src/features/inbox/model/remoteInbox";
const CLIENT_STALE_MS = 20000;
const START_DEADLINE_MS = 60000;
const RUN_DEADLINE_MS = 120000;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;
const MESSAGE_MARKER = '{"privateMessage":true}';
type JobRow = {
  id: string;
  owner_hash: string;
  request_id: string;
  signature: string;
  operation_json: string;
  writes: number;
  state: RemoteInboxReceipt["state"];
  client_key: string | null;
  result_json: string | null;
  error: string | null;
  deadline: number;
  expires: number;
  requested_by: string | null;
};
/** A job as delivered to the desktop; `requestedBy` is the remote device's name. */
type DeliveredInboxJob = DesktopInboxJob & { requestedBy?: string };
function operationSignature(operation: DesktopInboxJob["operation"]): string {
  // A native permit is minted per attempt and never identifies the request.
  const payload = "permit" in operation ? { ...operation, permit: undefined } : operation;
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}
/** Durable receipts with short dispatch leases. Credentials never enter this table.
 * A dispatched write is never replayed, even across a host/desktop restart. */
export class ProviderInboxBridge {
  private readonly clients = new Map<string, number>();
  private readonly messagingClients = new Set<string>();
  // The durable receipt prevents replay. Neither message text nor provider data enters SQLite.
  private readonly messages = new Map<
    string,
    { expires: number; payload: string; completed?: boolean }
  >();
  // In-memory summary of `remote_inbox_jobs` so idle desktop heartbeats do zero SQLite reads.
  private scheduleKnown = false;
  private hasRows = false;
  private hasQueuedPublic = false;
  private hasQueuedPrivate = false;
  private nextDueAt: number | null = null;
  readonly ready: Promise<void>;
  constructor(
    private readonly db: StoreDatabase,
    private readonly now = Date.now,
  ) {
    this.ready = this.db.scope(async () => await this.initialize(this.db));
    void this.ready.catch(() => undefined);
  }
  private async initialize(db: StoreDatabase): Promise<void> {
    await db.exec(`CREATE TABLE IF NOT EXISTS remote_inbox_jobs (
      id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, request_id TEXT NOT NULL,
      signature TEXT NOT NULL, operation_json TEXT NOT NULL, writes INTEGER NOT NULL,
      state TEXT NOT NULL, client_key TEXT, result_json TEXT, error TEXT,
      deadline INTEGER NOT NULL, expires INTEGER NOT NULL,
      UNIQUE(owner_hash, request_id)
    );
    CREATE INDEX IF NOT EXISTS remote_inbox_jobs_state_deadline ON remote_inbox_jobs(state, deadline);
    CREATE INDEX IF NOT EXISTS remote_inbox_jobs_expires ON remote_inbox_jobs(expires);`);
    await db
      .prepare(
        "UPDATE remote_inbox_jobs SET state=CASE WHEN writes=1 THEN 'uncertain' ELSE 'failed' END, error=? WHERE state='running'",
      )
      .run(
        "The host restarted before the desktop reported the result. Refresh the provider before retrying.",
      );
    const columns = (await db.prepare("PRAGMA table_info(remote_inbox_jobs)").all()) as {
      name: string;
    }[];
    if (!columns.some((column) => column.name === "requested_by"))
      await db.exec("ALTER TABLE remote_inbox_jobs ADD COLUMN requested_by TEXT");
    await db
      .prepare(
        "UPDATE remote_inbox_jobs SET state='failed', error='Refresh the conversation.' WHERE state='queued' AND operation_json=?",
      )
      .run(MESSAGE_MARKER);
    await this.prune();
    await this.syncSchedule();
  }
  private async syncSchedule(): Promise<void> {
    const row = (await this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN state='queued' AND operation_json<>? THEN 1 ELSE 0 END) AS queued_public,
           SUM(CASE WHEN state='queued' AND operation_json=? THEN 1 ELSE 0 END) AS queued_private,
           MIN(CASE WHEN state IN ('queued','running') AND deadline < expires THEN deadline ELSE expires END) AS next_due
         FROM remote_inbox_jobs`,
      )
      .get(MESSAGE_MARKER, MESSAGE_MARKER)) as {
      total: number;
      queued_public: number | null;
      queued_private: number | null;
      next_due: number | null;
    };
    this.hasRows = Number(row.total) > 0;
    this.hasQueuedPublic = Number(row.queued_public ?? 0) > 0;
    this.hasQueuedPrivate = Number(row.queued_private ?? 0) > 0;
    this.nextDueAt =
      row.next_due === null || row.next_due === undefined ? null : Number(row.next_due);
    this.scheduleKnown = true;
  }
  async availability(): Promise<RemoteInboxAvailability> {
    return this.db.scope(async () => {
      await this.ready;
      await this.prune();
      return this.availabilityNow();
    });
  }
  /** Client liveness only. Callers prune in their own scope first; `request` relies on that to prune once. */
  private availabilityNow(): RemoteInboxAvailability {
    return [...this.clients.values()].some((time) => this.now() - time <= CLIENT_STALE_MS)
      ? {
          available: true,
          ...([...this.clients.keys()].some((key) => this.messagingClients.has(key))
            ? { messaging: true }
            : {}),
        }
      : {
          available: false,
          reason:
            "Open the updated bycoda desktop app on this computer to manage its connected inbox providers.",
        };
  }
  async request(
    ownerHash: string,
    requestId: unknown,
    operation: DesktopInboxJob["operation"],
    requestedBy?: string,
  ): Promise<RemoteInboxReceipt> {
    return this.db.scope(async () => {
      await this.ready;
      await this.prune();
      const receipt = await this.findReceipt(ownerHash, requestId, operation);
      if (receipt) return receipt;
      if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(requestId))
        throw new Error("Invalid inbox request ID.");
      const encoded = JSON.stringify(operation);
      const signature = operationSignature(operation);
      const available = this.availabilityNow();
      if (!available.available) throw new Error(available.reason);
      const privateMessage = isMessageOperation(operation);
      if (privateMessage && !available.messaging)
        throw new Error("Open the updated desktop app to use Mail or Slack.");
      const count = (await this.db
        .prepare(
          "SELECT count(*) AS total FROM remote_inbox_jobs WHERE state IN ('queued','running')",
        )
        .get()) as {
        total: number;
      };
      if (count.total >= 64)
        throw new Error("Too many inbox requests are waiting for the desktop. Try again shortly.");
      const ownerCount = (await this.db
        .prepare("SELECT count(*) AS total FROM remote_inbox_jobs WHERE owner_hash=?")
        .get(ownerHash)) as {
        total: number;
      };
      if (ownerCount.total >= 2000)
        throw new Error(
          "This device’s inbox request budget is full. Retry after older receipts expire.",
        );
      this.scheduleKnown = false;
      const id = randomUUID();
      const writes = inboxOperationWrites(operation);
      await this.db
        .prepare(
          "INSERT INTO remote_inbox_jobs (id,owner_hash,request_id,signature,operation_json,writes,state,deadline,expires,requested_by) VALUES (?,?,?,?,?,?,'queued',?,?,?)",
        )
        .run(
          id,
          ownerHash,
          requestId,
          signature,
          privateMessage ? MESSAGE_MARKER : encoded,
          writes ? 1 : 0,
          this.now() + START_DEADLINE_MS,
          this.now() + (writes ? 24 * 60 * 60000 : 15 * 60000),
          requestedByName(requestedBy) ?? null,
        );
      if (privateMessage)
        this.messages.set(id, { expires: this.now() + START_DEADLINE_MS, payload: encoded });
      // A phone re-asks for its list on every search or filter change and stops waiting for the
      // previous one. That earlier list, still queued, would otherwise take one of the desktop's
      // job slots (and minutes of provider reads) ahead of the request the phone now shows.
      if (operation.action === "list" && !writes)
        await this.db
          .prepare(
            "UPDATE remote_inbox_jobs SET state='failed',error=? WHERE owner_hash=? AND state='queued' AND writes=0 AND id<>? AND json_extract(operation_json,'$.action')='list'",
          )
          .run("A newer inbox list replaced this request.", ownerHash, id);
      await this.syncSchedule();
      return { id, state: "queued" };
    });
  }
  async result(ownerHash: string, requestId: unknown): Promise<RemoteInboxReceipt> {
    return this.db.scope(async () => {
      await this.ready;
      await this.prune();
      if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(requestId))
        throw new Error("Invalid inbox request ID.");
      const row = (await this.db
        .prepare("SELECT * FROM remote_inbox_jobs WHERE owner_hash=? AND request_id=?")
        .get(ownerHash, requestId)) as JobRow | undefined;
      if (!row)
        throw new Error(
          "Inbox receipt not found or expired. Refresh the provider before retrying a send.",
        );
      return this.receipt(row);
    });
  }
  /** Check a durable receipt before asking the owner again; mismatched payloads never reuse consent. */
  async existingRequest(
    ownerHash: string,
    requestId: unknown,
    operation: RemoteInboxOperation,
  ): Promise<RemoteInboxReceipt | null> {
    return this.db.scope(async () => {
      await this.ready;
      await this.prune();
      return this.findReceipt(ownerHash, requestId, operation);
    });
  }
  /** Receipt lookup without pruning; callers prune in the same scope first. */
  private async findReceipt(
    ownerHash: string,
    requestId: unknown,
    operation: DesktopInboxJob["operation"],
  ): Promise<RemoteInboxReceipt | null> {
    if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(requestId))
      throw new Error("Invalid inbox request ID.");
    const row = (await this.db
      .prepare("SELECT * FROM remote_inbox_jobs WHERE owner_hash=? AND request_id=?")
      .get(ownerHash, requestId)) as JobRow | undefined;
    if (!row) return null;
    if (row.signature !== operationSignature(operation))
      throw new Error("This inbox request ID already belongs to another operation.");
    return this.receipt(row);
  }
  /** Agent targets must come from a completed, scoped provider discovery receipt. */
  async assertListedTarget(ownerHash: string, item: RemoteInboxTarget, cwd: string): Promise<void> {
    return this.db.scope(async () => {
      await this.ready;
      await this.prune();
      const rows = await this.db
        .prepare(
          "SELECT operation_json, result_json FROM remote_inbox_jobs WHERE owner_hash=? AND state='completed' AND json_extract(operation_json,'$.action')='list' ORDER BY rowid DESC LIMIT 10",
        )
        .all(ownerHash);
      const path = (value: string) => {
        const normalized = value.replace(/\\/g, "/").replace(/\/$/, "");
        return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
          ? normalized.toLowerCase()
          : normalized;
      };
      for (const row of rows) {
        const operation = JSON.parse(String(row.operation_json)) as RemoteInboxOperation;
        if (
          operation.action !== "list" ||
          !operation.projects.some((project) => path(project.path) === path(cwd))
        )
          continue;
        const result = JSON.parse(String(row.result_json ?? "null")) as {
          items?: RemoteInboxTarget[];
        } | null;
        if (
          Array.isArray(result?.items) &&
          result.items.some(
            (target) =>
              target &&
              (!target.projectPath || path(target.projectPath) === path(cwd)) &&
              ["provider", "kind", "number", "repo", "id", "identifier"].every(
                (key) =>
                  (target as Record<string, unknown>)[key] ===
                    (item as Record<string, unknown>)[key] ||
                  (key === "repo" && !target.repo && !item.repo),
              ),
          )
        )
          return;
      }
      throw new Error(
        "Discover this project's Inbox items with inbox.providers.list and wait for its result before selecting a target.",
      );
    });
  }
  async beat(
    ownerHash: string,
    clientId: unknown,
    payload: unknown,
    thisComputer = false,
  ): Promise<{
    jobs: DeliveredInboxJob[];
    acked: string[];
  }> {
    await this.ready;
    const now = this.now();
    const validPayload =
      !!payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      (payload as DesktopInboxPayload).version === REMOTE_INBOX_VERSION &&
      typeof clientId === "string" &&
      /^[A-Za-z0-9_-]{1,200}$/.test(clientId);
    const input = validPayload ? (payload as DesktopInboxPayload) : undefined;
    const replies = input && Array.isArray(input.replies) ? input.replies.slice(0, 16) : [];
    const hasReplies = replies.some((reply) => !!reply && typeof reply.id === "string");
    if (!hasReplies) {
      let needsWrite: boolean;
      if (this.scheduleKnown) {
        const clientKey = validPayload ? `${ownerHash}:${clientId as string}` : undefined;
        const messaging = validPayload && thisComputer && input!.messaging === true;
        const queued =
          validPayload && (this.hasQueuedPublic || (messaging && this.hasQueuedPrivate));
        let staleClient = false;
        if (this.hasRows) {
          for (const [key, time] of this.clients) {
            if (key !== clientKey && now - time > CLIENT_STALE_MS) {
              staleClient = true;
              break;
            }
          }
        }
        const due = this.nextDueAt !== null && now >= this.nextDueAt;
        needsWrite = this.hasRows && (queued || staleClient || due);
      } else {
        // Idle heartbeats inspect the WAL read pool first so a busy writer never causes a
        // heartbeat fallback when there are no replies, queued jobs or expired rows.
        needsWrite = await this.db.readScope(async () => {
          const anyRow = await this.db.prepare("SELECT 1 FROM remote_inbox_jobs LIMIT 1").get();
          if (!anyRow) return false;
          const clientKey = validPayload ? `${ownerHash}:${clientId as string}` : undefined;
          if (validPayload) {
            const messaging = thisComputer && input!.messaging === true;
            const queued = await this.db
              .prepare(
                "SELECT 1 FROM remote_inbox_jobs WHERE state='queued' AND operation_json<>? LIMIT 1",
              )
              .get(messaging ? "" : MESSAGE_MARKER);
            if (queued) return true;
          }
          for (const [key, time] of this.clients) {
            if (key !== clientKey && now - time > CLIENT_STALE_MS) return true;
          }
          const due = await this.db
            .prepare(
              "SELECT 1 FROM remote_inbox_jobs WHERE expires<? OR (state IN ('queued','running') AND deadline<?) LIMIT 1",
            )
            .get(now, now);
          return !!due;
        });
      }
      if (!needsWrite) {
        this.pruneMemory(now);
        if (!validPayload) return { jobs: [], acked: [] };
        const clientKey = `${ownerHash}:${clientId as string}`;
        if (!this.clients.has(clientKey) && this.clients.size >= 16)
          throw new Error("Too many desktop inbox clients.");
        this.clients.set(clientKey, this.now());
        const messaging = thisComputer && input!.messaging === true;
        if (messaging) this.messagingClients.add(clientKey);
        else this.messagingClients.delete(clientKey);
        return { jobs: [], acked: [] };
      }
    }
    return this.db.scope(async () => {
      await this.ready;
      this.scheduleKnown = false;
      await this.prune();
      if (!validPayload || !input) {
        await this.syncSchedule();
        return { jobs: [], acked: [] };
      }
      const clientKey = `${ownerHash}:${clientId as string}`;
      if (!this.clients.has(clientKey) && this.clients.size >= 16)
        throw new Error("Too many desktop inbox clients.");
      this.clients.set(clientKey, this.now());
      const messaging = thisComputer && input.messaging === true;
      if (messaging) this.messagingClients.add(clientKey);
      else this.messagingClients.delete(clientKey);
      const acked: string[] = [];
      for (const reply of Array.isArray(input.replies) ? input.replies.slice(0, 16) : []) {
        if (!reply || typeof reply.id !== "string") continue;
        const row = (await this.db
          .prepare("SELECT * FROM remote_inbox_jobs WHERE id=? AND client_key=?")
          .get(reply.id, clientKey)) as JobRow | undefined;
        if (!row) continue;
        if (!thisComputer && row.operation_json === MESSAGE_MARKER) continue;
        // The same authenticated desktop still owns a dispatched write after its
        // lease expires. Persist its late reply before acknowledging delivery;
        // uncertain writes are never put back in the dispatch queue.
        if (row.state === "running" || (row.state === "uncertain" && row.result_json === null)) {
          if (typeof reply.error === "string") {
            await this.db
              .prepare("UPDATE remote_inbox_jobs SET state=?,error=? WHERE id=?")
              .run(
                row.writes ? "uncertain" : "failed",
                row.operation_json === MESSAGE_MARKER
                  ? "Refresh the conversation and check desktop access."
                  : safeInboxError(reply.error),
                row.id,
              );
          } else {
            const result = JSON.stringify(reply.result ?? null);
            if (Buffer.byteLength(result, "utf8") > MAX_RESULT_BYTES) {
              await this.db
                .prepare("UPDATE remote_inbox_jobs SET state=?,error=? WHERE id=?")
                .run(
                  row.writes ? "uncertain" : "failed",
                  "The provider response is too large. Use a narrower inbox filter.",
                  row.id,
                );
            } else {
              const privateMessage = row.operation_json === MESSAGE_MARKER;
              if (privateMessage) {
                this.messages.set(row.id, {
                  expires: this.now() + 120_000,
                  payload: result,
                  completed: true,
                });
                this.limitMessageResults();
              }
              await this.db
                .prepare(
                  "UPDATE remote_inbox_jobs SET state='completed',result_json=?,error=NULL WHERE id=?",
                )
                .run(privateMessage ? MESSAGE_MARKER : result, row.id);
            }
          }
        }
        acked.push(row.id);
      }
      const executing = (await this.db
        .prepare(
          "SELECT count(*) AS total FROM remote_inbox_jobs WHERE state='running' AND client_key=?",
        )
        .get(clientKey)) as {
        total: number;
      };
      const pending = (await this.db
        .prepare(
          "SELECT * FROM remote_inbox_jobs WHERE state='queued' AND operation_json<>? ORDER BY rowid LIMIT ?",
        )
        .all(messaging ? "" : MESSAGE_MARKER, Math.max(0, 6 - executing.total))) as JobRow[];
      const jobs: DeliveredInboxJob[] = [];
      for (const row of pending) {
        const encoded =
          row.operation_json === MESSAGE_MARKER
            ? this.messages.get(row.id)?.payload
            : row.operation_json;
        if (!encoded) continue;
        const deadline = this.now() + RUN_DEADLINE_MS;
        await this.db
          .prepare(
            "UPDATE remote_inbox_jobs SET state='running',client_key=?,deadline=? WHERE id=? AND state='queued'",
          )
          .run(clientKey, deadline, row.id);
        jobs.push({
          id: row.id,
          operation: JSON.parse(encoded) as DesktopInboxJob["operation"],
          deadline,
          ...(row.requested_by ? { requestedBy: row.requested_by } : {}),
        });
      }
      await this.syncSchedule();
      return { jobs, acked };
    });
  }
  private limitMessageResults() {
    let bytes = 0;
    for (const [id, item] of [...this.messages].reverse()) {
      if (!item.completed) continue;
      bytes += Buffer.byteLength(item.payload);
      if (bytes > 32 * 1024 * 1024) this.messages.delete(id);
    }
  }
  private receipt(row: JobRow): RemoteInboxReceipt {
    const result =
      row.result_json === MESSAGE_MARKER ? this.messages.get(row.id)?.payload : row.result_json;
    if (result === undefined)
      return {
        id: row.id,
        state: row.writes ? "uncertain" : "failed",
        error: "Refresh the conversation before retrying.",
      };
    return {
      id: row.id,
      state: row.state,
      ...(result === null ? {} : { result: JSON.parse(result) as unknown }),
      ...(row.error ? { error: row.error } : {}),
    };
  }
  private pruneMemory(now: number): void {
    for (const [id, message] of this.messages) if (message.expires <= now) this.messages.delete(id);
    for (const key of this.messagingClients)
      if (now - (this.clients.get(key) ?? 0) > CLIENT_STALE_MS) this.messagingClients.delete(key);
    for (const [key, time] of this.clients)
      if (now - time > CLIENT_STALE_MS) this.clients.delete(key);
  }
  private async prune(): Promise<void> {
    const now = this.now();
    for (const [id, message] of this.messages) if (message.expires <= now) this.messages.delete(id);
    for (const key of this.messagingClients)
      if (now - (this.clients.get(key) ?? 0) > CLIENT_STALE_MS) this.messagingClients.delete(key);
    // Every desktop heartbeat prunes; with no jobs (the usual idle case) only the
    // client clock needs it, not four table scans.
    if (!(await this.db.prepare("SELECT 1 FROM remote_inbox_jobs LIMIT 1").get())) {
      for (const [key, time] of this.clients)
        if (now - time > CLIENT_STALE_MS) this.clients.delete(key);
      this.hasRows = false;
      this.hasQueuedPublic = false;
      this.hasQueuedPrivate = false;
      this.nextDueAt = null;
      this.scheduleKnown = true;
      return;
    }
    this.scheduleKnown = false;
    await this.db
      .prepare(
        "UPDATE remote_inbox_jobs SET state='failed',error=? WHERE state='queued' AND deadline<?",
      )
      .run("The desktop did not start this request in time. Open the app and retry.", now);
    await this.db
      .prepare(
        "UPDATE remote_inbox_jobs SET state=CASE WHEN writes=1 THEN 'uncertain' ELSE 'failed' END,error=? WHERE state='running' AND deadline<?",
      )
      .run("The desktop did not report the result. Refresh the provider before retrying.", now);
    await this.db.prepare("DELETE FROM remote_inbox_jobs WHERE expires<?").run(now);
    for (const [key, time] of this.clients) {
      if (now - time <= CLIENT_STALE_MS) continue;
      this.clients.delete(key);
      await this.db
        .prepare(
          "UPDATE remote_inbox_jobs SET state=CASE WHEN writes=1 THEN 'uncertain' ELSE 'failed' END,error=? WHERE state='running' AND client_key=?",
        )
        .run(
          "The desktop disconnected before reporting the result. Refresh the provider before retrying.",
          key,
        );
    }
    await this.syncSchedule();
  }
}
