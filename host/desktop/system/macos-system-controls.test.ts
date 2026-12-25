import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  MACOS_SYSTEM_JXA,
  macosSystemControl,
  readMacosSystemExtras,
  type MacosSystemPorts,
} from "./macos-system-controls";

const PORTS = "Hardware Port: Ethernet\nDevice: en5\n\nHardware Port: Wi-Fi\nDevice: en0\n";

/** A Mac whose Wi-Fi switch is `state.on`; no command leaves the test. */
function wifiMac(change: (on: boolean) => { on: boolean; text?: string }, hardware = PORTS) {
  const commands: string[][] = [];
  let on = true;
  const ports: MacosSystemPorts = {
    pause: async () => undefined,
    jxa: async () => ({ ok: true, brightnessPercent: 40 }),
    run: async (file, args) => {
      commands.push([file, ...args]);
      if (args[0] === "-listallhardwareports") return { stdout: hardware };
      if (args[0] === "-getairportpower")
        return { stdout: `Wi-Fi Power (en0): ${on ? "On" : "Off"}\n` };
      if (args[0] === "SPBluetoothDataType")
        return { stdout: '{"controller_state" : "attrib_off"}' };
      const result = change(args[2] === "on");
      on = result.on;
      return { stdout: result.text ?? "" };
    },
  };
  return { ports, commands };
}

it("switches Wi-Fi on the real adapter and reports the state it read back", async () => {
  const mac = wifiMac((on) => ({ on }));
  await expect(
    macosSystemControl({ action: "set-wifi", enabled: false }, mac.ports),
  ).resolves.toEqual({
    ok: true,
    verified: true,
    delivery: "delivered_verified",
    system: { wifiEnabled: false },
  });
  expect(mac.commands).toContainEqual(["/usr/sbin/networksetup", "-setairportpower", "en0", "off"]);
});

it("separates a refused, an unconfirmed and a missing Wi-Fi switch", async () => {
  const off = { action: "set-wifi", enabled: false } as const;
  const refused = wifiMac(() => ({ on: true, text: "You must be an administrator.\n" }));
  await expect(macosSystemControl(off, refused.ports)).resolves.toMatchObject({
    code: "wifi_denied",
    delivery: "not_delivered",
    message: "You must be an administrator.",
  });
  const stuck = wifiMac(() => ({ on: true }));
  await expect(macosSystemControl(off, stuck.ports)).resolves.toMatchObject({
    ok: false,
    code: "wifi_unconfirmed",
    delivery: "delivered_unverified",
    system: { wifiEnabled: true },
  });
  const none = wifiMac((on) => ({ on }), "Hardware Port: Ethernet\nDevice: en5\n");
  await expect(macosSystemControl(off, none.ports)).resolves.toMatchObject({
    code: "wifi_unavailable",
  });
  expect(none.commands).toHaveLength(1);
});

it("reads the switches without failing when one of them cannot be read", async () => {
  const mac = wifiMac((on) => ({ on }));
  await expect(readMacosSystemExtras(mac.ports)).resolves.toEqual({
    brightnessPercent: 40,
    wifiEnabled: true,
    bluetoothEnabled: false,
  });
  mac.ports.jxa = async () => Promise.reject(new Error("no display"));
  await expect(readMacosSystemExtras(mac.ports)).resolves.toEqual({
    wifiEnabled: true,
    bluetoothEnabled: false,
  });
});

it("sends power commands without a force option and keeps an interrupted one unknown", async () => {
  const run = vi.fn<MacosSystemPorts["run"]>(async () => ({ stdout: "" }));
  const ports = { run, jxa: async () => ({}) };
  for (const action of ["sleep", "sign-out", "restart", "shut-down"] as const)
    await expect(macosSystemControl({ action }, ports)).resolves.toEqual({
      ok: true,
      verified: false,
      delivery: "delivered_unverified",
    });
  expect(run.mock.calls.map(([file, args]) => [file, args.at(-1)])).toEqual([
    ["/usr/bin/pmset", "sleepnow"],
    ["/usr/bin/osascript", 'tell application "System Events" to log out'],
    ["/usr/bin/osascript", 'tell application "System Events" to restart'],
    ["/usr/bin/osascript", 'tell application "System Events" to shut down'],
  ]);
  run.mockRejectedValueOnce(Object.assign(new Error("x"), { code: 1, stderr: "error (-1743)" }));
  await expect(macosSystemControl({ action: "restart" }, ports)).resolves.toMatchObject({
    code: "automation_permission_missing",
    delivery: "not_delivered",
  });
  run.mockRejectedValueOnce(Object.assign(new Error("timed out"), { signal: "SIGTERM" }));
  await expect(macosSystemControl({ action: "restart" }, ports)).rejects.toThrow("timed out");
});

it("keeps an aborted Bluetooth helper unknown and names permission only as a possible cause", async () => {
  const ports = {
    run: async () => ({ stdout: "" }),
    jxa: async () => Promise.reject(Object.assign(new Error("abort"), { signal: "SIGABRT" })),
  };
  await expect(
    macosSystemControl({ action: "set-bluetooth", enabled: true }, ports),
  ).rejects.toThrow(/result is unknown.*possible cause/);
});

it.each(["ENOENT", "EACCES"])(
  "reports a command that never started as not delivered (%s)",
  async (code) => {
    const refuse = async () => Promise.reject(Object.assign(new Error("spawn"), { code }));
    const ports: MacosSystemPorts = {
      run: async (_file, args) =>
        args[0] === "-listallhardwareports" ? { stdout: PORTS } : refuse(),
      jxa: refuse,
    };
    for (const input of [
      { action: "set-brightness", level: 5 },
      { action: "set-bluetooth", enabled: true },
      { action: "lock" },
      { action: "restart" },
      { action: "set-wifi", enabled: false },
    ] as const)
      await expect(macosSystemControl(input, ports)).resolves.toMatchObject({
        ok: false,
        delivery: "not_delivered",
      });
  },
);

/** Runs the real script against a stand-in for the macOS functions it binds. */
function jxa(payload: unknown, native: Record<string, unknown>, permitted = true) {
  const screens = [7, 3];
  const context = {
    ObjC: {
      import() {},
      unwrap: (value: unknown) => value,
      deepUnwrap: (value: unknown) => value,
      bindFunction(name: string) {
        if (name !== "dlopen" && !(name in native)) throw new Error(name + " not found");
      },
    },
    Ref: () => [],
    delay() {},
    $: {
      dlopen() {},
      CGMainDisplayID: () => 3,
      NSScreen: {
        screens: {
          count: screens.length,
          objectAtIndex: (index: number) => ({
            deviceDescription: { objectForKey: () => screens[index] },
          }),
        },
      },
      NSProcessInfo: {
        processInfo: { environment: { objectForKey: () => JSON.stringify(payload) } },
      },
      NSFileManager: { defaultManager: { fileExistsAtPath: () => permitted } },
      ...native,
    },
  };
  return JSON.parse(runInNewContext(MACOS_SYSTEM_JXA + "\nrun()", context, { timeout: 1000 }));
}

it("sets the brightness of a display that macOS can control and reads it back", () => {
  const levels: Record<number, number> = { 7: 0.5 };
  const native = {
    DisplayServicesGetBrightness(id: number, ref: number[]) {
      if (!(id in levels)) return 1;
      ref[0] = levels[id];
      return 0;
    },
    DisplayServicesSetBrightness(id: number, level: number) {
      levels[id] = level;
      return 0;
    },
  };
  expect(jxa({ op: "brightness" }, native)).toEqual({ ok: true, brightnessPercent: 50 });
  expect(jxa({ op: "brightness", level: 80 }, native)).toEqual({
    ok: true,
    verified: true,
    delivery: "delivered_verified",
    brightnessPercent: 80,
  });
  expect(levels).toEqual({ 7: 0.8 });
  delete levels[7];
  expect(jxa({ op: "brightness", level: 80 }, native)).toMatchObject({
    code: "brightness_unsupported",
    delivery: "not_delivered",
  });
  expect(jxa({ op: "brightness", level: 80 }, {})).toMatchObject({
    code: "brightness_unavailable",
    delivery: "not_delivered",
  });
});

it("confirms Bluetooth and the lock screen from the state macOS reports", () => {
  let power = 1;
  const native = {
    IOBluetoothPreferenceGetControllerPowerState: () => power,
    IOBluetoothPreferenceSetControllerPowerState: (next: number) => void (power = next),
    SACLockScreenImmediate: () => 0,
    CGSessionCopyCurrentDictionary: () => ({ CGSSessionScreenIsLocked: true }),
  };
  expect(jxa({ op: "bluetooth", enabled: false }, native)).toMatchObject({
    verified: true,
    bluetoothEnabled: false,
  });
  native.IOBluetoothPreferenceSetControllerPowerState = () => undefined;
  expect(jxa({ op: "bluetooth", enabled: true }, native)).toMatchObject({
    ok: false,
    code: "bluetooth_unconfirmed",
    delivery: "delivered_unverified",
  });
  expect(jxa({ op: "lock" }, native)).toMatchObject({ ok: true, verified: true });
});

it("reaches no setter in the helper once the request was stopped", () => {
  const setter = vi.fn(() => 0);
  const native = {
    DisplayServicesGetBrightness: (_id: number, ref: number[]) => ((ref[0] = 0.5), 0),
    DisplayServicesSetBrightness: setter,
    IOBluetoothPreferenceGetControllerPowerState: () => 1,
    IOBluetoothPreferenceSetControllerPowerState: setter,
    SACLockScreenImmediate: setter,
    CGSessionCopyCurrentDictionary: () => ({}),
  };
  for (const payload of [
    { op: "brightness", level: 80 },
    { op: "bluetooth", enabled: false },
    { op: "lock" },
  ])
    expect(jxa({ ...payload, inputPermit: "/gone" }, native, false)).toMatchObject({
      ok: false,
      code: "owner_takeover",
      delivery: "not_delivered",
    });
  expect(setter).not.toHaveBeenCalled();
});

it("never reports a failure after the setter as safe to retry", () => {
  const lost = () => {
    throw new Error("lost");
  };
  expect(
    jxa(
      { op: "bluetooth", enabled: false },
      {
        IOBluetoothPreferenceSetControllerPowerState: () => undefined,
        IOBluetoothPreferenceGetControllerPowerState: lost,
      },
    ),
  ).toMatchObject({ ok: false, delivery: "delivered_unverified" });
});
