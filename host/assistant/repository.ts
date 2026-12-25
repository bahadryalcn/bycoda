import type { HostStore } from "../store";
import type {
  AssistantJob,
  AssistantJobStatus,
} from "../../src/shared/model/host-contracts/assistant";

export const terminalAssistantJobs = new Set<AssistantJobStatus>(["done", "failed", "cancelled"]);
const ACTIVE_JOB = `coalesce(json_extract(value,'$.status'),'') NOT IN (${Array.from(
  terminalAssistantJobs,
  (status) => `'${status}'`,
).join(",")})`;
const PROJECT_JOB = "json_extract(value,'$.kind') IS NOT 'quick'";
const EPIC_ID = "json_extract(value,'$.goalId')";
const SCHEDULED_JOB = `(${ACTIVE_JOB} OR (${PROJECT_JOB} AND json_type(value,'$.tokensComplete')='false'))`;

/** Starts the idempotency key of a message the phone voice relay sent for the owner. */
export const VOICE_RELAY_MESSAGE_KEY = "voice-relay:";

export const assistantTables = [
  "profile",
  "memory",
  "threads",
  "messages",
  "jobs",
  "activity",
  "runtime",
  "notetrash",
] as const;
export type AssistantTable = (typeof assistantTables)[number];
export type RecordValue = { id: string; version: number; createdAt: number; updatedAt: number };
export class AssistantRepository {
  onWrite?: (table: AssistantTable, id: string) => void;
  constructor(readonly store: HostStore) {}
  async initialize() {
    await this.store.ready;
    await this.store.db.scope(async () => {
      for (const table of assistantTables) {
        await this.store.db.exec(`CREATE TABLE IF NOT EXISTS assistant_${table} (
          id TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL,
          updated_at INTEGER NOT NULL, deleted_at INTEGER, request_key TEXT UNIQUE
        ); CREATE INDEX IF NOT EXISTS assistant_${table}_recent ON assistant_${table}(deleted_at,updated_at DESC);`);
      }
      await this.store.db.exec(
        `CREATE INDEX IF NOT EXISTS assistant_jobs_scheduled ON assistant_jobs(updated_at DESC,id DESC)
         WHERE deleted_at IS NULL AND ${SCHEDULED_JOB}`,
      );
      await this.store.db.exec(`CREATE TABLE IF NOT EXISTS assistant_request_tombstones(
        table_name TEXT NOT NULL,request_key TEXT NOT NULL,record_id TEXT NOT NULL,
        PRIMARY KEY(table_name,request_key)
      );`);
      await this.store.db
        .exec(`CREATE VIRTUAL TABLE IF NOT EXISTS assistant_messages_search USING fts5(id UNINDEXED,thread_id UNINDEXED,text);
        CREATE TRIGGER IF NOT EXISTS assistant_messages_search_insert AFTER INSERT ON assistant_messages WHEN NEW.deleted_at IS NULL BEGIN
          INSERT INTO assistant_messages_search(id,thread_id,text) VALUES(NEW.id,json_extract(NEW.value,'$.threadId'),json_extract(NEW.value,'$.text')); END;
        CREATE TRIGGER IF NOT EXISTS assistant_messages_search_update AFTER UPDATE ON assistant_messages BEGIN
          DELETE FROM assistant_messages_search WHERE id=OLD.id;
          INSERT INTO assistant_messages_search(id,thread_id,text) SELECT NEW.id,json_extract(NEW.value,'$.threadId'),json_extract(NEW.value,'$.text') WHERE NEW.deleted_at IS NULL; END;
        CREATE TRIGGER IF NOT EXISTS assistant_messages_search_delete AFTER DELETE ON assistant_messages BEGIN
          DELETE FROM assistant_messages_search WHERE id=OLD.id; END;
        INSERT INTO assistant_messages_search(id,thread_id,text) SELECT id,json_extract(value,'$.threadId'),json_extract(value,'$.text') FROM assistant_messages
          WHERE deleted_at IS NULL AND id NOT IN (SELECT id FROM assistant_messages_search);`);
      await this.store.db.exec(
        "CREATE INDEX IF NOT EXISTS assistant_messages_thread_created ON assistant_messages(json_extract(value,'$.threadId'),json_extract(value,'$.createdAt') DESC) WHERE deleted_at IS NULL",
      );
    });
  }
  async get<T>(table: AssistantTable, id: string, deleted = false): Promise<T | undefined> {
    const row = await this.store.db
      .prepare(
        `SELECT value FROM assistant_${table} WHERE id=? ${deleted ? "" : "AND deleted_at IS NULL"}`,
      )
      .get(id);
    return row ? (JSON.parse(row.value) as T) : undefined;
  }
  /** Live (not deleted) records for `ids` in one query per chunk; absent ids are simply missing. */
  async getMany<T>(table: AssistantTable, ids: readonly string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>(),
      unique = [...new Set(ids)];
    // Chunked to stay below SQLite's bound-variable limit.
    for (let start = 0; start < unique.length; start += 500) {
      const chunk = unique.slice(start, start + 500),
        rows = await this.store.db
          .prepare(
            `SELECT id,value FROM assistant_${table} WHERE deleted_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`,
          )
          .all(...chunk);
      for (const row of rows) found.set(row.id, JSON.parse(row.value) as T);
    }
    return found;
  }
  async byKey<T>(table: AssistantTable, key: string): Promise<T | undefined> {
    const row = await this.store.db
      .prepare(`SELECT value,deleted_at FROM assistant_${table} WHERE request_key=?`)
      .get(key);
    if (row?.deleted_at != null)
      throw new Error("This request was deleted; restore it instead of replaying it.");
    if (
      !row &&
      (await this.store.db
        .prepare(
          "SELECT record_id FROM assistant_request_tombstones WHERE table_name=? AND request_key=?",
        )
        .get(table, key))
    )
      throw new Error("This request was permanently deleted and cannot be replayed.");
    return row ? (JSON.parse(row.value) as T) : undefined;
  }
  async list<T>(table: AssistantTable, limit = 100): Promise<T[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT value FROM assistant_${table} WHERE deleted_at IS NULL ORDER BY updated_at DESC,id DESC LIMIT ?`,
      )
      .all(limit);
    return rows.map((row) => JSON.parse(row.value) as T);
  }
  async scheduledJobs(activeProjectsOnly = false): Promise<AssistantJob[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT value FROM assistant_jobs WHERE deleted_at IS NULL AND ${SCHEDULED_JOB}
           ${activeProjectsOnly ? `AND ${ACTIVE_JOB} AND ${PROJECT_JOB}` : ""}
         ORDER BY updated_at DESC,id DESC LIMIT ?`,
      )
      .all(activeProjectsOnly ? 100 : 10000);
    return rows.map((row) => JSON.parse(row.value) as AssistantJob);
  }

  async projectEpicIds(activeOnly = false): Promise<string[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT DISTINCT ${EPIC_ID} AS goal_id FROM assistant_jobs
         WHERE deleted_at IS NULL AND ${PROJECT_JOB} AND ${EPIC_ID}<>''
           ${activeOnly ? `AND ${SCHEDULED_JOB} AND ${ACTIVE_JOB}` : ""}`,
      )
      .all();
    return rows.map((row) => String(row.goal_id));
  }

  async hasProjectJob(kind: "queued" | "working" | "reviewable"): Promise<boolean> {
    const filters = {
      queued: "json_extract(value,'$.status')='queued'",
      working: "json_extract(value,'$.status') IN ('planning','running','stalled')",
      reviewable: `${EPIC_ID}<>'' AND json_extract(value,'$.status') IS NOT 'paused'`,
    };
    return !!(await this.store.db
      .prepare(
        `SELECT 1 FROM assistant_jobs
       WHERE deleted_at IS NULL AND ${SCHEDULED_JOB} AND ${ACTIVE_JOB} AND ${PROJECT_JOB}
         AND ${filters[kind]} LIMIT 1`,
      )
      .get());
  }
  async memory<T>(limit = 10000): Promise<T[]> {
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM assistant_memory WHERE deleted_at IS NULL ORDER BY CASE json_extract(value,'$.kind') WHEN 'rule' THEN 0 WHEN 'profile' THEN 1 ELSE 2 END,updated_at DESC,id DESC LIMIT ?",
      )
      .all(limit);
    return rows.map((row) => JSON.parse(row.value) as T);
  }
  async searchMemory<T>(query: string, scope: string | undefined, limit: number): Promise<T[]> {
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM assistant_memory WHERE deleted_at IS NULL AND instr(lower(json_extract(value,'$.text')),lower(?))>0 AND (? IS NULL OR json_extract(value,'$.scope')='all' OR json_extract(value,'$.scope')=?) ORDER BY updated_at DESC,id DESC LIMIT ?",
      )
      .all(query, scope ?? null, scope ?? null, limit);
    return rows.map((row) => JSON.parse(row.value) as T);
  }
  async messages<T>(
    threadId: string,
    limit: number,
    before?: number,
    beforeId?: string,
  ): Promise<T[]> {
    if (beforeId !== undefined)
      return this.store.transaction(async () => {
        const cursor = await this.store.db
          .prepare(
            "SELECT rowid AS cursor_rowid,json_extract(value,'$.threadId') AS thread_id,json_extract(value,'$.createdAt') AS created_at FROM assistant_messages WHERE id=? AND deleted_at IS NULL",
          )
          .get(beforeId);
        if (
          before === undefined ||
          !cursor ||
          cursor.thread_id !== threadId ||
          cursor.created_at !== before
        )
          throw new Error(
            "The conversation history cursor changed or is unavailable. Reload its original conversation.",
          );
        const rows = await this.store.db
          .prepare(
            "SELECT value FROM assistant_messages WHERE deleted_at IS NULL AND json_extract(value,'$.threadId')=? AND (json_extract(value,'$.createdAt')<? OR (json_extract(value,'$.createdAt')=? AND rowid<?)) ORDER BY json_extract(value,'$.createdAt') DESC,rowid DESC LIMIT ?",
          )
          .all(threadId, before, before, cursor.cursor_rowid, limit);
        return rows.map((row) => JSON.parse(row.value) as T).reverse();
      }, "critical");
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM assistant_messages WHERE deleted_at IS NULL AND json_extract(value,'$.threadId')=? AND (? IS NULL OR json_extract(value,'$.createdAt')<?) ORDER BY json_extract(value,'$.createdAt') DESC,rowid DESC LIMIT ?",
      )
      .all(threadId, before ?? null, before ?? null, limit);
    return rows.map((row) => JSON.parse(row.value) as T).reverse();
  }
  /** The owner's own words, newest first. The phone voice relay words its requests with a model. */
  async ownerMessageTexts(threadId: string, limit = 200): Promise<string[]> {
    const relayed = `${threadId}:${VOICE_RELAY_MESSAGE_KEY}`;
    const rows = await this.store.db
      .prepare(
        "SELECT json_extract(value,'$.text') AS text FROM assistant_messages WHERE deleted_at IS NULL AND json_extract(value,'$.threadId')=? AND json_extract(value,'$.role')='user' AND json_extract(value,'$.ownerQuestionId') IS NULL AND substr(COALESCE(request_key,''),1,?)<>? ORDER BY json_extract(value,'$.createdAt') DESC,rowid DESC LIMIT ?",
      )
      .all(threadId, relayed.length, relayed, limit);
    return rows.map((row) => String(row.text));
  }
  async searchMessages<T>(
    query: string,
    threadId: string | undefined,
    limit: number,
  ): Promise<T[]> {
    const phrase = `"${query.replaceAll('"', '""')}"`;
    const rows = await this.store.db
      .prepare(
        "SELECT m.value FROM assistant_messages m JOIN assistant_messages_search s ON s.id=m.id WHERE assistant_messages_search MATCH ? AND m.deleted_at IS NULL AND (? IS NULL OR s.thread_id=?) ORDER BY rank LIMIT ?",
      )
      .all(phrase, threadId ?? null, threadId ?? null, limit);
    return rows.map((row) => JSON.parse(row.value) as T);
  }
  async put<T extends RecordValue>(
    table: AssistantTable,
    value: T,
    expectedVersion?: number,
    key?: string,
  ) {
    const row = await this.store.db
      .prepare(`SELECT version,deleted_at FROM assistant_${table} WHERE id=?`)
      .get(value.id);
    if (row && row.deleted_at != null) throw new Error("Record is deleted; restore it first.");
    if (expectedVersion !== undefined && (row?.version ?? 0) !== expectedVersion)
      throw new Error("Assistant record changed; reload before saving.");
    const next = { ...value, version: (row?.version ?? 0) + 1 };
    await this.store.db
      .prepare(`INSERT INTO assistant_${table}(id,value,version,updated_at,request_key) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET value=excluded.value,version=excluded.version,updated_at=excluded.updated_at`)
      .run(next.id, JSON.stringify(next), next.version, next.updatedAt, key ?? null);
    this.onWrite?.(table, next.id);
    return next;
  }
  async purge(table: AssistantTable, id: string) {
    const row = await this.store.db
      .prepare(`SELECT request_key,deleted_at FROM assistant_${table} WHERE id=?`)
      .get(id);
    if (!row || row.deleted_at == null)
      throw new Error("Only a deleted assistant record can be permanently removed.");
    if (row.request_key)
      await this.store.db
        .prepare(
          "INSERT OR IGNORE INTO assistant_request_tombstones(table_name,request_key,record_id) VALUES (?,?,?)",
        )
        .run(table, row.request_key, id);
    await this.store.db.prepare(`DELETE FROM assistant_${table} WHERE id=?`).run(id);
    this.onWrite?.(table, id);
  }
  async trash(table: AssistantTable, id: string, expectedVersion: number, now: number) {
    const row = await this.store.db
      .prepare(`SELECT version FROM assistant_${table} WHERE id=? AND deleted_at IS NULL`)
      .get(id);
    if (!row || row.version !== expectedVersion)
      throw new Error("Assistant record changed; reload before deleting.");
    await this.store.db
      .prepare(`UPDATE assistant_${table} SET deleted_at=? WHERE id=?`)
      .run(now, id);
    this.onWrite?.(table, id);
  }
  /** Soft-deletes every live activity row in one statement, or only those of `jobId` when given; like `trash`, versions are not bumped. */
  async trashActivity(jobId: string | undefined, now: number) {
    await this.store.db
      .prepare(
        "UPDATE assistant_activity SET deleted_at=? WHERE deleted_at IS NULL AND (? IS NULL OR json_extract(value,'$.jobId')=?)",
      )
      .run(now, jobId || null, jobId || null);
  }
}
