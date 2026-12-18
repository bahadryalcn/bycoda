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
  const call = vi.fn(async ({ action }: Record<string, unknown>): Promise<unknown> => {
    if (action === "desktop.status") return status;
    if (action === "desktop.windows.list") return inventory;
    if (action === "desktop.screenshot") return image;
    if (action === "desktop.snapshot")
      return { snapshot: { app: target.app, windowId: "42", treeJson: "Save" } };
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
