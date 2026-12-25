import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { beforeDispatch } from "../desktop-not-delivered";
import {
  commandRefused,
  neverStarted,
  systemFailure,
  type ByPilotSystemInput,
  type ByPilotSystemResult,
  type ByPilotSystemStatus,
} from "./system-control";

export type MacosSystemPorts = {
  run(file: string, args: string[]): Promise<{ stdout: string; stderr?: string }>;
  /** Runs a constant JXA script with a JSON payload in its environment. */
  jxa(payload: unknown, script: string): Promise<unknown>;
  /** Rechecks Stop and the live approval; called right before each command with an effect. */
  confirm?(): Promise<void>;
  pause?(ms: number): Promise<unknown>;
};

/**
 * Settings without a system command. `dlopen` reaches the same functions the menu bar uses:
 * DisplayServices drives built-in and Apple displays on both Apple silicon and Intel, IOBluetooth
 * holds the Bluetooth switch and login.framework the lock screen. Never interpolated.
 */
export const MACOS_SYSTEM_JXA = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
ObjC.bindFunction("dlopen", ["void *", ["char *", "int"]]);

function bind(library, functions) {
  $.dlopen(library, 9);
  for (var name in functions) ObjC.bindFunction(name, functions[name]);
}
var inputPermit, attempted = false;
// Call right before a setter. The Host removes this directory on Stop.
function stopped() {
  if (inputPermit && !$.NSFileManager.defaultManager.fileExistsAtPath(inputPermit)) return true;
  attempted = true;
  return false;
}
var STOPPED = { ok: false, verified: false, delivery: "not_delivered", code: "owner_takeover", message: "The change was stopped before it was sent." };
function fail(code, message) {
  return { ok: false, verified: false, delivery: "not_delivered", code: code, message: message };
}
function displayIds() {
  var main = Number($.CGMainDisplayID());
  var screens = $.NSScreen.screens;
  var ids = [];
  for (var i = 0; i < screens.count; i++) {
    ids.push(Number(ObjC.unwrap(screens.objectAtIndex(i).deviceDescription.objectForKey("NSScreenNumber"))));
  }
  return ids.sort(function (a, b) { return (b === main) - (a === main); });
}
function readBrightness(id) {
  var value = Ref();
  if ($.DisplayServicesGetBrightness(id, value) !== 0) return null;
  var level = Number(value[0]);
  return level >= 0 && level <= 1 ? Math.round(level * 100) : null;
}
function brightness(level) {
  bind("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", {
    DisplayServicesGetBrightness: ["int", ["unsigned int", "float *"]],
    DisplayServicesSetBrightness: ["int", ["unsigned int", "float"]],
  });
  var id = displayIds().filter(function (each) { return readBrightness(each) !== null; })[0];
  if (id === undefined) {
    return fail("brightness_unsupported", "No connected display lets macOS control its brightness. Built-in and Apple displays do; other monitors need their own buttons.");
  }
  if (level === undefined) return { ok: true, brightnessPercent: readBrightness(id) };
  if (stopped()) return STOPPED;
  var status = $.DisplayServicesSetBrightness(id, level / 100);
  if (status !== 0) return fail("brightness_failed", "macOS refused the brightness change (error " + status + ").");
  delay(0.3);
  var actual = readBrightness(id);
  var verified = actual !== null && Math.abs(actual - level) <= 2;
  var result = { ok: true, verified: verified, delivery: verified ? "delivered_verified" : "delivered_unverified" };
  if (actual !== null) result.brightnessPercent = actual;
  return result;
}
function bluetooth(enabled) {
  bind("/System/Library/Frameworks/IOBluetooth.framework/IOBluetooth", {
    IOBluetoothPreferenceGetControllerPowerState: ["int", []],
    IOBluetoothPreferenceSetControllerPowerState: ["void", ["int"]],
  });
  if (stopped()) return STOPPED;
  $.IOBluetoothPreferenceSetControllerPowerState(enabled ? 1 : 0);
  var on;
  for (var i = 0; i < 20; i++) {
    delay(0.25);
    on = $.IOBluetoothPreferenceGetControllerPowerState() === 1;
    if (on === enabled) return { ok: true, verified: true, delivery: "delivered_verified", bluetoothEnabled: on };
  }
  return { ok: false, verified: false, delivery: "delivered_unverified", code: "bluetooth_unconfirmed", message: "Bluetooth did not report the requested state. Check that bycoda may use Bluetooth in Privacy settings.", bluetoothEnabled: on };
}
function lock() {
  bind("/System/Library/PrivateFrameworks/login.framework/login", { SACLockScreenImmediate: ["int", []] });
  if (stopped()) return STOPPED;
  $.SACLockScreenImmediate();
  for (var i = 0; i < 8; i++) {
    delay(0.25);
    var session = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary());
    if (session && session.CGSSessionScreenIsLocked) return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  return { ok: true, verified: false, delivery: "delivered_unverified" };
}
function run() {
  var payload = JSON.parse(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("BYPILOT_PAYLOAD")));
  inputPermit = payload.inputPermit;
  try {
    if (payload.op === "brightness") return JSON.stringify(brightness(payload.level));
    if (payload.op === "bluetooth") return JSON.stringify(bluetooth(payload.enabled));
    if (payload.op === "lock") return JSON.stringify(lock());
    return JSON.stringify(fail("unknown_op", "Unsupported system operation."));
  } catch (error) {
    if (attempted) return JSON.stringify({ ok: false, verified: false, delivery: "delivered_unverified", code: payload.op + "_unconfirmed", message: "macOS did not confirm the change." });
    // A function this macOS version does not have throws here, before it has any effect.
    return JSON.stringify(fail(payload.op + "_unavailable", "This macOS version does not offer the control: " + String(error && error.message ? error.message : error)));
  }
}
`;

const JxaResultSchema = z.object({
  ok: z.boolean(),
  verified: z.boolean().optional(),
  delivery: z.enum(["delivered_verified", "delivered_unverified", "not_delivered"]).optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  brightnessPercent: z.number().int().min(0).max(100).optional(),
  bluetoothEnabled: z.boolean().optional(),
});

/** System Events asks every app to quit, so one with unsaved work can hold or cancel it. */
const POWER_COMMANDS = {
  sleep: ["/usr/bin/pmset", "sleepnow"],
  "sign-out": ["/usr/bin/osascript", "-e", 'tell application "System Events" to log out'],
  restart: ["/usr/bin/osascript", "-e", 'tell application "System Events" to restart'],
  "shut-down": ["/usr/bin/osascript", "-e", 'tell application "System Events" to shut down'],
} as const;

const NETWORKSETUP = "/usr/sbin/networksetup";

async function wifiDevice(ports: MacosSystemPorts): Promise<string | undefined> {
  const { stdout } = await ports.run(NETWORKSETUP, ["-listallhardwareports"]);
  return stdout.match(/Hardware Port: (?:Wi-Fi|AirPort)\r?\nDevice: (en\d{1,3})\b/)?.[1];
}

async function readWifi(ports: MacosSystemPorts, device: string): Promise<boolean | undefined> {
  const { stdout } = await ports.run(NETWORKSETUP, ["-getairportpower", device]);
  const state = stdout.match(/:\s*(On|Off)\s*$/i)?.[1].toLowerCase();
  return state === undefined ? undefined : state === "on";
}

async function setWifi(enabled: boolean, ports: MacosSystemPorts): Promise<ByPilotSystemResult> {
  const device = await beforeDispatch(() => wifiDevice(ports));
  if (!device) return systemFailure("wifi_unavailable", "This Mac has no Wi-Fi adapter.");
  await ports.confirm?.();
  // networksetup reports a refusal as text and still exits with 0.
  const args = ["-setairportpower", device, enabled ? "on" : "off"];
  const sent = await ports.run(NETWORKSETUP, args).catch((error: unknown) => {
    if (neverStarted(error)) return undefined;
    throw error;
  });
  if (!sent) return systemFailure("wifi_command_missing", "macOS could not start networksetup.");
  const refusal = sent.stdout.trim().slice(0, 200);
  const pause = ports.pause ?? delay;
  let state: boolean | undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    state = await readWifi(ports, device).catch(() => undefined);
    if (state === enabled) break;
    if (refusal) return systemFailure("wifi_denied", refusal);
    await pause(250);
  }
  const system = state === undefined ? {} : { system: { wifiEnabled: state } };
  if (state === enabled)
    return { ok: true, verified: true, delivery: "delivered_verified", ...system };
  return {
    ok: false,
    verified: false,
    delivery: "delivered_unverified",
    code: "wifi_unconfirmed",
    message: "Wi-Fi did not report the requested state.",
    ...system,
  };
}

async function runJxa(payload: Record<string, unknown>, ports: MacosSystemPorts) {
  const { brightnessPercent, bluetoothEnabled, ...result } = JxaResultSchema.parse(
    await ports.jxa(payload, MACOS_SYSTEM_JXA),
  );
  const system: ByPilotSystemStatus = {
    ...(brightnessPercent !== undefined ? { brightnessPercent } : {}),
    ...(bluetoothEnabled !== undefined ? { bluetoothEnabled } : {}),
  };
  return {
    ...result,
    verified: result.verified ?? result.ok,
    ...(Object.keys(system).length ? { system } : {}),
  } satisfies ByPilotSystemResult;
}

async function changeWithJxa(payload: Record<string, unknown>, ports: MacosSystemPorts) {
  await ports.confirm?.();
  try {
    return await runJxa(payload, ports);
  } catch (error) {
    if (!neverStarted(error)) throw error;
    return systemFailure("system_helper_missing", "macOS could not start its script runner.");
  }
}

/** One system change that the volume commands of the engine do not cover. */
export async function macosSystemControl(
  input: ByPilotSystemInput,
  ports: MacosSystemPorts,
): Promise<ByPilotSystemResult> {
  switch (input.action) {
    case "set-wifi":
      return setWifi(input.enabled!, ports);
    case "set-brightness":
      return changeWithJxa({ op: "brightness", level: input.level }, ports);
    case "lock":
      return changeWithJxa({ op: "lock" }, ports);
    case "set-bluetooth":
      try {
        return await changeWithJxa({ op: "bluetooth", enabled: input.enabled }, ports);
      } catch (error) {
        // macOS aborts a process that may not use Bluetooth, but an abort has other causes too.
        if ((error as { signal?: unknown }).signal !== "SIGABRT") throw error;
        throw new Error(
          "The Bluetooth helper ended before it answered, so the result is unknown. One possible cause is that Bycoda may not use Bluetooth in Privacy settings.",
          { cause: error },
        );
      }
    case "sleep":
    case "sign-out":
    case "restart":
    case "shut-down": {
      const [file, ...args] = POWER_COMMANDS[input.action];
      await ports.confirm?.();
      try {
        await ports.run(file, args);
        return { ok: true, verified: false, delivery: "delivered_unverified" };
      } catch (error) {
        if (!commandRefused(error)) throw error;
        const { stderr } = error as { stderr?: unknown };
        const detail = typeof stderr === "string" ? stderr.trim().slice(0, 200) : "";
        if (detail.includes("-1743"))
          return systemFailure(
            "automation_permission_missing",
            "Allow bycoda to control System Events in Privacy settings, Automation.",
          );
        return systemFailure(
          `${input.action.replaceAll("-", "_")}_failed`,
          detail || "macOS refused the request.",
        );
      }
    }
    default:
      throw new Error(`Unsupported system action: ${input.action}`);
  }
}

/** Best effort: a value this Mac does not report stays out. None of these reads asks for access. */
export async function readMacosSystemExtras(ports: MacosSystemPorts): Promise<ByPilotSystemStatus> {
  const [display, wifi, bluetooth] = await Promise.allSettled([
    runJxa({ op: "brightness" }, ports),
    wifiDevice(ports).then((device) => (device ? readWifi(ports, device) : undefined)),
    ports.run("/usr/sbin/system_profiler", ["SPBluetoothDataType", "-json"]),
  ]);
  const status: ByPilotSystemStatus = {};
  if (display.status === "fulfilled") Object.assign(status, display.value.system);
  if (wifi.status === "fulfilled" && wifi.value !== undefined) status.wifiEnabled = wifi.value;
  const controller =
    bluetooth.status === "fulfilled" &&
    bluetooth.value.stdout.match(/"controller_state"\s*:\s*"attrib_(on|off)"/)?.[1];
  if (controller) status.bluetoothEnabled = controller === "on";
  return status;
}
