import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync, backup } from "node:sqlite";

// "reader" workers serve concurrent read-only transactions on the same WAL file; the
// default worker is the one writer that owns scopes, transactions and cursors.
const reader = workerData.role === "reader";
// A reader opens read-only, so no statement can turn `query_only` back off and write.
const db = new DatabaseSync(workerData.path, { readOnly: reader });
if (reader) db.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON");
let active;
let databaseClosed = false;
let cursorSequence = 0;
const cursors = new Map();
// Cursor iterators use dedicated statements; cached statements are never busy.
const statements = new Map();
const prepare = (sql) => {
  let statement = statements.get(sql);
  if (statement) statements.delete(sql);
  else statement = db.prepare(sql);
  statements.set(sql, statement);
  if (statements.size > 256) statements.delete(statements.keys().next().value);
  return statement;
};
const closeCursors = (owner) => {
  for (const [id, cursor] of cursors)
    if (!owner || cursor.owner === owner) {
      cursor.iterator.return?.();
      cursors.delete(id);
    }
};
const closed = new Set();
// A reader only reports whether the file is in WAL mode: without it a reader and the
// writer would block each other, so the pool stays off.
parentPort.postMessage(
  reader
    ? { ready: true, wal: String(db.prepare("PRAGMA journal_mode").get()?.journal_mode) === "wal" }
    : { ready: true },
);
const readerMessage = ({ id, method, sql, params, begin, name }) => {
  try {
    if (method === "end") {
      // Fire and forget: ends the read snapshot so the WAL can checkpoint past it.
      if (db.isTransaction) db.exec("ROLLBACK");
      return;
    }
    if (method === "ping") {
      parentPort.postMessage({ id });
      return;
    }
    if (!Number.isSafeInteger(id) || !Array.isArray(params))
      throw new Error("Invalid database request.");
    if (method === "registerFunction") registerFunction(name);
    else if (method === "get" || method === "all") {
      // The first statement of a lease opens its transaction, so every statement of one
      // read scope sees the same snapshot; whatever the previous lease left is ended first.
      if (begin) {
        if (db.isTransaction) db.exec("ROLLBACK");
        db.exec("BEGIN");
      }
      const startedAt = performance.now();
      const value = prepare(sql)[method](...params);
      parentPort.postMessage({ id, value, ms: performance.now() - startedAt });
      return;
    } else throw new Error("Unknown database operation.");
    parentPort.postMessage({ id });
  } catch (error) {
    parentPort.postMessage({
      id,
      error: error instanceof Error ? error.message : "Database operation failed.",
      code: error?.code,
      errcode: error?.errcode,
    });
  }
};
const registerFunction = (name) => {
  if (name !== "social_text_matches") throw new Error("Unknown database function.");
  db.function(name, { deterministic: true }, (value, query, language) =>
    String(value ?? "")
      .toLocaleLowerCase(String(language || "en"))
      .includes(String(query ?? "").toLocaleLowerCase(String(language || "en")))
      ? 1
      : 0,
  );
};
// Selected by `durability` for a critical transaction; `leave` restores the normal level.
let synchronousRaised = false;
parentPort.on("message", async (message) => {
  if (reader) return readerMessage(message);
  const { id, owner, method, sql, params } = message;
  // Liveness probe: answered between operations, owns nothing.
  if (method === "ping") {
    parentPort.postMessage({ id });
    return;
  }
  // The writer connection's data_version moves only when another connection or process
  // commits: the store's external-change signal. Answered between statements, owns nothing.
  if (method === "dataVersion") {
    try {
      if (databaseClosed) throw new Error("Database is closed.");
      parentPort.postMessage({
        id,
        value: Number(db.prepare("PRAGMA data_version").get().data_version),
      });
    } catch (error) {
      parentPort.postMessage({
        id,
        error: error instanceof Error ? error.message : "Database operation failed.",
        code: error?.code,
        errcode: error?.errcode,
      });
    }
    return;
  }
  const startedAt = performance.now();
  // Worker-side execution time, so the owner can tell it apart from queueing and thread hops.
  const post = (message) => {
    const finishedAt = performance.now();
    parentPort.postMessage({ ...message, ms: finishedAt - startedAt, finishedAt });
  };
  try {
    if (!Number.isSafeInteger(id) || typeof owner !== "string" || !Array.isArray(params))
      throw new Error("Invalid database request.");
    if (method === "enter") {
      if (active || closed.has(owner)) throw new Error("Database owner is unavailable or closed.");
      active = owner;
    } else {
      if (owner !== active) throw new Error("Database operation does not own the current scope.");
      if (method === "leave") {
        closeCursors(owner);
        active = undefined;
        closed.add(owner);
        if (closed.size > 1024) closed.delete(closed.values().next().value);
        const abandoned = !databaseClosed && db.isTransaction;
        if (abandoned) db.exec("ROLLBACK");
        // An owner that never restored durability must not leave every later write at FULL.
        if (synchronousRaised && !databaseClosed) {
          db.exec("PRAGMA synchronous=1");
          synchronousRaised = false;
        }
        if (abandoned)
          throw new Error("Database owner left an open transaction; it was rolled back.");
      } else if (method === "rollbackOpen") {
        if (db.isTransaction) db.exec("ROLLBACK");
      } else if (method === "durability") {
        if (db.isTransaction)
          throw new Error("Critical durability must be selected before a transaction starts.");
        if (params[0] !== 1 && params[0] !== 2) throw new Error("Invalid durability class.");
        db.exec(`PRAGMA synchronous=${params[0]}`);
        synchronousRaised = params[0] === 2;
      } else if (method === "backup") {
        if (db.isTransaction) throw new Error("Backup requires a settled transaction boundary.");
        if (typeof params[0] !== "string") throw new Error("Invalid backup destination.");
        const pageSize = Number(db.prepare("PRAGMA page_size").get().page_size);
        const pages = Number(db.prepare("PRAGMA page_count").get().page_count);
        if (pageSize * pages > 2 * 1024 * 1024 * 1024)
          throw new Error("Snapshot database size limit exceeded.");
        await backup(db, params[0]);
      } else if (method === "exec") db.exec(sql);
      else if (method === "close") {
        closeCursors();
        statements.clear();
        db.close();
        databaseClosed = true;
      } else if (method === "registerFunction") {
        registerFunction(sql);
      } else if (method === "cursorOpen") {
        if (cursors.size >= 16) throw new Error("Too many open database cursors.");
        const cursor = ++cursorSequence;
        cursors.set(cursor, { owner, iterator: db.prepare(sql).iterate(...params) });
        post({ id, value: cursor });
        return;
      } else if (method === "cursorNext" || method === "cursorClose") {
        const cursor = cursors.get(params[0]);
        if (!cursor || cursor.owner !== owner)
          throw new Error("Database cursor has no live owner.");
        if (method === "cursorClose") {
          cursor.iterator.return?.();
          cursors.delete(params[0]);
        } else {
          const rows = [];
          let bytes = 0,
            done = false;
          while (rows.length < 64 && bytes < 256 * 1024) {
            const next = cursor.iterator.next();
            if (next.done) {
              done = true;
              break;
            }
            rows.push(next.value);
            for (const value of Object.values(next.value))
              bytes +=
                typeof value === "string"
                  ? Buffer.byteLength(value)
                  : ArrayBuffer.isView(value)
                    ? value.byteLength
                    : 8;
          }
          post({ id, value: { rows, done } });
          return;
        }
      } else if (method === "batchWrites") {
        if (!db.isTransaction || typeof params[0] !== "string")
          throw new Error("Batched writes require an active transaction.");
        const operations = JSON.parse(params[0]);
        if (!Array.isArray(operations)) throw new Error("Invalid batch operations.");
        db.exec("SAVEPOINT host_batch_writes");
        try {
          for (const operation of operations) {
            if (
              typeof operation.sql !== "string" ||
              !Array.isArray(operation.rows) ||
              !operation.rows.every(Array.isArray)
            )
              throw new Error("Invalid batch operation.");
            const statement = prepare(operation.sql);
            for (const row of operation.rows) statement.run(...row);
          }
          db.exec("RELEASE host_batch_writes");
        } catch (error) {
          try {
            db.exec("ROLLBACK TO host_batch_writes; RELEASE host_batch_writes");
          } catch {}
          throw error;
        }
      } else if (method === "runMany") {
        if (!params.every(Array.isArray)) throw new Error("Invalid batch rows.");
        const statement = prepare(sql);
        // The caller owns the transaction, so failures roll back the whole batch.
        db.exec("SAVEPOINT host_run_many");
        try {
          for (const row of params) statement.run(...row);
          db.exec("RELEASE host_run_many");
        } catch (error) {
          try {
            db.exec("ROLLBACK TO host_run_many; RELEASE host_run_many");
          } catch {
            // SQLite may already have rolled back; preserve the original failure.
          }
          throw error;
        }
      } else if (method === "get" || method === "all" || method === "run") {
        const value = prepare(sql)[method](...params);
        post({ id, value });
        return;
      } else throw new Error("Unknown database operation.");
    }
    post({ id });
  } catch (error) {
    post({
      id,
      error: error instanceof Error ? error.message : "Database operation failed.",
      code: error?.code,
      errcode: error?.errcode,
    });
  }
});
