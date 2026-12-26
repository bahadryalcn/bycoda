import { beforeEach, expect, it, vi } from "vitest";
import type { VoiceHistoryBinding } from "./voiceHistory";
import { VoiceInstantSession } from "./voiceInstantTurn";
import type { InstantCall } from "./voiceInstantDesktop";
import { callVoiceTool } from "./voiceToolClient";
import { readVoiceForeground } from "./voiceWindowFocus";

vi.mock("./voiceToolClient", () => ({ callVoiceTool: vi.fn() }));
vi.mock("./voiceWindowFocus", async (original) => ({
  ...(await original<typeof import("./voiceWindowFocus")>()),
  readVoiceForeground: vi.fn(),
}));

const history = {
  remote: false,
  current: () => true,
  open: async () => ({ thread: { id: "room" } }),
  environmentId: async () => "machine",
} as unknown as VoiceHistoryBinding;
const target = { projectPath: "/original", sessionId: "s1", historyBinding: history };
const status = {
  status: {
    enabled: true,
    stopped: false,
    capabilities: { ready: true, physicalInputEnabled: true },
  },
  allowedApps: ["Calendar"],
  allowEarlyStart: true,
};
const delivered = { operation: { ok: true, state: "settled", delivery: "delivered_verified" } };
const current = () => true;
const host = vi.mocked(callVoiceTool);
const effects = () => host.mock.calls.filter(([, call]) => call.input.requestId);
const run = vi.fn(async ({ action }: InstantCall): Promise<unknown> => {
  if (action === "desktop.status") return status;
  if (action === "desktop.windows.list") return { windows: [] };
  return delivered;
});
beforeEach(() => {
  run.mockClear();
  host.mockReset().mockImplementation((_target, call) => run(call as InstantCall));
});

function begin(session = new VoiceInstantSession()) {
  const turn = session.capture(target, current);
  turn.partial("Takvim'i aç ve", current, "item");
  expect(host).not.toHaveBeenCalled();
  turn.partial("Takvim'i aç ve yarın", current, "item");
  return turn;
}

it("shares one launch across growing partials, a concurrent final, reconnect and model retries", async () => {
  const session = new VoiceInstantSession();
  const pending = Promise.withResolvers<unknown>();
  host
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ windows: [] })
    .mockReturnValueOnce(pending.promise);
  const turn = begin(session);
  await vi.waitFor(() => expect(effects()).toHaveLength(1));
  const [[source, call]] = effects();
  expect(source).toMatchObject({
    sessionId: "s1",
    cwd: "/original",
    threadId: "room",
    environmentId: "machine",
  });
  expect(call.requestId).toMatch(/^voice-early-/);
  expect(call).toMatchObject({
    action: "desktop.launch",
    input: { app: "Calendar", requestId: call.requestId },
  });
  turn.partial("Takvim'i aç ve yarın sabah", current, "item");
  const final = turn.finish("Takvim'i aç", run, vi.fn());
  expect(turn.finish("Takvim'i aç", run, vi.fn())).toBe(final);
  expect(session.resume()).toContain("outcome unknown");
  expect(session.duplicate("focus_window", { app: "Calendar" })).toBeDefined();
  pending.resolve(delivered);
  expect(await final).toMatchObject({ handled: true });
  expect(session.recover()).toContain("delivered_verified");
  const replay = session.capture(target, current);
  replay.identify("item");
  expect(await replay.finish("Open Calendar", run, vi.fn())).toMatchObject({ handled: true });
  expect(
    session.duplicate("app_tool_call", { action: "desktop.launch", input: { app: "Calendar" } }),
  ).toMatchObject({ status: "refused" });
  expect(session.duplicate("focus_window", { app: "Takvim" })).toBeDefined();
  expect(session.duplicate("focus_window", { app: "Chrome" })).toBeUndefined();
  expect(run).not.toHaveBeenCalled();
  expect(effects()).toHaveLength(1);
});

it.each([false, undefined])(
  "does not request input or a dialog without a silent grant (%s)",
  async (allowEarlyStart) => {
    host.mockResolvedValueOnce({ ...status, allowEarlyStart });
    const turn = begin();
    await vi.waitFor(() => expect(host).toHaveBeenCalledOnce());
    expect(await turn.finish("Takvim'i aç ve yarını oku", run, vi.fn())).toBeUndefined();
    expect(effects()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  },
);

it("uses the normal final gate with a fresh ID after a definitive pre-effect refusal", async () => {
  host
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ windows: [] })
    .mockRejectedValueOnce(Object.assign(new Error("APP_NOT_APPROVED"), { effect: "none" }));
  const turn = begin();
  await vi.waitFor(() => expect(effects()).toHaveLength(1));
  expect(await turn.finish("Takvim'i aç", run, vi.fn())).toMatchObject({ handled: true });
  expect(run.mock.lastCall?.[0].action).toBe("desktop.launch");
  expect(run.mock.lastCall?.[0].requestId).not.toMatch(/^voice-early-/);
});

it("never retries a possibly dispatched launch after a lost receipt", async () => {
  host
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ windows: [] })
    .mockRejectedValueOnce(new Error("timeout, outcome unknown"));
  const turn = begin();
  await vi.waitFor(() => expect(effects()).toHaveLength(1));
  const result = await turn.finish("Open Calendar", run, vi.fn());
  expect(result).toMatchObject({
    handled: false,
    note: expect.stringContaining("outcome unknown"),
  });
  expect(run).not.toHaveBeenCalled();
});

it.each(["Takvim'i aç ve yarını oku", "Aslında mailimi oku"])(
  "tells the model about the launch, leaving the app open when the final changes: %s",
  async (text) => {
    const turn = begin();
    await vi.waitFor(() => expect(effects()).toHaveLength(1));
    const result = await turn.finish(text, run, vi.fn());
    expect(result?.handled).toBe(false);
    expect(result?.note).toContain("Calendar");
    expect(result?.note).toContain("Do not repeat");
    expect(result?.note?.includes("final speech changed")).toBe(text.startsWith("Aslında"));
    expect(effects()).toHaveLength(1);
  },
);

it("rechecks live speech before dispatch when a partial is corrected during discovery", async () => {
  const inventory = Promise.withResolvers<unknown>();
  host.mockResolvedValueOnce(status).mockReturnValueOnce(inventory.promise);
  const turn = begin();
  await vi.waitFor(() => expect(host).toHaveBeenCalledTimes(2));
  turn.partial("Takvim'i açma", current, "item");
  inventory.resolve({ windows: [] });
  await inventory.promise;
  await vi.waitFor(() => expect(turn.finish("Takvim'i açma", run, vi.fn())).toBeUndefined());
  expect(effects()).toHaveLength(0);
});

it("does not launch an unrecognized installation or infer a target from a partial app name", async () => {
  run
    .mockResolvedValueOnce({ ...status, allowedApps: [] })
    .mockResolvedValueOnce({ windows: [] })
    .mockResolvedValueOnce({
      apps: [{ name: "Calendar Updater", executable: "CalendarUpdater.exe" }],
    });
  const turn = new VoiceInstantSession().capture(target, current);
  expect(await turn.finish("Open Calendar", run, vi.fn())).toEqual({ handled: false });
  expect(run.mock.lastCall?.[0].action).toBe("desktop.apps.list");
  expect(run).toHaveBeenCalledTimes(3);
});

it("an interrupted or revoked preview cannot dispatch or disclose results to a replacement project", async () => {
  const session = new VoiceInstantSession();
  let visible = true;
  const turn = session.capture(
    { ...target, historyBinding: { ...history, current: () => visible } },
    current,
  );
  turn.partial("focus Chrome and", current);
  turn.partial("focus Chrome and read", current);
  session.interrupt();
  visible = false;
  expect(await turn.finish("focus Chrome", run, vi.fn())).toBeUndefined();
  expect(host).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(session.recover()).toBe("");
});

it("keeps early focus silent and targeted to the exact window", async () => {
  host
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ windows: [{ id: "real", app: "chrome.exe" }] });
  const turn = new VoiceInstantSession().capture(target, current);
  turn.partial("focus Chrome and", current);
  turn.partial("focus Chrome and read", current);
  await vi.waitFor(() => expect(effects()).toHaveLength(1));
  expect(effects()[0][1]).toMatchObject({
    action: "desktop.window",
    input: {
      action: "focus",
      windowId: "real",
      app: "chrome.exe",
      requestId: expect.stringMatching(/^voice-early-/),
    },
  });
  expect(await turn.finish("Focus Chrome", run, vi.fn())).toMatchObject({ handled: true });
  expect(effects()).toHaveLength(1);
});

it("lets the model carry out a command that failed before any input was sent", async () => {
  const session = new VoiceInstantSession();
  run.mockResolvedValueOnce({ status: { enabled: true, capabilities: { ready: false } } });
  expect(await session.capture(target, current).finish("Open Calendar", run, vi.fn())).toEqual({
    handled: false,
  });
  expect(
    session.duplicate("app_tool_call", { action: "desktop.launch", input: { app: "Calendar" } }),
  ).toBeUndefined();
});

it("returns the refusal to the model and allows a genuinely new utterance", async () => {
  const session = new VoiceInstantSession();
  run.mockResolvedValueOnce({ operation: { ok: false, errorCode: "APP_NOT_APPROVED" } });
  const result = await session.capture(target, current).finish("mute", run, vi.fn());
  expect(result).toMatchObject({
    handled: false,
    note: expect.stringContaining("APP_NOT_APPROVED"),
  });
  expect(await session.capture(target, current).finish("mute", run, vi.fn())).toMatchObject({
    handled: true,
  });
  expect(run).toHaveBeenCalledTimes(2);
});

it.each([
  ["volume up", "desktop.pointer", { action: "press", keys: "volume_up", target: "screen" }],
  [
    "pause music",
    "desktop.pointer",
    { action: "press", keys: "media_play_pause", target: "screen" },
  ],
  ["set volume to 42%", "desktop.system", { action: "set-volume", level: 42 }],
  ["mute", "desktop.system", { action: "set-mute", muted: true }],
  [
    "scroll down",
    "desktop.pointer",
    { action: "scroll", direction: "down", target: "window", windowId: "w" },
  ],
  ["minimize window", "desktop.window", { action: "minimize", app: "Editor", windowId: "w" }],
] as const)(
  "dispatches %s with one matching outer and inner request ID",
  async (text, action, input) => {
    vi.mocked(readVoiceForeground).mockResolvedValue({ pid: "1", app: "Editor", windowId: "w" });
    if ("windowId" in input)
      run.mockResolvedValueOnce({ windows: [{ app: "Editor", pid: 1, id: "w" }] });
    const turn = new VoiceInstantSession().capture(target, current);
    expect(await turn.finish(text, run, vi.fn())).toMatchObject({ handled: true });
    const call = run.mock.lastCall![0];
    expect(call).toMatchObject({ action, input: { ...input, requestId: call.requestId } });
  },
);

it("focuses one real window and leaves competing windows to the model", async () => {
  const windows = [
    { app: "chrome.exe", id: "one" },
    { app: "chrome.exe", id: "two" },
  ];
  const session = new VoiceInstantSession();
  run.mockResolvedValueOnce(status).mockResolvedValueOnce({ windows });
  expect(await session.capture(target, current).finish("Open Chrome", run, vi.fn())).toEqual({
    handled: false,
  });
  expect(run).toHaveBeenCalledTimes(2);
  run.mockResolvedValueOnce(status).mockResolvedValueOnce({ windows: windows.slice(0, 1) });
  await session.capture(target, current).finish("Focus Chrome", run, vi.fn());
  expect(run.mock.lastCall![0]).toMatchObject({
    action: "desktop.window",
    input: { windowId: "one", action: "focus" },
  });
});
