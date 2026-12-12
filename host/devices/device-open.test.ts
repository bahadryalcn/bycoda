import { describe, expect, it, vi } from "vitest";
import type { DeviceSummary } from "../../src/shared/model/host-contracts/native-devices";
import { runDeviceOpen, type DeviceOpenPorts } from "./device-open";

function makeDevice(overrides: Partial<DeviceSummary> = {}): DeviceSummary {
  return {
    id: "emulator-5554",
    name: "Pixel_8_API_35",
    platform: "android",
    version: "15",
    booted: true,
    physical: false,
    ...overrides,
  };
}

function makePorts(
  devices: DeviceSummary[],
  overrides: Partial<DeviceOpenPorts> & {
    errors?: Array<string | { message: string }>;
  } = {},
) {
  const start = vi.fn(async () => ({ running: true }));
  const list = vi.fn(async () => ({
    devices,
    ...(overrides.errors ? { errors: overrides.errors } : {}),
  }));
  const boot = vi.fn(async (deviceId: string) => {
    const found = devices.find((d) => d.id === deviceId) ?? makeDevice({ id: deviceId });
    return { ...found, booted: true };
  });
  const claim = vi.fn(async (deviceId: string, _requestId: string) => ({
    deviceId,
    leaseId: "lease-1",
    expiresAt: 1_700_000_000_000,
  }));
  const present = vi.fn(async () => ({
    open: true,
    panels: [{ id: "panel-devices-1", tab: "devices", machine: "project", mounted: true }],
  }));
  const makeRequestId = vi.fn(() => "req-generated");

  const ports: DeviceOpenPorts = {
    start,
    list,
    boot,
    claim,
    present,
    makeRequestId,
    ...overrides,
  };
  return { ports, start, list, boot, claim, present, makeRequestId };
}

describe("runDeviceOpen", () => {
  it("auto-picks a booted non-physical device, claims control, and confirms mounted presentation", async () => {
    const physicalBooted = makeDevice({
      id: "usb-1",
      name: "Pixel Phone",
      booted: true,
      physical: true,
    });
    const emulatorStopped = makeDevice({
      id: "Pixel_7_API_34",
      name: "Pixel_7_API_34",
      booted: false,
      physical: false,
    });
    const emulatorBooted = makeDevice({
      id: "emulator-5554",
      name: "Pixel_8_API_35",
      booted: true,
      physical: false,
    });
    const { ports, start, list, boot, claim, present } = makePorts([
      physicalBooted,
      emulatorStopped,
      emulatorBooted,
    ]);

    const result = await runDeviceOpen({}, ports);

    expect(start).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(boot).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledWith("emulator-5554", "req-generated");
    expect(present).toHaveBeenCalledWith("emulator-5554");
    expect(present).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      device: emulatorBooted,
      booted: false,
      alreadyBooted: true,
      leaseId: "lease-1",
      leaseExpiresAt: 1_700_000_000_000,
      presentation: { state: "mounted", panelId: "panel-devices-1" },
      next: expect.stringContaining('deviceId="emulator-5554"'),
    });
    expect(result.next).toContain('leaseId="lease-1"');
    expect(result.next).toContain("devices.capture");
    expect(result.next).toContain("devices.inspect");
    expect(result.next).toContain("devices.action");
    expect(result.next).toContain("devices.control.release");
    expect(result.next).not.toContain("openApp");
  });

  it("boots a stopped Android AVD and uses the new post-boot device ID for claim and guidance", async () => {
    const stoppedAvd = makeDevice({
      id: "Pixel_8_API_35",
      name: "Pixel_8_API_35",
      booted: false,
      physical: false,
    });
    const bootedEmulator = makeDevice({
      id: "emulator-5554",
      name: "Pixel_8_API_35",
      booted: true,
      physical: false,
    });
    const boot = vi.fn(async () => bootedEmulator);
    const { ports, claim, present } = makePorts([stoppedAvd], { boot });

    const result = await runDeviceOpen({ requestId: "req-explicit" }, ports);

    expect(boot).toHaveBeenCalledWith("Pixel_8_API_35");
    expect(claim).toHaveBeenCalledWith("emulator-5554", "req-explicit");
    expect(present).toHaveBeenCalledWith("emulator-5554");
    expect(result.device).toEqual(bootedEmulator);
    expect(result.booted).toBe(true);
    expect(result.alreadyBooted).toBe(false);
    expect(result.leaseId).toBe("lease-1");
    expect(result.next).toContain('deviceId="emulator-5554"');
  });

  it("picks the only platform with booted devices when both iOS and Android exist", async () => {
    const iosPhysicalBooted = makeDevice({
      id: "ios-usb-1",
      name: "Owner iPhone",
      platform: "ios",
      booted: true,
      physical: true,
    });
    const iosSimBooted = makeDevice({
      id: "SIM-UDID-1",
      name: "iPhone 16 Pro",
      platform: "ios",
      booted: true,
      physical: false,
    });
    const androidStopped = makeDevice({
      id: "Pixel_8_API_35",
      name: "Pixel_8_API_35",
      platform: "android",
      booted: false,
      physical: false,
    });
    const { ports, boot } = makePorts([iosPhysicalBooted, iosSimBooted, androidStopped]);

    const result = await runDeviceOpen({}, ports);

    expect(boot).not.toHaveBeenCalled();
    expect(result.device).toEqual(iosSimBooted);
    expect(result.next).toContain("openApp");
  });

  it("throws when both iOS and Android devices exist and selection is ambiguous", async () => {
    const iosSim = makeDevice({
      id: "SIM-1",
      name: "iPhone 16",
      platform: "ios",
      booted: false,
    });
    const androidAvd = makeDevice({
      id: "AVD-1",
      name: "Pixel_8",
      platform: "android",
      booted: false,
    });
    const { ports } = makePorts([iosSim, androidAvd], {
      errors: [{ message: "adb warning" }],
    });

    await expect(runDeviceOpen({}, ports)).rejects.toThrow(
      /Both iOS and Android devices are available; pass platform \("ios" or "android"\) or deviceId\..*SIM-1.*AVD-1.*adb warning/,
    );
  });

  it("throws when both iOS and Android have booted devices and no platform is specified", async () => {
    const iosSim = makeDevice({ id: "SIM-1", name: "iPhone 16", platform: "ios", booted: true });
    const androidEmu = makeDevice({
      id: "emulator-5554",
      name: "Pixel_8",
      platform: "android",
      booted: true,
    });
    const { ports } = makePorts([iosSim, androidEmu]);

    await expect(runDeviceOpen({}, ports)).rejects.toThrow(
      'Both iOS and Android devices are available; pass platform ("ios" or "android") or deviceId.',
    );
  });

  it("filters by explicit platform and includes discovery errors when none match", async () => {
    const androidEmu = makeDevice({
      id: "emulator-5554",
      name: "Pixel_8",
      platform: "android",
      booted: true,
    });
    const iosSim = makeDevice({ id: "SIM-1", name: "iPhone 16", platform: "ios", booted: false });
    const { ports } = makePorts([androidEmu, iosSim]);

    const iosResult = await runDeviceOpen({ platform: "ios" }, ports);
    expect(iosResult.device.id).toBe("SIM-1");
    expect(iosResult.booted).toBe(true);

    const onlyAndroid = makePorts([androidEmu], {
      errors: [{ message: "simctl unavailable on Windows" }],
    });
    await expect(runDeviceOpen({ platform: "ios" }, onlyAndroid.ports)).rejects.toThrow(
      /No ios devices available\..*emulator-5554.*simctl unavailable on Windows/,
    );

    const empty = makePorts([], { errors: ["adb not found"] });
    await expect(runDeviceOpen({}, empty.ports)).rejects.toThrow(
      /No devices available\..*adb not found/,
    );
  });

  it("matches explicit deviceId by exact id or unique device/AVD name", async () => {
    const emu = makeDevice({
      id: "emulator-5554",
      name: "Pixel_8_API_35",
      booted: true,
    });
    const sim = makeDevice({
      id: "SIM-1",
      name: "iPhone 16 Pro",
      platform: "ios",
      booted: true,
    });
    const { ports } = makePorts([emu, sim]);

    const byId = await runDeviceOpen({ deviceId: "SIM-1" }, ports);
    expect(byId.device).toEqual(sim);

    const byName = await runDeviceOpen({ deviceId: "Pixel_8_API_35" }, ports);
    expect(byName.device).toEqual(emu);
  });

  it("rejects unknown or ambiguous deviceId with at most 10 known devices and discovery errors", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      makeDevice({
        id: `dev-${index}`,
        name: index < 2 ? "Duplicate Name" : `Device ${index}`,
        booted: index % 2 === 0,
      }),
    );
    const { ports } = makePorts(many, { errors: [{ message: "partial scan failed" }] });

    await expect(runDeviceOpen({ deviceId: "missing-device" }, ports)).rejects.toThrow(
      /Device "missing-device" not found\..*dev-0.*dev-9.*\(\+2 more\).*partial scan failed/,
    );

    const missingError = await runDeviceOpen({ deviceId: "missing-device" }, ports).catch(
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(missingError).not.toContain("dev-10");

    await expect(runDeviceOpen({ deviceId: "Duplicate Name" }, ports)).rejects.toThrow(
      /Multiple devices match "Duplicate Name"; pass an exact deviceId\./,
    );
  });

  it("refuses to auto-boot an unbooted physical device", async () => {
    const phone = makeDevice({
      id: "usb-serial-1",
      name: "Physical Pixel",
      booted: false,
      physical: true,
    });
    const { ports, boot } = makePorts([phone]);

    await expect(runDeviceOpen({ deviceId: "usb-serial-1" }, ports)).rejects.toThrow(
      "Physical device cannot be booted automatically; unlock and connect it first.",
    );
    expect(boot).not.toHaveBeenCalled();
  });

  it("returns leaseError without failing open when control is busy", async () => {
    const emu = makeDevice({ id: "emulator-5554", booted: true });
    const claim = vi.fn(async () => {
      throw new Error("DEVICE_CONTROL_BUSY");
    });
    const { ports, present } = makePorts([emu], { claim });

    const result = await runDeviceOpen({}, ports);

    expect(result.device).toEqual(emu);
    expect(result.leaseId).toBeUndefined();
    expect(result.leaseExpiresAt).toBeUndefined();
    expect(result.leaseError).toBe("DEVICE_CONTROL_BUSY");
    expect(present).toHaveBeenCalledTimes(1);
    expect(result.presentation).toEqual({ state: "mounted", panelId: "panel-devices-1" });
    expect(result.next).toContain("DEVICE_CONTROL_BUSY");
    expect(result.next).toContain("devices.control.claim");
  });

  it("skips lease claim when claim is false", async () => {
    const emu = makeDevice({ id: "emulator-5554", booted: true });
    const { ports, claim } = makePorts([emu]);

    const result = await runDeviceOpen({ claim: false }, ports);

    expect(claim).not.toHaveBeenCalled();
    expect(result.leaseId).toBeUndefined();
    expect(result.leaseError).toBeUndefined();
    expect(result.next).toContain("devices.control.claim");
  });

  it("handles show=false, omitted present port, unmounted panels, and present failures accurately", async () => {
    const emu = makeDevice({ id: "emulator-5554", booted: true });

    const notRequested = makePorts([emu]);
    const r1 = await runDeviceOpen({ show: false }, notRequested.ports);
    expect(notRequested.present).not.toHaveBeenCalled();
    expect(r1.presentation).toEqual({ state: "not-requested" });

    const noPresent = makePorts([emu], { present: undefined });
    const r2 = await runDeviceOpen({}, noPresent.ports);
    expect(r2.presentation).toEqual({ state: "unavailable" });

    const unmounted = makePorts([emu], {
      present: vi.fn(async () => ({
        open: true,
        panels: [
          { id: "p-browser", tab: "browser", machine: "project", mounted: true },
          { id: "p-devices", tab: "devices", machine: "project", mounted: false },
          { id: "hidden", tab: "devices", machine: "project", mounted: true, visible: false },
        ],
      })),
    });
    const r3 = await runDeviceOpen({}, unmounted.ports);
    expect(r3.presentation).toEqual({ state: "unavailable" });

    const closed = makePorts([emu], {
      present: vi.fn(async () => ({
        open: false,
        panels: [{ id: "p-devices", tab: "devices", machine: "project", mounted: true }],
      })),
    });
    const r4 = await runDeviceOpen({}, closed.ports);
    expect(r4.presentation).toEqual({ state: "unavailable" });

    const threw = makePorts([emu], {
      present: vi.fn(async () => {
        throw new Error("desktop relay offline");
      }),
    });
    const r5 = await runDeviceOpen({}, threw.ports);
    expect(r5.presentation).toEqual({ state: "unavailable", error: "desktop relay offline" });
  });
});
