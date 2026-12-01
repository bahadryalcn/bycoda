import type { Block, BtwThread } from "../../src/features/sessions/model/session";
import type { HostStore } from "../store";

/** A side question as stored. `runId` is set while it runs, and the live answer is never stored. */
export type StoredSideThread = Omit<BtwThread, "pendingBlocks"> & {
  turnId: string;
  runId?: string;
};
export type LiveSideThread = StoredSideThread & { pendingBlocks?: Block[] };

/**
 * Side questions in their own table, apart from the chat's blocks, so a chat update cannot
 * overwrite them. Deleting the chat deletes its rows. A deleted side question keeps an empty
 * row (`state` NULL), so a question that arrives late cannot bring it back.
 */
export class SideThreadStore {
  declare private readonly store: HostStore;
  readonly ready: Promise<void>;

  constructor(store: HostStore) {
    this.store = store;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS side_threads (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        state TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, thread_id)
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  /** The thread, `null` when it was deleted, `undefined` when there never was one. */
  async get(sessionId: string, threadId: string): Promise<StoredSideThread | null | undefined> {
    const row = await this.store.db
      .prepare("SELECT state FROM side_threads WHERE session_id=? AND thread_id=?")
      .get(sessionId, threadId);
    if (!row) return undefined;
    return row.state === null ? null : (JSON.parse(String(row.state)) as StoredSideThread);
  }

  /** Ids and sizes only, oldest first. */
  async sizes(sessionId: string): Promise<{ id: string; chars: number }[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT thread_id, length(state) AS chars FROM side_threads
         WHERE session_id=? AND state IS NOT NULL ORDER BY rowid`,
      )
      .all(sessionId);
    return rows.map((row) => ({ id: String(row.thread_id), chars: Number(row.chars) }));
  }

  /** Call inside a transaction, after reading the row there. `null` marks it deleted. */
  async put(sessionId: string, threadId: string, thread: StoredSideThread | null): Promise<void> {
    await this.store.db
      .prepare(
        `INSERT INTO side_threads(session_id,thread_id,state,updated_at) VALUES(?,?,?,?)
         ON CONFLICT(session_id,thread_id)
         DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at`,
      )
      .run(sessionId, threadId, thread && JSON.stringify(thread), Date.now());
  }
}
