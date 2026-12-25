import { describe, expect, it, vi } from "vitest";
import { createByPilotMacos, type ByPilotMacosExec } from "../bypilot-macos";
import {
  ByPilotWindowsWorker,
  WINDOWS_BYPILOT_SCRIPT,
  createByPilotWindows,
  type ByPilotExecutor,
} from "../bypilot-windows";
import { DesktopNotDelivered } from "../desktop-not-delivered";
import type { ByPilotSystemInput } from "./system-control";

const CHANGES: ByPilotSystemInput[] = [
  { action: "set-volume", level: 10 },
  { action: "set-mute", muted: true },
  { action: "set-brightness", level: 10 },
  { action: "set-wifi", enabled: false },
  { action: "set-bluetooth", enabled: false },
  { action: "lock" },
  { action: "sleep" },
  { action: "sign-out" },
  { action: "restart" },
  { action: "shut-down" },
];
const READS = new Set(["-listallhardwareports", "-getairportpower"]);
const PORTS = "Hardware Port: Wi-Fi\nDevice: en0\n";
const failure = (fields: object) => Object.assign(new Error("Command failed"), fields);
const TIMEOUT = { killed: true, signal: "SIGTERM", code: null };

describe("a Stop or lost approval before the setter", () => {
  it.each(CHANGES)("reaches no macOS setter: %o", async (input) => {
    for (const authorize of [async () => false, async () => Promise.reject(new Error("locked"))]) {
      const exec = vi.fn<ByPilotMacosExec>(async () => ({ stdout: PORTS }));
      await expect(
        createByPilotMacos({ exec }).systemAction(input, {
          signal: new AbortController().signal,
          authorize,
        }),
      ).rejects.toBeInstanceOf(DesktopNotDelivered);
      expect(exec.mock.calls.filter(([, args]) => !READS.has(args[0]))).toEqual([]);
    }
  });

  it("reaches no macOS setter when Stop arrives during Wi-Fi discovery", async () => {
    const stop = new AbortController();
    const exec = vi.fn<ByPilotMacosExec>(async () => {
      stop.abort();
      return { stdout: PORTS };
    });
    await expect(
      createByPilotMacos({ exec }).systemAction(
        { action: "set-wifi", enabled: false },
        { signal: stop.signal },
      ),
    ).rejects.toBeInstanceOf(DesktopNotDelivered);
    expect(exec).toHaveBeenCalledOnce();
  });

  it.each(CHANGES)("reaches no Windows setter after a slow discovery: %o", async (input) => {
    let allowed = true;
    const executor = vi.fn<ByPilotExecutor>(async () => {
      allowed = false;
      return { ok: true };
    });
    await expect(
      createByPilotWindows({ executor }).systemAction(input, {
        signal: new AbortController().signal,
        authorize: async () => allowed,
      }),
    ).rejects.toBeInstanceOf(DesktopNotDelivered);
    expect(executor.mock.calls.map(([request]) => request.op)).toEqual(["prepareSystem"]);
  });

  it("reports a Windows discovery failure as not delivered", async () => {
    const executor = vi.fn<ByPilotExecutor>(async () => ({
      ok: false,
      code: "worker_error",
      message: "Windows did not answer the radio request in time.",
    }));
    await expect(
      createByPilotWindows({ executor }).systemAction(
        { action: "set-wifi", enabled: false },
        { authorize: async () => true },
      ),
    ).resolves.toMatchObject({ ok: false, delivery: "not_delivered" });
    expect(executor).toHaveBeenCalledOnce();
  });

  it("opens nothing once the approval is gone", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async () => ({ stdout: "" }));
    const executor = vi.fn<ByPilotExecutor>(async () => ({ ok: true }));
    for (const pilot of [createByPilotMacos({ exec }), createByPilotWindows({ executor })])
      await expect(
        pilot.openTarget({ target: "maps:example" }, { authorize: async () => false }),
      ).rejects.toBeInstanceOf(DesktopNotDelivered);
    expect(exec).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
  });
});

describe("an outcome macOS did not confirm", () => {
  const attempts: [string, (exec: ByPilotMacosExec) => Promise<unknown>][] = [
    ["open", (exec) => createByPilotMacos({ exec }).openTarget({ target: "maps:example" })],
    ...CHANGES.filter(({ action }) => action !== "set-wifi").map(
      (input): [string, (exec: ByPilotMacosExec) => Promise<unknown>] => [
        input.action,
        (exec) => createByPilotMacos({ exec }).systemAction(input),
      ],
    ),
  ];
  it.each(attempts)("keeps an interrupted %s unknown", async (_name, attempt) => {
    for (const lost of [
      TIMEOUT,
      { killed: false, signal: "SIGKILL", code: null },
      { killed: false, signal: null, code: "ERR_WORKER_EXITED" },
      { killed: false, signal: null, code: 1, stderr: "failed with error -1712" },
    ]) {
      const result = await attempt(async () => Promise.reject(failure(lost))).catch(
        (error: unknown) => error,
      );
      expect(result).toBeInstanceOf(Error);
      expect(result).not.toBeInstanceOf(DesktopNotDelivered);
    }
  });

  it("keeps a refused hand-off and volume change safe to retry", async () => {
    const exec: ByPilotMacosExec = async () =>
      Promise.reject(failure({ killed: false, signal: null, code: 1, stderr: "No application" }));
    const pilot = createByPilotMacos({ exec });
    await expect(pilot.openTarget({ target: "maps:example" })).resolves.toMatchObject({
      code: "open_failed",
      delivery: "not_delivered",
    });
    await expect(pilot.systemAction({ action: "set-volume", level: 5 })).resolves.toMatchObject({
      code: "set_volume_failed",
      delivery: "not_delivered",
    });
  });
});

const HOSTILE = `'"\`$(throw 'x');\${env:X}\\");}\n#@'\r\n"@ </script> ' OR 1=1 -- ğ🍀`;

it("passes hostile text to macOS as payload data, never as script", async () => {
  const scripts = new Set<string>();
  const payloads: { input: { text: string } }[] = [];
  const pilot = createByPilotMacos({
    exec: async (file, args, options) => {
      expect(file).toBe("/usr/bin/osascript");
      scripts.add(JSON.stringify(args));
      expect(options?.env?.BYPILOT_PAYLOAD).toMatch(/^[\x20-\x7e]+$/);
      payloads.push(JSON.parse(options!.env!.BYPILOT_PAYLOAD!));
      return { stdout: '{"ok":true}' };
    },
  });
  const write = {
    target: "window",
    windowId: "42",
    pid: 7,
    app: HOSTILE,
    expectedTitle: HOSTILE,
    writeMode: "append",
    action: "write",
  } as const;
  await pilot.pointerAction({ ...write, text: HOSTILE });
  await pilot.pointerAction({ ...write, app: "Notes", expectedTitle: "Draft", text: "plain" });
  expect(payloads[0].input).toMatchObject({ app: HOSTILE, expectedTitle: HOSTILE, text: HOSTILE });
  // The same script runs for both, so no text became part of it.
  expect(scripts.size).toBe(1);
});

it.runIf(process.platform === "win32")(
  "treats hostile text as data in the live Windows worker",
  async () => {
    // Read-only requests: a window filter and an index query.
    const args: string[][] = [];
    const lines: string[] = [];
    const worker = new ByPilotWindowsWorker({ timeoutMs: 20_000 });
    const start = Reflect.get(worker, "spawnChild") as (binary: string, args: string[]) => never;
    Reflect.set(worker, "spawnChild", (binary: string, given: string[]) => {
      args.push(given);
      const child = start(binary, given) as { stdin: { write(chunk: string): unknown } };
      const send = child.stdin.write.bind(child.stdin);
      child.stdin.write = (chunk) => {
        lines.push(chunk);
        return send(chunk);
      };
      return child;
    });
    try {
      await expect(worker.listWindows(HOSTILE)).resolves.toEqual([]);
      // An escape from the quoted SQL literal would match every indexed file.
      const found = (await Reflect.apply(Reflect.get(worker, "enqueue"), worker, [
        { op: "findFiles", input: { query: "zq' OR System.FileName LIKE '%", limit: 5 } },
      ])) as { ok: boolean; files?: unknown };
      expect(found.ok).toBe(true);
      expect([found.files ?? []].flat()).toEqual([]);
      expect(await worker.listWindows("__still_alive__")).toEqual([]);
    } finally {
      worker.close();
    }
    expect(args).toHaveLength(1);
    expect(args[0].at(-1)).toBe(WINDOWS_BYPILOT_SCRIPT);
    // One ASCII line per request: a line break in the text cannot start a second one.
    for (const line of lines) expect(line).toMatch(/^[\x20-\x7e]+\n$/);
  },
  45_000,
);
