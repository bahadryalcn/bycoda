import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Protection lasts this long unless capacity pressure evicts an older finished entry. */
export const CALL_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Capacity pressure never evicts an entry younger than this; new writes fail closed instead. */
export const CALL_LEDGER_MIN_PROTECTION_MS = 24 * 60 * 60 * 1000;
export const CALL_LEDGER_CAPACITY = 20_000;
/**
 * A reservation another Host instance left unsent may still be starting its dispatch. The
 * longest call deadline (110 s) plus connection setup stays below this lease.
 */
export const CALL_LEDGER_RESERVATION_LEASE_MS = 3 * 60 * 1000;
const FORMAT = "1";

/** One ledger per Host data directory; the Host owner lease keeps a single writer. */
export const callLedgerPath = (dataDir: string) => join(dataDir, "mcp-hub", "call-ledger.sqlite3");
const BUSY_TIMEOUT_MS = 2_000;
const UNKEYED_REPEAT_MS = 30_000;
/** How long an unkeyed write of unknown outcome blocks the identical call. */
const UNKEYED_UNKNOWN_MS = 10 * 60_000;
const DISTINCT_CALL =
  "a caller that can set a new bycoda.dev/requestId can send it as a distinct call now";
/** Starts the request ID that the Host makes for a write without one. It is not a stable key. */
export const KEYLESS_CALL = "keyless_";

export type CallLedgerOptions = {
  now?: () => number;
  capacity?: number;
  retentionMs?: number;
  minProtectionMs?: number;
  leaseMs?: number;
  /** Test seam for a dead previous Host process. */
  processAlive?: (pid: number) => boolean;
};

type Row = {
  fingerprint: string;
  state: "reserved" | "dispatched" | "completed" | "aborted";
  outcome: "ok" | "error" | null;
  owner: string;
  updated_at: number;
};

/** A ledger refusal; the write was not sent by this attempt. */
export class CallLedgerRefusal extends Error {
  constructor(
    readonly reason:
      | "different-call"
      | "completed"
      | "unknown"
      | "pending"
      | "full"
      | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "CallLedgerRefusal";
  }
}

const unavailable = () =>
  new CallLedgerRefusal(
    "unavailable",
    "MCP write protection is unavailable, so the write was not sent. Try again later.",
  );

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One durable attempt. Every step after `reserve` is conditional on owning this attempt. */
export interface CallReservation {
  /** Durable before the request leaves; throws (and the caller must not send) when it cannot be. */
  markDispatched(): void;
  /** The upstream replied, with or without an error result. */
  settle(outcome: "ok" | "error"): void;
  /** The server never ran it (not sent, or refused); the same requestId may run again later. */
  release(): void;
  /** Ended after dispatch without a reply; the entry keeps the unknown outcome. */
  abandon(): void;
}

/**
 * Durable replay protection for external MCP writes and unclassified calls.
 *
 * Stores only keyed hashes of the scope and call, the attempt state and timestamps; never
 * arguments, results or credentials. The hash key is a random secret kept in the same file,
 * so keys stay stable across Host restarts. Each operation opens its own connection inside an
 * immediate transaction, so reservations are atomic and no handle outlives the call.
 */
export class McpCallLedger {
  private readonly owner = `${process.pid}:${randomUUID()}`;
  /** Keys this instance is executing; a same-instance reservation without one is a leftover. */
  private readonly active = new Set<string>();
  private readonly now: () => number;
  private readonly capacity: number;
  private readonly retentionMs: number;
  private readonly minProtectionMs: number;
  private readonly leaseMs: number;
  private readonly processAlive: (pid: number) => boolean;

  constructor(
    private readonly path: string,
    options: CallLedgerOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.capacity = options.capacity ?? CALL_LEDGER_CAPACITY;
    this.retentionMs = options.retentionMs ?? CALL_LEDGER_RETENTION_MS;
    this.minProtectionMs = options.minProtectionMs ?? CALL_LEDGER_MIN_PROTECTION_MS;
    this.leaseMs = options.leaseMs ?? CALL_LEDGER_RESERVATION_LEASE_MS;
    this.processAlive = options.processAlive ?? defaultProcessAlive;
  }

  /** A changed tool annotation must not make a prior write replayable as a read.
   * Never create a ledger or reserve a row for a read-only call. */
  checkRead(scope: string, unkeyed = false): void {
    if (!this.path) return;
    let db: DatabaseSync | undefined;
    try {
      if (!statSync(this.path, { throwIfNoEntry: false })) return;
      db = new DatabaseSync(this.path, { readOnly: true });
      const secret = this.readSecret(db);
      const key = createHmac("sha256", secret).update(`scope\0${scope}`).digest("hex");
      const now = this.now();
      const row = db
        .prepare(
          "SELECT fingerprint, state, outcome, owner, updated_at FROM calls WHERE key = ? AND expires_at > ?",
        )
        .get(key, now) as Row | undefined;
      if (row) this.refuseUnlessReclaimable(key, row, now, unkeyed);
    } catch (error) {
      if (error instanceof CallLedgerRefusal) throw error;
      throw new CallLedgerRefusal(
        "unavailable",
        "Cannot verify prior MCP writes. The call was not sent.",
      );
    } finally {
      db?.close();
    }
  }

  /** Atomically claims `scope` for the call described by `material`, or throws a refusal. */
  reserve(scope: string, material: string, unkeyed = false): CallReservation {
    const attempt = randomUUID();
    const key = this.transaction((db, secret) => {
      const key = createHmac("sha256", secret).update(`scope\0${scope}`).digest("hex");
      const fingerprint = createHmac("sha256", secret).update(`call\0${material}`).digest("hex");
      const now = this.now();
      db.prepare("DELETE FROM calls WHERE expires_at <= ?").run(now);
      const row = db
        .prepare("SELECT fingerprint, state, outcome, owner, updated_at FROM calls WHERE key = ?")
        .get(key) as Row | undefined;
      if (row) {
        if (row.fingerprint !== fingerprint)
          throw new CallLedgerRefusal(
            "different-call",
            "requestId was already used for a different call.",
          );
        if (unkeyed && row.state === "completed") {
          const left = row.updated_at + UNKEYED_REPEAT_MS - now;
          if (left > 0)
            throw new CallLedgerRefusal(
              "completed",
              `Identical MCP write already ran less than 30 seconds ago. Check the target. The same call is accepted again in ${Math.ceil(left / 1000)} seconds; ${DISTINCT_CALL}.`,
            );
        } else this.refuseUnlessReclaimable(key, row, now, unkeyed);
        db.prepare(
          "UPDATE calls SET state = 'reserved', outcome = NULL, owner = ?, attempt = ?, created_at = ?, updated_at = ?, expires_at = ? WHERE key = ?",
        ).run(this.owner, attempt, now, now, now + this.retentionMs, key);
        return key;
      }
      this.makeRoom(db, now);
      db.prepare(
        "INSERT INTO calls (key, fingerprint, state, owner, attempt, created_at, updated_at, expires_at) VALUES (?, ?, 'reserved', ?, ?, ?, ?, ?)",
      ).run(key, fingerprint, this.owner, attempt, now, now, now + this.retentionMs);
      return key;
    });
    this.active.add(key);
    let open = true;
    const finish = (state: "completed" | "aborted", outcome: "ok" | "error" | null) => {
      if (!open) return;
      open = false;
      this.active.delete(key);
      try {
        this.transaction((db) => {
          db.prepare(
            "UPDATE calls SET state = ?, outcome = ?, updated_at = ? WHERE key = ? AND attempt = ?",
          ).run(state, outcome, this.now(), key, attempt);
        });
      } catch {
        // Fail closed: a dispatched entry keeps its unknown outcome; an unsent one stays
        // reserved and only this instance or an expired lease can reclaim it.
      }
    };
    return {
      markDispatched: () => {
        if (!open) throw unavailable();
        this.transaction((db) => {
          const changed = db
            .prepare(
              "UPDATE calls SET state = 'dispatched', updated_at = ? WHERE key = ? AND attempt = ? AND state = 'reserved'",
            )
            .run(this.now(), key, attempt).changes;
          if (changed !== 1) throw unavailable();
        });
      },
      settle: (outcome) => finish("completed", outcome),
      release: () => finish("aborted", null),
      abandon: () => {
        open = false;
        this.active.delete(key);
      },
    };
  }

  private refuseUnlessReclaimable(key: string, row: Row, now: number, unkeyed: boolean) {
    if (row.state === "aborted") return;
    if (row.state === "completed")
      throw new CallLedgerRefusal(
        "completed",
        `MCP write already ran for this requestId (${
          row.outcome === "error" ? "it returned an error" : "it succeeded"
        }); its result is no longer kept. Do not repeat it. Use a new requestId only for a new, intended write.`,
      );
    if (row.state === "dispatched" && unkeyed) {
      // Without a key the block is short: the caller cannot name another attempt.
      const left = row.updated_at + UNKEYED_UNKNOWN_MS - now;
      if (left <= 0 && !this.active.has(key)) return;
      throw new CallLedgerRefusal(
        "unknown",
        `An identical MCP write was sent earlier and its result is unknown. Check the target. The same call is accepted again in ${Math.max(1, Math.ceil(left / 60_000))} minutes; ${DISTINCT_CALL}.`,
      );
    }
    if (row.state === "dispatched")
      throw new CallLedgerRefusal(
        "unknown",
        "MCP write outcome unknown: it was sent before an interruption. Check the target before any new write; this requestId will not send it again.",
      );
    // A reservation records that nothing was sent yet; reclaim it once no attempt can be live.
    const [pid] = row.owner.split(":");
    const ownerPid = Number(pid);
    const reclaimable =
      row.owner === this.owner
        ? !this.active.has(key)
        : now - row.updated_at >= this.leaseMs ||
          (Number.isSafeInteger(ownerPid) &&
            ownerPid !== process.pid &&
            !this.processAlive(ownerPid));
    if (!reclaimable)
      throw new CallLedgerRefusal(
        "pending",
        "An earlier attempt with this requestId is still starting. Try again shortly with the same requestId.",
      );
  }

  /** Expired entries are already gone; under pressure evict the oldest finished entries. */
  private makeRoom(db: DatabaseSync, now: number) {
    const count = () => (db.prepare("SELECT count(*) AS n FROM calls").get() as { n: number }).n;
    const excess = count() - this.capacity + 1;
    if (excess <= 0) return;
    db.prepare(
      "DELETE FROM calls WHERE key IN (SELECT key FROM calls WHERE state <> 'reserved' AND created_at <= ? ORDER BY created_at LIMIT ?)",
    ).run(now - this.minProtectionMs, excess);
    if (count() >= this.capacity)
      throw new CallLedgerRefusal(
        "full",
        "Too many recent MCP writes are protected against replay, so the write was not sent. Try again later.",
      );
  }

  private transaction<T>(work: (db: DatabaseSync, secret: Buffer) => T): T {
    let db: DatabaseSync;
    try {
      // An empty path would open a throwaway database; that is no protection.
      if (!this.path) throw unavailable();
      mkdirSync(dirname(this.path), { recursive: true });
      db = new DatabaseSync(this.path);
    } catch {
      throw unavailable();
    }
    try {
      let secret: Buffer;
      try {
        db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA synchronous = FULL`);
        db.exec("BEGIN IMMEDIATE");
        secret = this.prepare(db);
      } catch {
        throw unavailable();
      }
      let result: T;
      try {
        result = work(db, secret);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error instanceof CallLedgerRefusal ? error : unavailable();
      }
      try {
        db.exec("COMMIT");
      } catch {
        throw unavailable();
      }
      return result;
    } finally {
      try {
        if (db.isTransaction) db.exec("ROLLBACK");
      } finally {
        db.close();
      }
    }
  }

  /** Creates the schema once; refuses a file of another format or with a lost secret. */
  private prepare(db: DatabaseSync): Buffer {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS calls (
        key TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('reserved', 'dispatched', 'completed', 'aborted')),
        outcome TEXT CHECK (outcome IN ('ok', 'error')),
        owner TEXT NOT NULL,
        attempt TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS calls_expiry ON calls (expires_at);
      CREATE INDEX IF NOT EXISTS calls_created ON calls (created_at);
    `);
    if (!db.prepare("SELECT 1 FROM meta LIMIT 1").get()) {
      if (db.prepare("SELECT 1 FROM calls LIMIT 1").get()) throw unavailable();
      const secret = randomBytes(32);
      const insert = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
      insert.run("format", FORMAT);
      insert.run("secret", secret.toString("hex"));
      return secret;
    }
    return this.readSecret(db);
  }

  private readSecret(db: DatabaseSync): Buffer {
    const meta = new Map(
      (
        db.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>
      ).map((row) => [row.key, row.value]),
    );
    const secret = meta.get("secret");
    if (meta.get("format") !== FORMAT || !secret || !/^[0-9a-f]{64}$/.test(secret))
      throw unavailable();
    return Buffer.from(secret, "hex");
  }
}
