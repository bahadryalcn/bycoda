import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DeviceHost, deviceActionArgs } from "./device-host";
import { androidDeviceControl } from "./android-device-control";
import * as processes from "./device-process";
import {
  DEVICE_ACTIONS_V2_CAPABILITY,
  DeviceActionSchema,
  type DeviceAction,
} from "../../src/shared/model/host-contracts/native-devices";
import { validateConversationTool } from "../conversation/conversation-tools";

afterEach(() => vi.restoreAllMocks());

const ADB = (serial: string, ...rest: string[]) => ["-s", serial, "shell", ...rest];
const EMULATOR = "emulator-5554";
const field = (id: string, enabled = true) =>
  `<?xml version="1.0"?><hierarchy><node text="Email" resource-id="${id}" class="android.widget.EditText" enabled="${enabled}" clickable="true" bounds="[10,20][110,70]" /></hierarchy>`;

function validate(action: unknown) {
  return validateConversationTool("devices.action", {
    deviceId: "phone",
    leaseId: "lease",
    requestId: "request",
    action,
  });
}

describe("agent-device argument mapping for the v2 actions", () => {
  it("advertises one capability for the new action types", () => {
    expect(DEVICE_ACTIONS_V2_CAPABILITY).toBe("devices.actions.v2");
  });
  it("maps each new action to the pinned CLI forms", () => {
    expect(deviceActionArgs({ type: "openUrl", url: "myapp://home?id=1" })).toEqual([
      "open",
      "myapp://home?id=1",
    ]);
    expect(deviceActionArgs({ type: "alert", decision: "accept" })).toEqual(["alert", "accept"]);
    expect(deviceActionArgs({ type: "alert", decision: "dismiss" })).toEqual(["alert", "dismiss"]);
    expect(deviceActionArgs({ type: "longPress", x: 10, y: 20 })).toEqual([
      "longpress",
      "10",
      "20",
      "800",
    ]);
    expect(deviceActionArgs({ type: "longPress", x: 10, y: 20, durationMs: 100 })).toEqual([
      "longpress",
      "10",
      "20",
      "100",
    ]);
    expect(deviceActionArgs({ type: "scroll", direction: "down" })).toEqual(["scroll", "down"]);
    expect(deviceActionArgs({ type: "scroll", direction: "left", amount: 0.25 })).toEqual([
      "scroll",
      "left",
      "0.25",
    ]);
    expect(
      deviceActionArgs(
        { type: "permission", app: "com.example.app", permission: "camera", grant: true },
        "android",
      ),
    ).toEqual(["settings", "permission", "grant", "camera", "--app", "com.example.app"]);
    expect(
      deviceActionArgs(
        { type: "permission", app: "com.example-app.Main", permission: "location", grant: false },
        "ios",
      ),
    ).toEqual(["settings", "permission", "deny", "location", "--app", "com.example-app.Main"]);
  });
  it("refuses unsafe URLs, schemes and malformed values before any process starts", () => {
    for (const url of [
      "intent://scan/#Intent;scheme=zxing;end",
      "INTENT:#Intent;end",
      "file:///sdcard/a.txt",
      "content://com.android.contacts/contacts",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<b>x</b>",
      "no-scheme.example.com",
      "https://example.com/a b",
      "https://example.com/\nx",
      "https://example.com/\u0000",
      "-https://example.com",
      "",
      `https://example.com/${"a".repeat(2048)}`,
    ])
      expect(() => deviceActionArgs({ type: "openUrl", url }), url).toThrow();
    expect(() => deviceActionArgs({ type: "openUrl", url: "intent:#x" })).toThrow(
      "DEVICE_URL_SCHEME_REFUSED",
    );
    for (const action of [
      { type: "alert", decision: "--help" },
      { type: "permission", app: "Camera", permission: "camera", grant: true },
      { type: "permission", app: "com.example.app", permission: "--all", grant: true },
      { type: "permission", app: "com.example.app", permission: "camera", grant: "yes" },
      { type: "permission", app: "com.example.app", permission: "photos", grant: true },
      { type: "longPress", x: 1, y: 2, durationMs: 99 },
      { type: "longPress", x: 1, y: 2, durationMs: 5001 },
      { type: "longPress", x: 1.5, y: 2 },
      { type: "scroll", direction: "sideways" },
      { type: "scroll", direction: "up", amount: 0.05 },
      { type: "scroll", direction: "up", amount: 1.01 },
      { type: "scroll", direction: "up", amount: Number.NaN },
      { type: "fill", inspectionId: "a", nodeId: "0", text: "" },
      { type: "fill", inspectionId: "a", nodeId: "0", text: "--help" },
      { type: "fill", inspectionId: "a", nodeId: "0", text: "x\0y" },
      { type: "fill", inspectionId: "a b", nodeId: "0", text: "x" },
      { type: "fill", inspectionId: "a", nodeId: "x", text: "x" },
    ] as unknown as DeviceAction[])
      expect(() => deviceActionArgs(action, "android"), JSON.stringify(action)).toThrow();
  });
});

describe("the strict contract and agent schema agree", () => {
  const accepted: DeviceAction[] = [
    { type: "key", key: "back" },
    { type: "key", key: "appSwitcher" },
    { type: "rotate", orientation: "portrait" },
    { type: "rotate", orientation: "landscape" },
    { type: "openUrl", url: "https://example.com/a?b=c" },
    { type: "openUrl", url: "exp://192.168.1.2:8081" },
    { type: "alert", decision: "accept" },
    { type: "permission", app: "com.example.app", permission: "notifications", grant: false },
    { type: "longPress", x: 0, y: 20000 },
    { type: "longPress", x: 1, y: 2, durationMs: 5000 },
    { type: "scroll", direction: "right", amount: 1 },
    { type: "fill", inspectionId: "inspection", nodeId: "3", text: "hello" },
  ];
  const rejected = [
    { type: "openUrl", url: "intent://x#Intent;end" },
    { type: "openUrl", url: "FILE:///etc/passwd" },
    { type: "openUrl", url: "javascript:void(0)" },
    { type: "openUrl", url: "data:text/plain,hi" },
    { type: "openUrl", url: "content://media/external" },
    { type: "openUrl", url: "https://x.example/ y" },
    { type: "openUrl", url: "x".repeat(2049) },
    { type: "alert", decision: "later" },
    { type: "permission", app: "com.example.app", permission: "sms", grant: true },
    { type: "permission", app: "bad app", permission: "camera", grant: true },
    { type: "permission", app: "com.example.app", permission: "camera" },
    { type: "longPress", x: 1, y: 2, durationMs: 99 },
    { type: "longPress", x: 1, y: 2, durationMs: 5001 },
    { type: "scroll", direction: "up", amount: 0.09 },
    { type: "scroll", direction: "up", amount: 1.1 },
    { type: "scroll", direction: "diagonal" },
    { type: "fill", inspectionId: "i", nodeId: "0", text: "-flag" },
    { type: "fill", inspectionId: "i", nodeId: "0" },
    { type: "key", key: "volume" },
    { type: "rotate", orientation: "landscape-left" },
    { type: "openUrl", url: "https://example.com", extra: true },
  ];
  for (const action of accepted)
    it(`accepts ${action.type} in both schemas`, () => {
      expect(DeviceActionSchema.safeParse(action).success).toBe(true);
      expect(() => validate(action)).not.toThrow();
    });
  for (const action of rejected)
    it(`rejects ${JSON.stringify(action).slice(0, 70)} in the agent schema`, () => {
      expect(() => validate(action)).toThrow();
    });
  it("keeps the strict contract closed to unknown fields and out-of-range values", () => {
    for (const action of [
      { type: "openUrl", url: "https://example.com", extra: 1 },
      { type: "longPress", x: 1, y: 2, durationMs: 99 },
      { type: "scroll", direction: "up", amount: 2 },
      { type: "permission", app: "a.b", permission: "sms", grant: true },
      { type: "alert", decision: "later" },
    ])
      expect(DeviceActionSchema.safeParse(action).success).toBe(false);
  });
});

describe("Windows Android adb forms", () => {
  async function run(action: DeviceAction, serial = EMULATOR, output = "") {
    const command = vi.fn<typeof processes.deviceCommand>().mockResolvedValue(output);
    const result = await androidDeviceControl("adb.exe", serial, action, { command });
    return { command, result };
  }
  it("opens a URL as a quoted browsable VIEW intent so shell characters stay data", async () => {
    const url = "https://example.com/a?x=1&y=$(id);'q'";
    const { command } = await run({ type: "openUrl", url });
    expect(command.mock.calls.map((call) => call[1])).toEqual([
      ADB(
        EMULATOR,
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-c",
        "android.intent.category.BROWSABLE",
        "-d",
        `'https://example.com/a?x=1&y=$(id);'\\''q'\\'''`,
      ),
    ]);
  });
  it("refuses denied schemes without starting adb", async () => {
    for (const url of ["intent:#Intent;end", "file:///sdcard/x", "javascript:1", "data:,x"]) {
      const command = vi.fn<typeof processes.deviceCommand>().mockResolvedValue("");
      await expect(
        androidDeviceControl("adb.exe", EMULATOR, { type: "openUrl", url }, { command }),
      ).rejects.toThrow("DEVICE_URL_SCHEME_REFUSED");
      expect(command).not.toHaveBeenCalled();
    }
  });
  it("reports an unresolved link as a failure", async () => {
    await expect(
      run(
        { type: "openUrl", url: "nothing://x" },
        EMULATOR,
        "Error: Activity not started, unable to resolve Intent",
      ),
    ).rejects.toThrow("Android device command failed");
  });
  it("long-presses as a stationary swipe with the requested or default duration", async () => {
    const first = await run({ type: "longPress", x: 5, y: 6 });
    expect(first.command.mock.calls[0][1]).toEqual(
      ADB(EMULATOR, "input", "swipe", "5", "6", "5", "6", "800"),
    );
    const second = await run({ type: "longPress", x: 5, y: 6, durationMs: 1500 });
    expect(second.command.mock.calls[0][1]).toEqual(
      ADB(EMULATOR, "input", "swipe", "5", "6", "5", "6", "1500"),
    );
  });
  it("scrolls against the finger direction inside the rotated display of display 0", async () => {
    const dump =
      "Display: mDisplayId=0 rootTasks=1\n init=1080x2400 420dpi cur=1080x2400 app=1080x2337";
    const down = await run({ type: "scroll", direction: "down", amount: 1 }, EMULATOR, dump);
    expect(down.command.mock.calls.map((call) => call[1])).toEqual([
      ADB(EMULATOR, "dumpsys", "window", "displays"),
      ADB(EMULATOR, "input", "swipe", "540", "2280", "540", "120", "300"),
    ]);
    const right = await run({ type: "scroll", direction: "right" }, EMULATOR, dump);
    expect(right.command.mock.calls[1][1]).toEqual(
      ADB(EMULATOR, "input", "swipe", "783", "1200", "297", "1200", "300"),
    );
    const up = await run({ type: "scroll", direction: "up", amount: 1 }, EMULATOR, dump);
    expect(up.command.mock.calls[1][1]).toEqual(
      ADB(EMULATOR, "input", "swipe", "540", "120", "540", "2280", "300"),
    );
    await expect(run({ type: "scroll", direction: "up" }, EMULATOR, "nothing")).rejects.toThrow(
      "DEVICE_TOUCH_DISPLAY_UNKNOWN",
    );
  });
  it("changes permissions with pm on emulators only and counts a partly declared group", async () => {
    const granted = await run({
      type: "permission",
      app: "com.example.app",
      permission: "location",
      grant: true,
    });
    expect(granted.command.mock.calls.map((call) => call[1])).toEqual([
      ADB(EMULATOR, "pm", "grant", "com.example.app", "android.permission.ACCESS_FINE_LOCATION"),
      ADB(EMULATOR, "pm", "grant", "com.example.app", "android.permission.ACCESS_COARSE_LOCATION"),
    ]);
    const command = vi
      .fn<typeof processes.deviceCommand>()
      .mockResolvedValueOnce("java.lang.SecurityException: Package has not requested permission")
      .mockResolvedValueOnce("");
    await expect(
      androidDeviceControl(
        "adb.exe",
        EMULATOR,
        { type: "permission", app: "com.example.app", permission: "contacts", grant: false },
        { command },
      ),
    ).resolves.toContain('"changed":1');
    expect(command.mock.calls[0][1].slice(3, 4)).toEqual(["pm"]);
    expect(command.mock.calls[0][1].slice(4, 5)).toEqual(["revoke"]);
    const none = vi
      .fn<typeof processes.deviceCommand>()
      .mockResolvedValue("Exception occurred while executing 'grant': Unknown package");
    await expect(
      androidDeviceControl(
        "adb.exe",
        EMULATOR,
        { type: "permission", app: "com.example.app", permission: "camera", grant: true },
        { command: none },
      ),
    ).rejects.toThrow("Android device command failed");
  });
  it("refuses physical devices, app names, photos and shell-shaped packages", async () => {
    const command = vi.fn<typeof processes.deviceCommand>().mockResolvedValue("");
    const attempt = (serial: string, app: string, permission: string) =>
      androidDeviceControl(
        "adb.exe",
        serial,
        { type: "permission", app, permission, grant: true } as DeviceAction,
        { command },
      );
    await expect(attempt("R5CT123ABCD", "com.example.app", "camera")).rejects.toThrow(
      "DEVICE_ACTION_UNSUPPORTED",
    );
    await expect(attempt(EMULATOR, "Camera", "camera")).rejects.toThrow("package ID");
    await expect(attempt(EMULATOR, "com.example.app; rm -rf /", "camera")).rejects.toThrow();
    await expect(attempt(EMULATOR, "com.example.app", "photos")).rejects.toThrow(
      "DEVICE_ACTION_UNSUPPORTED",
    );
    await expect(attempt(EMULATOR, "com.example.app", "sms")).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
  });
  it("refuses alerts explicitly instead of pretending", async () => {
    const command = vi.fn<typeof processes.deviceCommand>().mockResolvedValue("");
    await expect(
      androidDeviceControl("adb.exe", EMULATOR, { type: "alert", decision: "accept" }, { command }),
    ).rejects.toThrow("DEVICE_ACTION_UNSUPPORTED");
    expect(command).not.toHaveBeenCalled();
  });
});

function windowsHost(xml: () => string) {
  const host = new DeviceHost("/unused", { platform: "win32", env: {} });
  const internal = host as unknown as {
    device(id: string): Promise<unknown>;
    installed(): Promise<boolean>;
    androidBinary(): string;
    captureFrame(): Promise<unknown>;
  };
  vi.spyOn(internal, "device").mockImplementation(async (id: string) => ({
    id,
    name: id,
    platform: "android",
    version: "fixture",
    booted: true,
    physical: false,
  }));
  vi.spyOn(internal, "installed").mockResolvedValue(true);
  vi.spyOn(internal, "androidBinary").mockReturnValue("adb.exe");
  vi.spyOn(internal, "captureFrame").mockResolvedValue({
    mime: "image/png",
    base64: "",
    capturedAt: "2026-01-01T00:00:00.000Z",
  });
  const command = vi
    .spyOn(processes, "deviceCommand")
    .mockImplementation(async (_exe, args) => (args.includes("cat") ? xml() : ""));
  return { host, command };
}
const taps = (command: ReturnType<typeof windowsHost>["command"]) =>
  command.mock.calls.filter(([, args]) => args.includes("tap")).map(([, args]) => args.slice(-2));
const typed = (command: ReturnType<typeof windowsHost>["command"]) =>
  command.mock.calls.filter(([, args]) => args.includes("text")).map(([, args]) => args.at(-1));

describe("fill", () => {
  it("taps the inspected field's centre, then types at the caret", async () => {
    const { host, command } = windowsHost(() => field("app:id/email"));
    const inspection = await host.inspect(EMULATOR, "scope");
    await host.action(
      EMULATOR,
      {
        type: "fill",
        inspectionId: inspection.inspectionId,
        nodeId: inspection.nodes[0].id,
        text: "a b",
      },
      undefined,
      "scope",
    );
    expect(taps(command)).toEqual([["60", "45"]]);
    expect(typed(command)).toEqual(["'a%sb'"]);
    const order = command.mock.calls.map(([, args]) =>
      args.includes("tap") ? "tap" : args.includes("text") ? "text" : "other",
    );
    expect(order.indexOf("tap")).toBeLessThan(order.indexOf("text"));
    await host.dispose();
  });
  it("refuses a changed screen, a foreign scope, a reused inspection and a disabled node", async () => {
    let id = "app:id/email";
    let enabled = true;
    const { host, command } = windowsHost(() => field(id, enabled));
    const fill = (inspectionId: string, scope = "scope", nodeId = "0") =>
      host.action(
        EMULATOR,
        { type: "fill", inspectionId, nodeId, text: "hello" },
        undefined,
        scope,
      );
    const first = await host.inspect(EMULATOR, "scope");
    id = "app:id/other";
    await expect(fill(first.inspectionId)).rejects.toThrow("DEVICE_INSPECTION_STALE");
    id = "app:id/email";
    const second = await host.inspect(EMULATOR, "scope");
    await expect(fill(second.inspectionId, "another-scope")).rejects.toThrow(
      "DEVICE_INSPECTION_STALE",
    );
    await expect(fill("missing")).rejects.toThrow("DEVICE_INSPECTION_STALE");
    expect(taps(command)).toEqual([]);
    expect(typed(command)).toEqual([]);
    await fill(second.inspectionId);
    expect(taps(command)).toHaveLength(1);
    await expect(fill(second.inspectionId)).rejects.toThrow("DEVICE_INSPECTION_STALE");
    enabled = false;
    const disabled = await host.inspect(EMULATOR, "scope");
    await expect(fill(disabled.inspectionId)).rejects.toThrow("DEVICE_NODE_NOT_ACTIONABLE");
    expect(taps(command)).toHaveLength(1);
    expect(typed(command)).toHaveLength(1);
    await host.dispose();
  });
  it("rejects text this platform cannot type before the field is tapped", async () => {
    const { host, command } = windowsHost(() => field("app:id/email"));
    const inspection = await host.inspect(EMULATOR, "scope");
    await expect(
      host.action(
        EMULATOR,
        { type: "fill", inspectionId: inspection.inspectionId, nodeId: "0", text: "héllo" },
        undefined,
        "scope",
      ),
    ).rejects.toThrow("printable ASCII");
    expect(taps(command)).toEqual([]);
    await host.dispose();
  });
  it("invalidates earlier inspections after any other new action", async () => {
    const { host, command } = windowsHost(() => field("app:id/email"));
    const inspection = await host.inspect(EMULATOR, "scope");
    await host
      .action(EMULATOR, { type: "scroll", direction: "down" }, undefined, "scope")
      .catch(() => {});
    await expect(
      host.action(
        EMULATOR,
        { type: "fill", inspectionId: inspection.inspectionId, nodeId: "0", text: "x" },
        undefined,
        "scope",
      ),
    ).rejects.toThrow("DEVICE_INSPECTION_STALE");
    expect(taps(command)).toEqual([]);
    await host.dispose();
  });
});

describe("agent-device sessions on a Mac simulator", () => {
  const directories: string[] = [];
  afterEach(async () => {
    for (const directory of directories.splice(0)) {
      expect(resolve(directory).startsWith(resolve(tmpdir()) + sep)).toBe(true);
      await rm(directory, { recursive: true, force: true });
    }
  });
  function macHost(physical = false) {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-device-actions-"));
    directories.push(directory);
    const host = new DeviceHost(directory, { platform: "darwin", env: {} });
    const internal = host as unknown as {
      device(id: string): Promise<unknown>;
      installed(): Promise<boolean>;
      agentTargets: Map<string, string>;
    };
    vi.spyOn(internal, "device").mockResolvedValue({
      id: "sim",
      name: "sim",
      platform: "ios",
      version: "fixture",
      booted: true,
      physical,
    });
    vi.spyOn(internal, "installed").mockResolvedValue(true);
    const command = vi.spyOn(processes, "deviceCommand").mockImplementation(async (_exe, args) => {
      if (args[1] === "session")
        return JSON.stringify({
          success: true,
          data: { sessions: [{ name: "bycoda-ios-sim", platform: "ios", id: "sim" }] },
        });
      return JSON.stringify({ success: true, data: {} });
    });
    return { host, internal, command };
  }
  const cli = (command: ReturnType<typeof macHost>["command"]) =>
    command.mock.calls.map(([, args]) => args.slice(1));
  const selector = ["--platform", "ios", "--udid", "sim", "--session", "bycoda-ios-sim", "--json"];

  it("opens a URL in the session and forgets the remembered app target", async () => {
    const { host, internal, command } = macHost();
    internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
    await host.action("sim", { type: "openUrl", url: "myapp://settings" });
    expect(cli(command)).toEqual([
      ["session", "list", "--json"],
      ["open", "myapp://settings", ...selector],
    ]);
    expect(internal.agentTargets.has("bycoda-ios-sim")).toBe(false);
    // Without a known app, iOS input asks for openApp first and sends nothing.
    command.mockClear();
    await expect(host.action("sim", { type: "press", x: 1, y: 2 })).rejects.toThrow(
      "Open an app before controlling",
    );
    expect(cli(command).every((args) => args[0] === "session")).toBe(true);
    await host.dispose();
  });
  it("answers an alert, rotates and presses a key after a deep link without an app target", async () => {
    const { host, internal, command } = macHost();
    internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
    await host.action("sim", { type: "openUrl", url: "myapp://settings" });
    command.mockClear();
    await host.action("sim", { type: "alert", decision: "accept" });
    await host.action("sim", { type: "rotate", orientation: "landscape" });
    await host.action("sim", { type: "key", key: "appSwitcher" });
    expect(cli(command).map((args) => args[0])).toEqual([
      "session",
      "alert",
      "session",
      "orientation",
      "session",
      "app-switcher",
    ]);
    expect(internal.agentTargets.has("bycoda-ios-sim")).toBe(false);
    await host.dispose();
  });
  it("sends alert, long press and scroll through the session", async () => {
    const { host, internal, command } = macHost();
    internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
    await host.action("sim", { type: "alert", decision: "dismiss" });
    await host.action("sim", { type: "longPress", x: 3, y: 4, durationMs: 400 });
    await host.action("sim", { type: "scroll", direction: "up", amount: 0.5 });
    expect(cli(command).filter((args) => args[0] !== "session")).toEqual([
      ["alert", "dismiss", ...selector],
      ["longpress", "3", "4", "400", ...selector],
      ["scroll", "up", "0.5", ...selector],
    ]);
    await host.dispose();
  });
  it("maps panel frame pixels to simulator points in either orientation", async () => {
    const { host, internal, command } = macHost();
    internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
    const agent = command.getMockImplementation()!;
    command.mockImplementation(async (exe, args, options) => {
      if (exe === "/usr/bin/xcrun" && args[2] === "devices")
        return JSON.stringify({
          devices: {
            "com.apple.CoreSimulator.SimRuntime.iOS-18-0": [
              { udid: "sim", deviceTypeIdentifier: "phone" },
            ],
          },
        });
      if (exe === "/usr/bin/xcrun")
        return JSON.stringify({
          devicetypes: [{ identifier: "phone", bundlePath: "/Profiles/Phone.simdevicetype" }],
        });
      if (exe === "/usr/bin/plutil")
        return JSON.stringify({
          mainScreenWidth: 1179,
          mainScreenHeight: 2556,
          mainScreenScale: 3,
        });
      return agent(exe, args, options);
    });
    // A half-size frame (590 x 1278) still lands on the same points.
    await host.action("sim", {
      type: "press",
      x: 295,
      y: 639,
      frame: { width: 590, height: 1278 },
    });
    await host.action("sim", {
      type: "swipe",
      x: 0,
      y: 1277,
      endX: 589,
      endY: 0,
      frame: { width: 590, height: 1278 },
    });
    await host.action("sim", { type: "press", x: 1278, y: 0, frame: { width: 1278, height: 590 } });
    // Plain coordinates stay in points, as agents send them.
    await host.action("sim", { type: "press", x: 10, y: 20 });
    expect(cli(command).filter((args) => args[0] === "press" || args[0] === "swipe")).toEqual([
      ["press", "197", "426", ...selector],
      ["swipe", "0", "851", "392", "0", ...selector],
      ["press", "851", "0", ...selector],
      ["press", "10", "20", ...selector],
    ]);
    // The profile is read once per simulator.
    expect(command.mock.calls.filter(([exe]) => exe === "/usr/bin/plutil")).toHaveLength(1);
    await host.dispose();
  });
  it.each([true, false])(
    "maps only the integrated simulator display (available: %s)",
    async (available) => {
      const { host, internal, command } = macHost();
      internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
      const agent = command.getMockImplementation()!;
      command.mockImplementation(async (exe, args, options) => {
        if (exe === "/usr/bin/xcrun" && args[2] === "devices")
          return JSON.stringify({
            devices: { ios: [{ udid: "sim", deviceTypeIdentifier: "phone" }] },
          });
        if (exe === "/usr/bin/xcrun")
          return JSON.stringify({
            devicetypes: [{ identifier: "phone", bundlePath: "/Phone.simdevicetype" }],
          });
        if (exe === "/usr/bin/plutil") {
          if (args.at(-1)?.endsWith("profile.plist"))
            return JSON.stringify({ modelIdentifier: "iPhone19,3" });
          expect(args.at(-1)).toMatch(/capabilities\.plist$/);
          expect(args.slice(0, 3)).toEqual(["-extract", "capabilities.displays", "json"]);
          return JSON.stringify([
            { displayType: "tvOut", width: 720, height: 480, scale: 1 },
            {
              displayType: "integrated",
              deviceName: "primary",
              width: 1320,
              height: 2868,
              scale: available ? 3 : 0,
            },
          ]);
        }
        return agent(exe, args, options);
      });
      const press = host.action("sim", {
        type: "press",
        x: 330,
        y: 717,
        frame: { width: 660, height: 1434 },
      });
      if (available) {
        await press;
        await host.action("sim", {
          type: "swipe",
          x: 0,
          y: 0,
          endX: 1433,
          endY: 659,
          frame: { width: 1434, height: 660 },
        });
        expect(cli(command).filter(([name]) => name === "press" || name === "swipe")).toEqual([
          ["press", "220", "478", ...selector],
          ["swipe", "0", "0", "955", "439", ...selector],
        ]);
        expect(command.mock.calls.filter(([exe]) => exe === "/usr/bin/plutil")).toHaveLength(2);
      } else {
        await expect(press).rejects.toThrow("DEVICE_SCREEN_SIZE_UNAVAILABLE");
        expect(cli(command).some(([name]) => name === "press")).toBe(false);
      }
      await host.dispose();
    },
  );
  it("refuses frame input when the simulator profile cannot be read", async () => {
    const { host, internal, command } = macHost();
    internal.agentTargets.set("bycoda-ios-sim", "com.example.app");
    const agent = command.getMockImplementation()!;
    command.mockImplementation(async (exe, args, options) =>
      exe === "/usr/bin/xcrun" ? JSON.stringify({ devices: {} }) : agent(exe, args, options),
    );
    await expect(
      host.action("sim", { type: "press", x: 1, y: 2, frame: { width: 10, height: 20 } }),
    ).rejects.toThrow("DEVICE_SCREEN_SIZE_UNAVAILABLE");
    expect(cli(command).some((args) => args[0] === "press")).toBe(false);
    await host.dispose();
  });
  it("changes permissions on the exact simulator without a session and refuses physical devices", async () => {
    const { host, command } = macHost();
    await host.action("sim", {
      type: "permission",
      app: "com.example.app",
      permission: "photos",
      grant: true,
    });
    expect(cli(command)).toEqual([
      [
        "settings",
        "permission",
        "grant",
        "photos",
        "--app",
        "com.example.app",
        "--platform",
        "ios",
        "--udid",
        "sim",
        "--json",
      ],
    ]);
    await host.dispose();
    // spyOn returns the same mock for the second host, so drop the first host's calls.
    command.mockClear();
    const physical = macHost(true);
    await expect(
      physical.host.action("sim", {
        type: "permission",
        app: "com.example.app",
        permission: "camera",
        grant: true,
      }),
    ).rejects.toThrow("DEVICE_ACTION_UNSUPPORTED");
    expect(physical.command).not.toHaveBeenCalled();
    await physical.host.dispose();
  });
});
