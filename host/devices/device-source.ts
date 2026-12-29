import type {
  DeviceSummary,
  DeviceTouch,
} from "../../src/shared/model/host-contracts/native-devices";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { HostDomainRefusalError } from "../domains/context";

export type DeviceSize = { width: number; height: number };
/** One complete encoded picture. */
export type SourcePicture = {
  key: boolean;
  /** Annex-B access unit; a key picture carries its SPS and PPS. */
  data: Buffer;
  /** Annex-B SPS and PPS this picture belongs to. */
  parameters: Buffer;
  ptsMicros: bigint;
  video: DeviceSize;
  /** Device display in pixels, for clients that map input themselves. */
  display: DeviceSize;
};
export type DevicePicture = SourcePicture & {
  /** Starts a stream an existing decoder cannot continue. */
  restart: boolean;
};
export type InputState = { ready: boolean; reason?: string };
export type TouchPoint = Pick<DeviceTouch, "x" | "y">;

export type SourceEvents = {
  picture(picture: SourcePicture): void;
  input(state: InputState): void;
  /** The device dropped a touch it had already been handed. */
  refused(cause: Error): void;
};
/** One live connection to a device: its picture and its input. */
export type SourceConnection = {
  /** Settles when the connection is over; it never rejects. */
  ended: Promise<Error | undefined>;
  requestKey(): void;
  /** Hands one touch to the device in call order, or throws. */
  touch(touch: DeviceTouch): void;
  /**
   * True when the device keeps a pointer down after this connection is gone, so the next
   * connection has to cancel it.
   */
  keepsPointer: boolean;
  close(): Promise<void>;
};
export type SourcePorts = {
  /** Resolves a running device this Host can stream, or throws the refusal for the viewer. */
  device(id: string): Promise<DeviceSummary["platform"]>;
  open(
    id: string,
    platform: DeviceSummary["platform"],
    events: SourceEvents,
    signal: AbortSignal,
  ): Promise<SourceConnection>;
  closed(): boolean;
};
export type SourceViewer = {
  picture(picture: DevicePicture): void;
  input(state: InputState): void;
  /** The device dropped a touch it had already been handed. */
  refused?(cause: Error): void;
  /** The device can no longer be shown; the viewer is already detached. */
  ended(cause: Error): void;
};
export type SourceSubscription = { requestKey(): void; close(): void };

export const DEVICE_SOURCE_TIMING = {
  /** A session without viewers stays ready this long, so reopening the panel is instant. */
  idleMs: 5000,
  openMs: 20_000,
  /** Longest wait for the first key picture of a connection. */
  firstPictureMs: 12_000,
  backoffMs: 250,
  /** Connections in a row without a key picture before the device counts as unsupported. */
  maxFailures: 3,
  /** An encoder restart interrupts every viewer, so requests are merged. */
  keyGapMs: 500,
  /** A key request the encoder did not answer is sent again. */
  keyRetryMs: 2000,
};
/** Pictures kept for a new viewer: enough to start at once, few enough to catch up at once. */
const MAX_KEPT_PICTURES = 120;
const MAX_KEPT_BYTES = 1536 * 1024;

type Entry = {
  id: string;
  platform: DeviceSummary["platform"];
  viewers: Set<SourceViewer>;
  controller: AbortController;
  connection?: SourceConnection;
  /** The connection has sent its first key picture. */
  flowing: boolean;
  input: InputState;
  /** The current group of pictures from its key picture on; empty once it outgrew the limits. */
  kept: DevicePicture[];
  keptBytes: number;
  parameters?: Buffer;
  keyTimer?: NodeJS.Timeout;
  keyAskedAt?: number;
  idle?: NodeJS.Timeout;
  held?: { holder: object; point: TouchPoint };
  /** A pointer the device may still hold because its connection was lost. */
  stuck?: TouchPoint;
  done: Promise<void>;
};

const starting: InputState = { ready: false, reason: "DEVICE_STREAM_STARTING" };

/** One session per device, shared by every viewer and by the person who controls it. */
export class DeviceSources {
  private readonly entries = new Map<string, Entry>();
  private readonly timing: typeof DEVICE_SOURCE_TIMING;
  constructor(
    private readonly ports: SourcePorts,
    timing: Partial<typeof DEVICE_SOURCE_TIMING> = {},
  ) {
    this.timing = { ...DEVICE_SOURCE_TIMING, ...timing };
  }

  /** True while this device has a session that also carries input. */
  live(id: string): boolean {
    return !!this.entries.get(id)?.connection;
  }

  async watch(id: string, viewer: SourceViewer): Promise<SourceSubscription> {
    if (this.ports.closed()) throw new Error("Device host is disposed");
    const platform = this.entries.get(id)?.platform ?? (await this.ports.device(id));
    if (this.ports.closed()) throw new Error("Device host is disposed");
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        id,
        platform,
        viewers: new Set(),
        controller: new AbortController(),
        flowing: false,
        input: starting,
        kept: [],
        keptBytes: 0,
        done: Promise.resolve(),
      };
      this.entries.set(id, entry);
      const created = entry;
      entry.viewers.add(viewer);
      entry.done = this.serve(entry).catch((cause: unknown) =>
        this.finish(created, asError(cause)),
      );
    } else entry.viewers.add(viewer);
    clearTimeout(entry.idle);
    entry.idle = undefined;
    const current = entry;
    viewer.input(entry.input);
    if (entry.kept.length)
      for (const [index, picture] of entry.kept.entries())
        viewer.picture(index ? picture : { ...picture, restart: true });
    else this.askKey(entry);
    let open = true;
    return {
      requestKey: () => {
        if (open) this.askKey(current);
      },
      close: () => {
        if (!open) return;
        open = false;
        current.viewers.delete(viewer);
        if (!current.viewers.size) this.armIdle(current);
      },
    };
  }

  /**
   * Applies one touch. `holder` owns the pointer from `down` to its release; a different
   * holder is refused until then.
   */
  touch(id: string, holder: object, touch: DeviceTouch): void {
    const entry = this.entries.get(id);
    const held = entry?.held;
    if (touch.phase === "down") {
      if (held)
        throw new Error(held.holder === holder ? "DEVICE_TOUCH_ORDER" : "DEVICE_CONTROL_BUSY");
    } else if (held?.holder !== holder) {
      if (touch.phase === "cancel") return;
      throw new Error("DEVICE_TOUCH_ORDER");
    }
    if (!entry?.connection || !entry.input.ready)
      throw new Error(entry?.input.reason ?? "DEVICE_INPUT_UNAVAILABLE");
    const point = { x: touch.x, y: touch.y };
    // Set first: a failed write may still have reached the device.
    entry.held = { holder, point };
    entry.connection.touch(touch);
    if (touch.phase === "up" || touch.phase === "cancel") entry.held = undefined;
  }

  /** Lifts the pointer this holder still has down. */
  cancel(id: string, holder: object): void {
    const held = this.entries.get(id)?.held;
    if (held?.holder !== holder) return;
    try {
      this.touch(id, holder, { phase: "cancel", ...held.point });
    } catch {
      // The connection is going away; `serve` moves the pointer to `stuck` and cancels it there.
    }
  }

  /** Hands every picture to `publish` until `signal` aborts; rejects when the stream ends. */
  async pipe(
    id: string,
    signal: AbortSignal,
    publish: (picture: DevicePicture) => void,
  ): Promise<void> {
    let end!: (cause?: Error) => void;
    const over = new Promise<Error | undefined>((resolve) => {
      end = resolve;
    });
    const viewer = await this.watch(id, { picture: publish, input: () => {}, ended: end });
    const stop = () => end();
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      const cause = await over;
      if (cause) throw cause;
    } finally {
      signal.removeEventListener("abort", stop);
      viewer.close();
    }
  }

  async stop(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.finish(
      entry,
      new HostDomainRefusalError(
        "DEVICE_SERVICE_STOPPED",
        "conflict",
        false,
        "Device hub is stopped",
      ),
    );
    await entry.done;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)));
  }

  private finish(entry: Entry, cause: Error) {
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
    clearTimeout(entry.idle);
    clearTimeout(entry.keyTimer);
    const viewers = [...entry.viewers];
    entry.viewers.clear();
    entry.controller.abort(cause);
    for (const viewer of viewers) viewer.ended(cause);
  }

  private armIdle(entry: Entry) {
    if (this.entries.get(entry.id) !== entry) return;
    clearTimeout(entry.idle);
    entry.idle = setTimeout(
      () => this.finish(entry, new Error("Device stream is idle")),
      this.timing.idleMs,
    );
    entry.idle.unref();
  }

  private setInput(entry: Entry, state: InputState) {
    // Input that went away on a live connection took its pointer with it.
    if (!state.ready) entry.held = undefined;
    if (entry.input.ready === state.ready && entry.input.reason === state.reason) return;
    entry.input = state;
    for (const viewer of entry.viewers) viewer.input(state);
  }

  /** Keeps one connection open until the entry is finished. */
  private async serve(entry: Entry): Promise<void> {
    const { signal } = entry.controller;
    let failures = 0;
    let platform: DeviceSummary["platform"] | undefined = entry.platform;
    while (!signal.aborted) {
      let received = false;
      let cause: Error | undefined;
      try {
        // A device that was switched off or removed ends the stream instead of retrying.
        platform ??= await this.ports.device(entry.id);
        cause = await this.connect(entry, platform, () => {
          received = true;
        });
      } catch (error) {
        if (error instanceof HostDomainRefusalError) return this.finish(entry, error);
        cause = asError(error);
      }
      if (signal.aborted) return;
      platform = undefined;
      failures = received ? 0 : failures + 1;
      if (failures >= this.timing.maxFailures)
        return this.finish(
          entry,
          new Error(
            `DEVICE_STREAM_UNSUPPORTED: ${cause?.message || "The device sent no key picture."}`,
          ),
        );
      await pause(this.timing.backoffMs * (failures + 1), signal);
    }
  }

  private async connect(
    entry: Entry,
    platform: DeviceSummary["platform"],
    received: () => void,
  ): Promise<Error | undefined> {
    const { signal } = entry.controller;
    let first = true;
    let input: InputState = { ready: false, reason: "DEVICE_INPUT_UNAVAILABLE" };
    let connection: SourceConnection | undefined;
    let lost: ((cause: Error) => void) | undefined;
    const silent = new Promise<Error>((resolve) => {
      lost = resolve;
    });
    // Bounds only the opening: an open connection ends through `close`, after its last cancel.
    const opening = new AbortController();
    const abandon = () => opening.abort(signal.reason);
    signal.addEventListener("abort", abandon, { once: true });
    const openTimer = setTimeout(
      () => opening.abort(new Error("The device did not answer in time.")),
      this.timing.openMs,
    );
    let deadline: NodeJS.Timeout | undefined;
    try {
      connection = await this.ports.open(
        entry.id,
        platform,
        {
          picture: (picture) => {
            if (signal.aborted) return;
            // Nothing before the first key picture can be decoded.
            if (first && !picture.key) return;
            if (first) {
              clearTimeout(deadline);
              received();
            }
            this.publish(entry, picture, first);
            first = false;
          },
          input: (state) => {
            input = state;
            if (entry.connection) this.setInput(entry, state);
          },
          refused: (cause) => {
            for (const viewer of entry.viewers) viewer.refused?.(cause);
          },
        },
        opening.signal,
      );
      clearTimeout(openTimer);
      signal.removeEventListener("abort", abandon);
      if (signal.aborted) return undefined;
      entry.connection = connection;
      if (entry.stuck) {
        const point = entry.stuck;
        entry.stuck = undefined;
        connection.touch({ phase: "cancel", ...point });
      }
      this.setInput(entry, input);
      if (first)
        deadline = setTimeout(
          () => lost?.(new Error("The device sent no key picture.")),
          this.timing.firstPictureMs,
        );
      const aborted = new Promise<undefined>((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener("abort", () => resolve(undefined), { once: true });
      });
      return await Promise.race([connection.ended, silent, aborted]);
    } finally {
      clearTimeout(openTimer);
      signal.removeEventListener("abort", abandon);
      clearTimeout(deadline);
      clearTimeout(entry.keyTimer);
      entry.keyTimer = undefined;
      const held = entry.held;
      if (held && connection) {
        // Cancel while the connection may still take input; a dead one leaves the pointer to
        // the next connection.
        let lifted = false;
        try {
          connection.touch({ phase: "cancel", ...held.point });
          lifted = signal.aborted;
        } catch {
          // The connection is gone.
        }
        if (!lifted && connection.keepsPointer) entry.stuck = held.point;
      }
      entry.held = undefined;
      entry.connection = undefined;
      entry.flowing = false;
      entry.kept = [];
      entry.keptBytes = 0;
      this.setInput(entry, starting);
      // Closing removes port forwards and may take seconds; the vendor's cleanup is bounded.
      await connection?.close().catch(() => undefined);
    }
  }

  private publish(entry: Entry, source: SourcePicture, first: boolean) {
    const restart = source.key && (first || entry.parameters?.equals(source.parameters) !== true);
    const picture: DevicePicture = { ...source, restart };
    entry.flowing = true;
    if (picture.key) {
      clearTimeout(entry.keyTimer);
      entry.keyTimer = undefined;
      entry.parameters = picture.parameters;
      entry.kept = [picture];
      entry.keptBytes = picture.data.length;
    } else if (entry.kept.length) {
      entry.keptBytes += picture.data.length;
      if (entry.kept.length >= MAX_KEPT_PICTURES || entry.keptBytes > MAX_KEPT_BYTES) {
        entry.kept = [];
        entry.keptBytes = 0;
      } else entry.kept.push(picture);
    }
    for (const viewer of entry.viewers) viewer.picture(picture);
  }

  private askKey(entry: Entry) {
    // One pending request serves every viewer; the next key picture answers it.
    if (entry.keyTimer || !entry.connection || !entry.flowing) return;
    const ask = () => {
      entry.keyTimer = undefined;
      if (!entry.connection) return;
      entry.keyAskedAt = monotonicNow();
      entry.connection.requestKey();
      entry.keyTimer = setTimeout(ask, this.timing.keyRetryMs);
      entry.keyTimer.unref();
    };
    const wait =
      entry.keyAskedAt === undefined ? 0 : this.timing.keyGapMs - elapsedSince(entry.keyAskedAt);
    if (wait <= 0) ask();
    else {
      entry.keyTimer = setTimeout(ask, wait);
      entry.keyTimer.unref();
    }
  }
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
