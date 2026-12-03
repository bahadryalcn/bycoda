import { expect, it, vi } from "vitest";
import { DeviceControlLeases } from "../../devices/device-control-leases";
import type { DeviceHost } from "../../devices/device-host";
import type { DevicePreviews } from "../../devices/device-preview";
import { assistantThreadLeaseOwner, conversationLeaseOwner } from "../../devices/lease-holder";
import { AssistantRoomActions } from "../management/assistant-permissions";
import { callRoomDevice, roomDeviceAuthority } from "./assistant-room-devices";

function fixture() {
  const room = new AssistantRoomActions(
    async () => ({}),
    async () => false,
  );
  const source = {
    threadId: "room",
    projectId: "project",
    projectCwd: "/project",
    signal: room.effectSignal(),
  };
  const state = {
    projectId: "project",
    cwd: "/project",
    enabled: true,
    visible: true,
    current: true,
  };
  const host = { control: new DeviceControlLeases(), action: vi.fn(async () => "done") };
  let requestOpen = true;
  const durable = roomDeviceAuthority(source, {
    outsideScope: (work) => work(),
    current: () => state.current,
    thread: async (id) => (state.projectId ? { id, projectId: state.projectId } : null),
    project: async () => ({ cwd: state.cwd }),
    visible: async (authorized) => state.visible && (await authorized()),
    enabled: async () => {
      if (!state.enabled) throw new Error("DEVICES_AGENT_ACCESS_OFF");
    },
    allowed: async () => true,
  });
  const owner = assistantThreadLeaseOwner(source.threadId);
  const claim = () =>
    callRoomDevice(
      host as unknown as DeviceHost,
      {} as DevicePreviews,
      "devices.control.claim",
      { deviceId: "phone", requestId: "claim" },
      source,
      async () => requestOpen,
      durable,
    );
  return {
    room,
    state,
    host,
    durable,
    owner,
    claim,
    endRequest: () => {
      requestOpen = false;
    },
  };
}

it("does not claim a device with the switch off, or take a session or controller lease", async () => {
  const f = fixture();
  f.state.enabled = false;
  await expect(f.claim()).rejects.toThrow("DEVICE_AUTHORITY_REVOKED");
  f.state.enabled = true;
  for (const owner of [conversationLeaseOwner("token", "session"), "desktop"]) {
    const held = await f.host.control.claim("phone", owner, "existing", async () => true);
    await expect(f.claim()).rejects.toThrow("DEVICE_CONTROL_BUSY");
    await f.host.control.release("phone", owner, held.leaseId);
  }
});

it.each([
  ["unbound thread", { projectId: "" }],
  ["changed cwd", { cwd: "/replacement" }],
  ["hidden project", { visible: false }],
  ["withdrawn visibility generation", { current: false }],
  ["disabled agent use", { enabled: false }],
] as const)(
  "retains authority after the request and revokes later input for %s",
  async (_, change) => {
    const f = fixture();
    await f.claim();
    f.endRequest();
    expect(await f.durable()).toBe(true);
    expect(await f.host.control.status("phone")).toEqual({
      deviceId: "phone",
      busy: true,
      heldBy: { kind: "assistant-thread", threadId: "room" },
    });
    Object.assign(f.state, change);
    expect(await f.durable()).toBe(false);
    expect(await f.host.control.status("phone")).toEqual({ deviceId: "phone", busy: false });
  },
);

it("stops later effects and keeps exclusivity until already admitted work drains", async () => {
  const f = fixture();
  const { leaseId } = (await f.claim()) as { leaseId: string };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const call = f.host.control.execute(
    "phone",
    f.owner,
    leaseId,
    "tap",
    { type: "home" },
    async (track) => {
      const settling = track(finish.promise);
      started.resolve();
      return settling;
    },
  );
  await started.promise;
  f.endRequest();
  f.room.stop();
  f.room.resume();
  expect(await f.durable()).toBe(false);
  await expect(f.host.control.assert("phone", f.owner, leaseId)).rejects.toThrow(
    "DEVICE_CONTROL_LEASE_INVALID",
  );
  await expect(f.host.control.claim("phone", "desktop", "take", async () => true)).rejects.toThrow(
    "DEVICE_CONTROL_BUSY",
  );
  finish.resolve();
  await call;
  await expect(
    f.host.control.claim("phone", "desktop", "take", async () => true),
  ).resolves.toHaveProperty("leaseId");
});
