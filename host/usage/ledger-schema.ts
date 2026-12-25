import type { StoreDatabase } from "../store-db";

export type LedgerDb = Pick<StoreDatabase, "exec" | "prepare" | "scope" | "readScope">;

export async function initUsageLedgerTables(db: LedgerDb): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS usage_events (
      event_key TEXT PRIMARY KEY, source TEXT NOT NULL, slot INTEGER NOT NULL,
      timestamp_ms INTEGER NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
      account_label TEXT NOT NULL, account_kind TEXT NOT NULL, model TEXT NOT NULL,
      project TEXT NOT NULL, session_id TEXT NOT NULL, provider_session_id TEXT, parent_session_id TEXT,
      actor_kind TEXT NOT NULL, subagent_id TEXT, subagent_label TEXT, title TEXT NOT NULL,
      duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_tokens INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage_rollups_15m (
      slot INTEGER NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL,
      account_kind TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
      actor_kind TEXT NOT NULL, account_label TEXT NOT NULL, input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
      cache_write_5m INTEGER NOT NULL, cache_write_1h INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL, turns INTEGER NOT NULL, metered_turns INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (slot, provider, account_id, account_kind, model, project, actor_kind)
    );
    CREATE TABLE IF NOT EXISTS usage_scan_checkpoints (
      file_path TEXT PRIMARY KEY, provider TEXT NOT NULL, account_id TEXT NOT NULL,
      size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, byte_offset INTEGER NOT NULL,
      carry_json TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage_ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS usage_events_slot ON usage_events(slot, provider, account_id, source);
    CREATE INDEX IF NOT EXISTS usage_events_project_slot ON usage_events(project, slot);
    CREATE INDEX IF NOT EXISTS usage_events_timestamp ON usage_events(timestamp_ms);
    CREATE INDEX IF NOT EXISTS usage_events_session ON usage_events(session_id);
    CREATE INDEX IF NOT EXISTS usage_events_parent ON usage_events(parent_session_id);
    CREATE INDEX IF NOT EXISTS usage_rollups_slot ON usage_rollups_15m(slot);
  `);
  await db.scope(async () => {
    const columns = await db.prepare("PRAGMA table_info(usage_events)").all();
    if (!columns.some((column) => column.name === "provider_session_id")) {
      await db.exec("ALTER TABLE usage_events ADD COLUMN provider_session_id TEXT");
    }
    await db.exec(`
      CREATE INDEX IF NOT EXISTS idx_usage_events_provider_session
      ON usage_events(provider, account_id, provider_session_id);
      CREATE INDEX IF NOT EXISTS idx_usage_events_cli_session
      ON usage_events(provider, account_id, provider_session_id)
      WHERE source = 'cli_log' AND provider_session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_usage_events_host_session
      ON usage_events(provider, account_id, provider_session_id, timestamp_ms DESC, event_key)
      WHERE source = 'host_turn' AND provider_session_id IS NOT NULL;
    `);
  });
}

export async function withLedgerTransaction<T>(db: LedgerDb, work: () => Promise<T>): Promise<T> {
  return db.scope(async () => {
    await db.exec("SAVEPOINT usage_ledger");
    try {
      // Takes the write lock before the first read. SQLite waits for another process's lock
      // here, but fails at once when a transaction that already read starts to write.
      await db.prepare("DELETE FROM usage_ledger_meta WHERE 0").run();
      const result = await work();
      await db.exec("RELEASE usage_ledger");
      return result;
    } catch (error) {
      await db.exec("ROLLBACK TO usage_ledger; RELEASE usage_ledger");
      throw error;
    }
  });
}
