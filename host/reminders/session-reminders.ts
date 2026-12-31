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
  /** Earliest unfired `due_at`, `null` when none exist, `undefined` until loaded or after writes. */
  private nextDueAt: number | null | undefined;
  private writeGeneration = 0;
  constructor(store: HostStore, now = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.db.scope(async () => {
      const existing = await store.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_snooze_copied'")
        .get();
      await store.db.exec(`CREATE TABLE IF NOT EXISTS session_reminders (
        session_id TEXT PRIMARY KEY,
        due_at INTEGER NOT NULL CHECK (due_at > 0),
        fired_at INTEGER
      )`);
      if (!existing) await this.copySnoozes();
    });
    void this.ready.catch(() => undefined);
  }
  /**
   * Older phones saved "snooze" on the session, where nothing ever fired it. Each future time
   * becomes a reminder once; one the owner already set wins.
   */
  private async copySnoozes(): Promise<void> {
    await this.store.db
      .prepare(
        `INSERT OR IGNORE INTO session_reminders(session_id,due_at,fired_at)
         SELECT id, CAST(json_extract(summary,'$.snoozedUntil') AS INTEGER), NULL FROM session_state
          WHERE json_valid(summary) AND json_type(summary,'$.snoozedUntil')='integer'
            AND json_extract(summary,'$.snoozedUntil')>?`,
      )
      .run(this.now());
    await this.store.db.exec("CREATE TABLE session_snooze_copied (done INTEGER)");
  }

  /** An older phone set or ended a snooze on the session itself. */
  async followSnooze(
    sessionId: string,
    until: number | null,
    previous: number | null | undefined,
  ): Promise<void> {
    if (until !== null) await this.set([sessionId], until);
    else if (previous) await this.clear([sessionId], previous);
  }

  get revision() {
    return this.version;
  }

  async list(): Promise<SessionRemindersListResult> {
    await this.ready;
    // Before the read: a write that commits during it then makes the desktop list again.
    const revision = this.version;
    const rows = await this.store.db.readScope(() =>
      this.store.db
        .prepare(
          "SELECT session_id, due_at, fired_at FROM session_reminders ORDER BY due_at, session_id",
        )
        .all(),
    );
    return { reminders: rows.map(reminderOf), revision };
  }

  private scheduleChanged(next?: number | null): void {
    this.writeGeneration++;
    this.nextDueAt = undefined;
    this.store.afterRollback(() => {
      this.writeGeneration++;
      this.nextDueAt = undefined;
    });
    this.store.afterCommit(() => {
      this.writeGeneration++;
      this.nextDueAt = next;
    });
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
      this.scheduleChanged();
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
      this.scheduleChanged();
    });
    return { revision: ++this.version };
  }

  /** Reminders now due and not yet fired; each is marked fired so it is reported once. */
  async takeDue(): Promise<SessionRemindersTakeDueResult> {
    await this.ready;
    const now = this.now();
    if (this.nextDueAt === null || (this.nextDueAt !== undefined && now < this.nextDueAt)) {
      return { due: [], revision: this.version };
    }
    // The delivery timer asks every few seconds and almost never finds one: cache the earliest
    // unfired due time from the read pool so idle ticks avoid repeating SQLite queries.
    if (this.nextDueAt === undefined) {
      const generation = this.writeGeneration;
      const next = await this.store.db.readScope(() =>
        this.store.db
          .prepare("SELECT MIN(due_at) AS due_at FROM session_reminders WHERE fired_at IS NULL")
          .get(),
      );
      const nextDue =
        next?.due_at === null || next?.due_at === undefined ? null : Number(next.due_at);
      if (!this.store.transactionActive && generation === this.writeGeneration)
        this.nextDueAt = nextDue;
      if (nextDue === null || now < nextDue) return { due: [], revision: this.version };
    }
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
      const remaining = await this.store.db
        .prepare("SELECT MIN(due_at) AS due_at FROM session_reminders WHERE fired_at IS NULL")
        .get();
      this.scheduleChanged(
        remaining?.due_at === null || remaining?.due_at === undefined
          ? null
          : Number(remaining.due_at),
      );
      return rows.map((row) => ({ ...reminderOf(row), firedAt: now }));
    });
    if (due.length) this.version++;
    return { due, revision: this.version };
  }
}
