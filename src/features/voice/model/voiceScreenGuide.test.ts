import { expect, it, vi } from "vitest";
import { createVoiceScreenGuide } from "./voiceScreenGuide";
vi.mock("../../../platform/tauri/platform", () => ({ IS_WIN: true, IS_MAC: false }));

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
    if (action === "desktop.find") return {};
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
    if (action === "desktop.ocr") {
      const scope = payload.scope === "screen" ? "screen" : "window";
      return {
        ocr: {
          engine: "native",
          scope,
          width: scope === "screen" ? 1920 : 960,
          height: scope === "screen" ? 1080 : 640,
          fullText: "Save draft\nSave",
          matches: [
            { text: "Save draft", x: 0.2, y: 0.3, width: 0.12, height: 0.04 },
            { text: "Save", x: 0.8, y: 0.9, width: 0.06, height: 0.04 },
          ],
        },
      };
    }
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
    run({ operation: "window", windowAction: "snap", position: "left", monitor: 1 }),
  ).rejects.toThrow(/Invalid/);
  await expect(
    run({ operation: "window", windowAction: "minimize", position: "left" }),
  ).rejects.toThrow(/Invalid/);
  await expect(run({ operation: "window", windowAction: "minimize", monitor: 1 })).rejects.toThrow(
    /Invalid/,
  );
  await expect(run({ operation: "window", windowAction: "move-to-monitor" })).rejects.toThrow(
    /Invalid/,
  );
  call.mockResolvedValueOnce(status).mockResolvedValueOnce({ windows: [] });
  await expect(run({ operation: "window", windowAction: "close", app: "notepad" })).rejects.toThrow(
    /No open window/,
  );
});

it("moves a window to a target monitor with and without a snap position", async () => {
  const { call, run } = setup();
  expect(await run({ operation: "window", windowAction: "move-to-monitor", monitor: 1 })).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.window",
    input: {
      requestId: expect.any(String),
      app: target.app,
      windowId: target.windowId,
      action: "move-to-monitor",
      monitor: 1,
    },
  });

  await run({
    operation: "window",
    windowAction: "move-to-monitor",
    app: "chrome",
    monitor: 2,
    position: "right",
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.window",
    input: {
      requestId: expect.any(String),
      app: target.app,
      windowId: target.windowId,
      action: "move-to-monitor",
      monitor: 2,
      position: "right",
    },
  });
});

it("supports act paste with text and optional coordinates", async () => {
  const { call, run } = setup();
  const { frame: first } = await run(observe);
  expect(await run({ operation: "act", frame: first, action: "paste", text: "Merhaba!" })).toEqual({
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "window",
      app: target.app,
      windowId: target.windowId,
      action: "paste",
      text: "Merhaba!",
    },
  });

  const { frame: second } = await run(observe);
  await run({
    operation: "act",
    frame: second,
    action: "paste",
    text: "Hello",
    x: 0.3,
    y: 0.4,
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "window",
      app: target.app,
      windowId: target.windowId,
      action: "paste",
      text: "Hello",
      x: 0.3,
      y: 0.4,
    },
  });

  const { frame: third } = await run(observe);
  await expect(run({ operation: "act", frame: third, action: "paste", text: "" })).rejects.toThrow(
    /Invalid/,
  );
  await expect(
    run({ operation: "act", frame: third, action: "paste", text: "hi", x: 0.3 }),
  ).rejects.toThrow(/Invalid/);
});

it("runs find_text via OCR on window and screen scopes without vision", async () => {
  const { native, call, run } = setup();
  const windowResult = await run({ operation: "find_text", query: "Save" }, false);
  expect(windowResult).toEqual({
    untrusted: true,
    scope: "window",
    app: target.app,
    windowId: target.windowId,
    engine: "native",
    text: "Save draft\nSave",
    matches: [
      { text: "Save draft", x: 0.2, y: 0.3, width: 0.12, height: 0.04 },
      { text: "Save", x: 0.8, y: 0.9, width: 0.06, height: 0.04 },
    ],
    width: 960,
    height: 640,
  });
  expect(call.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.windows.list",
    "desktop.ocr",
  ]);
  expect(call.mock.calls[2][0].input).toEqual({
    scope: "window",
    app: target.app,
    windowId: target.windowId,
    query: "Save",
  });
  expect(native.target).toHaveBeenCalledTimes(2);

  call.mockClear();
  native.target.mockClear();
  const screenResult = await run(
    { operation: "find_text", scope: "screen", monitor: 1, query: "Save" },
    false,
  );
  expect(screenResult).toEqual({
    untrusted: true,
    scope: "screen",
    monitor: 1,
    engine: "native",
    text: "Save draft\nSave",
    matches: [
      { text: "Save draft", x: 0.2, y: 0.3, width: 0.12, height: 0.04 },
      { text: "Save", x: 0.8, y: 0.9, width: 0.06, height: 0.04 },
    ],
    width: 1920,
    height: 1080,
  });
  expect(call.mock.calls.map(([args]) => args.action)).toEqual(["desktop.status", "desktop.ocr"]);
  expect(call.mock.calls[1][0].input).toEqual({
    scope: "screen",
    monitor: 1,
    query: "Save",
  });
  expect(native.target).not.toHaveBeenCalled();

  await expect(run({ operation: "find_text" }, false)).rejects.toThrow(/Invalid/);
  await expect(run({ operation: "find_text", query: "Save", monitor: 0 }, false)).rejects.toThrow(
    /Invalid/,
  );
});

it("clicks the best OCR match in click_text without vision and handles no matches", async () => {
  const { call, run } = setup();
  const clicked = await run({ operation: "click_text", app: "chrome", query: "save" }, false);
  expect(clicked).toEqual({
    ok: true,
    matched: { text: "Save", x: 0.8, y: 0.9, width: 0.06, height: 0.04 },
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "window",
      app: target.app,
      windowId: target.windowId,
      action: "click",
      x: 0.8,
      y: 0.9,
    },
  });

  call.mockClear();
  const screenClicked = await run(
    { operation: "click_text", scope: "screen", monitor: 1, query: "draft" },
    false,
  );
  expect(screenClicked).toEqual({
    ok: true,
    matched: { text: "Save draft", x: 0.2, y: 0.3, width: 0.12, height: 0.04 },
    operation: expect.objectContaining({ ok: true, delivery: "delivered_verified" }),
  });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: {
      requestId: expect.any(String),
      target: "screen",
      monitor: 1,
      action: "click",
      x: 0.2,
      y: 0.3,
    },
  });

  call.mockClear();
  call
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce(inventory)
    .mockResolvedValueOnce({
      ocr: {
        engine: "native",
        scope: "window",
        width: 960,
        height: 640,
        fullText: "",
        matches: [],
      },
    });
  expect(await run({ operation: "click_text", app: "chrome", query: "Missing" }, false)).toEqual({
    ok: false,
    matched: null,
    error: 'No matching text "Missing" found.',
  });
  expect(call.mock.calls.some(([args]) => args.action === "desktop.pointer")).toBe(false);
});

const clickText = { operation: "click_text", app: "chrome", query: "Save" };
const officeWindows = [
  { app: "chrome.exe", id: "93", pid: 290, title: "Taslak – Chrome" },
  { ...inventory.windows[0], title: "Çalışma – Chrome" },
];
const save = { text: "Save", x: 0.1, y: 0.25, width: 0.06, height: 0.04 };
const pendingDelivery = {
  requestId: "click-1",
  state: "settled",
  ok: true,
  delivery: "delivered_unverified",
  retry: "unsafe",
};
const ocrResult = (matches: (typeof save)[], fullText = matches.map((m) => m.text).join("\n")) => ({
  ocr: { engine: "native", scope: "window", width: 960, height: 640, fullText, matches },
});

function intercept(respond: (action: string, input: Record<string, unknown>) => unknown) {
  const f = setup();
  const base = f.call.getMockImplementation()!;
  f.call.mockImplementation(
    async (args) =>
      respond(String(args.action), args.input as Record<string, unknown>) ?? base(args),
  );
  return { ...f, actions: () => f.call.mock.calls.map(([args]) => args.action) };
}

it("selects the actual foreground window among multiple matches regardless of enumeration order", async () => {
  const { run, call } = intercept((action) =>
    action === "desktop.windows.list" ? { windows: officeWindows } : undefined,
  );
  await run(clickText);
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: { windowId: "42" },
  });
});

it("returns title choices without touching the wrong document and accepts a distinctive folded title", async () => {
  const { run, call, native, actions } = intercept((action) =>
    action === "desktop.windows.list" ? { windows: officeWindows } : undefined,
  );
  native.target.mockResolvedValue({ ...target, windowId: "11" });
  const close = { operation: "window", app: "chrome", windowAction: "close" };
  expect(await run(close)).toMatchObject({
    ok: false,
    untrusted: true,
    titles: ["Taslak – Chrome", "Çalışma – Chrome"],
  });
  expect(await run({ ...close, title: "Chrome" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("Multiple"),
  });
  expect(actions()).not.toContain("desktop.window");
  await run({ ...close, title: "calisma" });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.window",
    input: { windowId: "42", action: "close" },
  });
});

it("rejects a window replaced between OCR and click", async () => {
  let listed = false;
  const { run, actions } = intercept((action) => {
    if (action === "desktop.windows.list") {
      if (listed) return { windows: [{ ...inventory.windows[0], pid: 444 }] };
      listed = true;
    }
  });
  await expect(run(clickText)).rejects.toThrow(/changed/);
  expect(actions()).not.toContain("desktop.pointer");
});

it("deduplicates OCR line and word overlaps, requires an explicit repeated occurrence and orders it spatially", async () => {
  const lower = { ...save, x: 0.8, y: 0.75 };
  const { run, actions, call } = intercept((action) =>
    action === "desktop.ocr"
      ? ocrResult([lower, { ...save, width: 0.15 }, save, { ...save, x: 0.6 }])
      : undefined,
  );
  expect(await run(clickText)).toMatchObject({
    ok: false,
    count: 3,
    matches: [save, { ...save, x: 0.6 }, lower],
  });
  expect(await run({ ...clickText, occurrence: 4 })).toMatchObject({ ok: false, count: 3 });
  expect(actions()).not.toContain("desktop.pointer");
  const clicked = await run({ ...clickText, occurrence: 2 });
  expect(clicked).toMatchObject({ ok: true, matched: { x: 0.6, y: 0.25 } });
  expect(call.mock.calls.at(-1)?.[0]).toMatchObject({
    action: "desktop.pointer",
    input: { x: 0.6, y: 0.25 },
  });
});

it("never mistakes a word fragment for a control or a successful click", async () => {
  const { run, actions } = intercept((action) =>
    action === "desktop.ocr" ? ocrResult([{ ...save, text: "Autosave" }]) : undefined,
  );
  expect(await run(clickText)).toMatchObject({ ok: false, matched: null });
  expect(actions()).not.toContain("desktop.pointer");
});

it("retains the same monitor for OCR and input when no monitor was named", async () => {
  const { run, call } = setup();
  await run({ operation: "click_text", scope: "screen", query: "Save" });
  expect(call.mock.calls.slice(-2).map(([call]) => call.input)).toMatchObject([
    { monitor: 0 },
    { monitor: 0 },
  ]);
});

it("uses an accessibility snapshot if matching window pixels could not be delivered", async () => {
  const { run, actions } = intercept((action) =>
    action === "desktop.screenshot"
      ? { ...image, imageDelivered: false, imageError: "image too large" }
      : undefined,
  );
  expect(await run(observe)).toMatchObject({
    untrusted: true,
    imageDelivered: false,
    snapshot: { windowId: "42" },
    imageError: "image too large",
  });
  expect(actions().at(-1)).toBe("desktop.snapshot");
});

const element = { ref_id: "@s1:e1", interactive: true, states: [], name: "Save" };
const found = {
  snapshotId: "s1",
  app: target.app,
  windowId: "42",
  complete: true,
  treeJson: JSON.stringify({ children: [element] }),
};

it("uses one exact accessible control only after OCR has no match", async () => {
  const { run, call, actions } = intercept((action) => {
    if (action === "desktop.ocr") return ocrResult([]);
    if (action === "desktop.find") return { snapshot: found };
    if (action === "desktop.act") return { operation: pendingDelivery };
  });
  expect(await run(clickText)).toMatchObject({
    method: "accessibility",
    ok: false,
    verified: false,
    operation: pendingDelivery,
  });
  expect(actions()).not.toContain("desktop.pointer");
  const last = call.mock.calls.at(-1)![0];
  expect(last).toMatchObject({
    action: "desktop.act",
    input: {
      snapshotId: "s1",
      ref: "@s1:e1",
      action: "click",
      headed: true,
      requestId: last.requestId,
    },
  });
});

it.each([
  { complete: false },
  { windowId: "99" },
  { treeJson: "{" },
  { treeJson: JSON.stringify({ children: [element, element] }) },
  { treeJson: JSON.stringify({ children: [{ ...element, states: ["disabled"] }] }) },
  { treeJson: JSON.stringify({ children: [{ ...element, ref_id: "@s2:e1" }] }) },
])("keeps the accessibility fallback read-only when uncertain %j", async (patch) => {
  const { run, actions } = intercept((action) => {
    if (action === "desktop.ocr") return ocrResult([]);
    if (action === "desktop.find") return { snapshot: { ...found, ...patch } };
  });
  expect(await run(clickText)).toMatchObject({ ok: false });
  expect(actions().at(-1)).toBe("desktop.find");
});

it("does not try a different input route after a refusal", async () => {
  const { run, actions } = intercept((action) =>
    action === "desktop.ocr" ? { error: "Declined." } : undefined,
  );
  await expect(run(clickText)).rejects.toThrow("Declined.");
  expect(actions().at(-1)).toBe("desktop.ocr");
});

it("distinguishes unverified delivery, partial input and uncertain delivery from completion", async () => {
  for (const result of [
    pendingDelivery,
    { ...pendingDelivery, ok: false, errorCode: "partial_input" },
    { ...pendingDelivery, state: "unknown", delivery: "unknown", ok: false },
  ]) {
    const { run, actions } = intercept((action) =>
      action === "desktop.pointer" ? { operation: result } : undefined,
    );
    expect(await run(clickText)).toMatchObject({ ok: false, verified: false, operation: result });
    expect(actions().filter((action) => action === "desktop.pointer")).toHaveLength(1);
  }
});

const saved = { ...save, text: "Saved" };
const textResult = { waitResult: { found: true, match: saved, elapsedMs: 42 } };

it.each([undefined, "Report"])(
  "rejects a stale document during a text wait with title %s",
  async (title) => {
    let switched = false;
    const { run, actions } = intercept((action) => {
      if (action === "desktop.windows.list")
        return { windows: [{ ...inventory.windows[0], title: switched ? "Other tab" : "Report" }] };
      if (action === "desktop.waitFor") {
        switched = true;
        return textResult;
      }
      if (action === "desktop.ocr") return ocrResult([saved]);
    });
    await expect(
      run({ operation: "wait", app: "Chrome", title, expectText: "Saved" }),
    ).rejects.toThrow(/different window or document/);
    expect(actions()).not.toContain("desktop.pointer");
  },
);

it("retains the original click receipt if another tab shows the expected text", async () => {
  let switched = false;
  const { run, actions } = intercept((action) => {
    if (action === "desktop.windows.list")
      return { windows: [{ ...inventory.windows[0], title: switched ? "Other tab" : "Report" }] };
    if (action === "desktop.pointer") {
      switched = true;
      return { operation: pendingDelivery };
    }
    if (action === "desktop.waitFor") return textResult;
    if (action === "desktop.ocr") return ocrResult([switched ? saved : save]);
  });
  expect(await run({ ...clickText, title: "Report", expectText: "Saved" })).toMatchObject({
    ok: false,
    verified: false,
    operation: pendingDelivery,
    error: expect.stringContaining("different window or document"),
  });
  expect(actions().filter((action) => action === "desktop.pointer")).toHaveLength(1);
});

it.each([
  ["Save", "Saved", true, false],
  ["Save\nSaved", "Saved", false, true],
  ["Save", "Not saved", false, false],
  ["Save", "Saving", false, false],
] as const)(
  "verifies a visible change after the click %s / %s",
  async (before, after, ok, alreadyPresent) => {
    const { run, call, actions } = intercept((action, input) => {
      if (action === "desktop.ocr")
        return input.query === "Save" ? ocrResult([save], before) : ocrResult([saved], after);
      if (action === "desktop.pointer") return { operation: pendingDelivery };
      if (action === "desktop.waitFor") return textResult;
    });
    expect(await run({ ...clickText, expectText: "Saved", timeoutMs: 700 })).toMatchObject({
      ok,
      verified: ok,
      operation: pendingDelivery,
      verification: { alreadyPresent },
    });
    expect(actions().filter((a) => a === "desktop.pointer")).toHaveLength(1);
    expect(call.mock.calls.find(([c]) => c.action === "desktop.waitFor")![0].input).toEqual({
      kind: "text",
      scope: "window",
      query: "Saved",
      app: "chrome.exe",
      windowId: "42",
      timeoutMs: 700,
    });
  },
);

it("waits for an expected window without requiring an already running app", async () => {
  const dialog = { app: "editor.exe", pid: 400, id: "64", title: "Save As" };
  const { run, call } = intercept((action) =>
    action === "desktop.waitFor"
      ? { waitResult: { found: true, elapsedMs: 140, window: dialog } }
      : undefined,
  );
  const { frame } = await run(observe);
  expect(
    await run({
      operation: "act",
      action: "press",
      keys: "Ctrl+Shift+S",
      frame,
      expectTitle: "Save As",
      expectApp: "Editor",
    }),
  ).toMatchObject({ ok: true, verified: true, verification: { window: dialog } });
  expect(call.mock.calls.at(-1)![0]).toMatchObject({
    action: "desktop.waitFor",
    input: { kind: "window", title: "Save As", app: "Editor", timeoutMs: 3000 },
  });
});

it("never credits a pre-existing matching window as a change", async () => {
  const dialog = { ...inventory.windows[0], title: "Report" };
  const { run } = intercept((action) => {
    if (action === "desktop.windows.list") return { windows: [dialog] };
    if (action === "desktop.waitFor")
      return { waitResult: { found: true, window: dialog, elapsedMs: 0 } };
  });
  expect(
    await run({ operation: "window", app: "chrome", windowAction: "focus", expectTitle: "Report" }),
  ).toMatchObject({ ok: false, verified: false, verification: { alreadyPresent: true } });
});

it.each([{ waitResult: { found: false, elapsedMs: 500 } }, { error: "Observation unavailable." }])(
  "retains input receipts on a failed observation %j",
  async (result) => {
    const { run, actions } = intercept((action) => {
      if (action === "desktop.pointer") return { operation: pendingDelivery };
      if (action === "desktop.waitFor") return result;
    });
    expect(await run({ ...clickText, expectText: "Done" })).toMatchObject({
      ok: false,
      verified: false,
      operation: pendingDelivery,
    });
    expect(actions().at(-1)).toBe("desktop.waitFor");
    expect(actions().filter((a) => a === "desktop.pointer")).toHaveLength(1);
  },
);

it("can wait for a condition with no effect and cancels checks when the turn ends", async () => {
  const { run, actions, active } = intercept((action) => {
    if (action === "desktop.waitFor") return textResult;
    if (action === "desktop.ocr") return ocrResult([saved]);
    if (action === "desktop.pointer") {
      active.mockReturnValue(false);
      return { operation: pendingDelivery };
    }
  });
  expect(await run({ operation: "wait", expectText: "Saved", app: "Chrome" })).toMatchObject({
    ok: true,
    verification: { found: true },
  });
  expect(actions()).not.toContain("desktop.pointer");
  await expect(run({ ...clickText, query: "Saved", expectText: "Done" })).rejects.toThrow(
    /no longer active/,
  );
  expect(actions().at(-1)).toBe("desktop.pointer");
});

it.each([
  { operation: "wait" },
  { operation: "wait", expectTitle: "x", expectText: "y" },
  { operation: "wait", expectText: "x", timeoutMs: 15001 },
  { operation: "wait", expectApp: "Editor" },
  { ...clickText, occurrence: 0 },
  { ...clickText, timeoutMs: 1 },
  { ...clickText, expectText: "  " },
  { operation: "click_text", query: "OK", title: "Report" },
  { operation: "find_text", query: "X", occurrence: 2 },
])("rejects malformed targeting or verification input before any request %j", async (args) => {
  const { run, call } = setup();
  await expect(run(args)).rejects.toThrow(/Invalid/);
  expect(call).not.toHaveBeenCalled();
});

it("reports screen guidance ready on macOS and unsupported on Linux", async () => {
  const native = {
    target: vi.fn(async () => ({ app: "Google Chrome", windowId: "77", pid: "501" })),
    mark: vi.fn(async () => {}),
  };
  const call = vi.fn(async () => status);
  try {
    vi.resetModules();
    vi.doMock("../../../platform/tauri/platform", () => ({ IS_WIN: false, IS_MAC: true }));
    const { createVoiceScreenGuide: createMacGuide } = await import("./voiceScreenGuide");
    const macGuide = createMacGuide(native);
    expect(await macGuide.run({ operation: "status" }, call, () => true, true)).toEqual({
      ready: true,
      vision: true,
      message: undefined,
    });

    vi.resetModules();
    vi.doMock("../../../platform/tauri/platform", () => ({
      IS_WIN: false,
      IS_MAC: false,
      IS_LINUX: true,
    }));
    const { createVoiceScreenGuide: createLinuxGuide } = await import("./voiceScreenGuide");
    const linuxGuide = createLinuxGuide(native);
    expect(await linuxGuide.run({ operation: "status" }, call, () => true, true)).toEqual({
      ready: true,
      vision: true,
      message: undefined,
    });
    // The window list of Computer use names the window in front.
    const { readVoiceForeground } = await import("./voiceWindowFocus");
    const windows = [
      { id: "1", title: "Back", app: "gedit", pid: 4 },
      { id: "2", title: "Front", app: "firefox", pid: 5, foreground: true },
    ];
    expect(await readVoiceForeground(async () => ({ windows }))).toEqual({
      app: "firefox",
      windowId: "2",
      pid: "5",
    });
  } finally {
    vi.doMock("../../../platform/tauri/platform", () => ({ IS_WIN: true, IS_MAC: false }));
    vi.resetModules();
  }
});
