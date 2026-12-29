import type {
  DeviceMediaTouch,
  DeviceTouch,
} from "../../src/shared/model/host-contracts/native-devices";
import type { InputState } from "./device-source";

/** The viewer's own control lease. */
export type MediaLease = {
  /** Asserts the lease, then runs `write` while no other device action can start. */
  press(write: () => Promise<void>): Promise<void>;
  /** False once the lease or its owner's access is gone. */
  held(): Promise<boolean>;
  /** Aborted as soon as the lease ends. */
  ended: AbortSignal;
};
export type MediaInputPorts = {
  lease(leaseId: string): Promise<MediaLease>;
  touch(touch: DeviceTouch): void;
  /** Lifts this viewer's pointer; does nothing when none is down. */
  cancel(): void;
  send(
    message:
      | { type: "input"; ready: boolean; reason?: string }
      | { type: "inputFailed"; seq: number; code: string },
  ): void;
};
type Item = DeviceMediaTouch | { type: "lease"; leaseId: string };

/** Beyond this many waiting touches, a move replaces the move before it. */
const MAX_WAITING_MOVES = 32;
/** Everything but moves is a press or a release; a viewer cannot need this many. */
const MAX_WAITING = 256;
const LEASE_INVALID = "DEVICE_CONTROL_LEASE_INVALID";

/** `DEVICE_…` code of an error, without its explanation. */
export function deviceErrorCode(cause: unknown, fallback: string): string {
  const code = (cause as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^DEVICE_[A-Z_]+$/.test(code)) return code;
  const message = cause instanceof Error ? cause.message : "";
  return /^DEVICE_[A-Z_]+/.exec(message)?.[0] ?? fallback;
}

/**
 * Input of one media viewer. Touches run strictly in order and only failures are answered. The
 * lease is asserted when the finger goes down; after that its end signal, or a check once a
 * second, lifts the pointer. A touch is never sent twice.
 */
export class DeviceMediaInput {
  private readonly waiting: Item[] = [];
  private busy = false;
  private closed = false;
  private lease?: MediaLease;
  private leaseId?: string;
  private leaseProblem = "DEVICE_CONTROL_LEASE_REQUIRED";
  private down = false;
  /** The current gesture already failed: its remaining moves are dropped without a message. */
  private refused = false;
  /** Press of the latest gesture, until the device is known to have dropped it. */
  private pressed?: number;
  private source: InputState = { ready: false, reason: "DEVICE_STREAM_STARTING" };
  private reported?: string;
  private checking = false;

  constructor(private readonly ports: MediaInputPorts) {}

  push(item: Item) {
    if (this.closed) return;
    const last = this.waiting.at(-1);
    if (
      this.waiting.length >= MAX_WAITING_MOVES &&
      item.type === "touch" &&
      item.phase === "move" &&
      last?.type === "touch" &&
      last.phase === "move"
    )
      this.waiting[this.waiting.length - 1] = item;
    else if (this.waiting.length >= MAX_WAITING) {
      if (item.type === "touch") this.fail(item.seq, "DEVICE_TOUCH_OVERLOADED");
      return;
    } else this.waiting.push(item);
    this.drain();
  }

  /** Whether the device itself takes input now. */
  setSource(state: InputState) {
    this.source = state;
    if (!state.ready && this.down) {
      // The session took the pointer with it, or cancels it when it is back.
      this.down = false;
      this.refused = true;
    }
    this.report();
  }

  /** The device dropped the latest gesture after taking it; one message covers all of it. */
  dropped(cause: unknown) {
    const seq = this.pressed;
    if (seq === undefined) return;
    this.pressed = undefined;
    if (this.down) this.lift();
    this.fail(seq, deviceErrorCode(cause, "DEVICE_TOUCH_TRANSPORT_FAILED"));
  }

  /** Called once a second: covers an end no signal reports, such as an expired lease. */
  async check(): Promise<void> {
    const lease = this.lease;
    if (!lease || this.checking) return;
    this.checking = true;
    try {
      if (!(await lease.held().catch(() => false))) this.lose(lease);
    } finally {
      this.checking = false;
    }
  }

  close() {
    this.closed = true;
    this.waiting.length = 0;
    this.lease = undefined;
    this.lift();
  }

  private drain() {
    while (!this.busy) {
      const item = this.waiting.shift();
      if (!item) return;
      const work = item.type === "lease" ? this.attach(item.leaseId) : this.apply(item);
      if (!work) continue;
      this.busy = true;
      // Both report their own failures and never reject.
      void work
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
          this.drain();
        });
    }
  }

  private async attach(leaseId: string) {
    if (this.lease && this.leaseId === leaseId) return;
    this.lift();
    this.lease = undefined;
    this.leaseId = leaseId;
    try {
      const lease = await this.ports.lease(leaseId);
      if (this.closed) return;
      if (lease.ended.aborted) throw new Error(LEASE_INVALID);
      this.lease = lease;
      lease.ended.addEventListener("abort", () => this.lose(lease), { once: true });
    } catch (cause) {
      this.leaseProblem = deviceErrorCode(cause, LEASE_INVALID);
    }
    this.report();
  }

  private apply(touch: DeviceMediaTouch): Promise<void> | undefined {
    if (touch.phase === "down") return this.press(touch);
    if (!this.down) {
      const silent = this.refused || touch.phase === "cancel";
      if (touch.phase !== "move") this.refused = false;
      if (!silent) {
        this.refused = touch.phase === "move";
        this.fail(touch.seq, "DEVICE_TOUCH_ORDER");
      }
      return undefined;
    }
    if (touch.phase !== "move") this.down = false;
    try {
      this.ports.touch(position(touch));
    } catch (cause) {
      this.refuse(touch, cause);
    }
    return undefined;
  }

  private async press(touch: DeviceMediaTouch): Promise<void> {
    const lease = this.lease;
    this.refused = false;
    try {
      if (this.down) throw new Error("DEVICE_TOUCH_ORDER");
      if (!lease) throw new Error(this.leaseProblem);
      await lease.press(async () => {
        // The assertion took time: the viewer may have left or lost control meanwhile.
        if (this.closed || this.lease !== lease || lease.ended.aborted)
          throw new Error(LEASE_INVALID);
        this.ports.touch(position(touch));
        this.down = true;
        this.pressed = touch.seq;
      });
    } catch (cause) {
      this.refuse(touch, cause);
      if (lease && deviceErrorCode(cause, "") === LEASE_INVALID) this.lose(lease);
    }
  }

  private refuse(touch: DeviceMediaTouch, cause: unknown) {
    this.lift();
    // A press that failed leaves moves and a release behind it; one message is enough.
    this.refused = touch.phase === "down" || touch.phase === "move";
    this.fail(touch.seq, deviceErrorCode(cause, "DEVICE_TOUCH_TRANSPORT_FAILED"));
  }

  private lose(lease: MediaLease) {
    if (this.closed || this.lease !== lease) return;
    this.lease = undefined;
    this.leaseId = undefined;
    this.leaseProblem = LEASE_INVALID;
    this.lift();
    this.report();
  }

  private lift() {
    if (this.down) this.refused = true;
    this.down = false;
    this.ports.cancel();
  }

  private report() {
    if (this.closed) return;
    const ready = this.source.ready && !!this.lease;
    const reason = ready ? undefined : this.source.ready ? this.leaseProblem : this.source.reason;
    const state = `${ready} ${reason ?? ""}`;
    if (state === this.reported) return;
    this.reported = state;
    this.ports.send({ type: "input", ready, ...(reason ? { reason } : {}) });
  }

  private fail(seq: number, code: string) {
    if (!this.closed) this.ports.send({ type: "inputFailed", seq, code });
  }
}

function position({ phase, x, y }: DeviceMediaTouch): DeviceTouch {
  return { phase, x, y };
}
