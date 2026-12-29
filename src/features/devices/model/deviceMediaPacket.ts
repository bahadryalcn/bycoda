import { spsCodecFromAnnexB } from "./h264";
import type { TouchPhase } from "./touchSession";

export const DEVICE_MEDIA_VIDEO_KIND = 1;
export const DEVICE_MEDIA_CONTROL_KIND = 2;
export const DEVICE_MEDIA_VIDEO_HEADER_BYTES = 18;
export const DEVICE_MEDIA_FLAG_KEY = 1;
export const DEVICE_MEDIA_FLAG_RESET = 2;

export type DeviceMediaVideoPacket = {
  kind: 1;
  key: boolean;
  reset: boolean;
  videoWidth: number;
  videoHeight: number;
  displayWidth: number;
  displayHeight: number;
  ptsMicros: number;
  data: Uint8Array;
  codec?: string;
};

export type DeviceMediaControlMessage =
  | { type: "input"; ready: boolean; reason?: string }
  | { type: "inputFailed"; seq: number; code: string }
  | { type: "ended"; code: string; retry: boolean };

export type DeviceMediaControlPacket = {
  kind: 2;
  message: DeviceMediaControlMessage;
};

export type DeviceMediaPacket = DeviceMediaVideoPacket | DeviceMediaControlPacket;

const utf8 = new TextDecoder();
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Parses one binary packet from `/ws-device-media`:
 * - `kind=1`: big-endian video header (18 bytes) followed by one complete Annex-B access unit.
 * - `kind=2`: UTF-8 JSON control message (`input`, `inputFailed`, `ended`).
 * Returns `null` for malformed or unknown packets.
 */
export function parseDeviceMediaPacket(bytes: Uint8Array): DeviceMediaPacket | null {
  if (!bytes.byteLength) return null;
  const kind = bytes[0];
  if (kind === DEVICE_MEDIA_VIDEO_KIND) {
    if (bytes.byteLength <= DEVICE_MEDIA_VIDEO_HEADER_BYTES) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const flags = view.getUint8(1);
    const key = (flags & DEVICE_MEDIA_FLAG_KEY) !== 0;
    const reset = (flags & DEVICE_MEDIA_FLAG_RESET) !== 0;
    const videoWidth = view.getUint16(2, false);
    const videoHeight = view.getUint16(4, false);
    const displayWidth = view.getUint16(6, false);
    const displayHeight = view.getUint16(8, false);
    const rawPts = view.getBigUint64(10, false);
    const ptsMicros = rawPts <= MAX_SAFE_BIGINT ? Number(rawPts) : Number(rawPts % MAX_SAFE_BIGINT);
    const data = bytes.subarray(DEVICE_MEDIA_VIDEO_HEADER_BYTES);
    const codec = key ? spsCodecFromAnnexB(data) : undefined;
    return {
      kind: 1,
      key,
      reset,
      videoWidth,
      videoHeight,
      displayWidth,
      displayHeight,
      ptsMicros,
      data,
      codec,
    };
  }
  if (kind === DEVICE_MEDIA_CONTROL_KIND) {
    if (bytes.byteLength < 2) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(utf8.decode(bytes.subarray(1)));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (
      record.type === "input" &&
      typeof record.ready === "boolean" &&
      (record.reason === undefined || typeof record.reason === "string")
    ) {
      return {
        kind: 2,
        message:
          record.reason === undefined
            ? { type: "input", ready: record.ready }
            : { type: "input", ready: record.ready, reason: record.reason },
      };
    }
    if (
      record.type === "inputFailed" &&
      typeof record.seq === "number" &&
      Number.isFinite(record.seq) &&
      typeof record.code === "string"
    ) {
      return {
        kind: 2,
        message: { type: "inputFailed", seq: record.seq, code: record.code },
      };
    }
    if (
      record.type === "ended" &&
      typeof record.code === "string" &&
      typeof record.retry === "boolean"
    ) {
      return {
        kind: 2,
        message: { type: "ended", code: record.code, retry: record.retry },
      };
    }
    return null;
  }
  return null;
}

export function encodeDeviceMediaLease(leaseId: string): string {
  return JSON.stringify({ type: "lease", leaseId });
}

export function encodeDeviceMediaTouch(
  seq: number,
  phase: TouchPhase,
  x: number,
  y: number,
): string {
  return JSON.stringify({ type: "touch", seq, phase, x, y });
}

export function encodeDeviceMediaKeyframe(): string {
  return JSON.stringify({ type: "keyframe" });
}
