import { hostWarnDeduped } from "../diagnostics/log-dedupe";
import type { SessionReminder } from "../../src/shared/model/host-contracts/session-reminders";
import type { SessionReminders } from "./session-reminders";

/** How often the Host looks for reminders that fell due. */
const TICK_MS = 5_000;
/** A reminder overdue by more than this (the Host was down) is marked fired without a push. */
const STALE_AFTER_MS = 24 * 60 * 60_000;

/**
 * Fires conversation reminders on the Host, with or without a desktop window: each due reminder is
 * marked fired once (which moves `SessionReminders.revision`, so the desktop's next heartbeat
 * re-reads the list and shows its banner) and handed to `deliver` for phone pushes.
 */
export class ReminderDelivery {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly reminders: SessionReminders,
    private readonly deliver: (due: SessionReminder[]) => Promise<void>,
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
        hostWarnDeduped(
          `Reminders: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async pass(): Promise<void> {
    const { due } = await this.reminders.takeDue();
    const wall = this.now();
    const fresh = due.filter((reminder) => wall - reminder.dueAt <= STALE_AFTER_MS);
    if (fresh.length) await this.deliver(fresh);
  }
}
