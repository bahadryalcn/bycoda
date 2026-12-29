import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { deviceCommand } from "./device-process";
import { DeviceInputRefusedError, isInputRefusal } from "./android-input-refusal";
import type { DeviceAction } from "../../src/shared/model/host-contracts/native-devices";
import { parseAndroidDisplaySize } from "./android-device-touch";
import { deviceLongPressMs, deviceOpenUrl, deviceScrollAmount } from "./device-action-values";

/** Runtime permissions behind each `permission` name. Android has no photos permission; media-library covers it. */
const ANDROID_PERMISSIONS: Record<string, string[]> = {
  camera: ["android.permission.CAMERA"],
  microphone: ["android.permission.RECORD_AUDIO"],
  contacts: ["android.permission.READ_CONTACTS", "android.permission.WRITE_CONTACTS"],
  notifications: ["android.permission.POST_NOTIFICATIONS"],
  calendar: ["android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR"],
  location: [
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_COARSE_LOCATION",
  ],
  "media-library": [
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_AUDIO",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
  ],
};
const EMULATOR_SERIAL = /^emulator-\d{1,6}$/;
const PM_FAILURE = /Exception|Operation not allowed|Unknown package|Unknown permission/i;

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SERIAL = /^[A-Za-z0-9_.:-]{1,200}$/;
const MAX_XML_BYTES = 512 * 1024;
const FONT_SCALE = {
  small: "0.85",
  default: "1.0",
  large: "1.15",
  extraLarge: "1.3",
};
export function androidSnapshotNodes(xml: string) {
  // Comments and CDATA are not actionable UIAutomator nodes.
  const markup = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  const decode = (value: string) =>
    value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-fA-F]+);/g, (entity) => {
      const known: Record<string, string> = {
        "&amp;": "&",
        "&quot;": '"',
        "&apos;": "'",
        "&lt;": "<",
        "&gt;": ">",
      };
      if (known[entity]) return known[entity];
      const hex = entity.startsWith("&#x");
      const code = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "\ufffd";
    });
  return [...markup.matchAll(/<node\s+((?:[^>"']|"[^"]*"|'[^']*')*)\s*\/?\s*>/g)].map((match) => {
    const attrs = Object.fromEntries(
      [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((attr) => [attr[1], decode(attr[2])]),
    );
    return {
      label: attrs.text || attrs["content-desc"],
      enabled: attrs.enabled !== "false",
      bounds: attrs.bounds,
      resourceId: attrs["resource-id"] || "",
      className: attrs.class || "",
      contentDescription: attrs["content-desc"] || "",
      text: attrs.text || "",
      clickable: attrs.clickable === "true",
    };
  });
}

/** adb shell joins argv into a remote shell command; quote even literal text. */
export function quoteAndroidShell(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
export function androidTextArgument(text: string) {
  if (
    typeof text !== "string" ||
    !text ||
    text.length > 4096 ||
    !/^[\x20-\x7e]+$/.test(text) ||
    text.includes("%s")
  )
    throw new Error(
      "Windows Android typing supports printable ASCII only; control characters, Unicode and literal %s are unsupported. Enter this text on the device instead.",
    );
  return quoteAndroidShell(text.replaceAll(" ", "%s"));
}
export function androidPackageTarget(app: string) {
  if (typeof app !== "string") throw new Error("Enter an Android package ID or Settings.");
  const value = app.trim();
  const target = value.toLowerCase() === "settings" ? "com.android.settings" : value;
  if (target.length > 256 || !PACKAGE.test(target))
    throw new Error("Enter an Android package ID such as com.example.app, or Settings.");
  return target;
}
function coordinate(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 20000)
    throw new Error("Invalid device coordinate");
  return String(value);
}
function successful(output: string) {
  // Older Android versions print the refusal and still exit with 0.
  if (isInputRefusal(output)) throw new DeviceInputRefusedError();
  if (/Error:|Exception:|unable to resolve Intent|does not exist/i.test(output))
    throw new Error(`Android device command failed: ${output.slice(-2000)}`);
}

/** SDK-native Windows control. No daemon or user-supplied shell program. */
export async function androidDeviceControl(
  adbPath: string,
  serial: string,
  action: DeviceAction,
  options: {
    env?: NodeJS.ProcessEnv;
    command?: typeof deviceCommand;
    authorize?: () => Promise<void>;
    track?: <T>(work: Promise<T>) => Promise<T>;
    /** Shared monotonic deadline for nested operations. */
    deadline?: number;
  } = {},
): Promise<string> {
  if (typeof serial !== "string" || !SERIAL.test(serial) || serial.startsWith("-"))
    throw new Error("Invalid Android device serial");
  const command = options.command ?? deviceCommand;
  const physical = new Set<Promise<unknown>>();
  let snapshotStarted = false;
  const deadline =
    action.type === "waitForText"
      ? Math.min(options.deadline ?? Infinity, performance.now() + (action.timeoutMs ?? 30_000))
      : options.deadline;
  const timeout = () =>
    new Error(
      "DEVICE_EXPECTATION_TIMEOUT: The expected text did not appear. Inspect the app before repeating actions.",
    );
  const remaining = () =>
    deadline === undefined ? 30_000 : Math.min(30_000, Math.floor(deadline - performance.now()));
  const bounded = async <T>(work: Promise<T>): Promise<T> => {
    if (deadline === undefined) return work;
    const ms = remaining();
    if (ms <= 0) throw timeout();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(timeout()), ms);
        }),
      ]);
      if (remaining() <= 0) throw timeout();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const run = async (args: string[], inspectErrors = true, cleanup = false) => {
    if (!cleanup) await bounded(Promise.resolve().then(() => options.authorize?.()));
    const ms = remaining();
    if (ms <= 0) throw timeout();
    const work = command(adbPath, ["-s", serial, "shell", ...args], {
      env: options.env,
      timeoutMs: ms,
    });
    if (args[0] === "uiautomator" && args[1] === "dump") snapshotStarted = true;
    physical.add(work);
    void work.then(
      () => physical.delete(work),
      () => physical.delete(work),
    );
    const output = await bounded(options.track ? options.track(work) : work);
    if (inspectErrors) successful(output);
    return output;
  };
  let data: Record<string, unknown> = { action: action.type };
  const setNightMode = async (wanted: "yes" | "no") => {
    const answer = await run(["cmd", "uimode", "night", wanted], false).catch((cause) => {
      if (/Unknown command|Can't find service|No shell command/i.test(String(cause)))
        return String(cause);
      throw cause;
    });
    // Some versions have no such command or keep their mode, and still exit with 0.
    if (!answer.includes(`Night mode: ${wanted}`))
      throw new Error(
        `DEVICE_ACTION_UNSUPPORTED: This Android version does not let a computer change its appearance. ${answer.trim().slice(0, 300)}`,
      );
  };
  switch (action.type) {
    case "home":
      await run(["input", "keyevent", "KEYCODE_HOME"]);
      break;
    case "key": {
      const keys = {
        back: "KEYCODE_BACK",
        appSwitcher: "KEYCODE_APP_SWITCH",
        backspace: "KEYCODE_DEL",
        enter: "KEYCODE_ENTER",
      };
      if (!Object.hasOwn(keys, action.key)) throw new Error("Unsupported device key");
      await run(["input", "keyevent", keys[action.key]]);
      break;
    }
    case "rotate":
      // A fixed rotation needs auto-rotate off; 0 is the natural (portrait) and 1 the landscape turn.
      await run(["settings", "put", "system", "accelerometer_rotation", "0"]);
      await run([
        "settings",
        "put",
        "system",
        "user_rotation",
        action.orientation === "portrait" ? "0" : "1",
      ]);
      break;
    case "appearance":
      if (action.mode !== "light" && action.mode !== "dark")
        throw new Error("Invalid device appearance mode");
      await setNightMode(action.mode === "dark" ? "yes" : "no");
      break;
    case "textSize":
      if (typeof action.size !== "string" || !Object.hasOwn(FONT_SCALE, action.size))
        throw new Error("Invalid device text size");
      await run(["settings", "put", "system", "font_scale", FONT_SCALE[action.size]]);
      break;
    case "press":
      await run(["input", "tap", coordinate(action.x), coordinate(action.y)]);
      break;
    case "swipe":
      await run([
        "input",
        "swipe",
        coordinate(action.x),
        coordinate(action.y),
        coordinate(action.endX),
        coordinate(action.endY),
      ]);
      break;
    case "type":
      await run(["input", "text", androidTextArgument(action.text)]);
      break;
    case "longPress": {
      // A swipe that stays on one point is the adb long press.
      const x = coordinate(action.x);
      const y = coordinate(action.y);
      await run(["input", "swipe", x, y, x, y, String(deviceLongPressMs(action.durationMs))]);
      break;
    }
    case "scroll": {
      if (!["up", "down", "left", "right"].includes(action.direction))
        throw new Error("Invalid scroll direction");
      const amount = deviceScrollAmount(action.amount) ?? 0.5;
      const display = parseAndroidDisplaySize(await run(["dumpsys", "window", "displays"], false));
      const vertical = action.direction === "up" || action.direction === "down";
      const span = vertical ? display.height : display.width;
      const cross = Math.round((vertical ? display.width : display.height) / 2);
      // The finger moves against the scroll direction: scrolling down drags upward.
      // Stay inside 5%..95% of the display so the gesture never starts on a system edge.
      const sign = action.direction === "down" || action.direction === "right" ? 1 : -1;
      const from = coordinate(Math.round(span * (0.5 + sign * amount * 0.45)));
      const to = coordinate(Math.round(span * (0.5 - sign * amount * 0.45)));
      const middle = coordinate(cross);
      const along = vertical ? [middle, from, middle, to] : [from, middle, to, middle];
      await run(["input", "swipe", ...along, "300"]);
      break;
    }
    case "openUrl": {
      const url = deviceOpenUrl(action.url);
      await run([
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-c",
        "android.intent.category.BROWSABLE",
        "-d",
        quoteAndroidShell(url),
      ]);
      data = { action: action.type };
      break;
    }
    case "permission": {
      if (!EMULATOR_SERIAL.test(serial))
        throw new Error(
          "DEVICE_ACTION_UNSUPPORTED: Permissions can be changed only on emulators, not physical devices.",
        );
      const target = androidPackageTarget(action.app);
      const names = Object.hasOwn(ANDROID_PERMISSIONS, action.permission)
        ? ANDROID_PERMISSIONS[action.permission]
        : undefined;
      if (!names)
        throw new Error(
          "DEVICE_ACTION_UNSUPPORTED: Android has no photos permission; use media-library.",
        );
      if (typeof action.grant !== "boolean") throw new Error("Invalid device permission change");
      // Names the app never declared are refused by pm; the change counts when any one applies.
      let changed = 0;
      let failure = "";
      for (const name of names) {
        const output = await run(["pm", action.grant ? "grant" : "revoke", target, name], false);
        if (PM_FAILURE.test(output)) failure = output;
        else changed++;
      }
      if (!changed) throw new Error(`Android device command failed: ${failure.slice(-2000)}`);
      data = { action: action.type, app: target, permission: action.permission, changed };
      break;
    }
    case "alert":
      throw new Error(
        "DEVICE_ACTION_UNSUPPORTED: Alerts are answered through the agent-device CLI, which Windows Android control does not use. Inspect the dialog and press its button instead.",
      );
    case "openApp": {
      const target = androidPackageTarget(action.app);
      const resolved = await run([
        "cmd",
        "package",
        "resolve-activity",
        "--brief",
        "-a",
        "android.intent.action.MAIN",
        "-c",
        "android.intent.category.LAUNCHER",
        "-p",
        target,
      ]);
      if (/\bcmd: (?:inaccessible or )?not found/.test(resolved)) {
        // Before Android 7 the app's launcher entry is started by its category instead.
        const started = await run([
          "monkey",
          "-p",
          target,
          "-c",
          "android.intent.category.LAUNCHER",
          "1",
        ]);
        if (!/Events injected: 1/.test(started))
          throw new Error("The Android package has no available launcher activity.");
        data = { action: action.type, appPackage: target };
        break;
      }
      const component = resolved.trim().split(/\r?\n/).at(-1) ?? "";
      const prefix = `${target}/`;
      if (
        !component.startsWith(prefix) ||
        !/^\.?[A-Za-z_$][A-Za-z0-9_.$]*$/.test(component.slice(prefix.length))
      )
        throw new Error("The Android package has no available launcher activity.");
      await run(["am", "start", "-W", "-n", quoteAndroidShell(component)]);
      data = { action: action.type, appPackage: target, component };
      break;
    }
    case "snapshot": {
      const path = `/data/local/tmp/bycoda-ui-${randomUUID()}.xml`;
      const ownedPath = /^\/data\/local\/tmp\/bycoda-ui-[0-9a-f-]{36}\.xml$/.test(path);
      try {
        await run(["uiautomator", "dump", "--compressed", path]);
        const xml = await run(["cat", path], false);
        if (Buffer.byteLength(xml, "utf8") > MAX_XML_BYTES)
          throw new Error("Android accessibility snapshot exceeds 512 KiB.");
        if (
          !xml.trim().startsWith("<?xml") ||
          !/<hierarchy(?:\s|>)/.test(xml) ||
          !/<\/hierarchy>\s*$/.test(xml)
        )
          throw new Error("Android accessibility snapshot returned invalid XML.");
        data = { action: action.type, xml };
      } finally {
        // An unowned path is never passed to rm; the check after this block reports it.
        if (ownedPath) {
          // Revocation must not strand the exact temporary file this operation
          // already created. Cleanup cannot issue input or choose another path.
          if (snapshotStarted && remaining() > 0 && physical.size === 0)
            await run(["rm", "-f", path], true, true);
          else if (snapshotStarted) {
            // A timed-out observer may leave adb running. Wait for this exact
            // snapshot's physical work before deleting its exact temporary file.
            const cleanup = Promise.allSettled(physical).then(async () => {
              const work = command(adbPath, ["-s", serial, "shell", "rm", "-f", path], {
                env: options.env,
                timeoutMs: 5_000,
              });
              successful(await work);
            });
            const tracked = options.track ? options.track(cleanup) : cleanup;
            void tracked.catch(() => {});
          }
        }
      }
      // Outside finally, so a failed cleanup or an earlier error is never replaced by this check.
      if (!ownedPath) throw new Error("Invalid owned Android snapshot path.");
      break;
    }
    case "pressElement": {
      const snapshot = JSON.parse(
        await androidDeviceControl(adbPath, serial, { type: "snapshot" }, options),
      );
      const nodes = androidSnapshotNodes(snapshot.data.xml).filter(
        (node) => node.enabled && node.label === action.label,
      );
      if (nodes.length !== 1)
        throw new Error(
          nodes.length
            ? "DEVICE_ELEMENT_AMBIGUOUS: Several controls have this label."
            : "DEVICE_ELEMENT_NOT_FOUND: No enabled control has this label.",
        );
      const bounds = nodes[0].bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
      if (
        !bounds ||
        Number(bounds[3]) <= Number(bounds[1]) ||
        Number(bounds[4]) <= Number(bounds[2])
      )
        throw new Error("DEVICE_ELEMENT_BOUNDS_INVALID: Inspect the selected screen.");
      await run([
        "input",
        "tap",
        coordinate(Math.round((Number(bounds[1]) + Number(bounds[3])) / 2)),
        coordinate(Math.round((Number(bounds[2]) + Number(bounds[4])) / 2)),
      ]);
      data = { action: action.type, matchedLabel: action.label };
      break;
    }
    case "waitForText": {
      for (;;) {
        const snapshot = JSON.parse(
          await androidDeviceControl(
            adbPath,
            serial,
            { type: "snapshot" },
            { ...options, deadline },
          ),
        );
        if (
          androidSnapshotNodes(snapshot.data.xml).some((node) => node.label?.includes(action.text))
        ) {
          data = { action: action.type, matchedText: action.text };
          break;
        }
        if (remaining() <= 0) throw timeout();
        await bounded(new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining()))));
      }
      break;
    }
    default:
      throw new Error("Unsupported device action");
  }
  await bounded(Promise.resolve().then(() => options.authorize?.()));
  return JSON.stringify({ success: true, data });
}
