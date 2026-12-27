import { VoiceToolError } from "../../voice/voice-tool-error";
import { DesktopNotDelivered } from "../desktop-not-delivered";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type { OwnerInputEvent } from "./detector";
import {
  createOwnerInputMonitor,
  type OwnerInputMonitor,
  type OwnerInputMonitorOptions,
} from "./monitor";

/** The assistant thinks between two steps. Esc must still reach it there. */
const QUIET_MS = 20_000;
/** A failed watcher, or a permission granted later, gets another try. */
const RETRY_MS = 60_000;
const MAX_HOLD_MS = 15_000;
/** A cold watcher needs about a second. Input before that would miss Esc and the mouse. */
const MAX_START_MS = 1_500;

export type OwnerTakeoverOptions = {
  platform: NodeJS.Platform;
  /** Esc twice: cancel what runs and what waits. */
  onStop: () => void;
  createMonitor?: (options: OwnerInputMonitorOptions) => OwnerInputMonitor;
};

/** Lets the owner take the computer back while Computer use works: Esc twice cancels, and a
 * moving mouse holds the next foreground input until it rests. */
export class OwnerTakeover {
  private monitor?: OwnerInputMonitor;
  private failedAt?: number;
  private running = 0;
  private quiet?: ReturnType<typeof setTimeout>;
  private moving = false;
  private closed = false;
  private readonly waiting = new Set<() => void>();
  /** Calls in progress per conversation, and when its last one ended. */
  private readonly callers = new Map<string, { running: number; endedAt: number }>();
  private readonly refused = new Map<string, number>();

  constructor(private readonly options: OwnerTakeoverOptions) {}

  /** Runs one desktop call of a conversation with the owner's keys and mouse watched. */
  async watch<T>(caller: string, run: () => Promise<T>): Promise<T> {
    this.begin(caller);
    try {
      return await run();
    } finally {
      this.end(caller);
    }
  }

  /** True once per conversation that worked when, or shortly before, the owner pressed Esc twice.
   * Its next step must not continue what the owner just stopped. A call that reports the stop
   * itself takes it too. */
  takeRefusal(caller: string) {
    const at = this.refused.get(caller);
    this.refused.delete(caller);
    return at !== undefined && elapsedSince(at) < QUIET_MS;
  }

  /** The owner is moving the mouse now. Checked again right before the native step. */
  get holding() {
    return this.moving;
  }

  /** Waits until the owner's mouse rests. Nothing was sent when this throws. */
  async rest(signal: AbortSignal, maxMs = MAX_HOLD_MS) {
    if (this.monitor?.state === "starting") await this.settled(this.monitor, signal);
    if (!this.moving) return;
    await new Promise<void>((resolve, reject) => {
      const settle = (done: () => void) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        this.waiting.delete(rested);
        done();
      };
      const refuse = (message: string) =>
        settle(() =>
          reject(new DesktopNotDelivered(new VoiceToolError("OWNER_TAKEOVER", message, true))),
        );
      const rested = () => settle(resolve);
      const aborted = () => refuse("Computer use was stopped while the owner used the mouse.");
      const timer = setTimeout(
        () => refuse("The owner is using the mouse, so nothing was sent. Ask before continuing."),
        maxMs,
      );
      this.waiting.add(rested);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }

  close() {
    this.closed = true;
    clearTimeout(this.quiet);
    this.monitor?.close();
    this.release();
    this.callers.clear();
    this.refused.clear();
  }

  private settled(monitor: OwnerInputMonitor, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, MAX_START_MS);
      signal.addEventListener("abort", done, { once: true });
      void monitor.whenSettled().then(done, done);
    });
  }

  private begin(caller: string) {
    this.running++;
    const calls = this.callers.get(caller) ?? { running: 0, endedAt: 0 };
    calls.running++;
    this.callers.set(caller, calls);
    clearTimeout(this.quiet);
    if (this.closed) return;
    if (this.failedAt !== undefined && elapsedSince(this.failedAt) >= RETRY_MS) {
      this.monitor?.close();
      this.monitor = undefined;
      this.failedAt = undefined;
    }
    this.monitor ??= (this.options.createMonitor ?? createOwnerInputMonitor)({
      platform: this.options.platform,
      onEvent: (event) => this.handle(event),
      onStateChange: (state) => {
        if (state !== "unavailable") return;
        this.failedAt = monotonicNow();
        // Without a watcher nothing would ever report that the mouse rests.
        this.release();
      },
    });
    this.monitor.start();
  }

  private end(caller: string) {
    this.running--;
    const calls = this.callers.get(caller);
    if (calls) {
      calls.running--;
      calls.endedAt = monotonicNow();
    }
    if (this.running || this.closed) return;
    this.quiet = setTimeout(() => {
      this.monitor?.stop();
      this.callers.clear();
      this.release();
    }, QUIET_MS);
    this.quiet.unref?.();
  }

  private handle(event: OwnerInputEvent) {
    if (event.type === "takeover") this.moving = true;
    else if (event.type === "rested") this.release();
    else {
      const at = monotonicNow();
      for (const [caller, calls] of this.callers)
        if (calls.running || elapsedSince(calls.endedAt) < QUIET_MS) this.refused.set(caller, at);
        else this.callers.delete(caller);
      this.options.onStop();
    }
  }

  private release() {
    this.moving = false;
    for (const rested of this.waiting) rested();
  }
}
