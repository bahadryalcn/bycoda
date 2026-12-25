import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { requestAdminClick } from "./bypilot-admin-click";
import { createByPilotWindows, type ByPilotPointerInput } from "./bypilot-windows";

const input: ByPilotPointerInput = {
  target: "window",
  action: "click",
  app: "notepad",
  windowId: "82",
  x: 0.5,
  y: 0.5,
};
const raw = {
  ok: false,
  verified: false,
  code: "target-elevated",
  delivery: "not_delivered",
  windowId: "82",
  pid: 42,
  x: -200,
  y: 100,
  left: -400,
  top: 0,
  right: 0,
  bottom: 200,
};

function fixture() {
  const controller = new AbortController();
  const authorize = vi.fn(async () => true);
  const authority = { signal: controller.signal, authorize };
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
    exitCode: null,
  });
  const launcher = vi.fn(async () => "packaged.exe");
  const started = Promise.withResolvers<void>();
  const start = vi.fn(() => {
    started.resolve();
    return child;
  });
  const invoke = (action = input, response: unknown = raw) =>
    requestAdminClick(action, response, authority, launcher, start as unknown as typeof spawn);
  return {
    controller,
    authorize,
    authority,
    child,
    launcher,
    start,
    started: started.promise,
    invoke,
  };
}

it("only elevates a validated, untouched, explicit window click", async () => {
  const f = fixture();
  for (const patch of [
    { target: "screen" as const },
    { app: undefined },
    { action: "type" as const },
    { action: "drag" as const },
  ])
    expect(await f.invoke({ ...input, ...patch })).toBeUndefined();
  for (const patch of [
    { code: "input_blocked" },
    { ok: true },
    { delivery: "delivered_unverified" },
    { pid: 0 },
    { x: 1.5 },
  ])
    expect(await f.invoke(input, { ...raw, ...patch })).toBeUndefined();
  for (const patch of [{ windowId: "83" }, { x: 0 }, { y: 200 }])
    expect((await f.invoke(input, { ...raw, ...patch }))?.code).toBe("target_changed");
  expect(f.launcher).not.toHaveBeenCalled();
  const worker = createByPilotWindows({ platform: "win32", executor: async () => raw });
  expect(await worker.pointerAction(input)).toMatchObject({ code: "target-elevated" });
  // Allowed when the click is sent, gone before Windows is asked to elevate it.
  f.authorize.mockResolvedValueOnce(true).mockResolvedValue(false);
  expect(await worker.pointerAction(input, f.authority)).toMatchObject({
    code: "approval_expired",
  });
  expect(f.authorize).toHaveBeenCalledTimes(2);
});

it.each(["click", "double-click", "right-click", "middle-click"] as const)(
  "confirms one %s after UAC with no text or app payload",
  async (action) => {
    const f = fixture();
    const result = f.invoke({ ...input, action, text: "not part of the command" });
    await f.started;
    expect(f.start).toHaveBeenCalledWith(
      "packaged.exe",
      [
        "--bypilot-click",
        expect.stringMatching(/^[a-f0-9]{32}$/),
        "82",
        "42",
        "-200",
        "100",
        "-400",
        "0",
        "0",
        "200",
        action,
      ],
      expect.objectContaining({ windowsHide: true }),
    );
    const granted = Promise.withResolvers<string>();
    f.child.stdin.once("data", (data) => granted.resolve(data.toString()));
    f.child.stdout.write("rea");
    expect(f.authorize).toHaveBeenCalledTimes(1);
    f.child.stdout.write("dy\n");
    expect(await granted.promise).toBe("allow\n");
    expect(f.authorize).toHaveBeenCalledTimes(2);
    f.child.emit("close", 0);
    expect(await result).toEqual({ ok: true, verified: false, delivery: "delivered_unverified" });
  },
);

it.each(["Stop", "revoked", "locked"])(
  "withholds the click after %s during approval",
  async (reason) => {
    const f = fixture();
    const result = f.invoke();
    await f.started;
    if (reason === "Stop") f.controller.abort();
    if (reason === "revoked") f.authorize.mockResolvedValueOnce(false);
    if (reason === "locked") f.authorize.mockRejectedValueOnce(new Error("locked"));
    f.child.stdout.write("ready\n");
    expect(await result).toMatchObject({ code: "approval_expired", delivery: "not_delivered" });
    expect(f.child.stdin.readableLength).toBe(0);
    expect(f.child.kill).toHaveBeenCalledOnce();
  },
);

it.each([
  [41, "owner_cancelled"],
  [42, "target_changed"],
  [43, "input_blocked"],
  [44, "partial_input"],
  [45, "approval_expired"],
] as const)("preserves launcher outcome %i", async (code, expected) => {
  const f = fixture();
  const result = f.invoke();
  await f.started;
  f.child.emit("close", code);
  expect(await result).toMatchObject({
    ok: false,
    code: expected,
    delivery: code === 44 ? "delivered_unverified" : "not_delivered",
  });
});

it("leaves delivery unknown if the launcher disappears after the grant", async () => {
  const f = fixture();
  const result = f.invoke();
  await f.started;
  f.child.stdin.once("data", () => f.child.emit("close", null));
  f.child.stdout.write("ready\n");
  await expect(result).rejects.toThrow("delivery is unknown");
});

it("fails closed if the packaged helper is missing", async () => {
  const f = fixture();
  f.launcher.mockRejectedValueOnce(new Error("missing file"));
  expect(await f.invoke()).toMatchObject({ code: "helper_unavailable", delivery: "not_delivered" });
  expect(f.start).not.toHaveBeenCalled();
});
