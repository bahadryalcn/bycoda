import { WebSocket } from "ws";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { DeviceTouch } from "../../src/shared/model/host-contracts/native-devices";
import type { SourceConnection, SourceEvents } from "./device-source";
import { readSimulatorVideo } from "./simulator-video";

// Message tags of the pinned simulator helper's input socket, read from the installed release.
const TOUCH = 3;
const SCREEN = 130;
const ADMITTED = 131;
/** The helper names three phases. It has no cancel: a cancelled touch ends where it was last. */
const PHASE = { down: "begin", move: "move", up: "end", cancel: "end" } as const;
const OPEN_TIMEOUT_MS = 5000;
const RECONNECT_MS = 1000;
const MAX_UNSENT_BYTES = 64 * 1024;

const unavailable = { ready: false, reason: "DEVICE_INPUT_UNAVAILABLE" };

/** Picture and live touch of one simulator through the hub's loopback helper. */
export function openSimulatorSource(
  origin: string,
  id: string,
  events: SourceEvents,
): SourceConnection {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error("Invalid simulator identifier");
  return new SimulatorSource(origin, id, events);
}

class SimulatorSource implements SourceConnection {
  readonly ended: Promise<Error | undefined>;
  /** The helper lifts a pointer itself when its input socket closes. */
  readonly keepsPointer = false;
  private readonly startedAt = monotonicNow();
  private finish!: (cause?: Error) => void;
  private closed = false;
  private video?: AbortController;
  private nextVideo?: AbortController;
  private input?: WebSocket;
  private admitted = false;
  private blocked = false;
  private reconnect?: NodeJS.Timeout;

  constructor(
    private readonly origin: string,
    private readonly id: string,
    private readonly events: SourceEvents,
  ) {
    this.ended = new Promise((resolve) => {
      this.finish = (cause) => {
        this.stop();
        resolve(cause);
      };
    });
    this.readVideo();
  }

  /** A new feed starts at a key picture; the current one keeps playing until it arrives. */
  requestKey() {
    if (!this.closed && !this.nextVideo) this.readVideo();
  }

  touch(touch: DeviceTouch) {
    const socket = this.input;
    if (!this.admitted || this.blocked || socket?.readyState !== WebSocket.OPEN)
      throw new Error("DEVICE_INPUT_UNAVAILABLE");
    if (socket.bufferedAmount > MAX_UNSENT_BYTES) {
      socket.terminate();
      throw new Error("DEVICE_TOUCH_TRANSPORT_FAILED");
    }
    const body = JSON.stringify({ type: PHASE[touch.phase], x: touch.x, y: touch.y });
    socket.send(Buffer.concat([Buffer.from([TOUCH]), Buffer.from(body)]), (error) => {
      if (error) socket.terminate();
    });
  }

  close() {
    this.finish();
    return Promise.resolve();
  }

  private stop() {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.video?.abort();
    this.nextVideo?.abort();
    this.input?.close();
  }

  private readVideo() {
    const feed = new AbortController();
    if (this.video) this.nextVideo = feed;
    else this.video = feed;
    readSimulatorVideo(this.origin, this.id, feed.signal, (picture, display) => {
      if (feed.signal.aborted) return;
      if (feed === this.nextVideo) {
        if (!picture.key) return;
        this.video?.abort();
        this.video = feed;
        this.nextVideo = undefined;
      }
      // The helper runs once its video is read, so its input socket is opened after that.
      if (!this.input && !this.reconnect) this.openInput();
      this.events.picture({
        ...picture,
        ptsMicros: BigInt(Math.round(elapsedSince(this.startedAt) * 1000)),
        video: display,
        display,
      });
    }).catch((cause: unknown) => {
      if (feed === this.nextVideo) this.nextVideo = undefined;
      else if (feed === this.video && !this.closed)
        this.finish(cause instanceof Error ? cause : new Error(String(cause)));
    });
  }

  private openInput() {
    this.reconnect = undefined;
    const address = new URL("/vendor/serve-sim/helper/ws", this.origin);
    address.protocol = "ws:";
    address.searchParams.set("device", this.id);
    const socket = new WebSocket(address, {
      perMessageDeflate: false,
      handshakeTimeout: OPEN_TIMEOUT_MS,
      maxPayload: 1024 * 1024,
    });
    this.input = socket;
    socket.on("message", (data) => {
      if (socket !== this.input || !Buffer.isBuffer(data) || !data.length) return;
      if (data[0] === ADMITTED) this.admitted = true;
      else if (data[0] === SCREEN) this.blocked = inputBlocked(data.subarray(1));
      else return;
      this.events.input(this.admitted && !this.blocked ? { ready: true } : unavailable);
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      if (socket !== this.input) return;
      this.input = undefined;
      this.admitted = false;
      if (this.closed) return;
      this.events.input(unavailable);
      this.reconnect = setTimeout(() => this.openInput(), RECONNECT_MS);
      this.reconnect.unref();
    });
  }
}

function inputBlocked(json: Buffer): boolean {
  try {
    return (
      (JSON.parse(json.toString("utf8")) as { inputUnavailable?: unknown }).inputUnavailable ===
      true
    );
  } catch {
    return false;
  }
}
