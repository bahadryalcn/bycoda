import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { ServerResponse, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import {
  interruptVoiceDesktop,
  registerVoiceDesktop,
  withVoiceDesktop,
} from "./desktop-voice-interruption";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { HostStore } from "../store";
import {
  HostDesktopControl,
  type DesktopRunner,
  type DesktopControlPorts,
  type DesktopControlPrincipal,
} from "./desktop-control-host";
import { isForbiddenDesktopShortcut } from "../../src/shared/model/host-contracts/desktop-control";
import { readDesktopPresence, WINDOWS_DESKTOP_PRESENCE_SCRIPT } from "./desktop-presence";
import { confirmAuthority } from "./desktop-not-delivered";
import { learnDesktopApps } from "./desktop-app-names";
import { ByPilotWindowsWorker } from "./bypilot-windows";
import { ByPilotMacosWorker } from "./bypilot-macos";
import { ByPilotLinuxWorker, createByPilotLinux, type LinuxHelper } from "./bypilot-linux";
import { encodePng } from "../devices/device-frame-fit";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";

const cleanups: (() => Promise<void>)[] = [];
it("uses the pinned CLI namespace without unsupported trace flags or inherited agent routing", async () => {
  vi.stubEnv("AGENT_DESKTOP_HOME", "foreign-state");
  vi.stubEnv("AGENT_DESKTOP_SESSION", "foreign-session");
  vi.stubEnv("AGENT_DESKTOP_AGENT_ID", "foreign-agent");
  vi.stubEnv("AGENT_DESKTOP_INTERNAL_COMMAND_HOST", "1");
  vi.stubEnv("AGENT_DESKTOP_TRACE", "foreign-trace.jsonl");
  const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  try {
    const f = await setup({
      run: async (_binary, args, options) => {
        calls.push({ args, env: options.env });
        return args[2] === "list-apps"
          ? envelope("list-apps", { apps: [{ name: "Notepad", pid: 123 }] })
          : envelope("snapshot", {
              app: "Notepad",
              window: { id: "w-1", title: "Editor" },
              snapshot_id: "s1",
              complete: true,
              tree: { ref_id: "@s1:e1" },
            });
      },
    });
    await f.configure();
    await f.snapshot();
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.args[0]).toBe("--session");
      expect(call.args[1]).toMatch(/^bycoda-[a-f0-9-]+$/);
      expect(call.args).not.toContain("--no-trace");
      expect(call.args).not.toContain("--trace");
      expect(call.env.AGENT_DESKTOP_HOME).not.toBe("foreign-state");
      expect(call.env.AGENT_DESKTOP_SESSION).toBe(call.args[1]);
      expect(call.env.AGENT_DESKTOP_AGENT_ID).toBeUndefined();
      expect(call.env.AGENT_DESKTOP_INTERNAL_COMMAND_HOST).toBeUndefined();
      expect(call.env.AGENT_DESKTOP_TRACE).toBeUndefined();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
// The names of the apps installed on this computer must not decide a test.
vi.spyOn(ByPilotWindowsWorker.prototype, "installedApps").mockResolvedValue([]);
vi.spyOn(ByPilotMacosWorker.prototype, "installedApps").mockResolvedValue([]);
vi.spyOn(ByPilotLinuxWorker.prototype, "installedApps").mockResolvedValue([]);
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  learnDesktopApps([]);
});
const owner = { kind: "owner" as const, id: "owner" };
const agent = { kind: "assistant" as const, id: "voice-session" };
it("persists owner priority, skips a missing driver, and pins the verified helper through an action", async () => {
  const chatState = vi.fn(async () => "closed" as const);
  let alternate: { binaryPath: string; binarySha256: string } | undefined;
  const cuaRun = vi.fn<DesktopRunner>();
  const f = await setup({ platform: "win32", chatState, prepared: async () => alternate, cuaRun });
  const config = {
    enabled: true,
    binaryPath: f.binary,
    binarySha256: f.digest,
    driver: "agent-desktop",
    allowPhysicalInput: true,
    allowedApps: ["Notepad"],
  };
  const configure = (providerOrder: string[]) =>
    f.request({ op: "configure", expectedVersion: 0, configuration: { ...config, providerOrder } });
  await expect(configure(["chatgpt", "chatgpt", "agent-desktop"])).rejects.toThrow("exactly once");
  const order = ["chatgpt", "cua-driver", "agent-desktop"];
  await configure(order);
  await f.restart();
  const status = await f.request({ op: "status" });
  expect(status.configuration?.providerOrder).toEqual(order);
  expect(status.status?.capabilities?.providers).toEqual({
    chatgpt: "closed",
    "cua-driver": false,
    "agent-desktop": true,
  });
  const snapshot = await f.snapshot();
  alternate = { binaryPath: f.binary, binarySha256: f.digest };
  const result = await f.request(
    {
      op: "act",
      requestId: "once",
      snapshotId: snapshot.snapshotId,
      ref: "@s1:e1",
      action: "click",
    },
    agent,
  );
  expect(result.operation?.ok).toBe(true);
  expect(cuaRun).not.toHaveBeenCalled();
  expect((await f.request({ op: "status" })).status?.capabilities?.driver).toBe("cua-driver");
  expect(
    (await f.request({ op: "status" }, agent)).status?.capabilities?.providers,
  ).toBeUndefined();
  await expect(configure(order)).rejects.toThrow("changed");
});
it.each(["darwin", "linux"] as const)(
  "uses only the native helper for desktop actions on %s",
  async (platform) => {
    const chatState = vi.fn(async () => "running" as const);
    const prepared = vi.fn(async () => undefined);
    const cuaRun = vi.fn<DesktopRunner>();
    const f = await setup({ platform, chatState, prepared, cuaRun });
    await f.configure();
    const status = (await f.request({ op: "status" })).status!;
    // ChatGPT needs the owner's physical input permission, which this configuration lacks.
    expect(status.capabilities?.providers).toEqual({
      ...(platform === "darwin" ? { chatgpt: "running" } : {}),
      "agent-desktop": true,
    });
    const snapshot = await f.snapshot();
    const action = await f.request(
      {
        op: "act",
        requestId: "one",
        snapshotId: snapshot.snapshotId,
        ref: "@s1:e1",
        action: "click",
      },
      agent,
    );
    expect(action.operation?.ok).toBe(true);
    expect(f.calls.some((args) => args.includes("click"))).toBe(true);
    await expect(
      f.request({
        op: "configure",
        expectedVersion: 1,
        configuration: {
          enabled: true,
          binaryPath: f.binary,
          binarySha256: f.digest,
          driver: "cua-driver",
          allowedApps: [],
          allowPhysicalInput: false,
        },
      }),
    ).rejects.toThrow("Windows");
    expect(prepared).not.toHaveBeenCalledWith("cua-driver");
    expect(cuaRun).not.toHaveBeenCalled();
  },
);

it("follows the bundled helper into the new runtime folder after an update removes the old one", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-desktop-runtime-"));
  cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
  const bundle = (version: string) => {
    const folder = join(root, "runtime", `${version}-win32-x64-package`, "agent-desktop");
    mkdirSync(folder, { recursive: true });
    const binaryPath = join(folder, "agent-desktop.exe");
    writeFileSync(binaryPath, version);
    return { binaryPath, binarySha256: createHash("sha256").update(version).digest("hex") };
  };
  let bundled = bundle("0.7.91");
  const f = await setup({ platform: "darwin", prepared: async () => bundled });
  const configure = (helper: typeof bundled, expectedVersion: number) =>
    f.request({
      op: "configure",
      expectedVersion,
      configuration: {
        enabled: true,
        ...helper,
        allowedApps: ["Notepad"],
        allowPhysicalInput: false,
      },
    });
  await configure(bundled, 0);
  bundled = bundle("0.7.92");
  rmSync(join(root, "runtime", "0.7.91-win32-x64-package"), { recursive: true });
  await f.restart();
  expect((await f.snapshot()).snapshotId).toBe("s1");
  const status = await f.request({ op: "status" }, agent);
  expect(status.status).toMatchObject({ installed: true, verified: true });
  expect(status.configuration?.binaryPath).toBe(bundled.binaryPath);

  // An executable the owner chose is never swapped for the bundled one.
  const custom = { ...bundled, binaryPath: join(root, "custom.exe") };
  writeFileSync(custom.binaryPath, "0.7.92");
  await configure(custom, 1);
  rmSync(custom.binaryPath);
  const missing = await f.snapshot().catch((error: unknown) => error);
  expect(missing).toMatchObject({ code: "DESKTOP_HELPER_MISSING", preEffect: true });
  expect(String(missing)).not.toContain(root);
});

it("reads finite owner indicator state without hashing or executing a configured helper", async () => {
  const f = await setup();
  await f.configure();
  writeFileSync(f.binary, "Changed fixture binary; never executed");
  expect(await f.control.indicatorStatus(owner, async () => true)).toEqual({
    enabled: true,
    active: false,
    stopped: false,
  });
  expect(f.calls).toEqual([]);
  expect((await f.request({ op: "status" })).status?.verified).toBe(false);
  await expect(f.control.indicatorStatus(agent, async () => true)).rejects.toThrow();
  await expect(f.control.indicatorStatus(owner, async () => false)).rejects.toThrow("revoked");
});
it("launches only an owner-approved app headlessly and journals before dispatch without replay", async () => {
  let f: Awaited<ReturnType<typeof setup>>;
  let effects = 0;
  f = await setup({
    run: async (_binary, args) => {
      effects++;
      expect(args.slice(2)).toEqual(["launch", "--timeout", "10000", "--", "Notepad"]);
      const receipt = JSON.parse(
        (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
      );
      expect(receipt.operation.state).toBe("unknown");
      expect(receipt.auditPending).toBe(true);
      return envelope("launch", {
        app: "Notepad",
        pid: 123,
        suggestion: "PRIVATE UNTRUSTED SUGGESTION",
      });
    },
  });
  await f.configure();
  await expect(
    f.request({ op: "launch", requestId: "outside", app: "Other" }, agent),
  ).rejects.toThrow("not approved");
  for (const field of ["args", "env", "cwd", "activate", "cdp", "force", "headed"])
    await expect(
      f.request({ op: "launch", requestId: "strict", app: "Notepad", [field]: true }, agent),
    ).rejects.toThrow();
  const input = { op: "launch", requestId: "launch-once", app: "Notepad" };
  const result = await f.request(input, agent);
  expect(result).toEqual({ operation: expect.objectContaining({ state: "settled", ok: true }) });
  await f.restart();
  expect(await f.request(input, agent)).toEqual(result);
  expect(effects).toBe(1);
  await expect(f.request({ ...input, app: "Other" }, agent)).rejects.toThrow("preserve");
  expect(
    (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
  ).not.toContain("PRIVATE");
});
it("on Windows attaches to a running app by any casing and launches installed apps by path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-desktop-apps-"));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  const edge = join(dir, "msedge.exe");
  writeFileSync(edge, "");
  const launches: string[][] = [];
  const f = await setup({
    platform: "win32",
    run: async (binary, args) => {
      if (/reg\.exe$/i.test(binary))
        return args[1].includes("msedge.exe") && args[1].startsWith("HKLM")
          ? { stdout: `    (Default)    REG_SZ    ${edge}`, exitCode: 0 }
          : { stdout: "", exitCode: 1 };
      const command = args[2];
      const app = args[args.indexOf("--app") + 1];
      if (command === "list-apps")
        return envelope(command, {
          apps: /chrome/i.test(app) ? [{ name: "chrome.exe", pid: 7 }] : [],
        });
      if (command === "list-windows")
        return envelope(command, [{ id: "w-1", title: "Google", app_name: "chrome.exe", pid: 7 }]);
      if (command === "snapshot")
        return envelope(command, {
          app: "chrome.exe",
          window: { id: "w-1", title: "Editor" },
          snapshot_id: "s1",
          complete: true,
          tree: { role: "window", ref_id: "@s1:e1" },
        });
      launches.push(args.slice(2));
      return envelope(command, { disposition: { delivery: "delivered_verified", retry: "safe" } });
    },
  });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["chrome.exe", "msedge"],
      allowPhysicalInput: false,
    },
  });
  await expect(
    f.request({ op: "launch", requestId: "other", app: "firefox" }, agent),
  ).rejects.toThrow("not approved");
  const attached = await f.request({ op: "launch", requestId: "chrome", app: "Chrome" }, agent);
  expect(attached.operation).toMatchObject({ state: "settled", ok: true });
  expect(launches).toEqual([]);
  expect((await f.request({ op: "windows.list", app: "chrome" }, agent)).windows).toEqual([
    { id: "1", title: "Google", app: "chrome.exe", pid: 7 },
  ]);
  expect(
    (await f.request({ op: "snapshot", app: "Chrome" }, agent)).snapshot?.snapshotId,
  ).toBeTruthy();
  const launched = await f.request({ op: "launch", requestId: "edge", app: "msedge" }, agent);
  expect(launched.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  expect(launches).toEqual([["launch", "--timeout", "10000", "--", edge]]);
});
describe("a Mac in another language", () => {
  const calculator = {
    name: "Calculator",
    path: "/System/Applications/Calculator.app",
    bundleId: "com.apple.calculator",
    aliases: ["Hesap Makinesi"],
  };
  const row = {
    id: "w-7485",
    title: "Hesap Makinesi",
    app_name: "Hesap Makinesi",
    pid: 42,
    is_focused: true,
  };
  /** Answers like the pinned helper: it knows the running name and the bundle ID, nothing else. */
  async function mac(options: {
    pids?: number[];
    reply?: (command: string, args: string[], turn: number) => unknown;
  }) {
    const seen: string[][] = [];
    const turns = new Map<string, number>();
    const windowAction = vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
    }));
    const f = await setup({
      platform: "darwin",
      byPilot: {
        installedApps: async () => [calculator],
        listApps: async () => [calculator],
        listWindows: async () => [
          { id: "7485", title: "Hesap Makinesi", app: "Hesap Makinesi", pid: 42 },
        ],
        windowAction,
        captureScreen: vi.fn(),
        pointerAction: vi.fn(),
        openTarget: vi.fn(),
        close: vi.fn(),
      } as unknown as DesktopControlPorts["byPilot"],
      run: async (_binary, args) => {
        const command = args[2] === "--headed" ? args[3] : args[2];
        seen.push(args.slice(2));
        const turn = (turns.get(command) ?? 0) + 1;
        turns.set(command, turn);
        const reply = options.reply?.(command, args, turn);
        if (reply)
          return {
            stdout: JSON.stringify({ version: "2.5", command, ...(reply as object) }),
            exitCode: (reply as { ok: boolean }).ok ? 0 : 1,
          };
        const at = args.findIndex((arg) => arg === "--app" || arg.startsWith("--app="));
        const app = args[at] === "--app" ? args[at + 1] : args[at]?.slice("--app=".length);
        const found = app === undefined || /^(?:com\.apple\.calculator|hesap makinesi)$/i.test(app);
        if (command === "list-apps")
          return envelope(command, {
            apps: found ? (options.pids ?? [42]).map((pid) => ({ name: row.app_name, pid })) : [],
          });
        if (command === "list-windows") return envelope(command, found ? [row] : []);
        if (command === "snapshot")
          return envelope(command, {
            app: row.app_name,
            window: { id: row.id, title: row.title },
            snapshot_id: "s1",
            complete: true,
            tree: { role: "window", ref_id: "@s1:e1" },
          });
        if (command === "launch")
          return envelope(command, { app: row.app_name, pid: 42, window: row });
        if (command === "focus-window") return envelope(command, { focused: row });
        return envelope(command, {});
      },
    });
    await f.request({
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        binaryPath: f.binary,
        binarySha256: f.digest,
        allowedApps: ["Calculator"],
        allowPhysicalInput: true,
      },
    });
    return { f, seen, windowAction };
  }
  const timeout = { ok: false, error: { code: "TIMEOUT" } };

  it("opens, observes and controls one window under either app name and one window ID", async () => {
    const { f, seen, windowAction } = await mac({});
    const opened = await f.request({ op: "launch", requestId: "open", app: "Calculator" }, agent);
    expect(opened).toMatchObject({
      operation: { ok: true, delivery: "delivered_verified" },
      windows: [{ id: "7485", app: "Hesap Makinesi", pid: 42 }],
    });
    expect(seen.at(-1)).toEqual([
      "launch",
      "--timeout",
      "10000",
      "--activate",
      "--",
      "com.apple.calculator",
    ]);
    for (const app of ["Calculator", "Hesap Makinesi"]) {
      expect(await f.control.appAllowed(app)).toBe(true);
      expect((await f.request({ op: "windows.list", app }, agent)).windows).toMatchObject([
        { id: "7485", pid: 42 },
      ]);
      const { snapshot } = await f.request({ op: "snapshot", app, windowId: "7485" }, agent);
      expect(snapshot).toMatchObject({ app, windowId: "7485" });
      const focus = await f.control.request(
        {
          op: "act",
          requestId: `focus-${app}`,
          snapshotId: snapshot!.snapshotId,
          ref: "@s1:e1",
          action: "focus-window",
          headed: true,
        },
        agent,
        () => true,
        () => true,
      );
      expect(focus.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
    }
    expect((await f.request({ op: "windows.list" }, agent)).windows).toMatchObject([
      { id: "7485", app: "Hesap Makinesi" },
    ]);
    await f.control.request(
      {
        op: "window",
        requestId: "close",
        app: "Calculator",
        windowId: "7485",
        action: "close",
      },
      agent,
      () => true,
      () => true,
    );
    expect(windowAction).toHaveBeenCalledWith(
      expect.objectContaining({ app: "com.apple.calculator", windowId: "7485" }),
      expect.anything(),
    );
  });
  it("reports a closed app as no windows, and as not running when asked to observe it", async () => {
    const { f } = await mac({ pids: [] });
    expect(await f.request({ op: "windows.list", app: "Calculator" }, agent)).toEqual({
      windows: [],
    });
    await expect(f.request({ op: "snapshot", app: "Calculator" }, agent)).rejects.toThrow(
      "not running",
    );
  });
  it("recovers from an unstable app inventory", async () => {
    const once = await mac({
      reply: (command, _args, turn) =>
        command === "list-apps" && turn === 1 ? timeout : undefined,
    });
    const always = await mac({
      reply: (command) => (command === "list-apps" ? timeout : undefined),
    });
    for (const { f } of [once, always])
      expect(
        (await f.request({ op: "windows.list", app: "Calculator" }, agent)).windows,
      ).toHaveLength(1);
  });
  it("reads the upper levels of a window too large to read in time", async () => {
    const { f, seen } = await mac({
      reply: (command, args) =>
        command === "snapshot" && !args.includes("--max-depth") ? timeout : undefined,
    });
    expect((await f.request({ op: "snapshot", app: "Calculator" }, agent)).snapshot).toMatchObject({
      windowId: "7485",
      complete: false,
    });
    expect(seen.filter(([command]) => command === "snapshot")).toHaveLength(2);
  });
  it("observes the window in front when the app has several", async () => {
    const { f } = await mac({
      reply: (command, args) =>
        command === "snapshot" && !args.includes("--window-id=w-7485")
          ? { ok: false, error: { code: "AMBIGUOUS_TARGET" } }
          : undefined,
    });
    expect((await f.request({ op: "snapshot", app: "Calculator" }, agent)).snapshot?.windowId).toBe(
      "7485",
    );
  });
});
it.each([
  ["inventory fails", "agent-desktop"],
  ["two processes match", "agent-desktop"],
] as const)("does not launch another copy when %s", async (scenario, driver) => {
  const launches: string[][] = [];
  const f = await setup({
    platform: "win32",
    run: async (_binary, args) => {
      const command = args[2];
      if (command === "list-apps") {
        if (scenario === "inventory fails") throw new Error("helper timed out");
        return envelope(command, {
          apps: [
            { name: "chrome.exe", pid: 7 },
            { name: "chrome.exe", pid: 8 },
          ],
        });
      }
      launches.push(args);
      return envelope(command, { disposition: { delivery: "delivered_verified", retry: "safe" } });
    },
  });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      driver,
      allowedApps: ["chrome"],
      allowPhysicalInput: false,
    },
  });
  const result = await f.request({ op: "launch", requestId: "again", app: "chrome" }, agent);
  expect(result.operation).toMatchObject(
    scenario === "inventory fails"
      ? { ok: false, errorCode: "window_inventory_unavailable", delivery: "not_delivered" }
      : { ok: true, outcome: "window_reused", delivery: "not_delivered" },
  );
  expect(launches).toEqual([]);
});
it("keeps a refusal that happened before any effect as not delivered", async () => {
  const byPilot = {
    listWindows: vi.fn(),
    windowAction: vi.fn(),
    captureScreen: vi.fn(),
    pointerAction: vi.fn(),
    openTarget: vi.fn(async () => {
      throw new Error("ByPilot worker timed out.");
    }),
    close: vi.fn(),
  };
  const f = await setup({ platform: "win32", byPilot });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: [],
      allowPhysicalInput: true,
    },
  });
  const grant = () => true;
  // File commands refuse a linked (macOS) or short-named (Windows CI) temporary folder first.
  const folder = join(realpathSync.native(dirname(f.binary)), "exists");
  mkdirSync(folder);
  const mkdir = { op: "files.manage", requestId: "m", action: "mkdir", path: folder };
  const run = (input: unknown) => f.control.request(input, agent, grant, grant);
  const refused = await run(mkdir);
  expect(refused.operation).toMatchObject({
    state: "settled",
    ok: false,
    delivery: "not_delivered",
    errorMessage: expect.stringContaining("EEXIST"),
  });
  await f.restart();
  expect((await run(mkdir)).operation).toEqual(refused.operation);
  // A worker that stopped answering may have acted: that stays unknown.
  const lost = await run({ op: "open", requestId: "o", target: "https://example.com" });
  expect(lost.operation).toMatchObject({ state: "unknown", delivery: "unknown" });
});
it("refuses a full screen read in ask mode without the owner's exact approval", async () => {
  const ocrScreen = vi.fn(async () => ({
    engine: "native" as const,
    scope: "screen" as const,
    width: 1,
    height: 1,
    fullText: "Save",
    matches: [{ text: "Save", x: 0.5, y: 0.5, width: 0.1, height: 0.1 }],
  }));
  const byPilot = {
    listWindows: vi.fn(),
    windowAction: vi.fn(),
    captureScreen: vi.fn(),
    pointerAction: vi.fn(),
    openTarget: vi.fn(),
    ocrScreen,
    close: vi.fn(),
  };
  const f = await setup({ platform: "win32", byPilot });
  const configure = (expectedVersion: number, permissionMode: "ask" | "full") =>
    f.request({
      op: "configure",
      expectedVersion,
      configuration: {
        enabled: true,
        binaryPath: f.binary,
        binarySha256: f.digest,
        allowedApps: [],
        allowPhysicalInput: false,
        permissionMode,
      },
    });
  await configure(0, "ask");
  const wait = { op: "waitFor", kind: "text", query: "Save", timeoutMs: 100 } as const;
  for (const input of [{ op: "ocr" }, { op: "ocr", scope: "screen" }, wait]) {
    await expect(f.request(input, agent)).rejects.toThrow(/approval/);
    await expect(f.request(input, owner)).rejects.toThrow(/approval/);
  }
  expect(ocrScreen).not.toHaveBeenCalled();
  const approved = await f.control.request({ op: "ocr" }, agent, undefined, undefined, () => true);
  expect(approved.ocr?.fullText).toBe("Save");
  await configure(1, "full");
  expect((await f.request(wait, agent)).waitResult?.found).toBe(true);
  ocrScreen.mockResolvedValue({
    engine: "native",
    scope: "screen",
    width: 100,
    height: 50,
    fullText: "4111 1111 1111 1111",
    matches: [{ text: "4111", x: 0.5, y: 0.5, width: 0.1, height: 0.1 }],
  });
  const masked = await f.request({ op: "ocr", query: "4111" }, agent);
  expect(masked.ocr).toMatchObject({ fullText: "[redacted:card]", matches: [] });
  expect((await f.request({ ...wait, query: "4111" }, agent)).waitResult?.found).toBe(false);
  byPilot.captureScreen.mockResolvedValue({ data: "unmasked", width: 1, height: 1 });
  await expect(f.request({ op: "screenshot", scope: "screen" }, agent)).rejects.toThrow(
    /masking failed/,
  );
});
it.each(["get", "set", "clear"])(
  "denies clipboard %s even for direct owner or physical consent without exact sensitive approval",
  async (action) => {
    const f = await setup({ physicalGrant: async () => true });
    await f.configure();
    const input = {
      op: "clipboard",
      requestId: action,
      action,
      ...(action === "set" ? { text: "private" } : {}),
    };
    await expect(f.request(input)).rejects.toThrow("exact native owner approval");
    await expect(f.control.request(input, owner, undefined, async () => true)).rejects.toThrow(
      "exact native owner approval",
    );
    expect(f.calls).toHaveLength(0);
    expect(
      await f.store.db.prepare("SELECT count(*) AS count FROM desktop_control_receipts").get(),
    ).toMatchObject({ count: 0 });
  },
);
it("reuses an existing Cua Driver browser window and requires an exact ambiguous target", async () => {
  const windows = [
    { id: "chrome-work", title: "Work", app_name: "chrome.exe", pid: 7 },
    { id: "chrome-personal", title: "Personal", app_name: "chrome.exe", pid: 8 },
  ];
  let inventoryAvailable = true;
  const driver = vi.fn<DesktopRunner>(async (_binary, args) => {
    const command = args[2];
    if (command === "list-windows") {
      if (!inventoryAvailable) throw new Error("Helper did not return inventory");
      return envelope(command, windows);
    }
    if (command === "list-apps")
      return envelope(command, {
        apps: windows.map((window) => ({ name: window.app_name, pid: window.pid })),
      });
    if (command === "snapshot")
      return envelope(command, {
        app: "chrome.exe",
        window: { id: "chrome-work", title: "Work" },
        snapshot_id: "c1-s1",
        complete: true,
        tree: { role: "window", ref_id: "@c1-s1:e1" },
      });
    throw new Error(`Unexpected helper command: ${command}`);
  });
  const f = await setup({ platform: "win32", cuaRun: driver });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["chrome"],
      allowPhysicalInput: true,
      driver: "cua-driver",
    },
  });
  expect((await f.request({ op: "status" })).status?.capabilities).toMatchObject({
    driver: "cua-driver",
    ready: true,
    physicalInputEnabled: true,
    unsupportedActions: expect.arrayContaining(["focus", "collapse"]),
  });
  expect(
    await f.request({ op: "launch", requestId: "existing", app: "Chrome" }, agent),
  ).toMatchObject({
    operation: { ok: true, outcome: "window_reused", delivery: "not_delivered" },
  });
  expect((await f.request({ op: "windows.list", app: "Chrome" }, agent)).windows).toHaveLength(2);
  await expect(f.request({ op: "snapshot", app: "Chrome" }, agent)).rejects.toThrow("ambiguous");
  expect(
    await f.request({ op: "snapshot", app: "Chrome", windowId: "chrome-work" }, agent),
  ).toMatchObject({
    snapshot: { windowId: "chrome-work" },
  });
  inventoryAvailable = false;
  expect(
    await f.request({ op: "launch", requestId: "unavailable", app: "Chrome" }, agent),
  ).toMatchObject({
    operation: { ok: false, delivery: "not_delivered", errorCode: "window_inventory_unavailable" },
  });
  expect(driver.mock.calls.some(([, args]) => ["launch", "click"].includes(args[2]))).toBe(false);
});

it("retires observed refs after an attempted launch or attach without granting fresh refs", async () => {
  const f = await setup();
  await f.configure();
  await f.snapshot();
  await f.request({ op: "launch", requestId: "attach", app: "Notepad" }, agent);
  await expect(
    f.request(
      { op: "act", requestId: "old-ref", snapshotId: "s1", ref: "@s1:e1", action: "click" },
      agent,
    ),
  ).resolves.toMatchObject({
    operation: { errorCode: "stale_snapshot", delivery: "not_delivered" },
  });
});
it("returns approved bounded text once, retaining only receipts/audit metadata through restart", async () => {
  const secret = 'Ayşe: "clipboard"\n--image=private';
  const audits: unknown[] = [];
  let reads = 0;
  const f = await setup({
    onOperation: async (event) => {
      audits.push(event);
    },
    run: async (_binary, args) => {
      expect(args.slice(2)).toEqual(["clipboard-get", "--format", "text"]);
      reads++;
      return envelope("clipboard-get", { type: "text", text: secret });
    },
  });
  await f.configure();
  const input = { op: "clipboard", requestId: "once", action: "get" };
  const result = await f.control.request(
    input,
    agent,
    async () => true,
    undefined,
    async () => true,
  );
  expect(result.clipboard).toEqual({ found: true, text: secret });
  await f.control.drainOperationAudits();
  const stored = (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!
    .value;
  expect(stored).not.toContain('clipboard\\"');
  expect(stored).not.toContain("--image");
  expect(JSON.stringify(audits)).not.toContain(secret);
  expect(audits).toContainEqual(
    expect.objectContaining({
      app: "Global clipboard",
      action: "clipboard-get",
      operation: expect.objectContaining({ state: "settled" }),
    }),
  );
  await f.restart();
  expect(await f.control.request(input, agent)).toEqual({ operation: result.operation });
  expect(reads).toBe(1);
  await expect(f.control.request({ ...input, requestId: "new" }, agent)).rejects.toThrow(
    "exact native owner approval",
  );
});
it.each(["set", "clear"])(
  "dispatches clipboard %s with exact reviewed plain-text arguments and no persisted content",
  async (action) => {
    const f = await setup();
    await f.configure();
    const input = {
      op: "clipboard",
      requestId: action,
      action,
      ...(action === "set" ? { text: "--image=SECRET FILE\nsecond line" } : {}),
    };
    await f.control.request(
      input,
      agent,
      async () => true,
      undefined,
      async () => true,
    );
    expect(f.calls[0].slice(2)).toEqual(
      action === "set" ? ["clipboard-set", "--", input.text!] : ["clipboard-clear"],
    );
    expect(
      (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
    ).not.toContain("SECRET FILE");
    expect(await f.request(input, agent)).toMatchObject({ operation: { state: "settled" } });
    expect(f.calls).toHaveLength(1);
  },
);
it("rejects clipboard files that do not fit the command", async () => {
  const f = await setup();
  await f.configure();
  for (const input of [
    { action: "set-files" },
    { action: "set-files", paths: ["relative.pdf"] },
    { action: "get", paths: [f.binary] },
    { action: "set-image", paths: [f.binary] },
  ])
    await expect(
      f.control.request(
        { op: "clipboard", requestId: "invalid", ...input },
        agent,
        undefined,
        undefined,
        async () => true,
      ),
    ).rejects.toThrow();
  expect(f.calls).toHaveLength(0);
});
it("copies existing files as files and sends nothing for a missing one", async () => {
  const f = await setup({ platform: process.platform });
  await f.configure();
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "clipboard-")));
  try {
    const file = join(folder, "Rapor ğ.pdf");
    writeFileSync(file, "x");
    const copy = (requestId: string, paths: string[]) =>
      f.control.request(
        { op: "clipboard", requestId, action: "set-files", paths },
        agent,
        async () => true,
        undefined,
        async () => true,
      );
    await copy("files", [file, folder]);
    expect(f.calls[0].slice(2)).toEqual([
      "clipboard-set",
      `--file-url=${file}`,
      `--file-url=${folder}`,
    ]);
    expect((await copy("missing", [join(folder, "none.pdf")])).operation).toMatchObject({
      ok: false,
      delivery: "not_delivered",
      errorCode: "file_unavailable",
    });
    expect(f.calls).toHaveLength(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
it("rejects clipboard channels and command/text mismatches before journal or native dispatch", async () => {
  const f = await setup();
  await f.configure();
  for (const input of [
    { action: "get", text: "unexpected" },
    { action: "clear", text: "" },
    { action: "set" },
    { action: "set", text: "NUL\0value" },
    { action: "set", text: "x".repeat(10001) },
    { action: "get", format: "image" },
    { action: "get", out: "secret.png" },
    { action: "set", image: "secret.png" },
    { action: "set", file_url: ["file"] },
    { action: "get", approved: true },
  ])
    await expect(
      f.control.request(
        { op: "clipboard", requestId: "invalid", ...input },
        agent,
        undefined,
        undefined,
        async () => true,
      ),
    ).rejects.toThrow();
  expect(f.calls).toHaveLength(0);
});
it.each([
  { type: "image", path: "PRIVATE.png" },
  { type: "file_urls", file_urls: ["PRIVATE"] },
  { type: "text", text: "PRIVATE".repeat(2000) },
])(
  "suppresses non-text/oversized clipboard payload %# while preserving completed receipt",
  async (data) => {
    const f = await setup({ run: async () => envelope("clipboard-get", data) });
    await f.configure();
    const result = await f.control.request(
      { op: "clipboard", requestId: "bounded", action: "get" },
      agent,
      undefined,
      undefined,
      async () => true,
    );
    expect(result.clipboard).toBeUndefined();
    expect(result.operation).toMatchObject({ state: "settled", ok: true });
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(
      (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
    ).not.toContain("PRIVATE");
  },
);
it("does not replay an unknown clipboard effect after interruption or restart", async () => {
  let effects = 0;
  const f = await setup({
    run: async () => {
      effects++;
      throw new Error("Lost acknowledgement PRIVATE");
    },
  });
  await f.configure();
  const input = { op: "clipboard", requestId: "unknown", action: "clear" };
  expect(
    (await f.control.request(input, agent, undefined, undefined, async () => true)).operation!
      .state,
  ).toBe("unknown");
  await f.restart();
  expect((await f.request(input, agent)).operation!.state).toBe("unknown");
  expect(effects).toBe(1);
});
it("rechecks exact sensitive authority after its journal and before dispatch", async () => {
  const f = await setup();
  await f.configure();
  let checks = 0;
  const result = await f.control.request(
    { op: "clipboard", requestId: "expired", action: "get" },
    agent,
    undefined,
    undefined,
    async () => ++checks === 1,
  );
  expect(result.operation!.state).toBe("unknown");
  expect(result.clipboard).toBeUndefined();
  expect(f.calls).toHaveLength(0);
});
it("keeps completed clipboard receipts after caller revocation while disclosing no sensitive result", async () => {
  let authorized = true;
  const f = await setup({
    run: async () => {
      authorized = false;
      return envelope("clipboard-get", { type: "text", text: "PRIVATE" });
    },
  });
  await f.configure();
  const input = { op: "clipboard", requestId: "revoked", action: "get" };
  await expect(
    f.control.request(
      input,
      agent,
      async () => authorized,
      undefined,
      async () => authorized,
    ),
  ).rejects.toThrow("revoked");
  authorized = true;
  expect((await f.request(input, agent)).operation).toMatchObject({ state: "settled", ok: true });
  expect(
    (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
  ).not.toContain("PRIVATE");
});
it("withholds completed clipboard reads when presence locks or exact approval expires before disclosure", async () => {
  let locked = false,
    approved = true;
  const f = await setup({
    presence: async () => ({ supported: true, locked }),
    run: async () => {
      locked = true;
      approved = false;
      return envelope("clipboard-get", { type: "text", text: "PRIVATE" });
    },
  });
  await f.configure();
  const result = await f.control.request(
    { op: "clipboard", requestId: "locked", action: "get" },
    agent,
    undefined,
    undefined,
    async () => approved,
  );
  expect(result.clipboard).toBeUndefined();
  expect(result.operation).toMatchObject({ state: "settled", ok: true });
});
it("emergency Stop fences in-flight clipboard disclosure and queued launch while retaining unknown receipts", async () => {
  const entered = Promise.withResolvers<void>(),
    released = Promise.withResolvers<void>();
  let effects = 0;
  const f = await setup({
    run: async () => {
      effects++;
      entered.resolve();
      await released.promise;
      return envelope("clipboard-get", { type: "text", text: "PRIVATE AFTER STOP" });
    },
  });
  await f.configure();
  const reading = f.control.request(
    { op: "clipboard", requestId: "stop-read", action: "get" },
    agent,
    undefined,
    undefined,
    async () => true,
  );
  await entered.promise;
  const queued = f.request({ op: "launch", requestId: "queued-launch", app: "Notepad" }, agent);
  const stopped = f.request({ op: "stop" });
  released.resolve();
  const result = await reading;
  expect(result.clipboard).toBeUndefined();
  expect(result.operation!.state).toBe("unknown");
  await expect(queued).rejects.toThrow("newer Stop");
  await stopped;
  expect(effects).toBe(1);
  await f.restart();
  expect(
    await f.request({ op: "clipboard", requestId: "stop-read", action: "get" }, agent),
  ).toEqual({ operation: result.operation });
});
it("keeps metadata-only audits pending across sink failure/restart without replaying known input", async () => {
  let offline = true;
  const delivered: unknown[] = [];
  const sink = vi.fn(async (event: unknown) => {
    if (offline) throw new Error("Notebook temporarily unavailable");
    delivered.push(event);
  });
  const f = await setup({ onOperation: sink });
  await f.configure();
  await f.snapshot();
  const input = {
    op: "act",
    requestId: "audited-request",
    snapshotId: "s1",
    ref: "@s1:e1",
    action: "set-value",
    text: "SECRET CONTENT NEVER IN AUDIT",
  };
  const result = await f.request(input, agent);
  expect(result.operation).toMatchObject({ state: "settled", delivery: "delivered_unverified" });
  expect(await f.control.drainOperationAudits()).toBe(true);
  const receipt = await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get();
  expect(receipt?.value).not.toContain("SECRET CONTENT");
  expect(receipt?.value).not.toContain("@s1:e1");
  expect(JSON.parse(receipt!.value)).toMatchObject({
    auditPending: true,
    operation: { state: "settled" },
  });
  const effectCalls = f.calls.filter((args) => args[2] === "set-value").length;
  offline = false;
  await f.restart();
  await f.control.drainOperationAudits();
  expect(delivered).toHaveLength(2);
  expect(JSON.stringify(delivered)).not.toContain("SECRET CONTENT");
  expect(await f.request(input, agent)).toEqual({ operation: result.operation });
  expect(f.calls.filter((args) => args[2] === "set-value")).toHaveLength(effectCalls);
  expect(
    JSON.parse(
      (await f.store.db.prepare("SELECT value FROM desktop_control_receipts").get())!.value,
    ).auditPending,
  ).toBe(false);
});
it("does not emit action audits for status/configuration/snapshot reads", async () => {
  const sink = vi.fn(async () => {});
  const f = await setup({ onOperation: sink });
  await f.request({ op: "status" });
  await f.configure();
  await f.snapshot();
  await f.control.drainOperationAudits();
  expect(sink).not.toHaveBeenCalled();
});
it("journals a known action outcome under trusted bookkeeping after caller revocation but discloses nothing", async () => {
  let active = true;
  let effects = 0;
  const audits: { operation: { state: string; delivery: string } }[] = [];
  const run: DesktopRunner = async (_binary, args) => {
    const command = args[2];
    if (command === "list-apps")
      return envelope(command, { apps: [{ name: "Notepad", pid: 123 }] });
    if (command === "snapshot")
      return envelope(command, {
        app: "Notepad",
        window: { id: "w-1", title: "Editor" },
        snapshot_id: "s1",
        complete: true,
        tree: { ref_id: "@s1:e1" },
      });
    effects++;
    active = false;
    return envelope(command, { disposition: { delivery: "delivered_verified", retry: "unsafe" } });
  };
  const f = await setup({
    run,
    onOperation: async (event) => {
      audits.push(event);
    },
  });
  await f.configure();
  await f.snapshot();
  const input = {
    op: "act",
    requestId: "revoked-audit",
    snapshotId: "s1",
    ref: "@s1:e1",
    action: "click",
  };
  await expect(
    f.store.db.withAuthorization(
      async () => active,
      () => f.request(input, agent),
    ),
  ).rejects.toThrow();
  await f.control.drainOperationAudits();
  expect(audits).toContainEqual(
    expect.objectContaining({
      operation: expect.objectContaining({ state: "settled", delivery: "delivered_verified" }),
    }),
  );
  active = true;
  expect((await f.request(input, agent)).operation?.delivery).toBe("delivered_verified");
  expect(effects).toBe(1);
});
it("a newer emergency Stop fences already accepted configure, resume and snapshot requests", async () => {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let hold = false;
  const f = await setup({
    authorize: async () => {
      if (hold) {
        hold = false;
        entered.resolve();
        await released.promise;
      }
      return true;
    },
  });
  await f.configure();
  const configuration = (await f.request({ op: "status" })).configuration!;
  hold = true;
  const { version, ...fields } = configuration;
  const before = f.request({ op: "configure", expectedVersion: version, configuration: fields });
  await entered.promise;
  const resume = f.request({ op: "resume" });
  const snapshot = f.request({ op: "snapshot", app: "Notepad" });
  const stop = f.request({ op: "stop" });
  const results = Promise.allSettled([before, resume, snapshot, stop]);
  released.resolve();
  expect((await results).map((result) => result.status)).toEqual([
    "rejected",
    "rejected",
    "rejected",
    "fulfilled",
  ]);
  const stopped = await f.request({ op: "status" });
  expect(stopped.status?.stopped).toBe(true);
  expect(stopped.configuration?.enabled).toBe(false);
  expect(f.calls).toEqual([["permissions"]]);
  await f.request({ op: "resume" });
  expect((await f.request({ op: "status" })).configuration?.enabled).toBe(true);
});
const envelope = (command: string, data: unknown, ok = true) => ({
  stdout: JSON.stringify({ version: "2.5", ok, command, ...(ok ? { data } : { error: data }) }),
  exitCode: ok ? 0 : 1,
});
it("reports helper permissions while disabled without activating desktop control", async () => {
  const run = vi.fn(async () =>
    envelope("permissions", {
      accessibility: { state: "denied" },
      screen_recording: { state: "not_determined" },
    }),
  );
  const f = await setup({ run });
  const configured = await f.configure();
  const { version, ...configuration } = configured.configuration!;
  await f.request({
    op: "configure",
    expectedVersion: version,
    configuration: { ...configuration, enabled: false },
  });
  const status = (await f.request({ op: "status" })).status!;
  expect(status).toMatchObject({
    enabled: false,
    active: false,
    verified: true,
    permissions: {
      accessibility: "denied",
      screenRecording: "not-determined",
      source: "agent-desktop",
    },
  });
  await f.request({ op: "status" });
  expect(run).toHaveBeenCalledTimes(1);
  writeFileSync(f.binary, "changed");
  expect((await f.request({ op: "status" })).status?.permissions).toMatchObject({
    source: "unavailable",
    accessibility: "unknown",
    screenRecording: "unknown",
  });
});

it("preserves elevated-target error messages and disposition in durable operation receipts", async () => {
  if (process.platform !== "win32") return;
  const f = await setup({
    run: async (_binary, args) =>
      envelope(
        args[2],
        {
          code: "PERM_DENIED",
          platform_detail: "COM HRESULT 0x80070005 (E_ACCESSDENIED: Access is denied)",
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
        false,
      ),
  });
  await f.configure();
  const input = { op: "launch", requestId: "elevated", app: "Notepad" };
  const result = await f.request(input);
  expect(result.operation).toMatchObject({
    errorCode: "target-elevated",
    ok: false,
    delivery: "not_delivered",
    retry: "safe",
    errorMessage:
      "This window may be running as administrator. ByPilot can request Windows approval for one desktop.pointer click with target=window, app and windowId.",
  });
  await f.restart();
  expect(await f.request(input)).toEqual(result);
});

async function setup(options: DesktopControlPorts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-desktop-adapter-"));
  const path = join(dir, "host.db");
  const binary = join(dir, "agent-desktop.exe");
  const bytes = "fixture, never executable";
  writeFileSync(binary, bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const calls: string[][] = [];
  const runner: DesktopRunner = async (_binary, args) => {
    calls.push(args);
    const command = args[2] === "--headed" ? args[3] : args[2];
    if (command === "list-apps")
      return envelope(command, { apps: [{ name: "Notepad", pid: 123 }] });
    if (command === "snapshot")
      return envelope(command, {
        app: "Notepad",
        window: { id: "w-1", title: "Editor" },
        snapshot_id: "s1",
        complete: true,
        tree: {
          role: "window",
          children: [
            { role: "button", name: "Save", ref_id: "@s1:e1" },
            { role: "list", name: "Files", ref_id: "@s1:e2" },
          ],
        },
      });
    return envelope(command, {
      action: command,
      disposition: { delivery: "delivered_unverified", retry: "unsafe" },
    });
  };
  let store = new HostStore(path);
  await store.ready;
  const ports: DesktopControlPorts = {
    presence: async () => ({ supported: true, locked: false }),
    run: runner,
    platform: "linux",
    ...options,
  };
  let control = new HostDesktopControl(store, ports);
  await control.ready;
  const f = {
    binary,
    digest,
    calls,
    get control() {
      return control;
    },
    get store() {
      return store;
    },
    request: (input: unknown, principal: DesktopControlPrincipal = owner) =>
      control.request(input, principal),
    configure: () =>
      control.request(
        {
          op: "configure",
          expectedVersion: 0,
          configuration: {
            enabled: true,
            binaryPath: binary,
            binarySha256: digest,
            allowedApps: ["Notepad"],
            allowPhysicalInput: false,
          },
        },
        owner,
      ),
    snapshot: async () => {
      const result = await control.request({ op: "snapshot", app: "Notepad" }, agent);
      return result.snapshot!;
    },
    restart: async () => {
      await control.close();
      await store.close();
      store = new HostStore(path);
      await store.ready;
      control = new HostDesktopControl(store, ports);
      await control.ready;
    },
  };
  cleanups.push(async () => {
    await control.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}
it("starts disabled with truthful installation status and owner-only configuration", async () => {
  const f = await setup();
  const status = await f.request({ op: "status" });
  expect(status.status).toMatchObject({ installed: false, verified: false, enabled: false });
  await expect(
    f.control.request(
      {
        op: "configure",
        expectedVersion: 0,
        configuration: {
          enabled: true,
          binaryPath: f.binary,
          binarySha256: f.digest,
          allowedApps: ["Notepad"],
          allowPhysicalInput: false,
        },
      },
      agent,
    ),
  ).rejects.toThrow("owner");
  await f.configure();
  expect((await f.request({ op: "status" })).status!.verified).toBe(true);
  await expect(f.configure()).rejects.toThrow("changed");
});
it("binds exact qualified refs to the caller, app, process and configuration", async () => {
  const f = await setup();
  await f.configure();
  await expect(f.control.request({ op: "snapshot", app: "Browser" }, agent)).rejects.toThrow(
    "not approved",
  );
  const snapshot = await f.snapshot();
  const input = {
    op: "act",
    requestId: "click-1",
    snapshotId: snapshot.snapshotId,
    ref: "@s1:e1",
    action: "click",
  };
  await expect(f.request(input)).resolves.toMatchObject({
    operation: { errorCode: "stale_snapshot" },
  });
  await expect(f.control.request({ ...input, ref: "@foreign:e1" }, agent)).resolves.toMatchObject({
    operation: { errorCode: "stale_snapshot" },
  });
  const result = await f.control.request(input, agent);
  expect(result.operation).toMatchObject({
    state: "settled",
    delivery: "delivered_unverified",
    retry: "unsafe",
  });
  // The last call is the read-only post-act refresh; the act precedes the app lookup before it.
  expect(f.calls.at(-1)![2]).toBe("snapshot");
  expect(f.calls.at(-3)).not.toContain("--no-trace");
  expect(f.calls.at(-3)).not.toContain("--headed");
});
it("never repeats an uncertain mutation, including after a Host restart", async () => {
  let mutations = 0;
  const f = await setup({
    run: async (_binary, args) => {
      const command = args[2];
      if (command === "list-apps")
        return envelope(command, { apps: [{ name: "Notepad", pid: 123 }] });
      if (command === "snapshot")
        return envelope(command, {
          app: "Notepad",
          window: { id: "w-1", title: "Editor" },
          snapshot_id: "s1",
          complete: false,
          tree: { ref_id: "@s1:e1" },
        });
      mutations++;
      throw new Error("lost after input");
    },
  });
  await f.configure();
  const snapshot = await f.snapshot();
  expect(snapshot.complete).toBe(false);
  const input = {
    op: "act",
    requestId: "unknown",
    snapshotId: "s1",
    ref: "@s1:e1",
    action: "click",
  };
  expect((await f.control.request(input, agent)).operation!.state).toBe("unknown");
  await f.restart();
  expect((await f.control.request(input, agent)).operation!.state).toBe("unknown");
  const canonical = { ...input, op: "act", action: "click" } as const;
  await expect(f.control.actReceipt(canonical, agent, () => true)).resolves.toMatchObject({
    state: "unknown",
  });
  await expect(f.control.actReceipt(canonical, agent, () => false)).rejects.toThrow("revoked");
  await expect(
    f.control.actReceipt({ ...canonical, action: "clear" }, agent, () => true),
  ).rejects.toThrow("preserve");
  expect(mutations).toBe(1);
  await expect(f.control.request({ ...input, action: "clear" }, agent)).rejects.toThrow("preserve");
});
it("blocks unknown/locked presence and rejects changed executable bytes", async () => {
  const f = await setup({ presence: async () => ({ supported: false, locked: true }) });
  await f.configure();
  await expect(f.snapshot()).rejects.toMatchObject({ code: "PRESENCE_UNKNOWN" });
  expect(f.calls).toHaveLength(0);
  expect((await f.request({ op: "status" })).status?.capabilities?.ready).toBe(false);
  const changed = await setup();
  await changed.configure();
  writeFileSync(changed.binary, "replaced bytes");
  await expect(changed.snapshot()).rejects.toMatchObject({ code: "DESKTOP_HELPER_CHECKSUM" });
});
it("never converts headless failure into headed input or treats permission configuration as a per-request grant", async () => {
  const f = await setup();
  await f.configure();
  await f.snapshot();
  await expect(
    f.control.request(
      {
        op: "act",
        requestId: "headed",
        snapshotId: "s1",
        ref: "@s1:e1",
        action: "click",
        headed: true,
      },
      agent,
    ),
  ).resolves.toMatchObject({ operation: { errorCode: "physical_input_not_granted" } });
  await expect(
    f.control.request(
      {
        op: "act",
        requestId: "keyboard",
        snapshotId: "s1",
        ref: "@s1:e1",
        action: "press",
        text: "return",
      },
      agent,
    ),
  ).resolves.toMatchObject({ operation: { errorCode: "foreground_required" } });
});
it("puts literal potentially flag-shaped text after the CLI option terminator", async () => {
  const f = await setup();
  await f.configure();
  await f.snapshot();
  await f.control.request(
    {
      op: "act",
      requestId: "text",
      snapshotId: "s1",
      ref: "@s1:e1",
      action: "set-value",
      text: "--headed $(secret)",
    },
    agent,
  );
  expect(f.calls.at(-3)!.slice(-3)).toEqual(["--", "@s1:e1", "--headed $(secret)"]);
});
it("aborts its own pending CLI on Stop and persists disabled state", async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let aborted = false;
  const f = await setup({
    run: async (_binary, args, { signal }) => {
      // Status probes permissions under its own 5 s abort deadline. Answer it, so that only
      // Stop can abort the one command left pending.
      if (args[0] === "permissions")
        return envelope("permissions", {
          accessibility: { state: "granted" },
          screen_recording: { state: "granted" },
        });
      const command = args[2];
      if (command === "list-apps")
        return envelope(command, { apps: [{ name: "Notepad", pid: 123 }] });
      if (command === "snapshot")
        return envelope(command, {
          app: "Notepad",
          window: { id: "w-1", title: "Editor" },
          snapshot_id: "s1",
          complete: true,
          tree: { ref_id: "@s1:e1" },
        });
      entered();
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("cancelled"));
          },
          { once: true },
        ),
      );
    },
  });
  await f.configure();
  await f.snapshot();
  const action = f.control.request(
    { op: "act", requestId: "slow", snapshotId: "s1", ref: "@s1:e1", action: "click" },
    agent,
  );
  await started;
  expect((await f.request({ op: "status" })).status!.active).toBe(true);
  await f.request({ op: "stop" });
  expect(aborted).toBe(true);
  expect((await action).operation!.delivery).toBe("unknown");
  await f.restart();
  expect((await f.request({ op: "status" })).configuration!.enabled).toBe(false);
});
it.each(["Alt+F4", " ALT + f4 ", "Win+L", "Windows+L", "Meta+L"])(
  "refuses dangerous shortcut %s even with exact physical consent",
  async (chord) => {
    const f = await setup({ physicalGrant: async () => true });
    await f.configure();
    await f.request({
      op: "configure",
      expectedVersion: 1,
      configuration: {
        enabled: true,
        binaryPath: f.binary,
        binarySha256: f.digest,
        allowedApps: ["Notepad"],
        allowPhysicalInput: true,
      },
    });
    await f.snapshot();
    await expect(
      f.request(
        {
          op: "act",
          requestId: `unsafe-${chord}`,
          snapshotId: "s1",
          ref: "@s1:e1",
          action: "press",
          text: chord,
          headed: true,
        },
        agent,
      ),
    ).rejects.toThrow("Invalid scoped keyboard shortcut");
    expect(f.calls.some((args) => args.includes("press"))).toBe(false);
  },
);
it.each(["Ctrl+Win+Left", "Win+Shift+S", "Ctrl+S", "Alt+Tab", "Ctrl+F4", "Win+Left"])(
  "does not treat %s as a dangerous shortcut",
  (chord) => expect(isForbiddenDesktopShortcut(chord, "win32")).toBe(false),
);
it.each(["Alt+F4", " ALT + f4 ", "Win+L", "Windows+L", "Meta+L", "Ctrl+Super+L", "l+win", "win-l"])(
  "forbids %s",
  (chord) => expect(isForbiddenDesktopShortcut(chord, "win32")).toBe(true),
);
async function physicalSetup() {
  const grants: string[] = [];
  const f = await setup({
    physicalGrant: async (_principal, op) => {
      grants.push(op.action);
      return true;
    },
  });
  await f.configure();
  await f.request({
    op: "configure",
    expectedVersion: 1,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["Notepad"],
      allowPhysicalInput: true,
    },
  });
  return { f, grants };
}
const act = (extra: Record<string, unknown>) => ({
  op: "act",
  requestId: `r-${JSON.stringify(extra)}`,
  snapshotId: "s1",
  ref: "@s1:e1",
  ...extra,
});
it("scrolls headless by direction and amount without a physical grant", async () => {
  const f = await setup();
  await f.configure();
  await f.snapshot();
  const response = await f.control.request(
    act({ action: "scroll", direction: "down", amount: 5 }),
    agent,
  );
  expect(response.operation!.ok).toBe(true);
  const call = f.calls.find((args) => args[2] === "scroll")!;
  expect(call).not.toContain("--headed");
  expect(call.slice(-6)).toEqual(["--direction", "down", "--amount", "5", "--", "@s1:e1"]);
});
it.each([
  ["hover", {}],
  ["drag", { toRef: "@s1:e2" }],
  ["focus-window", {}],
] as const)("%s needs the physical-input grant and never runs headless", async (action, extra) => {
  const f = await setup();
  await f.configure();
  await f.snapshot();
  await expect(f.control.request(act({ action, ...extra }), agent)).resolves.toMatchObject({
    operation: { errorCode: "foreground_required", delivery: "not_delivered" },
  });
  await expect(
    f.control.request(act({ action, ...extra, headed: true }), agent),
  ).resolves.toMatchObject({
    operation: { errorCode: "physical_input_not_granted", delivery: "not_delivered" },
  });
  expect(f.calls.some((args) => args.includes(action))).toBe(false);
});
it("delivers hover, drag and focus-window headed through the same grant", async () => {
  const { f, grants } = await physicalSetup();
  await f.snapshot();
  await f.control.request(act({ action: "hover", headed: true }), agent);
  await f.snapshot();
  await f.control.request(act({ action: "drag", toRef: "@s1:e2", headed: true }), agent);
  await f.snapshot();
  await f.control.request(act({ action: "focus-window", headed: true }), agent);
  expect(grants).toEqual(["hover", "drag", "focus-window"]);
  const find = (name: string) =>
    f.calls.find((args) => args[2] === "--headed" && args[3] === name)!.slice(3);
  expect(find("hover")).toEqual(["hover", "--timeout-ms", "5000", "--", "@s1:e1"]);
  expect(find("drag")).toEqual([
    "drag",
    "--timeout-ms",
    "5000",
    "--from",
    "@s1:e1",
    "--to",
    "@s1:e2",
  ]);
  expect(find("focus-window")).toEqual(["focus-window", "--app", "Notepad", "--window-id", "w-1"]);
});
it("rejects mismatched drag, scroll and destination parameters before any journal or command", async () => {
  const { f } = await physicalSetup();
  await f.snapshot();
  const effects = () => f.calls.filter((args) => args[2] !== "list-apps").length;
  const before = effects();
  for (const bad of [
    { action: "drag", headed: true },
    { action: "drag", toRef: "@s1:e99", headed: true },
    { action: "click", toRef: "@s1:e2" },
    { action: "scroll" },
    { action: "click", direction: "up" },
    { action: "click", amount: 2 },
  ])
    await expect(f.control.request(act(bad), agent)).rejects.toThrow();
  expect(effects()).toBe(before);
});
it("stores the owner-only permission mode, defaults old configs to ask and covers every app only in full access", async () => {
  const f = await setup();
  expect((await f.configure()).configuration).toMatchObject({
    permissionMode: "ask",
    allowAllApps: false,
  });
  expect(await f.control.permission()).toEqual({ mode: "ask" });
  const base = {
    enabled: true,
    binaryPath: f.binary,
    binarySha256: f.digest,
    allowedApps: ["Notepad"],
    allowPhysicalInput: false,
  };
  const asking = await f.request({
    op: "configure",
    expectedVersion: 1,
    configuration: { ...base, permissionMode: "ask", allowAllApps: true },
  });
  expect(asking.configuration).toMatchObject({ permissionMode: "ask", allowAllApps: false });
  const full = await f.request({
    op: "configure",
    expectedVersion: 2,
    configuration: { ...base, permissionMode: "full" },
  });
  expect(full.configuration).toMatchObject({ permissionMode: "full", allowAllApps: true });
  expect(await f.control.permission()).toEqual({ mode: "full" });
  expect(await f.control.appAllowed("Anything")).toBe(true);
  await expect(
    f.control.request(
      {
        op: "configure",
        expectedVersion: 3,
        configuration: { ...base, permissionMode: "full", allowAllApps: true },
      },
      agent,
    ),
  ).rejects.toThrow("owner");
});
it("remembers an owner-approved app without retiring live snapshots", async () => {
  const f = await setup();
  await f.configure();
  const snapshot = await f.snapshot();
  expect(await f.control.appAllowed("Browser")).toBe(false);
  await expect(f.control.allowApp("-option")).rejects.toThrow("plain");
  await f.control.allowApp("Browser");
  await f.control.allowApp("Browser");
  expect(await f.control.appAllowed("Browser")).toBe(true);
  const status = await f.request({ op: "status" });
  expect(status.configuration).toMatchObject({ allowedApps: ["Notepad", "Browser"], version: 2 });
  // The snapshot taken before the approval still pages.
  const page = await f.control.request(
    { op: "snapshot", app: "Notepad", cursor: `0:${snapshot.snapshotId}` },
    agent,
  );
  expect(page.snapshot?.snapshotId).toBe(snapshot.snapshotId);
});
it("keeps Host presence headless and treats unsupported, failed and malformed reads as a locked, unsupported desktop", async () => {
  const read = await readDesktopPresence({
    platform: "win32",
    read: async () => '{"locked":false,"supported":true,"idleMs":20}',
  });
  expect(read).toEqual({ locked: false, supported: true, idleMs: 20 });
  expect(await readDesktopPresence({ platform: "freebsd" })).toEqual({
    locked: true,
    supported: false,
  });
  expect(
    await readDesktopPresence({ platform: "win32", read: async () => '{"locked":false}' }),
  ).toEqual({ locked: true, supported: false });
});
it.runIf(process.platform === "win32")(
  "compiles the fixed presence helper and validates its native layout without reading or driving the desktop",
  async () => {
    const source =
      WINDOWS_DESKTOP_PRESENCE_SCRIPT.split("while (")[0] +
      "[Runtime.InteropServices.Marshal]::SizeOf([type][BycodaDesktopPresence+Info])";
    const stdout = await new Promise<string>((resolve, reject) =>
      execFile(
        join(
          process.env.SystemRoot ?? "C:/Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", source],
        { windowsHide: true, shell: false, timeout: 15000, encoding: "utf8" },
        (error, result) => (error ? reject(error) : resolve(result)),
      ),
    );
    expect(stdout.trim()).toBe("232");
  },
);
const bigTree = (id: string, count: number) => ({
  role: "window",
  ref_id: `@${id}:root`,
  children: Array.from({ length: count }, (_, i) => ({
    role: "button",
    name: `Button ${i} ${"x".repeat(40)}`,
    ref_id: `@${id}:e${i}`,
  })),
});
function pagedRunner(options: { failRefresh?: boolean } = {}) {
  let counter = 0;
  const runner: DesktopRunner = async (_binary, args) => {
    const command = args[2] === "--headed" ? args[3] : args[2];
    if (command === "list-apps")
      return envelope(command, { apps: [{ name: "Notepad", pid: 123 }] });
    if (command === "snapshot") {
      if (options.failRefresh && counter > 0) throw new Error("helper gone");
      const id = `s${++counter}`;
      return envelope(command, {
        app: "Notepad",
        window: { id: "w-1", title: "Editor" },
        snapshot_id: id,
        complete: true,
        tree: bigTree(id, 800),
      });
    }
    return envelope(command, {
      action: command,
      disposition: { delivery: "delivered_unverified", retry: "unsafe" },
    });
  };
  return runner;
}
it("pages large snapshots on node boundaries with continuous cursors", async () => {
  const f = await setup({ run: pagedRunner() });
  await f.configure();
  const first = (await f.control.request({ op: "snapshot", app: "Notepad", maxChars: 5000 }, agent))
    .snapshot!;
  expect(first.nextCursor).toBeTruthy();
  const pages = [first.treeJson];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = (
      await f.control.request({ op: "snapshot", app: "Notepad", maxChars: 5000, cursor }, agent)
    ).snapshot!;
    expect(page.snapshotId).toBe(first.snapshotId);
    expect(page.totalChars).toBe(first.totalChars);
    pages.push(page.treeJson);
    cursor = page.nextCursor;
  }
  expect(pages.length).toBeGreaterThan(3);
  const joined = pages.join("\n");
  expect(joined.length).toBe(first.totalChars);
  for (const page of pages) {
    expect(page.length).toBeLessThanOrEqual(5000);
    for (const line of page.split("\n")) expect(line.trim()).toMatch(/^\{.*\}$/);
  }
  expect(new Set(joined.match(/@s1:e\d+/g)).size).toBe(800);
  expect(f.calls).toHaveLength(0);
});
it("does not rerun the helper for cursor reads and binds them to the caller and app", async () => {
  let snapshots = 0;
  const inner = pagedRunner();
  const f = await setup({
    run: async (binary, args, options) => {
      if (args[2] === "snapshot") snapshots++;
      return inner(binary, args, options);
    },
  });
  await f.configure();
  const first = (await f.control.request({ op: "snapshot", app: "Notepad", maxChars: 5000 }, agent))
    .snapshot!;
  const cursor = first.nextCursor!;
  await f.control.request({ op: "snapshot", app: "Notepad", cursor }, agent);
  expect(snapshots).toBe(1);
  await expect(
    f.control.request({ op: "snapshot", app: "Notepad", cursor }, { ...agent, id: "other" }),
  ).rejects.toThrow("cursor");
  await expect(
    f.control.request({ op: "snapshot", app: "Notepad", cursor: "5:missing" }, agent),
  ).rejects.toThrow("cursor");
  await expect(
    f.control.request({ op: "snapshot", app: "Notepad", cursor: "nope" }, agent),
  ).rejects.toThrow("cursor");
});
it("act returns a fresh snapshot and marks the consumed refs expired", async () => {
  const f = await setup({ run: pagedRunner() });
  await f.configure();
  const old = (await f.control.request({ op: "snapshot", app: "Notepad" }, agent)).snapshot!;
  const act = {
    op: "act",
    requestId: "a1",
    snapshotId: old.snapshotId,
    ref: `@${old.snapshotId}:e1`,
    action: "click",
  };
  const result = await f.control.request(act, agent);
  expect(result.refsExpired).toBe(true);
  expect(result.next).toMatchObject({ snapshotId: "s2", app: "Notepad" });
  await expect(f.control.request({ ...act, requestId: "a2" }, agent)).resolves.toMatchObject({
    operation: { errorCode: "stale_snapshot", delivery: "not_delivered" },
  });
  const fresh = await f.control.request(
    { ...act, requestId: "a3", snapshotId: "s2", ref: "@s2:e2" },
    agent,
  );
  expect(fresh.operation?.ok).toBe(true);
});
it("a failed post-act refresh never fails the act", async () => {
  const f = await setup({ run: pagedRunner({ failRefresh: true }) });
  await f.configure();
  const old = (await f.control.request({ op: "snapshot", app: "Notepad" }, agent)).snapshot!;
  const result = await f.control.request(
    { op: "act", requestId: "a1", snapshotId: "s1", ref: "@s1:e1", action: "click" },
    agent,
  );
  expect(old.snapshotId).toBe("s1");
  expect(result.operation).toMatchObject({ state: "settled", ok: true });
  expect(result.refsExpired).toBe(true);
  expect(result.next).toMatchObject({ error: expect.stringContaining("helper gone") });
});

it("a voice correction interrupts its pending administrator click without globally stopping the next action", async () => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const source = { threadId: "room", action: "desktop.pointer", requestId: "voice-interrupt" };
  registerVoiceDesktop("host", "device", source, response);
  const entered = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<void>();
  let attempts = 0;
  const f = await setup({
    platform: "win32",
    byPilot: {
      listWindows: vi.fn(),
      windowAction: vi.fn(),
      captureScreen: vi.fn(),
      openTarget: vi.fn(),
      close: vi.fn(),
      pointerAction: async (_input, authority) => {
        attempts++;
        if (!authority) throw new Error("No authority");
        if (attempts === 1) {
          entered.resolve(authority.signal);
          await finish.promise;
        }
        return authority.signal.aborted
          ? { ok: false, verified: false, code: "approval_expired", delivery: "not_delivered" }
          : { ok: true, verified: true };
      },
    },
  });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["Notepad"],
      allowPhysicalInput: true,
    },
  });
  const click = (requestId: string) =>
    f.control.request(
      {
        op: "pointer",
        requestId,
        target: "window",
        app: "Notepad",
        windowId: "120",
        action: "click",
        x: 0.5,
        y: 0.5,
      },
      agent,
      () => true,
      () => true,
    );
  const first = withVoiceDesktop(response, () => click("first"));
  const signal = await entered.promise;
  const next = click("correction");
  interruptVoiceDesktop("host", "other", source);
  interruptVoiceDesktop("host", "device", { ...source, threadId: "other" });
  expect(signal.aborted).toBe(false);
  interruptVoiceDesktop("host", "device", source);
  finish.resolve();
  const old = await first;
  response.emit("close");
  expect(signal.aborted).toBe(true);
  expect(old.operation).toMatchObject({ ok: false, delivery: "not_delivered", retry: "unsafe" });
  expect((await next).operation?.ok).toBe(true);
  expect((await click("first")).operation).toEqual(old.operation);
  expect(attempts).toBe(2);
});

it.each(["stop", "revoke", "cancel", "partial"])(
  "fences and journals a pending ByPilot administrator click on %s",
  async (reason) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let approved = true;
    let calls = 0;
    const f = await setup({
      platform: "win32",
      byPilot: {
        listWindows: vi.fn(),
        windowAction: vi.fn(),
        captureScreen: vi.fn(),
        openTarget: vi.fn(),
        close: vi.fn(),
        pointerAction: async (_input, authority) => {
          calls++;
          if (!authority) throw new Error("missing click authority");
          expect(await authority.authorize()).toBe(true);
          entered.resolve();
          await release.promise;
          if (reason === "stop") expect(authority.signal.aborted).toBe(true);
          if (reason === "revoke") expect(await authority.authorize()).toBe(false);
          return {
            ok: false,
            verified: false,
            delivery: reason === "partial" ? "delivered_unverified" : "not_delivered",
            code:
              reason === "partial"
                ? "partial_input"
                : reason === "cancel"
                  ? "owner_cancelled"
                  : "approval_expired",
          };
        },
      },
    });
    await f.request({
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        binaryPath: f.binary,
        binarySha256: f.digest,
        allowedApps: ["Notepad"],
        allowPhysicalInput: true,
      },
    });
    const click = () =>
      f.control.request(
        {
          op: "pointer",
          requestId: "admin-1",
          target: "window",
          app: "Notepad",
          windowId: "120",
          action: "click",
          x: 0.5,
          y: 0.5,
        },
        agent,
        () => true,
        () => approved,
      );
    const pending = click();
    await entered.promise;
    if (reason === "revoke") approved = false;
    const stop = reason === "stop" ? f.request({ op: "stop" }) : undefined;
    release.resolve();
    const { operation } = await pending;
    expect(operation).toMatchObject({
      state: "settled",
      ok: false,
      retry: "unsafe",
      delivery: reason === "partial" ? "delivered_unverified" : "not_delivered",
    });
    await stop;
    approved = true;
    if (!stop) expect((await click()).operation).toEqual(operation);
    expect(calls).toBe(1);
  },
);

it("lets the owner stop work with Esc and holds input while the mouse moves", async () => {
  let emit: (type: "stop" | "takeover" | "rested") => void = () => {};
  const started = vi.fn();
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const pointerAction = vi.fn(async (_input: unknown, authority?: { signal?: AbortSignal }) => {
    if (pointerAction.mock.calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
    return authority?.signal?.aborted
      ? { ok: false, verified: false, delivery: "not_delivered" as const, code: "owner_cancelled" }
      : { ok: true, verified: true, delivery: "delivered_verified" as const };
  });
  const f = await setup({
    platform: "win32",
    byPilot: {
      listWindows: vi.fn(async () => []),
      windowAction: vi.fn(),
      captureScreen: vi.fn(),
      openTarget: vi.fn(),
      pointerAction,
      close: vi.fn(),
    },
    ownerInput: (options) => {
      emit = (type) => options.onEvent({ type, at: 0 });
      return {
        start: started,
        stop: vi.fn(),
        close: vi.fn(),
        state: "active",
        unavailableReason: undefined,
        whenSettled: async () => "active",
      };
    },
  });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["chrome"],
      allowPhysicalInput: true,
    },
  });
  await f.request({ op: "status" });
  expect(started).not.toHaveBeenCalled();
  const click = (requestId: string, principal = agent) =>
    f.control.request(
      { op: "pointer", requestId, target: "screen", action: "click", x: 0.5, y: 0.5 },
      principal,
      () => true,
      () => true,
    );
  const running = click("one");
  await entered.promise;
  const queued = expect(click("two")).rejects.toMatchObject({
    code: "OWNER_CANCELLED",
    preEffect: true,
  });
  emit("stop");
  release.resolve();
  expect((await running).operation).toMatchObject({ ok: false, errorCode: "owner_cancelled" });
  await queued;
  expect(pointerAction).toHaveBeenCalledOnce();
  // The switch stays on and the assistant heard about the stop, so new work runs.
  expect((await f.request({ op: "status" })).status).toMatchObject({
    enabled: true,
    stopped: false,
  });
  expect((await click("three")).operation?.ok).toBe(true);
  // Between two steps nobody hears it, so the next step of that conversation is refused once.
  emit("stop");
  await expect(click("four")).rejects.toMatchObject({ code: "OWNER_CANCELLED" });
  expect((await click("five")).operation?.ok).toBe(true);
  const before = pointerAction.mock.calls.length;
  emit("takeover");
  const held = click("six");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(pointerAction).toHaveBeenCalledTimes(before);
  emit("rested");
  expect((await held).operation?.ok).toBe(true);
  emit("takeover");
  const stopped = click("seven");
  await vi.waitFor(async () =>
    expect((await f.request({ op: "status" })).status?.active).toBe(true),
  );
  emit("stop");
  expect((await stopped).operation).toMatchObject({
    ok: false,
    errorCode: "owner_cancelled",
    delivery: "not_delivered",
    retry: "unsafe",
  });
  expect(pointerAction).toHaveBeenCalledTimes(before + 1);
  emit("rested");
  await f.request({ op: "status" });

  // Any shortcut can close or change something, so only volume and media keys pass a moving mouse.
  const press = (requestId: string, keys: string) =>
    f.control.request(
      { op: "pointer", requestId, target: "screen", action: "press", keys },
      agent,
      () => true,
      () => true,
    );
  emit("takeover");
  expect((await press("volume", "volup")).operation?.ok).toBe(true);
  const calls = pointerAction.mock.calls.length;
  const shortcut = press("shortcut", "ctrl+w");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(pointerAction).toHaveBeenCalledTimes(calls);
  emit("rested");
  expect((await shortcut).operation?.ok).toBe(true);

  // The mouse moves after the first check, while the engine prepares the native step.
  pointerAction.mockImplementationOnce(async (_input, authority) => {
    emit("takeover");
    await confirmAuthority(authority);
    return { ok: true, verified: true, delivery: "delivered_verified" as const };
  });
  expect((await click("late")).operation).toMatchObject({
    ok: false,
    errorCode: "OWNER_TAKEOVER",
    delivery: "not_delivered",
    retry: "unsafe",
  });
});

it.each(["lwin+l", "l+rwin", "lalt+f4", "f4+option", "cmd+l", "f4+menu"])(
  "blocks translated shortcuts in any order: %s",
  (keys) => {
    expect(isForbiddenDesktopShortcut(keys, "win32")).toBe(true);
    expect(isForbiddenDesktopShortcut(keys, "linux")).toBe(true);
    expect(isForbiddenDesktopShortcut("q+lshift+command", "darwin")).toBe(true);
  },
);

it("pins operator input after approval and never clicks a changed native frame", async () => {
  let captures = 0;
  const bounds = { x: -1000, y: 0, width: 800, height: 600 };
  const window = {
    id: "101",
    title: "Canvas 4111 1111 1111 1111",
    app: "Studio",
    pid: 42,
    minimized: false,
    maximized: false,
    foreground: true,
    bounds,
  };
  const pointerAction = vi.fn();
  const f = await setup({
    platform: "win32",
    run: async () => {
      throw new Error("No accessibility tree");
    },
    byPilot: {
      listWindows: async () => [window],
      pointerAction,
      windowAction: vi.fn(),
      openTarget: vi.fn(),
      close: vi.fn(),
      ocrScreen: async () => ({
        engine: "native",
        scope: "window",
        width: 800,
        height: 600,
        fullText: "Open",
        matches: [{ text: "Open", x: 0.25, y: 0.25, width: 0.04, height: 0.04 }],
      }),
      captureScreen: async () => ({
        masked: true,
        data: ++captures <= 2 ? "frame-one" : "frame-two",
        width: 800,
        height: 600,
        monitor: 0,
        bounds,
      }),
    },
  });
  await f.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["Studio"],
      permissionMode: "full",
      allowPhysicalInput: true,
    },
  });
  const tools = new ConversationDesktopControlTools({
    desktop: f.control,
    store: f.store,
    environmentId: "host",
    platform: "win32",
    presence: async () => ({ supported: true, locked: false, ownerPresent: true }),
  });
  const read = await tools.call(
    "desktop.workflow",
    { action: "operate", requestId: "prior", steps: [{ kind: "read" }] },
    { kind: "assistant-thread", threadId: "thread", provider: "assistant", projectId: "project" },
    undefined,
    () => true,
  );
  const frameId = JSON.parse(read.dataJson!).observation.frameId;
  const result = await tools.call(
    "desktop.workflow",
    {
      action: "operate",
      requestId: "frame-check",
      steps: [{ kind: "click", target: { frameId, x: 0.25, y: 0.25 } }],
    },
    { kind: "assistant-thread", threadId: "thread", provider: "assistant", projectId: "project" },
    undefined,
    () => true,
  );
  expect(pointerAction).not.toHaveBeenCalled();
  expect(captures).toBeGreaterThanOrEqual(3);
  expect(result.screenshot?.data).toBe("frame-two");
  expect(JSON.parse(result.dataJson!)).toMatchObject({
    verified: false,
    steps: [{ delivery: "not_delivered" }],
  });
  pointerAction.mockResolvedValue({ ok: true, delivery: "delivered_unverified", verified: false });
  const scroll = await tools.call(
    "desktop.workflow",
    { action: "operate", requestId: "scroll", steps: [{ kind: "scroll", direction: "down" }] },
    { kind: "assistant-thread", threadId: "thread", provider: "assistant", projectId: "project" },
    undefined,
    () => true,
  );
  expect(pointerAction.mock.calls[0]?.[0]).toMatchObject({
    action: "scroll",
    expectedTitle: window.title,
  });
  expect(scroll.dataJson).not.toContain("4111");
  expect(captures).toBe(6);
});

it("routes ByPilot windows.list (all), screen screenshot, window, pointer and open through Host gates and receipts", async () => {
  const byPilot = {
    listWindows: vi.fn(async () => [
      {
        id: "101",
        title: "Chrome",
        app: "chrome.exe",
        pid: 410,
        minimized: false,
        maximized: false,
        foreground: true,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
      },
      {
        id: "202",
        title: "Secret",
        app: "secret.exe",
        pid: 510,
        minimized: false,
        maximized: false,
        foreground: false,
        bounds: { x: 10, y: 10, width: 400, height: 300 },
      },
    ]),
    windowAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Window minimized.",
    })),
    captureScreen: vi.fn(async () => ({
      masked: true as const,
      data: "iVBORw0KGgo=",
      width: 1280,
      height: 720,
      monitor: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    })),
    pointerAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Clicked.",
    })),
    openTarget: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Opened.",
    })),
    close: vi.fn(),
  };
  const f = await setup({ platform: "win32", byPilot });
  await f.configure();
  await f.request({
    op: "configure",
    expectedVersion: 1,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["chrome"],
      allowPhysicalInput: true,
    },
  });
  // In ask mode (allowAllApps=false), listing all windows filters to approved apps only.
  const listed = await f.control.request({ op: "windows.list" }, agent);
  expect(listed.windows?.map((w) => w.app)).toEqual(["chrome.exe"]);
  // Full-screen screenshot routes to ByPilot captureScreen.
  const screen = await f.control.request({ op: "screenshot", scope: "screen", monitor: 0 }, agent);
  expect(screen.screenshot).toMatchObject({
    scope: "screen",
    monitor: 0,
    width: 1280,
    height: 720,
  });
  // Without physical authority, window/pointer/open are rejected cleanly.
  const denied = await f.control.request(
    { op: "window", requestId: "w-denied", app: "chrome", windowId: "101", action: "minimize" },
    agent,
  );
  expect(denied.operation?.errorCode).toBe("physical_input_not_granted");
  expect(byPilot.windowAction).not.toHaveBeenCalled();
  // With physical authority, window minimize executes once and replays its durable receipt.
  const winReq = {
    op: "window",
    requestId: "w-min",
    app: "chrome",
    windowId: "101",
    action: "minimize",
  } as const;
  const minimized = await f.control.request(
    winReq,
    agent,
    () => true,
    () => true,
  );
  expect(minimized.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  const replay = await f.control.request(
    winReq,
    agent,
    () => true,
    () => true,
  );
  expect(replay.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  expect(byPilot.windowAction).toHaveBeenCalledTimes(1);
  // Pointer click and safe open route through ByPilot with receipts.
  const clicked = await f.control.request(
    {
      op: "pointer",
      requestId: "p-1",
      target: "window",
      app: "chrome",
      windowId: "101",
      action: "click",
      x: 0.95,
      y: 0.02,
    },
    agent,
    () => true,
    () => true,
  );
  expect(clicked.operation?.ok).toBe(true);
  const opened = await f.control.request(
    { op: "open", requestId: "o-1", target: "https://example.com" },
    agent,
    () => true,
    () => true,
  );
  expect(opened.operation?.ok).toBe(true);
  expect(byPilot.openTarget).toHaveBeenCalledWith(
    { target: "https://example.com" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it("advertises and routes ByPilot capabilities on macOS Hosts while keeping Linux unsupported", async () => {
  const byPilot = {
    listWindows: vi.fn(async () => [
      {
        id: "77",
        title: "Safari",
        app: "Safari",
        pid: 88,
        minimized: false,
        maximized: false,
        foreground: true,
        bounds: { x: 0, y: 25, width: 1440, height: 875 },
      },
    ]),
    windowAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Window minimized.",
    })),
    captureScreen: vi.fn(async () => ({
      masked: true as const,
      data: "iVBORw0KGgo=",
      width: 1280,
      height: 800,
      monitor: 0,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
    })),
    pointerAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Clicked.",
    })),
    openTarget: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Opened.",
    })),
    close: vi.fn(),
  };
  const mac = await setup({ platform: "darwin", byPilot });
  await mac.configure();
  await mac.request({
    op: "configure",
    expectedVersion: 1,
    configuration: {
      enabled: true,
      binaryPath: mac.binary,
      binarySha256: mac.digest,
      allowedApps: ["Safari"],
      allowPhysicalInput: true,
    },
  });
  const macStatus = await mac.request({ op: "status" });
  expect(macStatus.status?.capabilities?.byPilot).toBe(true);
  expect((await mac.control.request({ op: "windows.list" }, agent)).windows?.[0]?.app).toBe(
    "Safari",
  );
  expect(
    (await mac.control.request({ op: "screenshot", scope: "screen", monitor: 0 }, agent)).screenshot
      ?.scope,
  ).toBe("screen");
  expect(
    (
      await mac.control.request(
        { op: "window", requestId: "mac-min", app: "Safari", windowId: "77", action: "minimize" },
        agent,
        () => true,
        () => true,
      )
    ).operation?.ok,
  ).toBe(true);
  const linux = await setup({ platform: "linux", byPilot });
  await linux.configure();
  expect((await linux.request({ op: "status" })).status?.capabilities?.byPilot).toBe(true);
});

it("lists every Linux window and opens an app by the name in the owner's language", async () => {
  const installed = vi.mocked(ByPilotLinuxWorker.prototype.installedApps);
  cleanups.push(async () => void installed.mockResolvedValue([]));
  installed.mockResolvedValue([
    {
      name: "LibreOffice Calc",
      executable: "libreoffice",
      aliases: ["LibreOffice Tablo"],
      path: "/usr/share/applications/libreoffice-calc.desktop",
    },
    {
      name: "LibreOffice Writer",
      executable: "libreoffice",
      path: "/usr/share/applications/libreoffice-writer.desktop",
    },
  ]);
  const calls: string[][] = [];
  const window = {
    id: "w-1.99-abc",
    title: "Untitled",
    app_name: "Notepad",
    pid: 7,
    is_focused: true,
    bounds: { x: 0, y: 0, width: 100, height: 80 },
  };
  const linux = await setup({
    platform: "linux",
    run: async (_binary, args) => {
      calls.push(args.slice(2));
      const data = {
        "list-displays": [
          {
            id: "0",
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            is_primary: true,
            scale: 1,
          },
        ],
        "list-windows": [window],
        launch: { app: "Notepad", pid: 7, window },
      }[args[2]];
      return {
        stdout: JSON.stringify({ version: "2.5", ok: true, command: args[2], data }),
        exitCode: 0,
      };
    },
  });
  await linux.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: linux.binary,
      binarySha256: linux.digest,
      allowAllApps: true,
      allowedApps: [],
      allowPhysicalInput: true,
      permissionMode: "full",
    },
  });
  const opened = await linux.request(
    { op: "launch", requestId: "calc", app: "LibreOffice Tablo" },
    agent,
  );
  expect(opened.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  expect(calls.find(([command]) => command === "launch")?.at(-1)).toBe(
    "/usr/share/applications/libreoffice-calc.desktop",
  );
  expect((await linux.request({ op: "windows.list" }, agent)).windows).toMatchObject([
    { id: "w-1.99-abc", app: "Notepad", foreground: true },
  ]);
});

it("aborts a pending non-voice Linux helper read on Stop and resumes cleanly", async () => {
  const calls: string[] = [];
  let holdNext = true;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let aborted = false;
  const window = {
    id: "w-1.99-abc",
    title: "Editor",
    app_name: "Notepad",
    pid: 7,
    is_focused: true,
    bounds: { x: 0, y: 0, width: 100, height: 80 },
  };
  const linux = await setup({
    platform: "linux",
    run: async (_binary, args, { signal }) => {
      if (args[0] === "permissions")
        return envelope("permissions", {
          accessibility: { state: "granted" },
          screen_recording: { state: "granted" },
        });
      const command = args[2];
      calls.push(command);
      if (command === "list-displays" && holdNext) {
        holdNext = false;
        entered();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("cancelled"));
            },
            { once: true },
          ),
        );
      }
      const data = {
        "list-displays": [
          {
            id: "0",
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            is_primary: true,
            scale: 1,
          },
        ],
        "list-windows": [window],
      }[command];
      return {
        stdout: JSON.stringify({ version: "2.5", ok: true, command, data }),
        exitCode: 0,
      };
    },
  });
  await linux.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: linux.binary,
      binarySha256: linux.digest,
      allowAllApps: true,
      allowedApps: [],
      allowPhysicalInput: true,
      permissionMode: "full",
    },
  });
  const pending = linux.control.request({ op: "windows.list" }, agent);
  const settled = expect(pending).rejects.toMatchObject({ code: "DESKTOP_STOPPED" });
  await started;
  expect((await linux.request({ op: "status" })).status!.active).toBe(true);
  await linux.request({ op: "stop" });
  expect(aborted).toBe(true);
  await settled;
  expect(calls).toEqual(["list-displays"]);
  expect((await linux.request({ op: "status" })).configuration!.enabled).toBe(false);
  await linux.request({ op: "resume" });
  expect((await linux.request({ op: "windows.list" }, agent)).windows).toMatchObject([
    { id: "w-1.99-abc", app: "Notepad" },
  ]);
});

it("restores the previous clipboard when Stop arrives during a Linux paste", async () => {
  const calls: { args: string[]; abortedAtStart: boolean; timeoutMs: number }[] = [];
  let pressEntered!: () => void;
  const pressStarted = new Promise<void>((resolve) => {
    pressEntered = resolve;
  });
  let pressAborted = false;
  const linux = await setup({
    platform: "linux",
    run: async (_binary, args, { signal, timeoutMs }) => {
      if (args[0] === "permissions")
        return envelope("permissions", {
          accessibility: { state: "granted" },
          screen_recording: { state: "granted" },
        });
      const helperArgs = args.slice(2);
      const command = helperArgs[0];
      calls.push({ args: helperArgs, abortedAtStart: signal.aborted, timeoutMs });
      if (command === "press") {
        pressEntered();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              pressAborted = true;
              reject(new Error("cancelled"));
            },
            { once: true },
          ),
        );
      }
      const data = {
        "list-displays": [
          {
            id: "0",
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            is_primary: true,
            scale: 1,
          },
        ],
        "clipboard-get": { type: "text", text: "owner's saved text" },
        "clipboard-set": { disposition: { delivery: "delivered_verified" } },
      }[command];
      return {
        stdout: JSON.stringify({ version: "2.5", ok: true, command, data }),
        exitCode: 0,
      };
    },
  });
  await linux.request({
    op: "configure",
    expectedVersion: 0,
    configuration: {
      enabled: true,
      binaryPath: linux.binary,
      binarySha256: linux.digest,
      allowAllApps: true,
      allowedApps: [],
      allowPhysicalInput: true,
      permissionMode: "full",
    },
  });
  const pending = linux.control.request(
    {
      op: "pointer",
      requestId: "linux-paste-stop-1",
      target: "screen",
      action: "paste",
      text: "pasted text",
    },
    agent,
    () => true,
    () => true,
  );
  await pressStarted;
  await linux.request({ op: "stop" });
  expect(pressAborted).toBe(true);
  await pending.catch(() => undefined);
  const restores = calls.filter(
    (entry) => entry.args[0] === "clipboard-set" && entry.args[2] === "owner's saved text",
  );
  expect(restores).toHaveLength(1);
  expect(restores[0]!.abortedAtStart).toBe(false);
  expect(restores[0]!.timeoutMs).toBeLessThanOrEqual(5_000);
});

it("aborts a pending Linux tesseract OCR read on disable and allows re-enabling", async () => {
  const png = (await encodePng(64, 64, new Uint8Array(64 * 64 * 3).fill(255))).toString("base64");
  const tsv =
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n4\t1\t1\t1\t1\t0\t1\t1\t20\t10\t-1\t\n5\t1\t1\t1\t1\t1\t1\t1\t20\t10\t96\tReady\n";
  let holdOcr = true;
  let ocrEntered!: () => void;
  const ocrStarted = new Promise<void>((resolve) => {
    ocrEntered = resolve;
  });
  let ocrAborted = false;
  const execCalls: string[] = [];
  const helper: LinuxHelper = async (args) => {
    const command = args[0];
    if (command === "list-displays")
      return {
        ok: true,
        data: [
          {
            id: "0",
            bounds: { x: 0, y: 0, width: 64, height: 64 },
            is_primary: true,
            scale: 1,
          },
        ],
      };
    if (command === "list-windows") return { ok: true, data: [] };
    if (command === "screenshot")
      return { ok: true, data: { format: "png", data: png, width: 64, height: 64 } };
    return { ok: true, data: {} };
  };
  const byPilot = createByPilotLinux({
    helper,
    readDir: async () => [],
    exec: async (file, _args, { signal }) => {
      execCalls.push(file);
      if (holdOcr) {
        holdOcr = false;
        ocrEntered();
        return new Promise((_resolve, reject) =>
          signal?.addEventListener(
            "abort",
            () => {
              ocrAborted = true;
              reject(new Error("cancelled"));
            },
            { once: true },
          ),
        );
      }
      return { stdout: tsv };
    },
  });
  const linux = await setup({ platform: "linux", byPilot });
  const baseConfig = {
    binaryPath: linux.binary,
    binarySha256: linux.digest,
    allowAllApps: true,
    allowedApps: [],
    allowPhysicalInput: true,
    permissionMode: "full" as const,
  };
  await linux.request({
    op: "configure",
    expectedVersion: 0,
    configuration: { ...baseConfig, enabled: true },
  });
  const pending = linux.control.request({ op: "screenshot", scope: "screen", monitor: 0 }, agent);
  const settled = expect(pending).rejects.toMatchObject({ code: "DESKTOP_STOPPED" });
  await ocrStarted;
  expect((await linux.request({ op: "status" })).status!.active).toBe(true);
  await linux.request({
    op: "configure",
    expectedVersion: 1,
    configuration: { ...baseConfig, enabled: false },
  });
  expect(ocrAborted).toBe(true);
  await settled;
  expect(execCalls).toEqual(["tesseract"]);
  await linux.request({
    op: "configure",
    expectedVersion: 2,
    configuration: { ...baseConfig, enabled: true },
  });
  const capture = await linux.request({ op: "screenshot", scope: "screen", monitor: 0 }, agent);
  expect(capture.screenshot?.scope).toBe("screen");
});

it("routes ByPilot power pack ops (ocr, apps, files, monitors, system, waitFor, move-to-monitor, paste)", async () => {
  const byPilot = {
    listWindows: vi.fn(async () => [
      {
        id: "101",
        title: "Build Complete - Chrome",
        app: "chrome.exe",
        pid: 410,
        minimized: false,
        maximized: false,
        foreground: true,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
      },
    ]),
    windowAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Moved to monitor 1.",
    })),
    captureScreen: vi.fn(async () => ({
      data: "iVBORw0KGgo=",
      width: 1920,
      height: 1080,
      monitor: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    })),
    pointerAction: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Pasted.",
    })),
    openTarget: vi.fn(async () => ({
      ok: true,
      verified: true,
      delivery: "delivered_verified" as const,
      message: "Opened.",
    })),
    ocrScreen: vi.fn(async () => ({
      engine: "native" as const,
      scope: "screen" as const,
      width: 1920,
      height: 1080,
      fullText: "Save\nCancel",
      matches: [{ text: "Save", x: 0.5, y: 0.5, width: 0.08, height: 0.04 }],
    })),
    listApps: vi.fn(async () => [
      {
        name: "Visual Studio Code",
        executable: "Code.exe",
        path: "C:\\Program Files\\VSCode\\Code.exe",
      },
    ]),
    findFiles: vi.fn(async () => [
      {
        name: "report.pdf",
        path: "C:\\Users\\demo\\Documents\\report.pdf",
        kind: "file" as const,
        sizeBytes: 1024,
      },
    ]),
    listMonitors: vi.fn(async () => [
      {
        index: 0,
        name: "\\\\.\\DISPLAY1",
        primary: true,
        scaleFactor: 1.25,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      },
    ]),
    systemAction: vi.fn(async (input: { action: string }) =>
      input.action === "status"
        ? {
            ok: true,
            verified: true,
            system: { volumePercent: 42, muted: false, monitorsCount: 1 },
          }
        : {
            ok: true,
            verified: true,
            delivery: "delivered_verified" as const,
            message: "Volume updated.",
          },
    ),
    close: vi.fn(),
  };

  const f = await setup({ platform: "win32", byPilot });
  await f.configure();
  await f.request({
    op: "configure",
    expectedVersion: 1,
    configuration: {
      enabled: true,
      binaryPath: f.binary,
      binarySha256: f.digest,
      allowedApps: ["chrome"],
      allowPhysicalInput: true,
    },
  });

  const nativeOcr = await f.control.request(
    { op: "ocr", scope: "screen", query: "Save" },
    agent,
    undefined,
    undefined,
    () => true,
  );
  expect(nativeOcr.ocr?.engine).toBe("native");
  expect(nativeOcr.ocr?.matches[0]?.text).toBe("Save");

  const apps = await f.control.request({ op: "apps.list", query: "code" }, agent);
  expect(apps.apps?.[0]?.name).toBe("Visual Studio Code");

  const files = await f.control.request({ op: "files.find", query: "report" }, agent);
  expect(files.files?.[0]?.name).toBe("report.pdf");

  const monitors = await f.control.request({ op: "monitors.list" }, agent);
  expect(monitors.monitors?.[0]?.primary).toBe(true);

  const sysStatus = await f.control.request({ op: "system", action: "status" }, agent);
  expect(sysStatus.system?.volumePercent).toBe(42);

  const sysDenied = await f.control.request(
    { op: "system", requestId: "sys-denied", action: "set-volume", level: 60 },
    agent,
  );
  expect(sysDenied.operation?.errorCode).toBe("physical_input_not_granted");

  const sysReq = { op: "system", requestId: "sys-1", action: "set-volume", level: 60 } as const;
  const sysOk = await f.control.request(
    sysReq,
    agent,
    () => true,
    () => true,
  );
  expect(sysOk.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  const sysReplay = await f.control.request(
    sysReq,
    agent,
    () => true,
    () => true,
  );
  expect(sysReplay.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  expect(byPilot.systemAction).toHaveBeenCalledTimes(2); // 1 status + 1 set-volume (replayed)

  await f.control.request(
    {
      op: "window",
      requestId: "win-mon-1",
      app: "chrome",
      windowId: "101",
      action: "move-to-monitor",
      monitor: 1,
      position: "left",
    },
    agent,
    () => true,
    () => true,
  );
  expect(byPilot.windowAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: "move-to-monitor", monitor: 1, position: "left" }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );

  await f.control.request(
    {
      op: "pointer",
      requestId: "ptr-paste-1",
      target: "screen",
      action: "paste",
      text: "Hello ByPilot",
    },
    agent,
    () => true,
    () => true,
  );
  expect(byPilot.pointerAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: "paste", text: "Hello ByPilot" }),
    expect.objectContaining({ signal: expect.any(AbortSignal), authorize: expect.any(Function) }),
  );

  const waitWin = await f.control.request(
    { op: "waitFor", kind: "window", app: "chrome", title: "Complete", timeoutMs: 500 },
    agent,
  );
  expect(waitWin.waitResult?.found).toBe(true);
  expect(waitWin.waitResult?.window?.id).toBe("101");

  const waitText = await f.control.request(
    { op: "waitFor", kind: "text", query: "Save", timeoutMs: 500 },
    agent,
    () => true,
    () => true,
    () => true,
  );
  expect(waitText.waitResult?.found).toBe(true);
  expect(waitText.waitResult?.match?.text).toBe("Save");

  // The same text never counts as gone while it is there, and a window that is not open is gone.
  for (const [input, found] of [
    [{ op: "waitFor", kind: "text", query: "Save", gone: true, timeoutMs: 300 }, false],
    [
      {
        op: "waitFor",
        kind: "window",
        app: "chrome",
        title: "Nowhere",
        gone: true,
        timeoutMs: 2000,
      },
      true,
    ],
  ] as const)
    expect(
      (
        await f.control.request(
          input,
          agent,
          () => true,
          () => true,
          () => true,
        )
      ).waitResult,
    ).toMatchObject({ found });
});
it.each(["error-without-delivery", "revoked", "sensitive-revoked"])(
  "settles a system change from what is known about its effect (%s)",
  async (scenario) => {
    let physical = true;
    let sensitive = true;
    let effects = 0;
    const f = await setup({
      platform: "win32",
      byPilot: {
        listWindows: vi.fn(),
        windowAction: vi.fn(),
        captureScreen: vi.fn(),
        openTarget: vi.fn(),
        pointerAction: vi.fn(),
        close: vi.fn(),
        systemAction: async (_input, authority) => {
          // The approval ends while the engine still looks for the adapter.
          if (scenario === "revoked") physical = false;
          if (scenario === "sensitive-revoked") sensitive = false;
          await confirmAuthority(authority);
          effects++;
          return { ok: false, verified: false, code: "worker_error", message: "Lost." };
        },
      },
    });
    await f.request({
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        binaryPath: f.binary,
        binarySha256: f.digest,
        allowedApps: [],
        allowPhysicalInput: true,
      },
    });
    const { operation } = await f.control.request(
      { op: "system", requestId: "restart-1", action: "restart" },
      agent,
      () => true,
      () => physical,
      () => sensitive,
    );
    if (scenario === "error-without-delivery") {
      expect(operation).toMatchObject({ ok: false, delivery: "unknown", retry: "unknown" });
      expect(operation?.errorCode).toBe("worker_error");
      expect(effects).toBe(1);
    } else {
      expect(operation).toMatchObject({ state: "settled", ok: false, delivery: "not_delivered" });
      expect(effects).toBe(0);
    }
  },
);
it("names the real cause of a refusal: switched off, stopped, locked or unknown", async () => {
  let presence = { supported: true, locked: false };
  const f = await setup({ presence: async () => presence });
  await expect(f.snapshot()).rejects.toMatchObject({ code: "DESKTOP_DISABLED", preEffect: true });
  await f.configure();
  presence = { supported: true, locked: true };
  await expect(f.snapshot()).rejects.toMatchObject({ code: "SCREEN_LOCKED", preEffect: true });
  presence = { supported: false, locked: true };
  await expect(f.snapshot()).rejects.toMatchObject({ code: "PRESENCE_UNKNOWN", preEffect: true });
  presence = { supported: true, locked: false };
  await f.request({ op: "stop" });
  await expect(f.snapshot()).rejects.toMatchObject({ code: "DESKTOP_STOPPED", preEffect: true });
  await f.request({ op: "resume" });
  await expect(f.snapshot()).resolves.toBeDefined();
});
it("blames a macOS permission only when the probe reports it denied", async () => {
  let state = "denied";
  const f = await setup({
    platform: "darwin",
    now: (() => {
      let at = 0;
      return () => (at += 10_000);
    })(),
    run: async (_binary, args) =>
      args[0] === "permissions"
        ? envelope("permissions", {
            accessibility: { state },
            screen_recording: { state: "granted" },
          })
        : {
            exitCode: 1,
            stdout: JSON.stringify({
              version: "2.5",
              ok: false,
              command: args[2],
              error: { code: "PERM_DENIED" },
            }),
          },
  });
  await f.configure();
  await expect(f.snapshot()).rejects.toMatchObject({ code: "ACCESSIBILITY_DENIED" });
  state = "unknown";
  const error = await f.snapshot().catch((reason: unknown) => reason);
  expect(error).not.toHaveProperty("code");
  expect(String(error)).toContain("PERM_DENIED");
});
