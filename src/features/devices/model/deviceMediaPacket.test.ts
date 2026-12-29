import { describe, expect, it } from "vitest";
import {
  DEVICE_MEDIA_CONTROL_KIND,
  DEVICE_MEDIA_FLAG_KEY,
  DEVICE_MEDIA_FLAG_RESET,
  DEVICE_MEDIA_VIDEO_HEADER_BYTES,
  DEVICE_MEDIA_VIDEO_KIND,
  encodeDeviceMediaKeyframe,
  encodeDeviceMediaLease,
  encodeDeviceMediaTouch,
  parseDeviceMediaPacket,
} from "./deviceMediaPacket";

function makeVideoPacket(options: {
  flags: number;
  videoWidth: number;
  videoHeight: number;
  displayWidth: number;
  displayHeight: number;
  ptsMicros: bigint;
  payload: number[];
}): Uint8Array {
  const bytes = new Uint8Array(DEVICE_MEDIA_VIDEO_HEADER_BYTES + options.payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, DEVICE_MEDIA_VIDEO_KIND);
  view.setUint8(1, options.flags);
  view.setUint16(2, options.videoWidth, false);
  view.setUint16(4, options.videoHeight, false);
  view.setUint16(6, options.displayWidth, false);
  view.setUint16(8, options.displayHeight, false);
  view.setBigUint64(10, options.ptsMicros, false);
  bytes.set(options.payload, DEVICE_MEDIA_VIDEO_HEADER_BYTES);
  return bytes;
}

function makeControlPacket(value: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(1 + body.length);
  bytes[0] = DEVICE_MEDIA_CONTROL_KIND;
  bytes.set(body, 1);
  return bytes;
}

const keyPayload = [
  0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80, 0, 0, 0, 1, 0x65, 0x88,
];
const deltaPayload = [0, 0, 1, 0x41, 0x9a, 0x01];

describe("parseDeviceMediaPacket", () => {
  it("parses big-endian video packets, flags, dimensions, ptsMicros and SPS codec", () => {
    const raw = makeVideoPacket({
      flags: DEVICE_MEDIA_FLAG_KEY | DEVICE_MEDIA_FLAG_RESET,
      videoWidth: 720,
      videoHeight: 1600,
      displayWidth: 1080,
      displayHeight: 2400,
      ptsMicros: 123_456_789_012n,
      payload: keyPayload,
    });
    const parsed = parseDeviceMediaPacket(raw);
    expect(parsed).toEqual({
      kind: 1,
      key: true,
      reset: true,
      videoWidth: 720,
      videoHeight: 1600,
      displayWidth: 1080,
      displayHeight: 2400,
      ptsMicros: 123_456_789_012,
      data: Uint8Array.from(keyPayload),
      codec: "avc1.640028",
    });
  });

  it("parses delta packets without scanning for an SPS codec", () => {
    const raw = makeVideoPacket({
      flags: 0,
      videoWidth: 720,
      videoHeight: 1600,
      displayWidth: 1080,
      displayHeight: 2400,
      ptsMicros: 33_333n,
      payload: deltaPayload,
    });
    const parsed = parseDeviceMediaPacket(raw);
    expect(parsed).toMatchObject({
      kind: 1,
      key: false,
      reset: false,
      ptsMicros: 33_333,
      codec: undefined,
    });
    expect([...(parsed?.kind === 1 ? parsed.data : [])]).toEqual(deltaPayload);
  });

  it("parses control packets for input, inputFailed and ended", () => {
    expect(parseDeviceMediaPacket(makeControlPacket({ type: "input", ready: true }))).toEqual({
      kind: 2,
      message: { type: "input", ready: true },
    });
    expect(
      parseDeviceMediaPacket(makeControlPacket({ type: "input", ready: false, reason: "no WDA" })),
    ).toEqual({
      kind: 2,
      message: { type: "input", ready: false, reason: "no WDA" },
    });
    expect(
      parseDeviceMediaPacket(
        makeControlPacket({
          type: "inputFailed",
          seq: 7,
          code: "DEVICE_CONTROL_LEASE_INVALID",
        }),
      ),
    ).toEqual({
      kind: 2,
      message: { type: "inputFailed", seq: 7, code: "DEVICE_CONTROL_LEASE_INVALID" },
    });
    expect(
      parseDeviceMediaPacket(
        makeControlPacket({ type: "ended", code: "DEVICE_OFFLINE", retry: false }),
      ),
    ).toEqual({
      kind: 2,
      message: { type: "ended", code: "DEVICE_OFFLINE", retry: false },
    });
  });

  it("rejects empty, truncated, unknown or malformed packets", () => {
    expect(parseDeviceMediaPacket(new Uint8Array(0))).toBeNull();
    expect(parseDeviceMediaPacket(new Uint8Array([1, 0, 0]))).toBeNull();
    // Exact header size with empty Annex-B payload is invalid.
    expect(
      parseDeviceMediaPacket(
        makeVideoPacket({
          flags: 1,
          videoWidth: 100,
          videoHeight: 200,
          displayWidth: 100,
          displayHeight: 200,
          ptsMicros: 0n,
          payload: [],
        }),
      ),
    ).toBeNull();
    expect(parseDeviceMediaPacket(new Uint8Array([2]))).toBeNull();
    expect(parseDeviceMediaPacket(new Uint8Array([2, 0x7b]))).toBeNull();
    expect(parseDeviceMediaPacket(new Uint8Array([9, 1, 2, 3]))).toBeNull();
    expect(parseDeviceMediaPacket(makeControlPacket({ type: "input", ready: "yes" }))).toBeNull();
    expect(parseDeviceMediaPacket(makeControlPacket({ type: "inputFailed", seq: "1" }))).toBeNull();
    expect(parseDeviceMediaPacket(makeControlPacket({ type: "ended", code: "X" }))).toBeNull();
    expect(parseDeviceMediaPacket(makeControlPacket({ type: "other" }))).toBeNull();
  });

  it("encodes outgoing lease, touch and keyframe messages", () => {
    expect(JSON.parse(encodeDeviceMediaLease("lease-1"))).toEqual({
      type: "lease",
      leaseId: "lease-1",
    });
    expect(JSON.parse(encodeDeviceMediaTouch(4, "move", 0.25, 0.75))).toEqual({
      type: "touch",
      seq: 4,
      phase: "move",
      x: 0.25,
      y: 0.75,
    });
    expect(JSON.parse(encodeDeviceMediaKeyframe())).toEqual({ type: "keyframe" });
  });
});
