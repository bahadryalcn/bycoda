import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { OwnerAt } from "../../src/shared/lib/ownerAt";
import type { DesktopPresence } from "./desktop-presence";
import { DEVICE_ACTIVITY_WINDOW_MS, readDesktopPresenceWithVoice } from "./desktop-voice-activity";

/** Keyboard, mouse or voice this recent, in any app, means the owner is at the computer. */
export const OWNER_IDLE_MS = 2 * 60_000;
/** Reading the idle time starts a process on some systems, so one reading serves this long. */
export const OWNER_READING_MS = 20_000;
/** The app's heartbeat repeats every few seconds; past this it is closed and shows no banner. */
export const APP_OPEN_MS = 60_000;

/**
 * Whether the owner is at a computer where the desktop app can reach them, so a phone need not be
 * notified. The app may be in the background: the whole computer's input counts, not the window's.
 * With the app closed nothing here would show the event, so the phone still gets it.
 */
export class OwnerAtComputer {
  private appSeenAt: number | undefined;
  private elsewhereAt: number | undefined;
  private reading: { at: number; here: boolean } | undefined;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly read: () => Promise<DesktopPresence> = readDesktopPresenceWithVoice,
    private readonly now: () => number = monotonicNow,
  ) {}

  /** A heartbeat of this computer's desktop app. */
  noteApp(): void {
    this.appSeenAt = this.now();
  }

  /** Another computer's desktop app says that the owner is there. */
  noteElsewhere(): void {
    this.elsewhereAt = this.now();
  }

  /** Brings the reading up to date first. */
  async where(): Promise<OwnerAt | undefined> {
    await this.refresh();
    return this.known();
  }

  /** The last reading, without waiting for the next one that this starts. */
  last(): OwnerAt | undefined {
    this.refresh().catch((error: unknown) =>
      console.warn("Owner presence could not be read", error),
    );
    return this.known();
  }

  private known(): OwnerAt | undefined {
    if (this.within(this.appSeenAt, APP_OPEN_MS) && this.reading?.here) return "here";
    return this.within(this.elsewhereAt, DEVICE_ACTIVITY_WINDOW_MS) ? "elsewhere" : undefined;
  }

  private within(at: number | undefined, limit: number): boolean {
    return at !== undefined && elapsedSince(at, this.now()) <= limit;
  }

  private async refresh(): Promise<void> {
    if (!this.within(this.appSeenAt, APP_OPEN_MS)) {
      this.reading = undefined;
      return;
    }
    if (this.within(this.reading?.at, OWNER_READING_MS)) return;
    this.pending ??= this.read()
      .then(
        ({ supported, locked, idleMs }) =>
          supported && !locked && idleMs !== undefined && idleMs < OWNER_IDLE_MS,
        () => false,
      )
      .then((here) => {
        this.reading = { at: this.now(), here };
        this.pending = undefined;
      });
    await this.pending;
  }
}

export const ownerAtComputer = new OwnerAtComputer();
