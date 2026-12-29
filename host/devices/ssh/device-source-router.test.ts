import { describe, expect, it, vi } from "vitest";
import { DeviceControlLeases } from "../device-control-leases";
import type { DeviceHost } from "../device-host";
import {
  DeviceSourceRouter,
  machineDeviceId,
  refuseRemoteRecording,
  sourceCalls,
  sshMachineArguments,
  withSshMachines,
} from "./device-source-router";
import type { RemoteDeviceOps } from "./ssh-device-host";
import { compositeDeviceId, sshSourceIdFor } from "./ssh-endpoint";
import type { SshDeviceSources } from "./ssh-source-rpc";
import { REMOTE_DEVICE, fakeRunnerHost } from "./ssh-fakes.test-support";

const A = sshSourceIdFor("server-a");
const B = sshSourceIdFor("server-b");
const allow = { authorized: () => true };

/** Local and remote hosts share one shape: each records what the router forwarded. */
function fakeHost(label: string) {
  const base = fakeRunnerHost({
    list: vi.fn(async () => ({
      devices: [{ ...REMOTE_DEVICE, name: label }],
      errors: [] as string[],
    })),
    boot: vi.fn(async (id: string) => ({ ...REMOTE_DEVICE, id, name: label })),
    inspect: vi.fn(async (id: string) => ({ deviceId: id, inspectionId: "i", nodes: [] })),
    streams: {
      read: vi.fn(async () => ({ cursor: 3, reset: false, base64: "", width: 1, height: 1 })),
      active: vi.fn(() => ["local-stream"]),
      stop: vi.fn(async () => undefined),
      stopAll: vi.fn(async () => undefined),
    },
  });
  return base;
}

function setup(extra: object = {}) {
  const local = Object.assign(fakeHost("local"), { control: new DeviceControlLeases(), ...extra });
  const remotes = new Map([
    [A, fakeHost("a")],
    [B, fakeHost("b")],
  ]);
  const sources = {
    host: vi.fn(async (id: string) => {
      const remote = remotes.get(id);
      if (!remote) throw new Error("DEVICE_SOURCE_UNKNOWN: not saved");
      return remote as unknown as RemoteDeviceOps;
    }),
    machines: vi.fn(async () => []),
    dispose: vi.fn(async () => undefined),
  };
  const router = new DeviceSourceRouter(
    local as unknown as DeviceHost,
    sources as unknown as SshDeviceSources,
  );
  return { router, local, remotes, sources };
}

describe("routing by device id", () => {
  it("offers live sessions only for this Host's own devices", async () => {
    const watch = vi.fn(async () => ({ requestKey: () => {}, close: () => {} }));
    const { router } = setup({ media: { watch, touch: vi.fn(), cancel: vi.fn() } });
    const viewer = { picture: () => {}, input: () => {}, ended: () => {} };
    await router.media.watch("emulator-5554", viewer);
    await expect(router.media.watch(compositeDeviceId(A, "emulator-5554"), viewer)).rejects.toThrow(
      "DEVICE_STREAM_UNSUPPORTED",
    );
    expect(watch.mock.calls).toEqual([["emulator-5554", viewer]]);
  });
  it("sends plain ids to the local host unchanged", async () => {
    const { router, local, sources } = setup();
    await router.boot("emulator-5554", allow);
    await router.capture("emulator-5554", allow, { maxEdge: 640 });
    expect(local.boot).toHaveBeenCalledWith("emulator-5554", allow);
    expect(local.capture).toHaveBeenCalledWith("emulator-5554", allow, { maxEdge: 640 });
    expect(sources.host).not.toHaveBeenCalled();
  });

  it("strips the prefix for the source and prefixes ids in the reply", async () => {
    const { router, remotes, local } = setup();
    const booted = await router.boot(compositeDeviceId(A, "emulator-5554"), allow);
    expect(remotes.get(A)!.boot).toHaveBeenCalledWith("emulator-5554", allow);
    expect(booted.id).toBe(compositeDeviceId(A, "emulator-5554"));
    expect(local.boot).not.toHaveBeenCalled();
    const inspected = await router.inspect(compositeDeviceId(B, "x:5555"), "scope", allow);
    expect(remotes.get(B)!.inspect).toHaveBeenCalledWith("x:5555", "scope", allow);
    expect(inspected.deviceId).toBe(compositeDeviceId(B, "x:5555"));
  });

  it("forwards every device-scoped call to the owning source", async () => {
    const { router, remotes } = setup();
    const id = compositeDeviceId(A, "emulator-5554");
    const remote = remotes.get(A)!;
    await router.action(id, { type: "home" }, allow, "scope");
    await router.prepareExpo(id, "52", true, allow);
    await router.openExpo(id, "exp://10.0.0.2:8081", allow);
    await router.sendTouch(id, "lease", { phase: "down", x: 0.5, y: 0.5 }, allow);
    await router.prepareTouch(id, "lease", allow);
    await router.releaseTouch(id, "lease");
    expect(remote.action).toHaveBeenCalledWith("emulator-5554", { type: "home" }, allow, "scope");
    expect(remote.prepareExpo).toHaveBeenCalledWith("emulator-5554", "52", true, allow);
    expect(remote.openExpo).toHaveBeenCalledWith("emulator-5554", "exp://10.0.0.2:8081", allow);
    expect(remote.sendTouch).toHaveBeenCalledWith(
      "emulator-5554",
      "lease",
      { phase: "down", x: 0.5, y: 0.5 },
      allow,
      undefined,
    );
    expect(remote.prepareTouch).toHaveBeenCalledWith("emulator-5554", "lease", allow);
    expect(remote.releaseTouch).toHaveBeenCalledWith("emulator-5554", "lease");
  });

  it("routes live video reads by source", async () => {
    const { router, remotes, local } = setup();
    const push = { signal: new AbortController().signal };
    await router.streams.read(compositeDeviceId(A, "emulator-5554"), 7, allow, push);
    expect(remotes.get(A)!.streams.read).toHaveBeenCalledWith("emulator-5554", 7, allow, push);
    await router.streams.read("emulator-5554", undefined, allow);
    expect(local.streams.read).toHaveBeenCalledTimes(1);
    expect(router.streams.active()).toEqual(["local-stream"]);
  });

  it("refuses a source that is not saved", async () => {
    const { router } = setup();
    await expect(
      router.boot(compositeDeviceId(sshSourceIdFor("gone"), "d"), allow),
    ).rejects.toThrow(/DEVICE_SOURCE_UNKNOWN/);
    await expect(sourceCalls(router, sshSourceIdFor("gone"))).rejects.toThrow(
      /DEVICE_SOURCE_UNKNOWN/,
    );
  });

  it("prefixes preflight results for composite ids", async () => {
    const { router } = setup();
    const checked = await router.preflight(compositeDeviceId(A, "emulator-5554"), allow);
    expect(checked.devices.map((device) => device.id)).toEqual([
      compositeDeviceId(A, "emulator-5554"),
    ]);
    expect(checked.device?.id).toBe(compositeDeviceId(A, "emulator-5554"));
  });
});

describe("whole-host calls by source", () => {
  it("defaults to this Host", async () => {
    const { router, local } = setup();
    expect(await sourceCalls(router)).toBe(router);
    await router.list(allow);
    expect(local.list).toHaveBeenCalledTimes(1);
  });

  it("lists a source's devices with composite ids", async () => {
    const { router, remotes } = setup();
    const calls = await router.source(A);
    const listed = await calls.list(allow);
    expect(remotes.get(A)!.list).toHaveBeenCalledWith(allow);
    expect(listed.devices.map((device) => device.id)).toEqual([
      compositeDeviceId(A, "emulator-5554"),
    ]);
    await calls.start(allow);
    await calls.setup(true, allow);
    await calls.stop(allow);
    await calls.status(allow);
    expect(remotes.get(A)!.setup).toHaveBeenCalledWith(true, allow);
  });

  it("accepts a plain or matching composite device id and refuses another source's", async () => {
    const { router, remotes } = setup();
    const calls = await router.source(A);
    await calls.preflight("emulator-5554", allow);
    await calls.preflight(compositeDeviceId(A, "emulator-5554"), allow);
    expect(remotes.get(A)!.preflight).toHaveBeenNthCalledWith(1, "emulator-5554", allow);
    expect(remotes.get(A)!.preflight).toHaveBeenNthCalledWith(2, "emulator-5554", allow);
    await expect(calls.preflight(compositeDeviceId(B, "emulator-5554"), allow)).rejects.toThrow(
      /DEVICE_SOURCE_MISMATCH/,
    );
  });
});

describe("leases", () => {
  it("keys leases by composite id so equal remote serials never collide", async () => {
    const { router } = setup();
    const owner = "session:one";
    const idA = compositeDeviceId(A, "emulator-5554");
    const idB = compositeDeviceId(B, "emulator-5554");
    const claimA = await router.control.claim(idA, owner, "request-a", async () => true);
    const claimB = await router.control.claim(idB, owner, "request-b", async () => true);
    expect(claimA.leaseId).not.toBe(claimB.leaseId);
    await expect(
      router.control.claim(idA, "session:two", "request-c", async () => true),
    ).rejects.toThrow(/DEVICE_CONTROL_BUSY/);
    // A local device with the same serial is a third, independent lease.
    await expect(
      router.control.claim("emulator-5554", "session:two", "request-d", async () => true),
    ).resolves.toMatchObject({ deviceId: "emulator-5554" });
    expect([...(await router.control.holders()).keys()].sort()).toEqual(
      [idA, idB, "emulator-5554"].sort(),
    );
  });
});

describe("recording and agent machines", () => {
  const message = /DEVICE_RECORDING_SOURCE_UNSUPPORTED/;

  it("refuses to record a composite id", () => {
    expect(() => refuseRemoteRecording(compositeDeviceId(A, "emulator-5554"))).toThrow(message);
    expect(() => refuseRemoteRecording("emulator-5554")).not.toThrow();
  });

  it("refuses recording tools aimed at an SSH machine", () => {
    expect(() =>
      sshMachineArguments("devices.recording.start", { machineId: A, deviceId: "d" }, A),
    ).toThrow(message);
  });

  it("turns a machine and a plain device id into the composite id and drops machineId", () => {
    expect(
      sshMachineArguments("devices.boot", { machineId: A, deviceId: "emulator-5554" }, A),
    ).toEqual({
      deviceId: compositeDeviceId(A, "emulator-5554"),
    });
    expect(sshMachineArguments("devices.list", { machineId: A }, A)).toEqual({});
    expect(machineDeviceId(A, compositeDeviceId(A, "x"))).toBe(compositeDeviceId(A, "x"));
    expect(() => machineDeviceId(A, compositeDeviceId(B, "x"))).toThrow(/DEVICE_SOURCE_MISMATCH/);
    expect(machineDeviceId(A, undefined)).toBeUndefined();
  });

  it("adds SSH machines to the desktop's machine list", () => {
    const entry = { id: A, name: "Studio Mac", kind: "sshDevices" as const };
    expect(
      withSshMachines({ machines: [{ id: "m1", name: "Laptop" }], other: 1 }, [entry]),
    ).toEqual({ machines: [{ id: "m1", name: "Laptop" }, entry], other: 1 });
    expect(withSshMachines({ machines: [] }, [])).toEqual({ machines: [] });
    expect(withSshMachines("unexpected", [entry])).toBe("unexpected");
  });
});

describe("shutdown", () => {
  it("disposes the sources and the local host", async () => {
    const { router, local, sources } = setup();
    await router.dispose();
    expect(sources.dispose).toHaveBeenCalledTimes(1);
    expect(local.dispose).toHaveBeenCalledTimes(1);
  });

  it("still reports a local shutdown failure", async () => {
    const { router, local } = setup();
    local.dispose.mockRejectedValueOnce(new Error("local failed"));
    await expect(router.dispose()).rejects.toThrow("local failed");
  });
});
