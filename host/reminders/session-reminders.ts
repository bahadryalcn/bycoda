import type {
  SessionReminder,
  SessionRemindersListResult,
  SessionRemindersTakeDueResult,
  SessionRemindersWriteResult,
} from "../../src/shared/model/host-contracts/session-reminders";
import type { HostStore } from "../store";

const reminderOf = (row: Record<string, unknown>): SessionReminder => ({
  sessionId: String(row.session_id),
  dueAt: Number(row.due_at),
  ...(row.fired_at === null || row.fired_at === undefined ? {} : { firedAt: Number(row.fired_at) }),
});

/** One reminder time per conversation, durable in host.db. Showing it stays with the clients. */
export class SessionReminders {
  declare private readonly store: HostStore;
  declare private readonly now: typeof Date.now;
  readonly ready: Promise<void>;
  // Distinguishes a new host instance from an older instance with the same write count.
  private version = Date.now();
  constructor(store: HostStore, now = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS session_reminders (
        session_id TEXT PRIMARY KEY,
        due_at INTEGER NOT NULL CHECK (due_at > 0),
        fired_at INTEGER
      )`),
    );
    void this.ready.catch(() => undefined);
  }
  get revision() {
    return this.version;
  }

  async list(): Promise<SessionRemindersListResult> {
    await this.ready;
    const rows = await this.store.db
      .prepare(
        "SELECT session_id, due_at, fired_at FROM session_reminders ORDER BY due_at, session_id",
      )
      .all();
    return { reminders: rows.map(reminderOf), revision: this.version };
  }

  /** Setting again re-arms a reminder that already fired. */
  async set(sessionIds: readonly string[], dueAt: number): Promise<SessionRemindersWriteResult> {
    await this.ready;
    await this.store.transaction(async () => {
      for (const id of sessionIds)
        await this.store.db
          .prepare(
            "INSERT INTO session_reminders(session_id,due_at,fired_at) VALUES(?,?,NULL) ON CONFLICT(session_id) DO UPDATE SET due_at=excluded.due_at, fired_at=NULL",
          )
          .run(id, dueAt);
    });
    return { revision: ++this.version };
  }

  async clear(
    sessionIds: readonly string[],
    expectedDueAt?: number,
  ): Promise<SessionRemindersWriteResult> {
    await this.ready;
    await this.store.transaction(async () => {
      for (const id of sessionIds)
        await (expectedDueAt === undefined
          ? this.store.db.prepare("DELETE FROM session_reminders WHERE session_id=?").run(id)
          : this.store.db
              .prepare("DELETE FROM session_reminders WHERE session_id=? AND due_at=?")
              .run(id, expectedDueAt));
    });
    return { revision: ++this.version };
  }

  /** Reminders now due and not yet fired; each is marked fired so it is reported once. */
  async takeDue(): Promise<SessionRemindersTakeDueResult> {
    await this.ready;
    const now = this.now();
    // The delivery timer asks every few seconds and almost never finds one: look beside the
    // writer queue first, so an idle pass neither waits for a writer nor becomes one.
    const waiting = await this.store.db.readScope(() =>
      this.store.db
        .prepare("SELECT 1 FROM session_reminders WHERE fired_at IS NULL AND due_at<=? LIMIT 1")
        .get(now),
    );
    if (!waiting) return { due: [], revision: this.version };
    const due = await this.store.transaction(async () => {
      const rows = await this.store.db
        .prepare(
          "SELECT session_id, due_at, fired_at FROM session_reminders WHERE fired_at IS NULL AND due_at<=? ORDER BY due_at, session_id",
        )
        .all(now);
      for (const row of rows)
        await this.store.db
          .prepare(
            "UPDATE session_reminders SET fired_at=? WHERE session_id=? AND fired_at IS NULL AND due_at<=?",
          )
          .run(now, row.session_id, now);
      return rows.map((row) => ({ ...reminderOf(row), firedAt: now }));
    });
    if (due.length) this.version++;
    return { due, revision: this.version };
  }
}
