import { expect, it, vi } from "vitest";
import { createVoiceScreenGuide } from "./voiceScreenGuide";
vi.mock("../../../platform/tauri/platform", () => ({ IS_WIN: true }));

const target = { app: "chrome.exe", windowId: "42", pid: "125" };
const status = { status: { enabled: true, capabilities: { ready: true } } };
const inventory = { windows: [{ app: target.app, id: target.windowId, pid: 125 }] };
const capture = { app: target.app, windowId: "42", width: 960, height: 640 };
const image = { imageDelivered: true, screenshot: capture };
const observe = { operation: "observe", app: "Chrome" };
const mark = { operation: "mark", x: 0.25, y: 0.67, label: "Ayarlar" };

function setup() {
  const native = { target: vi.fn(async () => target), mark: vi.fn(async (_value: unknown) => {}) };
  const guide = createVoiceScreenGuide(native);
  const call = vi.fn(async ({ action, input }: Record<string, unknown>): Promise<unknown> => {
    const payload = (input ?? {}) as Record<string, unknown>;
    if (action === "desktop.status") return status;
    if (action === "desktop.windows.list") return inventory;
    if (action === "desktop.screenshot") {
      if (payload.scope === "screen") {
        const monitor = typeof payload.monitor === "number" ? payload.monitor : 0;
        return {
          imageDelivered: true,
          screenshot: {
            app: "",
            windowId: "",
            scope: "screen",
            monitor,
            width: 1920,
            height: 1080,
          },
        };
      }
      return image;
    }
    if (action === "desktop.snapshot")
      return { snapshot: { app: target.app, windowId: "42", treeJson: "Save" } };
    if (action === "desktop.pointer" || action === "desktop.window")
      return {
        operation: {
          requestId: payload.requestId,
          state: "settled",
          ok: true,
          delivery: "delivered_verified",
          retry: "safe",
        },
      };
    throw new Error("Unexpected action");
  });
  const active = vi.fn(() => true);
  const run = (args: Record<string, unknown>, vision = true) =>
    guide.run(args, call, active, vision);
  return { native, guide, call, active, run };
}

it("marks only the observed foreground window through native Computer use", async () => {
  const { native, call, run, guide } = setup();
  const { frame } = await run(observe);
  expect(call.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.windows.list",
    "desktop.screenshot",
  ]);
  expect(call.mock.calls[2][0].input).toEqual({ app: target.app, windowId: target.windowId });
  expect(await run({ ...mark, frame })).toEqual({ marked: true });
  expect(native.mark).toHaveBeenCalledWith({
    windowId: "42",
    pid: "125",
    width: 960,
    height: 640,
    x: 0.25,
    y: 0.67,
    label: "Ayarlar",
  });
  await expect(run({ ...mark, frame })).rejects.toThrow(/latest frame/);
  guide.dispose();
  expect(native.mark).toHaveBeenLastCalledWith(null);
});

it("reads accessibility text for providers without vision, without creating a frame", async () => {
  const { call, run } = setup();
  expect(await run(observe, false)).toMatchObject({
    imageDelivered: false,
    untrusted: true,
    snapshot: { treeJson: "Save" },
  });
  expect(call.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.windows.list",
    "desktop.snapshot",
  ]);
  await expect(run({ ...mark, frame: "invented" }, false)).rejects.toThrow();
});

it("checks status and clears without a screenshot or an app lookup", async () => {
  const { native, run, call } = setup();
  expect(await run({ operation: "status" })).toMatchObject({ ready: true });
  expect(await run({ operation: "clear" })).toMatchObject({ cleared: true });
  expect(call).toHaveBeenCalledOnce();
  expect(native.target).not.toHaveBeenCalled();
  expect(native.mark).toHaveBeenCalledWith(null);
});

it.each([{ stopped: true }, { enabled: false }])(
  "honors Computer use status %j",
  async (override) => {
    const { run, native, call } = setup();
    call.mockResolvedValueOnce({ status: { ...status.status, ...override } });
    await expect(run(observe)).rejects.toThrow(/unavailable/);
    expect(native.target).not.toHaveBeenCalled();
  },
);

it("rejects a different named app before asking for its windows", async () => {
  const { run, call } = setup();
  await expect(run({ ...observe, app: "msedge" })).rejects.toThrow(/foreground/);
  expect(call).toHaveBeenCalledOnce();
});

it("never converts a refusal into a second request", async () => {
  const { run, call } = setup();
  call.mockResolvedValueOnce(status).mockResolvedValueOnce({ error: "Owner declined." });
  await expect(run(observe)).rejects.toThrow("Owner declined.");
  expect(call).toHaveBeenCalledTimes(2);
});

it.each([{ pid: "126" }, { windowId: "44" }, { app: "msedge.exe" }])(
  "checks foreground identity again on mark %j",
  async (changed) => {
    const { run, native } = setup();
    const { frame } = await run(observe);
    native.target.mockResolvedValueOnce({ ...target, ...changed });
    await expect(run({ ...mark, frame })).rejects.toThrow(/changed/);
    expect(native.mark).not.toHaveBeenCalled();
  },
);

it("requires matching Host pid and handle even if the title is identical", async () => {
  const { call, run } = setup();
  call
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ windows: [{ ...inventory.windows[0], pid: 126 }] });
  await expect(run(observe)).rejects.toThrow(/no longer available/);
  expect(call).toHaveBeenCalledTimes(2);
});

it.each([{ imageDelivered: false }, { screenshot: { ...capture, windowId: "45" } }])(
  "rejects undelivered or mismatched pixels %j",
  async (bad) => {
    const { run, call } = setup();
    call
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(inventory)
      .mockResolvedValueOnce({ ...image, ...bad });
    expect(await run(observe)).toMatchObject({ imageDelivered: false });
    await expect(run({ ...mark, frame: "forged" })).rejects.toThrow();
  },
);

it("rejects racing observations after the voice turn ends", async () => {
  const { run, call, guide } = setup();
  call.mockImplementationOnce(async () => {
    guide.dispose();
    return status;
  });
  await expect(run(observe)).rejects.toThrow(/no longer active/);
  expect(call).toHaveBeenCalledOnce();
});

it("does not take an image if the foreground changed during app approval", async () => {
  const { run, native, call } = setup();
  native.target.mockResolvedValueOnce(target).mockResolvedValueOnce({ ...target, windowId: "44" });
  await expect(run(observe)).rejects.toThrow(/foreground window changed/);
  expect(call).toHaveBeenCalledTimes(2);
});

it("retires a frame while waiting for a slow answer", async () => {
  vi.useFakeTimers();
  try {
    const { run, native } = setup();
    const { frame } = await run(observe);
    vi.advanceTimersByTime(21_000);
    await expect(run({ ...mark, frame })).rejects.toThrow(/expired/);
    expect(native.mark).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { windowId: "10" },
  { pid: "12" },
  { x: 2 },
  { y: NaN },
  { action: "click" },
  { label: "two\nlines" },
])("rejects mark overrides %j", async (override) => {
  const { run, native } = setup();
  const { frame } = await run(observe);
  await expect(run({ ...mark, frame, ...override })).rejects.toThrow();
  expect(native.mark).not.toHaveBeenCalled();
});

it("observes a full monitor screen when vision is enabled and rejects screen observe without vision", async () => {
  const { native, call, run } = setup();
  const observed = await run({ operation: "observe", scope: "screen", monitor: 1 });
  expect(observed).toEqual({
    imageDelivered: true,
    frame: expect.any(String),
    scope: "screen",
    monitor: 1,
    width: 1920,
    height: 1080,
  });
  expect(call.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.screenshot",
  ]);
  expect(call.mock.calls[1][0].input).toEqual({ scope: "screen", monitor: 1 });
  expect(native.target).not.toHaveBeenCalled();
  // Window-anchored mark cannot target a full-screen frame.
  await expect(run({ ...mark, frame: observed.frame })).rejects.toThrow(/latest frame/);

  expect(await run({ operation: "observe", scope: "screen" }, false)).toEqual({
    imageDelivered: false,
    error: "Full screen observation requires vision.",
  });
  await expect(run({ operation: "observe", scope: "window", monitor: 0 })).rejects.toThrow(
    /Invalid/,
  );
  await expect(run({ operation: "observe", scope: "screen", app: "chrome" })).rejects.toThrow(
    /Invalid/,
  );
});

it("acts on an observed window frame through desktop.pointer and consumes the frame", async () => {
  const { native, call, run } = setup();
  const { frame } = await run(observe);
  const result = await run({ operation: "act", frame, action: "click", x: 0.4, y: 0.6 });
  expect(result).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  const pointerCall = call.mock.calls.find(([args]) => args.action === "desktop.pointer");
  expect(pointerCall?.[0].input).toEqual({
    requestId: expect.any(String),
    target: "window",
    app: target.app,
    windowId: target.windowId,
    action: "click",
    x: 0.4,
    y: 0.6,
  });
  expect(native.target).toHaveBeenCalledTimes(3);
  await expect(run({ operation: "act", frame, action: "click", x: 0.4, y: 0.6 })).rejects.toThrow(
    /latest observed frame/,
  );
});

it.each([{ pid: "126" }, { windowId: "44" }, { app: "msedge.exe" }])(
  "rejects window act when foreground identity changed %j",
  async (changed) => {
    const { native, call, run } = setup();
    const { frame } = await run(observe);
    native.target.mockResolvedValueOnce({ ...target, ...changed });
    await expect(run({ operation: "act", frame, action: "click", x: 0.5, y: 0.5 })).rejects.toThrow(
      /changed/,
    );
    expect(call.mock.calls.some(([args]) => args.action === "desktop.pointer")).toBe(false);
  },
);

it("rejects act on an expired frame before calling desktop.pointer", async () => {
  vi.useFakeTimers();
  try {
    const { call, run } = setup();
    const { frame } = await run(observe);
    vi.advanceTimersByTime(21_000);
    await expect(run({ operation: "act", frame, action: "press", keys: "enter" })).rejects.toThrow(
      /expired/,
    );
    expect(call.mock.calls.some(([args]) => args.action === "desktop.pointer")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("acts on an observed full-screen frame through desktop.pointer with target screen", async () => {
  const { native, call, run } = setup();
  const { frame } = await run({ operation: "observe", scope: "screen", monitor: 2 });
  const dragResult = await run({
    operation: "act",
    frame,
    action: "drag",
    x: 0.2,
    y: 0.3,
    toX: 0.7,
    toY: 0.8,
  });
  expect(dragResult).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "screen",
      monitor: 2,
      action: "drag",
      x: 0.2,
      y: 0.3,
      toX: 0.7,
      toY: 0.8,
    },
  });
  expect(native.target).not.toHaveBeenCalled();

  const { frame: second } = await run({ operation: "observe", scope: "screen" });
  await run({ operation: "act", frame: second, action: "press", keys: "volume_up" });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "screen",
      monitor: 0,
      action: "press",
      keys: "volume_up",
    },
  });
});

it("runs window actions on the verified foreground window when app is omitted", async () => {
  const { native, call, run } = setup();
  const result = await run({ operation: "window", windowAction: "snap", position: "left" });
  expect(result).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.windows.list",
    "desktop.window",
  ]);
  expect(call.mock.calls[2][0].input).toEqual({
    requestId: expect.any(String),
    app: target.app,
    windowId: target.windowId,
    action: "snap",
    position: "left",
  });
  expect(native.target).toHaveBeenCalledTimes(2);
});

it.each([
  { windowAction: "minimize" },
  { windowAction: "close" },
  { windowAction: "snap", position: "right" },
])("runs direct window %j for a named background app without foreground lookup", async (req) => {
  const { native, call, run } = setup();
  call
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({
      windows: [{ app: "chrome.exe", id: "99", pid: 400, minimized: true }],
    })
    .mockResolvedValueOnce({
      operation: {
        requestId: "r1",
        state: "settled",
        ok: true,
        delivery: "delivered_verified",
        retry: "safe",
      },
    });
  const result = await run({ operation: "window", app: "chrome", ...req });
  expect(result).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(native.target).not.toHaveBeenCalled();
  expect(call.mock.calls[1][0]).toMatchObject({
    action: "desktop.windows.list",
    input: { app: "chrome" },
  });
  expect(call.mock.calls[2][0]).toMatchObject({
    action: "desktop.window",
    input: {
      requestId: expect.any(String),
      app: "chrome.exe",
      windowId: "99",
      action: req.windowAction,
      ...(req.position ? { position: req.position } : {}),
    },
  });
});

it("rejects invalid window arguments or missing named app windows", async () => {
  const { call, run } = setup();
  await expect(run({ operation: "window", windowAction: "snap" })).rejects.toThrow(/Invalid/);
  await expect(
    run({ operation: "window", windowAction: "minimize", position: "left" }),
  ).rejects.toThrow(/Invalid/);
  call.mockResolvedValueOnce(status).mockResolvedValueOnce({ windows: [] });
  await expect(run({ operation: "window", windowAction: "close", app: "notepad" })).rejects.toThrow(
    /No open window/,
  );
});
