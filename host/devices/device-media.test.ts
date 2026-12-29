import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceTouch } from "../../src/shared/model/host-contracts/native-devices";
import { DeviceControlLeases } from "./device-control-leases";
import { attachDeviceMedia, deviceVideoPacket, type DeviceMediaScope } from "./device-media";
import type { DevicePicture, SourceViewer } from "./device-source";

const TOKEN = "q".repeat(43);
const OWNER = "paired:viewer";
const DEVICE = "emulator-5554";
const picture = (name: string, key = false, restart = false): DevicePicture => ({
  key,
  restart,
  data: Buffer.from(name),
  parameters: Buffer.from("sps"),
  ptsMicros: 1_234_567_890_123n,
  video: { width: 576, height: 1280 },
  display: { width: 1344, height: 2992 },
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function host(options: { kept?: DevicePicture[]; refuse?: Error } = {}) {
  const http = createServer();
  const leases = new DeviceControlLeases();
  const state = { allowed: true, refuse: options.refuse };
  const touches: string[] = [];
  const assertions = vi.spyOn(leases, "assert");
  const requestKey = vi.fn();
  const closed = vi.fn();
  const viewers: SourceViewer[] = [];
  let holding: object | undefined;
  const media = {
    watch: async (_id: string, viewer: SourceViewer) => {
      if (state.refuse) throw state.refuse;
      viewers.push(viewer);
      viewer.input({ ready: true });
      for (const kept of options.kept ?? []) viewer.picture(kept);
      return { requestKey, close: closed };
    },
    touch: (_id: string, holder: object, touch: DeviceTouch) => {
      touches.push(`${touch.phase} ${touch.x}`);
      holding = touch.phase === "down" || touch.phase === "move" ? holder : undefined;
    },
    cancel: (_id: string, holder: object) => {
      if (holding !== holder) return;
      holding = undefined;
      touches.push("cancelled");
    },
  };
  const authorized = vi.fn(async (token: string, _scope?: DeviceMediaScope) =>
    token === TOKEN ? state.allowed : false,
  );
  const close = attachDeviceMedia({
    server: http,
    environmentId: "selected",
    mobileIngressSecret: "s".repeat(32),
    authorized,
    media,
    lease: async (_token, deviceId, leaseId) => ({
      ended: await leases.ended(deviceId, OWNER, leaseId),
      held: () =>
        leases.assert(deviceId, OWNER, leaseId).then(
          () => true,
          () => false,
        ),
      press: (write) => leases.touch(deviceId, OWNER, leaseId, write),
    }),
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  cleanups.push(async () => {
    close();
    await new Promise((resolve) => http.close(resolve));
  });
  const { port } = http.address() as AddressInfo;
  const open = (
    path = `?deviceId=${DEVICE}`,
    headers: Record<string, string> = {},
    protocol = "bycoda.device-media.v1",
  ) =>
    new WebSocket(`ws://127.0.0.1:${port}/ws-device-media${path}`, protocol, {
      headers: { authorization: `Bearer ${TOKEN}`, "x-bycoda-environment": "selected", ...headers },
    });
  const connect = async (acknowledge = true) => {
    const socket = open();
    const video: { flags: number; data: string }[] = [];
    const control: Record<string, unknown>[] = [];
    const viewer = { acknowledge };
    socket.on("message", (data: Buffer) => {
      if (data[0] === 2) control.push(JSON.parse(data.subarray(1).toString()));
      else {
        video.push({ flags: data[1], data: data.subarray(18).toString() });
        if (viewer.acknowledge) socket.send(Buffer.from([0]));
      }
    });
    await once(socket, "open");
    await vi.waitFor(() => expect(control.length).toBeGreaterThan(0));
    return {
      socket,
      video,
      control,
      viewer,
      send: (message: object) => socket.send(JSON.stringify(message)),
    };
  };
  const claim = async (requestId = "claim") =>
    (await leases.claim(DEVICE, OWNER, requestId, async () => state.allowed)).leaseId;
  return {
    open,
    connect,
    claim,
    leases,
    assertions,
    state,
    touches,
    viewers,
    requestKey,
    closed,
    authorized,
  };
}
const touch = (seq: number, phase: string, x: number) => ({ type: "touch", seq, phase, x, y: 0.5 });

describe("device media socket", () => {
  it("frames one picture with its sizes and time", () => {
    const packet = deviceVideoPacket(picture("unit", true), true);
    expect(packet.toString("hex")).toBe(
      ["01", "03", "0240", "0500", "0540", "0bb0", "0000011f71fb04cb"].join("") +
        Buffer.from("unit").toString("hex"),
    );
    expect(deviceVideoPacket(picture("d"), false)[1]).toBe(0);
  });

  it("admits only the paired credential in its exact shape", async () => {
    const f = await host();
    const status = (socket: WebSocket) =>
      new Promise((resolve) => {
        socket.on("error", () => {});
        socket.on("unexpected-response", (_request, response) => {
          response.resume();
          resolve(response.statusCode);
        });
        socket.on("open", () => resolve("open"));
      });
    expect(await status(f.open(undefined, { authorization: "Bearer short" }))).toBe(401);
    expect(await status(f.open(undefined, { authorization: `Bearer ${"x".repeat(43)}` }))).toBe(
      401,
    );
    expect(await status(f.open(undefined, { "x-bycoda-mobile-ingress": "guess" }))).toBe(401);
    expect(await status(f.open(undefined, { origin: "https://example.com" }))).toBe(400);
    expect(await status(f.open(undefined, { "x-bycoda-environment": "other" }))).toBe(400);
    expect(await status(f.open(undefined, {}, "bycoda.browser-frames.v1"))).toBe(400);
    expect(await status(f.open(""))).toBe(400);
    expect(await status(f.open(`?deviceId=${DEVICE}&token=1`))).toBe(400);
    expect(f.viewers).toHaveLength(0);
    const sockets = Array.from({ length: 8 }, () => f.open(`?deviceId=${DEVICE}&projectId=p`));
    expect(await Promise.all(sockets.map(status))).toEqual(Array(8).fill("open"));
    expect(f.authorized).toHaveBeenLastCalledWith(TOKEN, { deviceId: DEVICE, projectId: "p" });
    expect(await status(f.open())).toBe(429);
    f.state.allowed = false;
    await Promise.all(sockets.map((socket) => once(socket, "close")));
    await vi.waitFor(() => expect(f.closed).toHaveBeenCalledTimes(8));
  });

  it("drops a slow viewer to the next key picture instead of queueing", async () => {
    // The kept start of the stream arrives at once and is not mistaken for falling behind.
    const kept = [
      picture("key", true, true),
      ...Array.from({ length: 30 }, (_, i) => picture(`k${i}`)),
    ];
    const f = await host({ kept });
    const viewer = await f.connect(false);
    const [source] = f.viewers;
    for (let index = 0; index < 40; index++) source.picture(picture(`d${index}`));
    await vi.waitFor(() => expect(viewer.video).toHaveLength(31 + 12));
    expect(viewer.video[0]).toEqual({ flags: 3, data: "key" });
    // Asking now would only restart the encoder for a viewer that still cannot take it.
    expect(f.requestKey).not.toHaveBeenCalled();
    viewer.viewer.acknowledge = true;
    for (let index = 0; index < 43; index++) viewer.socket.send(Buffer.from([0]));
    await vi.waitFor(() => expect(f.requestKey).toHaveBeenCalledTimes(1));
    source.picture(picture("lost"));
    source.picture(picture("key2", true));
    source.picture(picture("next"));
    await vi.waitFor(() =>
      expect(viewer.video.slice(43)).toEqual([
        { flags: 3, data: "key2" },
        { flags: 0, data: "next" },
      ]),
    );
    viewer.send({ type: "keyframe" });
    await vi.waitFor(() => expect(f.requestKey).toHaveBeenCalledTimes(2));
  });

  it("applies a drag in order, asserts the lease only at its start and answers nothing", async () => {
    const f = await host();
    const viewer = await f.connect();
    expect(viewer.control).toEqual([
      { type: "input", ready: false, reason: "DEVICE_CONTROL_LEASE_REQUIRED" },
    ]);
    viewer.send({ type: "lease", leaseId: await f.claim() });
    await vi.waitFor(() => expect(viewer.control.at(-1)).toEqual({ type: "input", ready: true }));
    f.assertions.mockClear();
    viewer.send(touch(1, "down", 0));
    for (let index = 1; index <= 20; index++) viewer.send(touch(1 + index, "move", index / 100));
    viewer.send(touch(22, "up", 0.21));
    await vi.waitFor(() => expect(f.touches).toHaveLength(22));
    expect(f.touches.map((entry) => Number(entry.split(" ")[1]))).toEqual(
      Array.from({ length: 22 }, (_, index) => index / 100),
    );
    // One for the press, at most two for the check once a second.
    expect(f.assertions.mock.calls.length).toBeLessThanOrEqual(3);
    expect(viewer.control).toHaveLength(2);
  });

  it("cancels a drag when the lease ends and refuses the rest of it once", async () => {
    const f = await host();
    const viewer = await f.connect();
    const leaseId = await f.claim();
    viewer.send({ type: "lease", leaseId });
    viewer.send(touch(1, "down", 0));
    await vi.waitFor(() => expect(f.touches).toEqual(["down 0"]));
    await f.leases.release(DEVICE, OWNER, leaseId);
    await vi.waitFor(() => expect(f.touches).toEqual(["down 0", "cancelled"]));
    viewer.send(touch(2, "move", 0.2));
    viewer.send(touch(3, "up", 0.3));
    viewer.send(touch(4, "down", 0.4));
    viewer.send(touch(5, "move", 0.5));
    viewer.send(touch(6, "up", 0.6));
    await vi.waitFor(() =>
      expect(viewer.control.slice(-2)).toEqual([
        { type: "input", ready: false, reason: "DEVICE_CONTROL_LEASE_INVALID" },
        { type: "inputFailed", seq: 4, code: "DEVICE_CONTROL_LEASE_INVALID" },
      ]),
    );
    // A new lease starts over with a new press; nothing of the old gesture is replayed.
    viewer.send({ type: "lease", leaseId: await f.claim("again") });
    viewer.send(touch(7, "down", 0.7));
    await vi.waitFor(() => expect(f.touches).toEqual(["down 0", "cancelled", "down 0.7"]));
  });

  it("reports each gesture the device dropped once, also when the finger is already up", async () => {
    const f = await host();
    const viewer = await f.connect();
    viewer.send({ type: "lease", leaseId: await f.claim() });
    const dropped = new Error("DEVICE_INPUT_NOT_ALLOWED: The phone refused input.");
    f.viewers[0].refused?.(dropped);
    viewer.send(touch(1, "down", 0));
    viewer.send(touch(2, "up", 0.1));
    await vi.waitFor(() => expect(f.touches).toEqual(["down 0", "up 0.1"]));
    f.viewers[0].refused?.(dropped);
    f.viewers[0].refused?.(dropped);
    viewer.send(touch(3, "down", 0.3));
    await vi.waitFor(() => expect(f.touches.at(-1)).toBe("down 0.3"));
    f.viewers[0].refused?.(dropped);
    viewer.send(touch(4, "move", 0.4));
    viewer.send(touch(5, "up", 0.5));
    const failures = () => viewer.control.filter(({ type }) => type === "inputFailed");
    await vi.waitFor(() => expect(failures()).toHaveLength(2));
    // A press after it still reaches the device: the person may have allowed input meanwhile.
    viewer.send(touch(6, "down", 0.6));
    await vi.waitFor(() => expect(f.touches.at(-1)).toBe("down 0.6"));
    expect(f.touches).toEqual(["down 0", "up 0.1", "down 0.3", "cancelled", "down 0.6"]);
    expect(failures()).toEqual([
      { type: "inputFailed", seq: 1, code: "DEVICE_INPUT_NOT_ALLOWED" },
      { type: "inputFailed", seq: 3, code: "DEVICE_INPUT_NOT_ALLOWED" },
    ]);
  });

  it("cancels a drag when its socket closes or its access is revoked", async () => {
    const f = await host();
    const leaseId = await f.claim();
    for (const leave of [
      (socket: WebSocket) => socket.terminate(),
      () => {
        f.state.allowed = false;
      },
    ]) {
      f.touches.length = 0;
      const viewer = await f.connect();
      viewer.send({ type: "lease", leaseId });
      viewer.send(touch(1, "down", 0));
      viewer.send(touch(2, "move", 0.5));
      await vi.waitFor(() => expect(f.touches).toHaveLength(2));
      leave(viewer.socket);
      await vi.waitFor(() => expect(f.touches).toEqual(["down 0", "move 0.5", "cancelled"]), {
        timeout: 3000,
      });
      await vi.waitFor(() => expect(viewer.socket.readyState).toBe(WebSocket.CLOSED));
    }
  });

  it("tells why a device cannot be shown, and whether trying again can help", async () => {
    const f = await host({ refuse: new Error("DEVICE_STREAM_UNSUPPORTED: No live session.") });
    const ending = async () => {
      const socket = f.open();
      const [message] = (await once(socket, "message")) as [Buffer];
      await once(socket, "close");
      return JSON.parse(message.subarray(1).toString());
    };
    expect(await ending()).toEqual({
      type: "ended",
      code: "DEVICE_STREAM_UNSUPPORTED",
      retry: false,
    });
    f.state.refuse = new Error("socket hang up");
    expect(await ending()).toEqual({ type: "ended", code: "DEVICE_STREAM_FAILED", retry: true });
  });

  it("closes a viewer that sends anything else", async () => {
    const f = await host();
    for (const message of [
      Buffer.from([0]), // Nothing to acknowledge.
      "not json",
      JSON.stringify({ ...touch(1, "down", 2) }), // Outside the picture.
      JSON.stringify({ type: "touch", seq: 1, phase: "hover", x: 0, y: 0 }),
    ]) {
      const { socket } = await f.connect();
      socket.send(message);
      await once(socket, "close");
    }
    expect(f.touches).toEqual([]);
  });
});
