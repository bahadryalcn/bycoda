import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  DEVICE_MEDIA_PROTOCOL,
  DeviceMediaMessageSchema,
} from "../../src/shared/model/host-contracts/native-devices";
import { HostDomainRefusalError } from "../domains/context";
import { DEVICE_PROOF_REFUSAL_HEADERS, type DeviceProofGate } from "../security/device-proof";
import { hostHeaderAllowed, rejectUpgrade } from "../transport/ws/server-helpers";
import { DeviceMediaInput, deviceErrorCode, type MediaLease } from "./device-media-input";
import type { DeviceMediaAccess } from "./device-host";
import type { DevicePicture, SourceSubscription } from "./device-source";

const PATH = "/ws-device-media";
const VIDEO = 1;
const CONTROL = 2;
const KEY = 1;
const RESET = 2;
const HEADER_BYTES = 18;
const MAX_VIEWERS = 8;
/** Pictures on their way to one viewer: a fifth of a second, which covers a remote round trip. */
const MAX_OUTSTANDING = 12;
const MAX_OUTSTANDING_BYTES = 4 * 1024 * 1024;
/** Close to caught up: only then is a new key picture worth an encoder restart. */
const CAUGHT_UP = 2;
const TICK_MS = 1000;
/** A viewer that neither answers nor acknowledges for this long is gone. */
const SILENT_MS = 5000;

export type DeviceMediaScope = { deviceId: string; projectId?: string };

export function isDeviceMediaUpgrade(url: string | undefined) {
  return url === PATH || url?.startsWith(`${PATH}?`) === true;
}

function scopeOf(url: string): DeviceMediaScope | null {
  if (url.length > 2048) return null;
  const scope: Partial<DeviceMediaScope> = {};
  for (const [key, value] of new URL(url, "http://device.invalid").searchParams) {
    if ((key !== "deviceId" && key !== "projectId") || key in scope || !value) return null;
    if (value.length > (key === "deviceId" ? 200 : 512)) return null;
    scope[key] = value;
  }
  return scope.deviceId ? { ...scope, deviceId: scope.deviceId } : null;
}

/** Big endian: kind, flags, video size, display size, time in microseconds, then the picture. */
export function deviceVideoPacket(picture: DevicePicture, reset: boolean): Buffer {
  const packet = Buffer.allocUnsafe(HEADER_BYTES + picture.data.length);
  packet.writeUInt8(VIDEO, 0);
  packet.writeUInt8((picture.key ? KEY : 0) | (reset ? RESET : 0), 1);
  packet.writeUInt16BE(picture.video.width, 2);
  packet.writeUInt16BE(picture.video.height, 4);
  packet.writeUInt16BE(picture.display.width, 6);
  packet.writeUInt16BE(picture.display.height, 8);
  packet.writeBigUInt64BE(picture.ptsMicros, 10);
  picture.data.copy(packet, HEADER_BYTES);
  return packet;
}

/** Pictures for one viewer. A viewer that falls behind continues at the next key picture. */
class ViewerVideo {
  private readonly outstanding: number[] = [];
  private bytes = 0;
  /** Sent at once when the viewer joined; they do not count as falling behind. */
  private backlog = 0;
  private joining = true;
  private waitsForKey = true;
  private asked = false;
  acknowledgedAt = monotonicNow();

  constructor(
    private readonly send: (packet: Buffer) => void,
    private readonly requestKey: () => void,
  ) {}

  /** Pictures from now on are live; the ones before were the kept start of the stream. */
  joined() {
    this.joining = false;
  }

  picture(picture: DevicePicture) {
    if (this.waitsForKey && !picture.key) return;
    if (
      !this.joining &&
      (this.outstanding.length - this.backlog >= MAX_OUTSTANDING ||
        this.bytes + picture.data.length > MAX_OUTSTANDING_BYTES)
    ) {
      this.waitsForKey = true;
      this.asked = false;
      return;
    }
    const reset = this.waitsForKey || picture.restart;
    this.waitsForKey = false;
    if (!this.outstanding.length) this.acknowledgedAt = monotonicNow();
    this.outstanding.push(picture.data.length);
    this.bytes += picture.data.length;
    if (this.joining) this.backlog++;
    this.send(deviceVideoPacket(picture, reset));
  }

  /** False when the viewer acknowledged a picture it was not sent. */
  acknowledge(): boolean {
    const bytes = this.outstanding.shift();
    if (bytes === undefined) return false;
    this.bytes -= bytes;
    if (this.backlog) this.backlog--;
    this.acknowledgedAt = monotonicNow();
    if (this.waitsForKey && !this.asked && this.outstanding.length <= CAUGHT_UP) {
      this.asked = true;
      this.requestKey();
    }
    return true;
  }

  /** The decoder lost its place: nothing until a key picture is of use to it. */
  restart() {
    this.waitsForKey = true;
    this.asked = true;
    this.requestKey();
  }

  get stalled() {
    return this.outstanding.length > 0 && elapsedSince(this.acknowledgedAt) > SILENT_MS;
  }
}

/**
 * `/ws-device-media`: complete pictures to one viewer and its touches back, on one socket.
 * Authority is the paired credential of the upgrade request, rechecked every second.
 */
export function attachDeviceMedia(options: {
  server: Server;
  environmentId: string;
  mobileIngressSecret?: string;
  /** Device proof-of-possession for the upgrade request; checked once, after the credential. */
  proof?: DeviceProofGate;
  authorized(token: string, scope?: DeviceMediaScope): Promise<boolean>;
  media: DeviceMediaAccess;
  lease(token: string, deviceId: string, leaseId: string): Promise<MediaLease>;
}) {
  const server = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024,
  });
  const pending = new Set<Duplex>();
  let closing = false;

  function serve(socket: WebSocket, token: string, scope: DeviceMediaScope) {
    /** Identity of this viewer's pointer. */
    const holder = {};
    let subscription: SourceSubscription | undefined;
    let heardAt = monotonicNow();
    let verifying = false;
    const fail = (error?: Error) => {
      if (error) socket.terminate();
    };
    const tell = (message: object) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const body = Buffer.from(JSON.stringify(message));
      socket.send(Buffer.concat([Buffer.from([CONTROL]), body]), { binary: true }, fail);
    };
    const video = new ViewerVideo(
      (packet) => socket.send(packet, { binary: true }, fail),
      () => subscription?.requestKey(),
    );
    const input = new DeviceMediaInput({
      lease: (leaseId) => options.lease(token, scope.deviceId, leaseId),
      touch: (touch) => options.media.touch(scope.deviceId, holder, touch),
      cancel: () => options.media.cancel(scope.deviceId, holder),
      send: tell,
    });
    const ended = (cause: unknown) => {
      const code = deviceErrorCode(cause, "DEVICE_STREAM_FAILED");
      const refused = cause instanceof HostDomainRefusalError;
      tell({
        type: "ended",
        code,
        retry: refused ? cause.retryable : code !== "DEVICE_STREAM_UNSUPPORTED",
      });
      socket.close(1000);
    };

    const tick = setInterval(() => {
      if (video.stalled || elapsedSince(heardAt) > SILENT_MS) return socket.terminate();
      socket.ping();
      if (verifying) return;
      verifying = true;
      void Promise.all([
        options.authorized(token, scope).then((allowed) => {
          if (!allowed) socket.terminate();
        }),
        input.check(),
      ])
        .catch(() => socket.terminate())
        .finally(() => {
          verifying = false;
        });
    }, TICK_MS);
    socket.on("pong", () => {
      heardAt = monotonicNow();
    });
    socket.once("close", () => {
      clearInterval(tick);
      input.close();
      subscription?.close();
    });
    socket.on("message", (data, binary) => {
      heardAt = monotonicNow();
      if (!Buffer.isBuffer(data)) return socket.terminate();
      if (binary) {
        if (data.length !== 1 || data[0] !== 0 || !video.acknowledge()) socket.terminate();
        return;
      }
      const message = DeviceMediaMessageSchema.safeParse(parseJson(data));
      if (!message.success) return socket.terminate();
      if (message.data.type === "keyframe") video.restart();
      else input.push(message.data);
    });

    void options.media
      .watch(scope.deviceId, {
        picture: (picture) => {
          if (socket.readyState === WebSocket.OPEN) video.picture(picture);
        },
        input: (state) => input.setSource(state),
        refused: (cause) => input.dropped(cause),
        ended,
      })
      .then((opened) => {
        video.joined();
        subscription = opened;
        if (socket.readyState !== WebSocket.OPEN) opened.close();
      })
      .catch(ended);
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    if (!isDeviceMediaUpgrade(request.url)) return;
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const ingress = request.headers["x-bycoda-mobile-ingress"];
    const secret = options.mobileIngressSecret;
    if (
      !token ||
      (ingress !== undefined &&
        !(
          typeof ingress === "string" &&
          secret &&
          Buffer.byteLength(ingress) === Buffer.byteLength(secret) &&
          timingSafeEqual(Buffer.from(ingress), Buffer.from(secret))
        ))
    ) {
      rejectUpgrade(socket, 401);
      return;
    }
    const scope = scopeOf(request.url!);
    if (
      closing ||
      !scope ||
      request.method !== "GET" ||
      request.headers.origin !== undefined ||
      request.headers["sec-websocket-protocol"] !== DEVICE_MEDIA_PROTOCOL ||
      request.headers["x-bycoda-environment"] !== options.environmentId ||
      !hostHeaderAllowed(request, options.server)
    ) {
      rejectUpgrade(socket, 400);
      return;
    }
    if (pending.size + server.clients.size >= MAX_VIEWERS) {
      rejectUpgrade(socket, 429);
      return;
    }
    pending.add(socket);
    const timer = setTimeout(() => socket.destroy(), 3000);
    timer.unref();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(timer);
      pending.delete(socket);
    });
    void (async () => {
      if (!(await options.authorized(token))) return rejectUpgrade(socket, 401);
      const proof = await options.proof?.(request, token);
      if (proof && !proof.ok) return rejectUpgrade(socket, 401, DEVICE_PROOF_REFUSAL_HEADERS);
      if (!(await options.authorized(token, scope))) return rejectUpgrade(socket, 401);
      if (closing || socket.destroyed) {
        socket.destroy();
        return;
      }
      server.handleUpgrade(request, socket, head, (client) => {
        clearTimeout(timer);
        pending.delete(socket);
        client.on("error", () => client.terminate());
        serve(client, token, scope);
      });
    })().catch(() => rejectUpgrade(socket, 400));
  }

  options.server.on("upgrade", upgrade);
  return () => {
    closing = true;
    options.server.off("upgrade", upgrade);
    for (const socket of pending) socket.destroy();
    for (const client of server.clients) client.terminate();
    server.close();
  };
}

function parseJson(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    return undefined;
  }
}
