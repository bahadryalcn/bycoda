import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import { expect, it, vi } from "vitest";
import { DeviceHost } from "../../devices/device-host";
import { DeviceControlLeases } from "../../devices/device-control-leases";
import { DeviceStreams } from "../../devices/device-stream";
import { DeviceSources } from "../../devices/device-source";
import { DEVICE_MEDIA_PROTOCOL } from "../../../src/shared/model/host-contracts/native-devices";
import { RPC_ERROR_CODES, WS_LIMITS } from "../../../src/shared/model/host-contracts";
import { fixture, sha } from "../../devices/native-devices.test-support";

it("hands a session's device to the paired panel through the owner socket", async () => {
  const f = await fixture("device-agent-handoff");
  const ws = await f.connect();
  const deviceId = "emulator-5554";
  const status = vi.spyOn(DeviceControlLeases.prototype, "status");
  await ws.call("devices.control.status", { deviceId });
  const leases = status.mock.contexts[0];
  status.mockRestore();
  if (!(leases instanceof DeviceControlLeases)) throw new Error("Expected the Host lease registry");
  const owner = "conversation:token:work";
  const agent = await leases.claim(deviceId, owner, "agent", async () => true);
  const { heldBy } = await ws.call("devices.control.status", { deviceId });
  expect(heldBy).toEqual({ kind: "session", sessionId: "work" });
  const manual = await ws.call("devices.control.claim", {
    deviceId,
    requestId: "manual",
    takeOverFrom: heldBy,
  });
  await expect(leases.assert(deviceId, owner, agent.leaseId)).rejects.toThrow(
    "DEVICE_CONTROL_LEASE_INVALID",
  );
  await ws.call("devices.action", {
    deviceId,
    requestId: "home",
    leaseId: manual.leaseId,
    action: { type: "home" },
  });
});

it("binds inspection and input to the claimed device and rejects stale nodes", async () => {
  const f = await fixture("2026-11-04-device-control-test"),
    ws = await f.connect();
  const original = f.command.getMockImplementation()!;
  let resourceId = "app:id/save",
    taps = 0;
  f.command.mockImplementation(async (exe, args, options) => {
    if (args.includes("cat"))
      return `<?xml version="1.0"?><hierarchy><node text="Save" resource-id="${resourceId}" class="android.widget.Button" enabled="true" clickable="true" bounds="[10,20][110,70]" /></hierarchy>`;
    if (args.includes("tap")) taps++;
    return original(exe, args, options);
  });
  const deviceId = "emulator-5554";
  const lease = await ws.call("devices.control.claim", { deviceId, requestId: "claim" });
  expect(
    (await ws.request("devices.control.claim", { deviceId, requestId: "another-window" })).error,
  ).toBeTruthy();
  const foreign = await f.connect(f.other.token);
  expect(
    (await foreign.request("devices.control.claim", { deviceId, requestId: "foreign" })).error,
  ).toBeTruthy();
  expect(
    (await foreign.request("devices.control.release", { deviceId, leaseId: lease.leaseId })).error,
  ).toBeTruthy();
  const inspection = await ws.call("devices.inspect", { deviceId, leaseId: lease.leaseId });
  expect(inspection.nodes[0]).toMatchObject({ label: "Save", clickable: true });
  resourceId = "app:id/other";
  expect(
    (
      await ws.request("devices.action", {
        deviceId,
        leaseId: lease.leaseId,
        requestId: "stale",
        action: {
          type: "pressNode",
          inspectionId: inspection.inspectionId,
          nodeId: inspection.nodes[0].id,
        },
      })
    ).error,
  ).toBeTruthy();
  expect(taps).toBe(0);
  const current = await ws.call("devices.inspect", { deviceId, leaseId: lease.leaseId });
  await ws.call("devices.action", {
    deviceId,
    leaseId: lease.leaseId,
    requestId: "press",
    action: { type: "pressNode", inspectionId: current.inspectionId, nodeId: current.nodes[0].id },
  });
  expect(taps).toBe(1);
});

it("routes actual DeviceHost inventory, preflight, boot, action and four-MiB capture through shared HTTP and WS", async () => {
  const f = await fixture(),
    ws = await f.connect();
  for (const method of ["devices.status", "devices.list", "devices.preflight", "devices.boot"]) {
    const params =
      method.endsWith("preflight") || method.endsWith("boot") ? { deviceId: "emulator-5554" } : {};
    expect(await ws.call(method, params)).toEqual(await f.callHttp(method, params));
  }
  const capture = { deviceId: "emulator-5554" };
  const wsFrame = await ws.call("devices.capture", capture);
  const httpFrame = await f.callHttp("devices.capture", capture);
  for (const frame of [wsFrame, httpFrame]) {
    expect(frame.mime).toBe("image/png");
    expect(Number.isFinite(Date.parse(frame.capturedAt))).toBe(true);
    const image = Buffer.from(frame.base64, "base64");
    expect(image.length).toBe(f.png.length);
    expect(sha(image)).toBe(sha(f.png));
  }
  const lease = await ws.call("devices.control.claim", {
    deviceId: "emulator-5554",
    requestId: "claim-one",
  });
  expect(await f.callHttp("devices.control.status", { deviceId: "emulator-5554" })).toEqual({
    deviceId: "emulator-5554",
    busy: true,
    heldBy: { kind: "controller" },
  });
  const action = await ws.call("devices.action", {
    deviceId: "emulator-5554",
    leaseId: lease.leaseId,
    requestId: "snapshot-one",
    action: { type: "snapshot" },
  });
  expect(JSON.parse(action).data.xml).toBe(f.xml);
  expect(Buffer.byteLength(JSON.stringify(action))).toBeGreaterThan(WS_LIMITS.maxMessageBytes);
  expect(
    await f.callHttp("devices.action", {
      deviceId: "emulator-5554",
      leaseId: lease.leaseId,
      requestId: "snapshot-one",
      action: { type: "snapshot" },
    }),
  ).toBe(action);
  for (const key of ["backspace", "enter"]) {
    await ws.call("devices.action", {
      deviceId: "emulator-5554",
      leaseId: lease.leaseId,
      requestId: key,
      action: { type: "key", key },
    });
  }
  // Existing start's already-running path retains the actual exclusive owner lane.
  const status = await f.callHttp("devices.status");
  vi.spyOn(DeviceHost.prototype, "status").mockResolvedValue({ ...status, running: true });
  expect(await ws.call("devices.start")).toEqual({ ...status, running: true });
  expect(await f.callHttp("devices.start")).toEqual({ ...status, running: true });
});

async function previewFixture() {
  const f = await fixture();
  const status = await f.callHttp("devices.status");
  vi.spyOn(DeviceHost.prototype, "status").mockResolvedValue({ ...status, running: true });
  vi.spyOn(DeviceHost.prototype, "prepareExpo").mockResolvedValue({
    app: "host.exp.exponent",
  } as any);
  vi.spyOn(DeviceHost.prototype, "openExpo").mockResolvedValue(undefined);
  return f;
}
async function ready(
  f: Awaited<ReturnType<typeof fixture>>,
  channel: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["connect"]>>,
  expires?: number,
) {
  const admitted = await channel.call("devices.preview", {
    requestId: randomUUID(),
    deviceId: "emulator-5554",
    url: "exp://127.0.0.1:8081",
    previewOwner: "env:" + "session".repeat(70),
    ...(expires === undefined ? {} : { previewExpiresAt: expires }),
  });
  let result: any;
  await vi.waitFor(
    async () => {
      result = await channel.call("devices.preview.status", {
        id: admitted.id,
        previewOwner: "env:" + "session".repeat(70),
        includeFrame: true,
      });
      expect(result.state, JSON.stringify(result.stages)).toBe("ready");
    },
    { timeout: 10000, interval: 10 },
  );
  const image = Buffer.from(result.frame.base64, "base64");
  expect(image.length).toBe(f.png.length);
  expect(sha(image)).toBe(sha(f.png));
  return result;
}
it("retains original preview expiry after completion and through each actual bulk HTTP fetch with a still-live paired token", async () => {
  const f = await previewFixture(),
    ws = await f.connect();
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const preview = await ready(f, ws, now + 30000);
  const params = {
    id: preview.id,
    previewOwner: "env:" + "session".repeat(70),
    includeFrame: true,
  };
  const descriptor = (await ws.request("devices.preview.status", params)).result.$bulk;
  expect(descriptor.totalBytes).toBeGreaterThan(5 * 1024 * 1024);
  const foreign = await f.connect(f.other.token);
  expect((await foreign.request("devices.preview.status", params)).error).toBeTruthy();
  now += 30001;
  expect(await f.store.authenticated(f.device.token)).toBe(true);
  const chunk = await fetch(`${f.endpoint}/ws-bulk/${descriptor.transferId}?offset=0`, {
    headers: { Authorization: `Bearer ${f.device.token}` },
  });
  expect(chunk.status).toBe(404);
  expect((await chunk.arrayBuffer()).byteLength).toBe(0);
  expect((await ws.request("devices.preview.status", params)).error).toBeTruthy();
  expect((await f.http("devices.preview.status", params)).error).toBeTruthy();
});
it("rejects forged/malformed/environment-mismatched calls before any device effect and keeps original owner on reenrollment", async () => {
  const f = await previewFixture(),
    ws = await f.connect();
  const preview = await ready(f, ws),
    before = f.binary.mock.calls.length;
  expect(
    (await ws.request("devices.capture", { deviceId: "emulator-5554", owner: "forged" })).error
      .code,
  ).toBe(RPC_ERROR_CODES.invalidParams);
  expect(
    (
      await ws.request("devices.action", {
        deviceId: "emulator-5554",
        action: { type: "shell", command: "echo x" },
      })
    ).error,
  ).toBeTruthy();
  expect(
    (await ws.request("native.devices.capture", { deviceId: "emulator-5554" })).error.code,
  ).toBe(RPC_ERROR_CODES.methodNotFound);
  expect(
    (await ws.request("devices.capture", { deviceId: "emulator-5554", projectId: "absent" })).error,
  ).toBeTruthy();
  const mismatch = await f.http(
    "devices.capture",
    { deviceId: "emulator-5554" },
    f.device.token,
    "wrong-host",
  );
  expect(mismatch.error).toContain("Host identity changed");
  expect(mismatch.code).toBe("HOST_IDENTITY_MISMATCH");
  expect(f.binary.mock.calls.length).toBe(before);
  await f.store.revokeDevice(f.device.id);
  const enrolled = await f.store.issueDevice("Same owner reenrolled"),
    fresh = await f.connect(enrolled.token);
  expect(
    (
      await fresh.request("devices.preview.status", {
        id: preview.id,
        previewOwner: "env:" + "session".repeat(70),
        includeFrame: true,
      })
    ).error,
  ).toBeTruthy();
});
it("keeps admitted input alive after socket loss and never resends it on reconnect", async () => {
  const f = await fixture(),
    ws = await f.connect();
  const original = f.command.getMockImplementation()!;
  let began!: () => void, finish!: () => void;
  const started = new Promise<void>((done) => {
      began = done;
    }),
    held = new Promise<void>((done) => {
      finish = done;
    });
  let taps = 0;
  f.command.mockImplementation(async (exe, args, options) => {
    if (args.includes("tap")) {
      taps++;
      began();
      await held;
    }
    return original(exe, args, options);
  });
  const lease = await ws.call("devices.control.claim", {
    deviceId: "emulator-5554",
    requestId: "claim-one",
  });
  const pending = ws
    .request("devices.action", {
      deviceId: "emulator-5554",
      leaseId: lease.leaseId,
      requestId: "press-one",
      action: { type: "press", x: 1, y: 2 },
    })
    .catch(() => undefined);
  await started;
  ws.socket.terminate();
  finish();
  await pending;
  const fresh = await f.connect();
  await fresh.call("devices.list");
  expect(taps).toBe(1);
});

it("keeps real scoped Conversation Tools grants outside the paired-owner Device9 port", async () => {
  const f = await fixture(),
    ws = await f.connect();
  const receipt = await f.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: randomUUID(),
    projectId: f.project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const grant = await ws.call("native.services.conversation.access.issue", {
    sessionId: receipt.sessionId,
  });
  expect(
    (await f.http("devices.capture", { deviceId: "emulator-5554" }, grant.token)).error,
  ).toContain("Conversation Tools");
  const scoped = await f.http(
    "conversation.tools.call",
    { action: "devices.list", input: {} },
    grant.token,
  );
  expect(scoped.error).toBeUndefined();
  expect(scoped.result.devices[0].id).toBe("emulator-5554");
  await expect(f.connect(grant.token)).rejects.toThrow();
  expect(f.binary).not.toHaveBeenCalled();
});
it("suppresses a frame when the real paired owner revokes during an admitted capture", async () => {
  const f = await fixture(),
    ws = await f.connect();
  let began!: () => void, finish!: () => void;
  const started = new Promise<void>((done) => {
      began = done;
    }),
    held = new Promise<void>((done) => {
      finish = done;
    });
  f.binary.mockImplementation(async () => {
    began();
    await held;
    return f.png;
  });
  const pending = ws
    .request("devices.capture", { deviceId: "emulator-5554" })
    .catch(() => undefined);
  await started;
  await f.store.revokeDevice(f.device.id);
  finish();
  const reply = await pending;
  expect(reply?.result).toBeUndefined();
  if (reply) expect(reply.error.data).toMatchObject({ delivery: "unknown", retryable: false });
  expect(f.binary).toHaveBeenCalledOnce();
});

it("cancels only the capture waiter, retains accepted IO until settlement, and reports unknown delivery", async () => {
  const f = await fixture(),
    ws = await f.connect();
  let began!: () => void, finish!: () => void, settled!: () => void;
  const started = new Promise<void>((done) => {
      began = done;
    }),
    held = new Promise<void>((done) => {
      finish = done;
    }),
    completed = new Promise<void>((done) => {
      settled = done;
    });
  f.binary.mockImplementation(async () => {
    began();
    await held;
    settled();
    return f.png;
  });
  const pending = ws.request("devices.capture", { deviceId: "emulator-5554" }, "owned-capture");
  await started;
  expect(
    (await ws.request("requests.cancel", { requestId: "owned-capture" })).result.accepted,
  ).toBe(true);
  expect((await pending).error.data).toMatchObject({
    category: "cancelled",
    delivery: "unknown",
    retryable: false,
  });
  finish();
  await completed;
  await ws.call("devices.list");
  expect(f.binary).toHaveBeenCalledOnce();
});

it("routes live stream reads to the recorder and keeps its refusal text", async () => {
  const f = await fixture("2026-11-10-device-stream-test"),
    ws = await f.connect();
  const deviceId = "emulator-5554";
  const chunk = { cursor: 12, reset: true, base64: "AAAAAWc=", width: 1280, height: 2856 };
  const read = vi.spyOn(DeviceStreams.prototype, "read").mockResolvedValue(chunk);
  expect(await ws.call("devices.stream", { deviceId })).toEqual(chunk);
  expect(await f.callHttp("devices.stream", { deviceId, cursor: 12 })).toEqual(chunk);
  expect(read.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [deviceId, undefined],
    [deviceId, 12],
  ]);
  expect((await ws.request("devices.stream", { deviceId, cursor: -1 })).error).toBeTruthy();
  expect((await ws.request("devices.stream", { deviceId, leaseId: "forged" })).error).toBeTruthy();
  expect((await ws.request("devices.stream", { cursor: 1 })).error).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  read.mockRejectedValue(new Error("DEVICE_STREAM_UNSUPPORTED: fixture"));
  const failed = await ws.request("devices.stream", { deviceId });
  expect(failed.error.message).toContain("DEVICE_STREAM_UNSUPPORTED: fixture");
  expect(failed.error.data).toMatchObject({ delivery: "not-sent" });
  expect((await f.http("devices.stream", { deviceId })).error).toContain(
    "DEVICE_STREAM_UNSUPPORTED: fixture",
  );
});

it("pushes successive device video chunks from one authenticated subscription", async () => {
  const f = await fixture("device-video-subscription");
  const ws = await f.connect();
  const deviceId = "emulator-5554";
  const first = {
    cursor: 5,
    reset: true,
    base64: "AAAAAWc=",
    width: 100,
    height: 200,
    boundary: true,
  };
  const next = { ...first, cursor: 10, reset: false, base64: "AAAAAWE=" };
  const read = vi
    .spyOn(DeviceStreams.prototype, "read")
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next)
    .mockImplementation(
      (_id, _cursor, _effect, options) =>
        new Promise((_, reject) => {
          if (options?.signal?.aborted) reject(options.signal.reason);
          else
            options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
              once: true,
            });
        }),
    );
  const frames: { kind: string; data: unknown; cursor: { epoch: string; sequence: number } }[] = [];
  ws.socket.on("message", (message) => {
    const { method, params } = JSON.parse(message.toString());
    if (method === "subscription.event" && params.subscriptionId === "fixture-video")
      frames.push(params);
  });
  await ws.call("subscriptions.open", {
    subscriptionId: "fixture-video",
    target: { kind: "deviceVideo", deviceId, viewerId: "fixture-viewer" },
  });
  await vi.waitFor(() => expect(frames).toHaveLength(2));
  expect(frames.map((frame) => [frame.kind, frame.data])).toEqual([
    ["snapshot", first],
    ["delta", next],
  ]);
  expect(read.mock.calls.slice(0, 2).map((call) => call.slice(0, 2))).toEqual([
    [deviceId, undefined],
    [deviceId, 5],
  ]);
  expect(
    await ws.call("subscriptions.ack", {
      subscriptionId: "fixture-video",
      cursor: frames[1].cursor,
    }),
  ).toEqual({ accepted: true });
  expect(await ws.call("subscriptions.close", { subscriptionId: "fixture-video" })).toEqual({
    accepted: true,
  });
  expect(read.mock.calls[2]?.[3]?.signal?.aborted).toBe(true);
});

it("serves the media socket beside the RPC socket under the claim of the same credential", async () => {
  const f = await fixture("device-media-socket");
  const deviceId = "emulator-5554";
  const touches: string[] = [];
  vi.spyOn(DeviceHost.prototype, "prepareTouch").mockResolvedValue(undefined);
  vi.spyOn(DeviceSources.prototype, "watch").mockImplementation(async (_id, viewer) => {
    viewer.input({ ready: true });
    return { requestKey: () => {}, close: () => {} };
  });
  vi.spyOn(DeviceSources.prototype, "touch").mockImplementation((_id, _holder, { phase }) => {
    touches.push(phase);
  });
  const cancel = vi.spyOn(DeviceSources.prototype, "cancel").mockReturnValue(undefined);
  const open = (scope: string, token = f.device.token) =>
    new WebSocket(
      `${f.endpoint.replace("http:", "ws:")}/ws-device-media?deviceId=${deviceId}${scope}`,
      DEVICE_MEDIA_PROTOCOL,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "x-bycoda-environment": f.store.environmentId,
        },
      },
    );
  const messages: object[] = [];
  const media = open(`&projectId=${f.project.id}`);
  const mediaOpen = once(media, "open");
  media.on("message", (data: Buffer) => messages.push(JSON.parse(data.subarray(1).toString())));
  const refused = await new Promise((resolve) => open("&projectId=absent").once("error", resolve));
  expect(String(refused)).toContain("400");
  await mediaOpen;
  const ws = await f.connect();
  const { leaseId } = await ws.call("devices.control.claim", { deviceId, requestId: "media" });
  const send = (message: object) => media.send(JSON.stringify(message));
  send({ type: "lease", leaseId });
  send({ type: "touch", seq: 1, phase: "down", x: 0.5, y: 0.5 });
  await vi.waitFor(() => expect(touches).toEqual(["down"]));
  cancel.mockClear();
  await ws.call("devices.control.release", { deviceId, leaseId });
  await vi.waitFor(() =>
    expect(messages.at(-1)).toEqual({
      type: "input",
      ready: false,
      reason: "DEVICE_CONTROL_LEASE_INVALID",
    }),
  );
  expect(cancel).toHaveBeenCalled();
  // Another credential cannot use this lease.
  const again = await ws.call("devices.control.claim", { deviceId, requestId: "media-2" });
  const foreign = open("", f.other.token);
  const answers: object[] = [];
  foreign.on("message", (data: Buffer) => answers.push(JSON.parse(data.subarray(1).toString())));
  await once(foreign, "open");
  foreign.send(JSON.stringify({ type: "lease", leaseId: again.leaseId }));
  await vi.waitFor(() =>
    expect(answers.at(-1)).toMatchObject({ reason: "DEVICE_CONTROL_LEASE_INVALID" }),
  );
  media.terminate();
  foreign.terminate();
});

it("admits live touch only under the exact paired owner and device lease", async () => {
  const f = await fixture("device-live-touch");
  const owner = await f.connect();
  const other = await f.connect(f.other.token);
  const deviceId = "emulator-5554";
  const prepare = vi
    .spyOn(DeviceHost.prototype, "prepareTouch")
    .mockImplementation(() => new Promise<void>(() => {}));
  const { leaseId } = await owner.call("devices.control.claim", {
    deviceId,
    requestId: "touch-fixture",
  });
  expect(prepare).toHaveBeenCalledWith(deviceId, leaseId, expect.anything());
  const send = vi
    .spyOn(DeviceHost.prototype, "sendTouch")
    .mockImplementation(async (_device, _lease, _touch, effect, admitted) => {
      expect(await effect.authorized()).toBe(true);
      admitted?.();
    });
  const release = vi.spyOn(DeviceHost.prototype, "releaseTouch").mockResolvedValue(undefined);
  const down = { deviceId, leaseId, touch: { phase: "down", x: 0.25, y: 0.5 } };
  expect((await other.request("devices.touch", down)).error?.message).toContain(
    "DEVICE_CONTROL_LEASE_INVALID",
  );
  expect(
    (await owner.request("devices.touch", { ...down, touch: { ...down.touch, y: 2 } })).error,
  ).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  expect(await owner.call("devices.touch", down)).toEqual({ accepted: true });
  const move = { ...down, touch: { phase: "move", x: 0.3, y: 0.6 } };
  expect(await owner.call("devices.touch", move)).toEqual({ accepted: true });
  expect(send.mock.calls.map((call) => call.slice(0, 3))).toEqual([
    [deviceId, leaseId, down.touch],
    [deviceId, leaseId, move.touch],
  ]);
  await owner.call("devices.control.release", { deviceId, leaseId });
  expect(release).toHaveBeenCalledWith(deviceId, leaseId);
  expect((await owner.request("devices.touch", move)).error?.message).toContain(
    "DEVICE_CONTROL_LEASE_INVALID",
  );
});
