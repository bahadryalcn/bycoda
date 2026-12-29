import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { DeviceTouch } from "../../src/shared/model/host-contracts/native-devices";
import {
  ANDROID_TOUCH_ACTION,
  androidTouchPacket,
  parseAndroidDisplaySize,
  toAndroidPoint,
} from "./android-device-touch";
import { deviceCommand } from "./device-process";
import { DeviceInputRefusedError, onInputRefused } from "./android-input-refusal";
import type { DeviceSize, SourceConnection, SourceEvents, TouchPoint } from "./device-source";
import { openPinnedSession, type ScrcpySession } from "./pinned-scrcpy";

/**
 * An emulator encodes in software: 1280 pixels keeps the full picture rate with headroom, and a
 * phone screen in a panel is rarely drawn larger.
 */
const VIDEO = { maxFps: 60, bitRate: 8_000_000, maxSize: 1280 };
/** scrcpy control message that restarts the encoder, which then sends a key picture. */
const RESET_VIDEO = Buffer.from([17]);
const DISPLAY_TIMEOUT_MS = 3_000;
/** Control bytes the device has not taken yet; more means it stopped reading. */
const MAX_UNSENT_BYTES = 64 * 1024;
/** The server reads the socket asynchronously; closing at once could drop the final cancel. */
const RELEASE_SETTLE_MS = 50;
/** A release written just before a rotation may have named the old size and been ignored. */
const RELEASE_AT_RISK_MS = 1000;

export type AndroidSourcePorts = {
  adb: string;
  packageRoot: string;
  openSession?: typeof openPinnedSession;
  readDisplay?(serial: string): Promise<DeviceSize>;
};

/** Picture and control of one Android device through a single scrcpy session. */
export async function openAndroidSource(
  ports: AndroidSourcePorts,
  serial: string,
  events: SourceEvents,
  signal: AbortSignal,
): Promise<SourceConnection> {
  const readDisplay =
    ports.readDisplay ??
    (async (id: string) =>
      parseAndroidDisplaySize(
        await deviceCommand(ports.adb, ["-s", id, "shell", "dumpsys", "window", "displays"], {
          timeoutMs: DISPLAY_TIMEOUT_MS,
        }),
      ));
  const [session, firstDisplay] = await Promise.all([
    (ports.openSession ?? openPinnedSession)(ports.adb, ports.packageRoot, serial, VIDEO, signal),
    // Only clients that map input themselves need it; the picture has the same proportions.
    readDisplay(serial).catch(() => undefined),
  ]);
  return new AndroidSource(session, firstDisplay, events, () => readDisplay(serial));
}

class AndroidSource implements SourceConnection {
  readonly ended: Promise<Error | undefined>;
  readonly keepsPointer = true;
  private video: DeviceSize;
  private display: DeviceSize;
  private parameters: Buffer = Buffer.alloc(0);
  private releasedAt?: number;
  private releasedPoint?: TouchPoint;
  private failure?: Error;
  private closed = false;

  constructor(
    private readonly session: ScrcpySession,
    display: DeviceSize | undefined,
    private readonly events: SourceEvents,
    private readonly readDisplay: () => Promise<DeviceSize>,
  ) {
    this.video = { width: session.meta.width, height: session.meta.height };
    this.display = display ?? this.video;
    // Each touch is a small write: waiting to merge it with the next one would delay a drag.
    session.controlSocket.setNoDelay(true);
    const controlLost = new Promise<Error>((resolve) => {
      session.controlSocket.once("error", resolve);
      session.controlSocket.once("close", () => resolve(new Error("Device control ended.")));
    });
    this.ended = Promise.race([this.read(), controlLost]).then((cause) => {
      this.failure ??= cause ?? new Error("Device video ended.");
      return cause;
    });
    events.input({ ready: true });
    onInputRefused(session.proc, () => events.refused(new DeviceInputRefusedError()));
  }

  requestKey() {
    try {
      this.write(RESET_VIDEO);
    } catch {
      // The connection is over; the next one starts at a key picture.
    }
  }

  touch(touch: DeviceTouch) {
    this.send(touch.phase, touch);
    if (touch.phase === "up" || touch.phase === "cancel") {
      this.releasedAt = monotonicNow();
      this.releasedPoint = { x: touch.x, y: touch.y };
    } else this.releasedAt = undefined;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.releasedAt !== undefined && !this.failure) {
      const left = RELEASE_SETTLE_MS - elapsedSince(this.releasedAt);
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    }
    await this.session.close();
  }

  private send(phase: DeviceTouch["phase"], point: TouchPoint) {
    this.write(androidTouchPacket(ANDROID_TOUCH_ACTION[phase], toAndroidPoint(point, this.video)));
  }

  private write(bytes: Buffer) {
    const socket = this.session.controlSocket;
    if (this.failure || this.closed || !socket.writable)
      throw new Error("DEVICE_TOUCH_TRANSPORT_FAILED");
    if (socket.writableLength > MAX_UNSENT_BYTES) {
      socket.destroy(new Error("The device stopped taking input."));
      throw new Error("DEVICE_TOUCH_TRANSPORT_FAILED");
    }
    socket.write(bytes);
  }

  private async read(): Promise<Error | undefined> {
    try {
      for (;;) {
        const message = await this.session.readFrame();
        if (!message) return undefined;
        if (message.type === "session") this.resize(message);
        else if (message.isConfig) this.parameters = message.data;
        else
          this.events.picture({
            key: message.isKey,
            // The socket reader hands out views of its receive buffers; a key picture is joined
            // with its parameters, so any viewer can start there.
            data: message.isKey ? Buffer.concat([this.parameters, message.data]) : message.data,
            parameters: this.parameters,
            ptsMicros: message.pts,
            video: this.video,
            display: this.display,
          });
      }
    } catch (cause) {
      return cause instanceof Error ? cause : new Error(String(cause));
    }
  }

  /** The encoder restarted: after a rotation, a fold or a key picture request. */
  private resize(size: DeviceSize) {
    const changed = size.width !== this.video.width || size.height !== this.video.height;
    this.video = { width: size.width, height: size.height };
    if (changed) {
      if (size.width > size.height !== this.display.width > this.display.height)
        this.display = { width: this.display.height, height: this.display.width };
      if (this.releasedAt !== undefined && elapsedSince(this.releasedAt) < RELEASE_AT_RISK_MS)
        try {
          this.send("cancel", this.releasedPoint!);
        } catch {
          // The connection is gone and its pointer goes with the next one's cancel.
        }
    }
    void this.readDisplay().then(
      (display) => {
        this.display = display;
      },
      () => undefined,
    );
  }
}
