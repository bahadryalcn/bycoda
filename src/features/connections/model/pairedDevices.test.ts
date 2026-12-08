import { beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "./protocol";

const remote = vi.hoisted(() => ({
  loadRemoteCapabilities: vi.fn<(environmentId: string) => Promise<string[] | undefined>>(),
  remoteRequest: vi.fn(),
}));
vi.mock("./connections", () => remote);

const {
  findStaleDuplicateDevices,
  loadPairedDevices,
  readPairedDevices,
  revokePairedDevice,
  revokeStaleDuplicateDevices,
  setPairedDeviceFileAccess,
} = await import("./pairedDevices");
type PairedDevice = import("./pairedDevices").PairedDevice;

const machine: RemoteMachine = {
  id: "m",
  name: "Mac",
  endpoint: "http://127.0.0.1:1",
  environmentId: "env",
};

beforeEach(() => {
  remote.loadRemoteCapabilities.mockReset();
  remote.remoteRequest.mockReset();
});

it("keeps valid metadata, drops malformed fields and sorts this desktop then recent use", () => {
  const read = readPairedDevices({
    devices: [
      { id: "old", name: "Old phone", isCurrent: false, kind: "phone", lastSeenAt: 10 },
      { id: "me", name: "Desktop", isCurrent: true, kind: "tablet", pairedAt: -1 },
      { id: "new", name: "New phone", isCurrent: false, pairedAt: 50 },
    ],
    devicesTruncated: true,
  });
  expect(read.truncated).toBe(true);
  expect(read.devices.map((device) => device.id)).toEqual(["me", "new", "old"]);
  expect(read.devices[0]).toEqual({ id: "me", name: "Desktop", isCurrent: true });
  expect(read.devices[2]).toEqual({
    id: "old",
    name: "Old phone",
    isCurrent: false,
    kind: "phone",
    lastSeenAt: 10,
  });
});

it("rejects rows without identity and duplicate ids", () => {
  expect(() => readPairedDevices({ devices: [{ id: "", name: "x", isCurrent: false }] })).toThrow();
  expect(() =>
    readPairedDevices({
      devices: [
        { id: "a", name: "x", isCurrent: false },
        { id: "a", name: "y", isCurrent: false },
      ],
    }),
  ).toThrow();
  expect(() => readPairedDevices(null)).toThrow();
});

it("prefers devices.paired, falls back to host.access.read and reports older hosts", async () => {
  remote.remoteRequest.mockResolvedValue({ devices: [], devicesTruncated: false });
  remote.loadRemoteCapabilities.mockResolvedValue(["devices.paired", "host.access.read"]);
  await loadPairedDevices(machine);
  expect(remote.remoteRequest).toHaveBeenLastCalledWith("m", "devices.paired");
  remote.loadRemoteCapabilities.mockResolvedValue(["host.access.read"]);
  await loadPairedDevices(machine);
  expect(remote.remoteRequest).toHaveBeenLastCalledWith("m", "host.access.read");
  remote.loadRemoteCapabilities.mockResolvedValue([]);
  expect(await loadPairedDevices(machine)).toEqual({ state: "unsupported" });
});

it("revokes only other devices and treats an already removed one as an error", async () => {
  await expect(
    revokePairedDevice(machine, { id: "me", name: "Desktop", isCurrent: true }),
  ).rejects.toThrow();
  remote.remoteRequest.mockResolvedValue({ revoked: true });
  await revokePairedDevice(machine, { id: "p", name: "Phone", isCurrent: false });
  expect(remote.remoteRequest).toHaveBeenCalledWith(
    "m",
    "devices.revokeOther",
    { id: "p" },
    false,
    true,
  );
  remote.remoteRequest.mockResolvedValue({ revoked: false });
  await expect(
    revokePairedDevice(machine, { id: "p", name: "Phone", isCurrent: false }),
  ).rejects.toThrow("already removed");
});

const phone = (id: string, pairedAt: number, lastSeenAt?: number): PairedDevice => ({
  id,
  name: "SM-S928B",
  isCurrent: false,
  kind: "phone",
  pairedAt,
  ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
});
const ids = (devices: PairedDevice[]) => devices.map((device) => device.id).sort();

it("finds the older credentials of a phone that paired four times", () => {
  const devices = [phone("a", 10, 15), phone("b", 20), phone("c", 30, 35), phone("d", 40, 90)];
  expect(ids(findStaleDuplicateDevices(devices))).toEqual(["a", "b", "c"]);
});

it("keeps a same-named device that was used after the newest one paired", () => {
  expect(findStaleDuplicateDevices([phone("a", 10, 60), phone("b", 40, 50)])).toEqual([]);
});

it("never returns this desktop or the Host's own desktop", () => {
  const desktop = (id: string, extra: Partial<PairedDevice>): PairedDevice => ({
    id,
    name: "bycoda on BAB",
    isCurrent: false,
    kind: "desktop",
    pairedAt: 10,
    ...extra,
  });
  const current = desktop("current", { isCurrent: true, pairedAt: 50, lastSeenAt: 60 });
  const older = desktop("older", { name: " BYCODA on bab ", pairedAt: 10, lastSeenAt: 20 });
  const local = desktop("local", { isLocalDesktop: true, pairedAt: 1 });
  expect(findStaleDuplicateDevices([older, current, local])).toEqual([older]);
  // This desktop stays even when another credential of the same name is newer.
  const newer = desktop("newer", { pairedAt: 90 });
  const stale = findStaleDuplicateDevices([current, newer, local]);
  expect(stale.some((device) => device.isCurrent || device.isLocalDesktop)).toBe(false);
});

it("groups by kind as well as name and ignores single devices", () => {
  const laptop: PairedDevice = { ...phone("laptop", 5), kind: "desktop" };
  expect(findStaleDuplicateDevices([phone("a", 10), laptop])).toEqual([]);
  expect(findStaleDuplicateDevices([phone("a", 10)])).toEqual([]);
  expect(findStaleDuplicateDevices([])).toEqual([]);
});

it("keeps revoking after one failure and reports both", async () => {
  remote.remoteRequest
    .mockResolvedValueOnce({ revoked: true })
    .mockRejectedValueOnce(new Error("Host offline"))
    .mockResolvedValueOnce({ revoked: true });
  const result = await revokeStaleDuplicateDevices(machine, [
    phone("a", 1),
    phone("b", 2),
    phone("c", 3),
    { ...phone("local", 4), isLocalDesktop: true },
  ]);
  expect(result.revoked).toEqual(["a", "c"]);
  expect(result.failed.map(({ device, error }) => [device.id, error])).toEqual([
    ["b", "Host offline"],
    ["local", "The host's own desktop is never revoked here."],
  ]);
  expect(remote.remoteRequest).toHaveBeenCalledTimes(3);
});

it("parses canReadAllFiles and toggles it through devices.setFileAccess", async () => {
  const parsed = readPairedDevices({
    devices: [
      { id: "d1", name: "MacBook", isCurrent: false, kind: "desktop", canReadAllFiles: true },
      { id: "p1", name: "Phone", isCurrent: false, kind: "phone", canReadAllFiles: false },
    ],
    devicesTruncated: false,
  });
  expect(parsed.devices.map((device) => [device.id, device.canReadAllFiles])).toEqual([
    ["d1", true],
    ["p1", false],
  ]);

  remote.remoteRequest.mockResolvedValue({ updated: true });
  await expect(setPairedDeviceFileAccess(machine, parsed.devices[0], false)).resolves.toBe(true);
  expect(remote.remoteRequest).toHaveBeenCalledWith(
    "m",
    "devices.setFileAccess",
    { id: "d1", enabled: false },
    false,
    true,
    "env",
  );
});
