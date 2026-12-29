import { spawn, type ChildProcess } from "node:child_process";
import { HostDomainRefusalError } from "../domains/context";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  DEVICE_STREAM_MAX_CHUNK_BYTES,
  type DeviceStreamChunk,
  type DeviceSummary,
} from "../../src/shared/model/host-contracts/native-devices";
import { assertDeviceAuthority, type DeviceEffectContext } from "./device-authority";
import { deviceOffMessage } from "./android-readiness";
import { deviceCommand, stopDeviceChild } from "./device-process";

const START_CODE = Buffer.from([0, 0, 0, 1]);
const MAX_PARAMETER_SET_BYTES = 1024;

/**
 * Keeps the newest H.264 group of pictures of an Annex-B byte stream. Offsets are
 * absolute stream positions and keep growing across recorder restarts, so a cursor
 * from an earlier run can never be mistaken for a continuation.
 */
export class H264GopBuffer {
  private chunks: Buffer[] = [];
  /** Absolute offset of the first retained byte. */
  private start = 0;
  private total = 0;
  private gopStart?: number;
  private gopNal = 0;
  private paramStart?: number;
  private sps?: Buffer;
  private pps?: Buffer;
  private zeros = 0;
  private codeStart = 0;
  private nalStart = 0;
  private stage: "data" | "header" | "idr" = "data";
  private capture?: { type: number; bytes: number[] };
  /** IDR pictures seen since construction; diagnostics and tests only. */
  idrCount = 0;

  get end(): number {
    return this.total;
  }
  get retainedBytes(): number {
    return this.total - this.start;
  }
  get hasGop(): boolean {
    return this.gopStart !== undefined;
  }

  append(chunk: Buffer): void {
    const base = this.total;
    let idr = false;
    this.chunks.push(chunk);
    for (let index = 0; index < chunk.length; index++) {
      const byte = chunk[index];
      if (this.stage === "header") {
        const type = byte & 0x1f;
        this.nalStart = base + index;
        this.stage = type === 5 ? "idr" : "data";
        if (type === 7 || type === 8) {
          this.paramStart ??= this.codeStart;
          this.capture = { type, bytes: [byte] };
        } else {
          // Keep parameter-set start across SEI (6) / AUD (9) immediately preceding an IDR.
          if (type !== 5 && type !== 6 && type !== 9) this.paramStart = undefined;
          this.capture = undefined;
        }
        this.zeros = 0;
        continue;
      }
      if (this.stage === "idr") {
        this.stage = "data";
        // first_mb_in_slice == 0 (a leading 1 bit) starts a new picture; later
        // slices of the same IDR picture must not trim the first one away.
        if (byte & 0x80 && this.sps && this.pps) {
          idr = true;
          this.idrCount++;
          this.gopNal = this.nalStart;
          this.gopStart = Math.max(this.paramStart ?? this.codeStart, this.start);
        }
        this.paramStart = undefined;
      }
      if (byte === 0) {
        this.zeros++;
        this.capture?.bytes.push(0);
      } else {
        if (byte === 1 && this.zeros >= 2) {
          const zeros = Math.min(this.zeros, 3);
          this.finishParameterSet(zeros);
          this.codeStart = base + index - zeros;
          this.stage = "header";
        } else this.capture?.bytes.push(byte);
        this.zeros = 0;
      }
      if (this.capture && this.capture.bytes.length > MAX_PARAMETER_SET_BYTES)
        this.capture = undefined;
    }
    this.total += chunk.length;
    if (idr) this.dropBefore(this.gopStart!);
    // Without a key frame nothing is decodable. One chunk stays so an IDR whose
    // start code or header straddles two pipe reads is still retained whole.
    else if (this.gopStart === undefined) this.dropBefore(this.total - this.chunks.at(-1)!.length);
  }

  /** A new recorder process starts a new stream: nothing retained continues into it. */
  endRun(): void {
    this.chunks = [];
    // Advance past the old run's final byte offset so an earlier cursor can never
    // match the start of the new run even when it begins with SPS/PPS at offset 0.
    this.total++;
    this.start = this.total;
    this.gopStart = undefined;
    this.paramStart = undefined;
    this.sps = this.pps = this.capture = undefined;
    this.zeros = 0;
    this.stage = "data";
  }

  /**
   * Bytes for a client at `cursor`, or undefined when nothing new exists. A cursor
   * outside the retained group gets SPS, PPS and the latest IDR onward (`reset`).
   */
  read(
    cursor: number | undefined,
    limit: number,
  ): { reset: boolean; cursor: number; bytes: Buffer } | undefined {
    if (this.gopStart === undefined) return undefined;
    if (cursor !== undefined && cursor >= this.gopStart && cursor <= this.total) {
      if (cursor === this.total) return undefined;
      const bytes = this.slice(cursor, limit);
      return { reset: false, cursor: cursor + bytes.length, bytes };
    }
    const prefix = Buffer.concat([START_CODE, this.sps!, START_CODE, this.pps!, START_CODE]);
    const body = this.slice(this.gopNal, Math.max(0, limit - prefix.length));
    return {
      reset: true,
      cursor: this.gopNal + body.length,
      bytes: Buffer.concat([prefix, body]),
    };
  }

  private finishParameterSet(startCodeZeros: number): void {
    const capture = this.capture;
    this.capture = undefined;
    if (!capture) return;
    const bytes = Buffer.from(capture.bytes.slice(0, capture.bytes.length - startCodeZeros));
    if (capture.type === 7) this.sps = bytes;
    else this.pps = bytes;
  }

  private dropBefore(offset: number): void {
    while (this.chunks.length && this.start + this.chunks[0].length <= offset)
      this.start += this.chunks.shift()!.length;
    if (this.chunks.length && this.start < offset) {
      this.chunks[0] = this.chunks[0].subarray(offset - this.start);
      this.start = offset;
    }
  }

  private slice(from: number, limit: number): Buffer {
    const parts: Buffer[] = [];
    let offset = this.start;
    let left = limit;
    for (const chunk of this.chunks) {
      const next = offset + chunk.length;
      if (left <= 0) break;
      if (next > from) {
        const part = chunk.subarray(Math.max(0, from - offset), chunk.length);
        parts.push(part.length > left ? part.subarray(0, left) : part);
        left -= parts.at(-1)!.length;
      }
      offset = next;
    }
    return Buffer.concat(parts);
  }
}

/** Encoded size: long side at most 1280, both sides even, aspect preserved. */
export function deviceStreamVideoSize(display: { width: number; height: number }): {
  width: number;
  height: number;
} {
  const scale = Math.min(1, 1280 / Math.max(display.width, display.height));
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(display.width), height: even(display.height) };
}

/** `wm size` output; an override is what input coordinates and frames really use. */
export function parseDisplaySize(output: string): { width: number; height: number } {
  const match =
    /Override size:\s*(\d+)x(\d+)/.exec(output) ?? /Physical size:\s*(\d+)x(\d+)/.exec(output);
  const width = Number(match?.[1]),
    height = Number(match?.[2]);
  if (!(width > 0 && height > 0 && width <= 20000 && height <= 20000))
    throw new Error("Device display size is unavailable");
  return { width, height };
}

export interface DeviceStreamPorts {
  device(id: string): Promise<DeviceSummary>;
  platform(): NodeJS.Platform;
  adb(): string;
  env(): NodeJS.ProcessEnv;
  /** Complete pictures of the device's shared live session, from a key picture on. */
  video?(
    id: string,
    signal: AbortSignal,
    publish: (
      bytes: Buffer,
      display: { width: number; height: number },
      /** An existing decoder cannot continue with this picture. */
      restart: boolean,
    ) => void,
  ): Promise<void>;
  closed(): boolean;
  spawn?: typeof spawn;
  command?: typeof deviceCommand;
}

export const DEVICE_STREAM_TIMING = {
  /** Longest wait of one read for new bytes. */
  waitMs: 1000,
  /** A recorder nobody reads is stopped. */
  idleMs: 5000,
  /** Pipe silence that ends a burst; a reply then ends where a device write ended. */
  quietMs: 8,
  /** Longest delay of a reply after its first new byte. */
  settleMs: 40,
  /** Booted/platform re-check interval while a recorder runs. */
  verifyMs: 2000,
  backoffMs: 250,
  maxBufferBytes: 16 * 1024 * 1024,
  maxFailures: 3,
};

interface Recorder {
  platform: DeviceSummary["platform"];
  /** Pictures arrive whole from the live session; `screenrecord` output has no boundaries. */
  framed: boolean;
  live?: AbortController;
  readonly id: string;
  readonly buffer: H264GopBuffer;
  readonly waiters: Set<() => void>;
  child?: ChildProcess;
  starting?: Promise<void>;
  display: { width: number; height: number };
  verifiedAt: number;
  verifying?: boolean;
  lastDataAt: number;
  /** Consecutive runs that ended before their first key frame. */
  failures: number;
  retryAt: number;
  error?: Error;
  timeLimit: boolean;
  diagnostic: string;
  idle?: ReturnType<typeof setTimeout>;
}

/** The platform of a running device this Host can show live, or the refusal for its viewer. */
export async function liveDevicePlatform(
  ports: Pick<DeviceStreamPorts, "device" | "platform" | "video">,
  id: string,
): Promise<DeviceSummary["platform"]> {
  const device = await ports.device(id);
  if (!device.booted)
    throw new HostDomainRefusalError(
      "DEVICE_OFF",
      "conflict",
      false,
      deviceOffMessage(device, "viewing"),
    );
  if (
    ports.platform() === "darwin" &&
    device.platform === "ios" &&
    !device.physical &&
    !device.supportsFold &&
    ports.video
  )
    return "ios";
  if (device.platform !== "android")
    throw new Error("DEVICE_STREAM_UNSUPPORTED: This device has no supported live video source.");
  return "android";
}

/** One Host-owned H.264 source per viewed device, shared by cursor readers. */
export class DeviceStreams {
  private readonly recorders = new Map<string, Recorder>();
  private readonly timing: typeof DEVICE_STREAM_TIMING;
  constructor(
    private readonly ports: DeviceStreamPorts,
    timing: Partial<typeof DEVICE_STREAM_TIMING> = {},
  ) {
    this.timing = { ...DEVICE_STREAM_TIMING, ...timing };
  }

  /** Device ids with a live recorder entry. */
  active(): string[] {
    return [...this.recorders.keys()];
  }

  async read(
    id: string,
    cursor: number | undefined,
    effect?: DeviceEffectContext,
    push?: { signal: AbortSignal },
  ): Promise<DeviceStreamChunk> {
    push?.signal.throwIfAborted();
    if (this.ports.closed()) throw new Error("Device host is disposed");
    if (cursor !== undefined && !(Number.isSafeInteger(cursor) && cursor >= 0))
      throw new Error("Invalid device stream cursor");
    await assertDeviceAuthority(effect);
    let recorder = this.recorders.get(id);
    if (!recorder) {
      const platform = await this.verifyDevice(id);
      await assertDeviceAuthority(effect);
      if (this.ports.closed()) throw new Error("Device host is disposed");
      recorder = this.recorders.get(id);
      if (!recorder) {
        recorder = {
          id,
          platform,
          framed: !!this.ports.video,
          buffer: new H264GopBuffer(),
          waiters: new Set(),
          display: { width: 0, height: 0 },
          verifiedAt: 0,
          lastDataAt: 0,
          failures: 0,
          retryAt: 0,
          timeLimit: true,
          diagnostic: "",
        };
        this.recorders.set(id, recorder);
      }
      recorder.verifiedAt = monotonicNow();
    } else if (!recorder.verifying && elapsedSince(recorder.verifiedAt) >= this.timing.verifyMs) {
      const current = recorder;
      // Discovery must not block delivery from the existing, device-bound recorder.
      current.verifying = true;
      void this.verifyDevice(id)
        .then((platform) => {
          if (platform !== current.platform) throw new Error("Device platform changed");
          current.verifiedAt = monotonicNow();
        })
        .catch((cause: unknown) => {
          if (this.recorders.get(id) !== current) return;
          current.error = cause instanceof Error ? cause : new Error(String(cause));
          return this.stop(id);
        })
        .finally(() => {
          current.verifying = false;
        })
        .catch(() => {});
    }
    push?.signal.throwIfAborted();
    this.armIdle(recorder);
    const chunk = await this.next(recorder, cursor, push?.signal);
    push?.signal.throwIfAborted();
    await assertDeviceAuthority(effect);
    if (recorder.error) throw recorder.error;
    return chunk;
  }

  private verifyDevice(id: string): Promise<DeviceSummary["platform"]> {
    return liveDevicePlatform(this.ports, id);
  }

  /** Stops one recorder; adbd ends the device-side screenrecord when its client goes. */
  async stop(id: string): Promise<void> {
    const recorder = this.recorders.get(id);
    if (!recorder) return;
    this.recorders.delete(id);
    clearTimeout(recorder.idle);
    recorder.live?.abort();
    const child = recorder.child;
    recorder.child = undefined;
    this.wake(recorder);
    if (child) await stopDeviceChild(child);
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.active().map((id) => this.stop(id)));
  }

  private async next(
    recorder: Recorder,
    cursor: number | undefined,
    signal?: AbortSignal,
  ): Promise<DeviceStreamChunk> {
    // Base64 plus the event envelope must fit a 64 KiB subscription message.
    const limit = signal ? 45 * 1024 : DEVICE_STREAM_MAX_CHUNK_BYTES;
    const { waitMs, quietMs, settleMs } = this.timing;
    const startedAt = monotonicNow();
    let firstSeenAt: number | undefined;
    const reply = (
      next: number,
      reset: boolean,
      bytes?: Buffer,
      boundary = false,
    ): DeviceStreamChunk => ({
      cursor: next,
      reset,
      base64: bytes ? bytes.toString("base64") : "",
      ...recorder.display,
      ...(signal ? { boundary } : {}),
    });
    for (;;) {
      signal?.throwIfAborted();
      await this.ensureRunning(recorder);
      signal?.throwIfAborted();
      if (this.ports.closed()) throw new Error("Device host is disposed");
      const found =
        this.recorders.get(recorder.id) === recorder
          ? recorder.buffer.read(cursor, limit)
          : undefined;
      const now = monotonicNow();
      if (found) {
        if (recorder.framed)
          return reply(
            found.cursor,
            found.reset,
            found.bytes,
            found.cursor === recorder.buffer.end,
          );
        firstSeenAt ??= now;
        const settle = Math.min(
          quietMs - elapsedSince(recorder.lastDataAt, now),
          settleMs - elapsedSince(firstSeenAt, now),
        );
        const atEnd = found.cursor === recorder.buffer.end;
        const boundary = atEnd && elapsedSince(recorder.lastDataAt, now) >= quietMs;
        // A settle deadline can cut through a NAL. Keep its last byte for the next
        // read so even a recorder that goes silent can still deliver the quiet tail.
        if (signal && settle <= 0 && atEnd && !boundary) {
          if (found.bytes.length > 1)
            return reply(found.cursor - 1, found.reset, found.bytes.subarray(0, -1));
          await this.wait(recorder, quietMs - elapsedSince(recorder.lastDataAt, now), signal);
          continue;
        }
        if (settle <= 0 || (found.bytes.length >= limit && (!signal || !atEnd)))
          return reply(found.cursor, found.reset, found.bytes, boundary);
        await new Promise((resolve) => setTimeout(resolve, settle));
        continue;
      }
      const left = waitMs - elapsedSince(startedAt, now);
      // An empty reply to a cursor that cannot continue carries cursor 0, which no
      // key frame can ever start at, so the following read resets with data.
      const continues = cursor !== undefined && cursor === recorder.buffer.end;
      if (left <= 0 || this.recorders.get(recorder.id) !== recorder)
        return reply(continues ? cursor : 0, !continues);
      const retry = recorder.child || recorder.live ? left : Math.max(1, recorder.retryAt - now);
      await this.wait(recorder, Math.min(left, retry), signal);
    }
  }

  private ensureRunning(recorder: Recorder): Promise<void> | undefined {
    if (recorder.error) throw recorder.error;
    if (recorder.child || recorder.live || this.recorders.get(recorder.id) !== recorder)
      return undefined;
    if (recorder.starting) return recorder.starting;
    if (monotonicNow() < recorder.retryAt) return undefined;
    if (recorder.framed) {
      void this.startLive(recorder).catch((cause: unknown) => {
        recorder.error = cause instanceof Error ? cause : new Error(String(cause));
        this.wake(recorder);
      });
      return;
    }
    recorder.starting = this.start(recorder).finally(() => {
      recorder.starting = undefined;
    });
    return recorder.starting;
  }

  private async startLive(recorder: Recorder) {
    const controller = new AbortController();
    recorder.live = controller;
    let received = false;
    const deadline = setTimeout(() => controller.abort(), 12000);
    try {
      await this.ports.video!(recorder.id, controller.signal, (bytes, display, restart) => {
        if (controller.signal.aborted) return;
        recorder.display = display;
        recorder.lastDataAt = monotonicNow();
        if (restart && received) recorder.buffer.endRun();
        recorder.buffer.append(bytes);
        if (recorder.buffer.hasGop) {
          received = true;
          recorder.failures = 0;
          clearTimeout(deadline);
        }
        if (recorder.buffer.retainedBytes > this.timing.maxBufferBytes) controller.abort();
        this.wake(recorder);
      });
    } catch (cause) {
      recorder.diagnostic = cause instanceof Error ? cause.message : "Device stream failed";
    } finally {
      clearTimeout(deadline);
      controller.abort();
      recorder.live = undefined;
      if (this.recorders.get(recorder.id) === recorder) {
        recorder.buffer.endRun();
        if (!received && recorder.platform === "android") {
          // The live session cannot start on this device: use the platform recorder.
          recorder.framed = false;
          recorder.diagnostic = "";
        } else {
          recorder.retryAt = monotonicNow() + this.timing.backoffMs;
          if (!received && ++recorder.failures >= this.timing.maxFailures)
            recorder.error = new Error(
              "DEVICE_STREAM_UNSUPPORTED: " +
                (recorder.diagnostic || "The device did not provide a key frame."),
            );
        }
        this.wake(recorder);
      }
    }
  }

  private async start(recorder: Recorder): Promise<void> {
    const adb = this.ports.adb(),
      env = this.ports.env();
    recorder.display = parseDisplaySize(
      await (this.ports.command ?? deviceCommand)(adb, ["-s", recorder.id, "shell", "wm", "size"], {
        env,
        timeoutMs: 10_000,
      }),
    );
    if (this.recorders.get(recorder.id) !== recorder || this.ports.closed()) return;
    const size = deviceStreamVideoSize(recorder.display);
    // The idle timer is this long-running command's deadline: an unread recorder ends.
    const child = (this.ports.spawn ?? spawn)(
      adb,
      [
        "-s",
        recorder.id,
        "exec-out",
        "screenrecord",
        "--output-format=h264",
        "--size",
        `${size.width}x${size.height}`,
        "--bit-rate",
        "4M",
        // Older builds reject 0 (unlimited); they then run their 180 s default and restart.
        ...(recorder.timeLimit ? ["--time-limit", "0"] : []),
        "-",
      ],
      { env, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] },
    );
    recorder.child = child;
    recorder.diagnostic = "";
    let keyFrame = false;
    const ended = (cause?: Error) => {
      if (recorder.child !== child) return;
      recorder.child = undefined;
      recorder.buffer.endRun();
      recorder.retryAt = monotonicNow() + this.timing.backoffMs;
      if (!keyFrame) {
        recorder.failures++;
        recorder.timeLimit = false;
        recorder.retryAt += this.timing.backoffMs * (recorder.failures - 1);
        if (recorder.failures >= this.timing.maxFailures)
          recorder.error = new Error(
            `DEVICE_STREAM_UNSUPPORTED: ${recorder.diagnostic.trim() || cause?.message || "screenrecord produced no video."}`,
          );
      }
      this.wake(recorder);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      if (recorder.child !== child) return;
      recorder.lastDataAt = monotonicNow();
      recorder.buffer.append(chunk);
      if (recorder.buffer.hasGop) {
        keyFrame = true;
        recorder.failures = 0;
      } else if (recorder.buffer.end < 2000)
        // A device without raw exec-out prints its error on standard output.
        recorder.diagnostic = `${recorder.diagnostic}${chunk.toString("utf8")}`.slice(-2000);
      if (recorder.buffer.retainedBytes > this.timing.maxBufferBytes) {
        // A group of pictures this large is not a live view any more: start over.
        recorder.child = undefined;
        recorder.buffer.endRun();
        void stopDeviceChild(child).catch(() => {});
      }
      this.wake(recorder);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      // Buffer#toString replaces invalid UTF-8 instead of throwing.
      recorder.diagnostic = `${recorder.diagnostic}${chunk.toString("utf8")}`.slice(-2000);
    });
    child.once("error", (cause) => ended(cause));
    child.once("close", () => ended());
  }

  private wait(recorder: Recorder, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        recorder.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      recorder.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private wake(recorder: Recorder): void {
    // Deleting the visited entry while iterating a Set is well defined.
    for (const waiter of recorder.waiters) waiter();
  }

  private armIdle(recorder: Recorder): void {
    clearTimeout(recorder.idle);
    recorder.idle = setTimeout(() => {
      void this.stop(recorder.id).catch(() => {});
    }, this.timing.idleMs);
    recorder.idle.unref?.();
  }
}
