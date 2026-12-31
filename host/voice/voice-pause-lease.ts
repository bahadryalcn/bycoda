import type { PauseVerdict } from "../../src/shared/model/voice-realtime/voiceVad";

/** The local recognizer's turn detector. Every method can refuse; nothing here installs anything. */
export type PauseDetector = {
  /**
   * `detectOnly`: this installation can judge pauses. `taken` is called when the computer needs the
   * recognizer for itself; the lease is over then.
   */
  start(taken: () => void): Promise<{ lease: string; detectOnly?: boolean }>;
  /** Base64 of 16 kHz PCM16; `complete` is the answer, no `complete` is none. */
  detect(lease: string, audio: string): Promise<{ complete?: boolean }>;
  keepAlive(lease: string): unknown;
  release(lease: string): unknown;
};

/** Leases expire after 90 s without use. */
export const PAUSE_KEEP_ALIVE_MS = 30_000;

/**
 * One call's use of the turn detector. The call never waits for it: until the lease is open, and
 * after it was refused or lost, there is simply no detector and pauses keep their normal length.
 */
export class PauseLease {
  private lease?: string;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private readonly detector: PauseDetector,
    /** Tells whether pauses can be checked from now on. */
    private readonly changed: (ready: boolean) => void,
  ) {
    void this.open().catch(() => this.close());
  }

  private async open() {
    const { lease, detectOnly } = await this.detector.start(() => this.close());
    // The call ended meanwhile, or the installation has no detector to keep loaded.
    if (this.closed || !detectOnly) return this.release(lease);
    this.lease = lease;
    this.heartbeat = setInterval(() => {
      try {
        this.detector.keepAlive(lease);
      } catch {
        // The recognizer was unloaded for another reason, such as a new installation.
        this.close();
      }
    }, PAUSE_KEEP_ALIVE_MS);
    this.heartbeat.unref();
    this.changed(true);
  }

  /** `undefined`: no answer (busy, failed or closed), never "not finished". */
  async check(audio: string): Promise<PauseVerdict> {
    const { lease } = this;
    if (!lease) return undefined;
    try {
      const { complete } = await this.detector.detect(lease, audio);
      return this.closed ? undefined : complete;
    } catch {
      return undefined;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    const { lease } = this;
    this.lease = undefined;
    if (lease) {
      this.changed(false);
      this.release(lease);
    }
  }

  private release(lease: string) {
    try {
      this.detector.release(lease);
    } catch {
      // An unreleased lease expires on its own.
    }
  }
}
