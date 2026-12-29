import { hostWarnDeduped } from "../diagnostics/log-dedupe";
import type { SessionReminder } from "../../src/shared/model/host-contracts/session-reminders";
import type { SessionReminders } from "./session-reminders";

/** How often the Host looks for reminders that fell due. */
const TICK_MS = 5_000;
/** A reminder overdue by more than this (the Host was down) is marked fired without a push. */
const STALE_AFTER_MS = 24 * 60 * 60_000;
/** Matches the phone push per-tick cap so overflow waits for the next tick instead of dropping. */
export const MAX_REMINDERS_PER_TICK = 3;
/** Bounded retries for transient lookup or preparation failures before any push attempt. */
const MAX_RETRY_ATTEMPTS = 5;
/** Cap queued occurrences so an unbounded backlog cannot grow without limit. */
const MAX_PENDING_REMINDERS = 100;

const MISSING_SESSION_MESSAGE = "Session not found on this machine";

interface PendingReminder {
  reminder: SessionReminder;
  attempts: number;
}

export interface ReminderSessionLookup {
  session(id: string): Promise<{ projectId: string; session: { title?: string } }>;
}

export interface ReminderPushTarget {
  remind(
    reminders: readonly { sessionId: string; projectId: string; title: string }[],
  ): Promise<void>;
}

const isMissingSessionError = (error: unknown): boolean =>
  error instanceof Error && error.message === MISSING_SESSION_MESSAGE;

const occurrenceKey = (reminder: SessionReminder): string =>
  `${reminder.sessionId}\0${reminder.dueAt}\0${reminder.firedAt ?? ""}`;

/**
 * Resolves due reminder sessions and hands readable rows to phone push delivery.
 * Returns only unattempted occurrences whose session lookup or push preparation failed transiently;
 * missing sessions are dropped and push-send failures (handled inside `remind`) are never replayed.
 */
export async function deliverSessionReminders(
  due: readonly SessionReminder[],
  store: ReminderSessionLookup,
  pushNotifications: ReminderPushTarget,
): Promise<SessionReminder[]> {
  const rows: { sessionId: string; projectId: string; title: string }[] = [];
  const prepared: SessionReminder[] = [];
  const retryable: SessionReminder[] = [];
  for (const reminder of due) {
    try {
      const value = await store.session(reminder.sessionId);
      rows.push({
        sessionId: reminder.sessionId,
        projectId: value.projectId,
        title: value.session.title ?? "",
      });
      prepared.push(reminder);
    } catch (error) {
      if (isMissingSessionError(error)) continue;
      hostWarnDeduped(
        `Reminders: session lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      retryable.push(reminder);
    }
  }
  if (rows.length) {
    try {
      await pushNotifications.remind(rows);
    } catch (error) {
      hostWarnDeduped(
        `Reminders: push preparation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      retryable.push(...prepared);
    }
  }
  return retryable;
}

/**
 * Fires conversation reminders on the Host, with or without a desktop window: each due reminder is
 * marked fired once (which moves `SessionReminders.revision`, so the desktop's next heartbeat
 * re-reads the list and shows its banner) and queued for bounded phone push delivery.
 */
export class ReminderDelivery {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private pending: PendingReminder[] = [];

  constructor(
    private readonly reminders: SessionReminders,
    private readonly deliver: (due: SessionReminder[]) => Promise<SessionReminder[] | void>,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (this.timer) return;
    // tick() logs its own failures; the handler only keeps the discarded promise handled.
    const run = () => void this.tick().catch(() => undefined);
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref?.();
    run();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** One pass; exported for tests. Overlapping passes share one run. */
  tick(): Promise<void> {
    this.running ??= this.pass()
      .catch((error: unknown) =>
        hostWarnDeduped(`Reminders: ${error instanceof Error ? error.message : String(error)}`),
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private enqueue(reminder: SessionReminder, attempts: number): void {
    const existing = this.pending.findIndex(
      (entry) => entry.reminder.sessionId === reminder.sessionId,
    );
    if (existing !== -1) this.pending.splice(existing, 1);
    this.pending.push({ reminder, attempts });
    if (this.pending.length > MAX_PENDING_REMINDERS) {
      this.pending.splice(0, this.pending.length - MAX_PENDING_REMINDERS);
      hostWarnDeduped(
        "Reminders: pending delivery queue reached its limit; dropped oldest entries.",
      );
    }
  }

  private pruneStale(wall: number): void {
    if (!this.pending.length) return;
    this.pending = this.pending.filter((entry) => wall - entry.reminder.dueAt <= STALE_AFTER_MS);
  }

  private async pass(): Promise<void> {
    const { due } = await this.reminders.takeDue();
    const wall = this.now();
    for (const reminder of due) {
      if (wall - reminder.dueAt <= STALE_AFTER_MS) this.enqueue(reminder, 0);
    }
    this.pruneStale(wall);
    if (!this.pending.length) return;
    const batch = this.pending.splice(0, MAX_REMINDERS_PER_TICK);
    const retryable = (await this.deliver(batch.map((entry) => entry.reminder))) ?? [];
    if (!retryable.length) return;
    const after = this.now();
    const byKey = new Map(batch.map((entry) => [occurrenceKey(entry.reminder), entry]));
    for (const reminder of retryable) {
      const original = byKey.get(occurrenceKey(reminder));
      if (!original) continue;
      if (after - reminder.dueAt > STALE_AFTER_MS) continue;
      if (this.pending.some((entry) => entry.reminder.sessionId === reminder.sessionId)) continue;
      const attempts = original.attempts + 1;
      if (attempts >= MAX_RETRY_ATTEMPTS) {
        hostWarnDeduped(
          "Reminders: dropped a reminder after repeated lookup or preparation errors.",
        );
        continue;
      }
      this.enqueue(reminder, attempts);
    }
  }
}
