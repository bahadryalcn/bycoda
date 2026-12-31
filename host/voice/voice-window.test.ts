import { describe, expect, it, vi } from "vitest";
import type { VoiceWindowTool } from "../../src/shared/model/host-contracts/voice-window";
import type { VoiceWorkEvent } from "../../src/shared/model/host-contracts/assistant";
import { VoiceToolError } from "./voice-tool-error";
import { VoiceWindows } from "./voice-window";

const context = { authorized: () => true };
const tools: VoiceWindowTool[] = [
  {
    name: "composer_context",
    description: "Read the unsent draft.",
    inputSchema: '{"type":"object"}',
    readOnly: true,
  },
  {
    name: "workspace.views.open",
    description: "Open a view.",
    inputSchema: '{"type":"object"}',
    readOnly: false,
  },
];
const next = (windows: VoiceWindows, after = 0, extra = {}, device = "pc") =>
  windows.request(
    { op: "voice.window.next", threadId: "room", windowId: "w1", after, ...extra },
    device,
    context,
  );
const reply = (windows: VoiceWindows, callId: string, extra: object, device = "pc") =>
  windows.request(
    { op: "voice.window.reply", threadId: "room", windowId: "w1", callId, ...extra },
    device,
    context,
  );
const signal = () => new AbortController().signal;
/** A window that listens, with its tools known. */
async function open(windows: VoiceWindows) {
  const poll = next(windows, 0, { tools });
  await vi.waitFor(() => expect(windows.tools("room", "pc").tools).toHaveLength(2));
  return poll;
}

describe("VoiceWindows", () => {
  it("carries a picture beside the answer, in the shape of a screenshot", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    const read = { readOnly: true, signal: signal() };
    const seeing = windows.call("room", "pc", "composer_context", {}, { ...read, images: true });
    const [first] = (await poll).items as { callId: string; images?: true }[];
    // The window hears that the model that asks can look at a picture.
    expect(first.images).toBe(true);
    const image = { mimeType: "image/png" as const, data: "QUJD" };
    await reply(windows, first.callId, { output: '{"name":"p.png"}', image });
    expect((await seeing).value).toEqual({ name: "p.png", image });

    const later = next(windows, 1);
    const blind = windows.call("room", "pc", "composer_context", {}, read);
    const [second] = (await later).items as { callId: string; images?: true }[];
    expect(second).not.toHaveProperty("images");
    await reply(windows, second.callId, { output: "{}" });
    expect((await blind).value).toEqual({});

    const third = next(windows, 2);
    const broken = windows.call("room", "pc", "composer_context", {}, read);
    const [last] = (await third).items as { callId: string }[];
    await reply(windows, last.callId, { output: "{}", image: { ...image, data: "not base64" } });
    await expect(broken).rejects.toThrow("could not be read");
    windows.close();
  });

  it("hands a call to the open window and returns its answer with the projects it names", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    const result = windows.call(
      "room",
      "pc",
      "composer_context",
      { all: true },
      { readOnly: true, signal: signal() },
    );
    const { items } = await poll;
    expect(items).toMatchObject([
      { type: "call", name: "composer_context", input: '{"all":true}' },
    ]);
    const call = items[0] as Extract<(typeof items)[number], { type: "call" }>;
    await reply(windows, call.callId, { output: '{"draft":"hi"}', projectPaths: ["C:/a"] });
    expect(await result).toEqual({ value: { draft: "hi" }, projectPaths: ["C:/a"] });
    windows.close();
  });

  it("sends an unconfirmed call again and never a confirmed one", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    const result = windows.call(
      "room",
      "pc",
      "workspace.views.open",
      {},
      { readOnly: false, signal: signal() },
    );
    const first = await poll;
    // The answer to the poll was lost: the same call comes again under the same id.
    expect(await next(windows, 0)).toEqual(first);
    const call = first.items[0] as { callId: string; seq: number };
    await reply(windows, call.callId, { output: "{}" });
    windows.notify("room", { type: "step", taskId: "t", action: "mail.list" });
    expect((await next(windows, 0)).items.map((item) => item.type)).toEqual(["step"]);
    await result;
    windows.close();
  });

  it("belongs to the device that opened it", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    expect(windows.attached("room", "phone")).toBe(false);
    await expect(
      windows.call("room", "phone", "composer_context", {}, { readOnly: true, signal: signal() }),
    ).rejects.toMatchObject({ code: "VOICE_WINDOW_CLOSED", preEffect: true });
    expect(await reply(windows, "any", { output: "{}" }, "phone")).toEqual({ items: [] });
    windows.close();
    await poll;
  });

  it("knows no effect before delivery and an uncertain one after it", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    windows.notify("room", { type: "step", taskId: "t", action: "mail.list" });
    const { items } = await poll;
    const run = (abort: AbortSignal) =>
      windows
        .call("room", "pc", "workspace.views.open", {}, { readOnly: false, signal: abort })
        .catch((error: unknown) => error as VoiceToolError);
    const unseen = new AbortController();
    const early = run(unseen.signal);
    unseen.abort();
    expect(await early).toMatchObject({ code: "CONNECTION_LOST", preEffect: true });

    const seen = new AbortController();
    const late = run(seen.signal);
    const delivered = await next(windows, items.at(-1)!.seq);
    expect(delivered.items.map((item) => item.type)).toEqual(["call"]);
    seen.abort();
    expect(await late).toMatchObject({ code: "CONNECTION_LOST", preEffect: false });
    // The window is told, so it can still stop what it has not done.
    const after = await next(windows, delivered.items[0]!.seq);
    expect(after.items.map((item) => item.type)).toEqual(["cancel"]);
    windows.close();
  });

  it("gives up on a silent call, but waits as long as the owner decides", async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const windows = new VoiceWindows(undefined, () => now);
      // One listening poll keeps the window alive while its calls are timed.
      const poll = next(windows, 0, { tools });
      await vi.advanceTimersByTimeAsync(0);
      const run = () =>
        windows
          .call("room", "pc", "workspace.views.open", {}, { readOnly: false, signal: signal() })
          .catch((error: unknown) => error as VoiceToolError);
      const asked = run();
      const { items } = await poll;
      await reply(windows, (items[0] as { callId: string }).callId, { waitsForOwner: true });
      const silent = run();
      now = 41_000;
      void next(windows, items[0]!.seq);
      const settled = vi.fn();
      void asked.then(settled);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await silent).toMatchObject({ code: "HOST_RPC_DEADLINE", preEffect: false });
      expect(settled).not.toHaveBeenCalled();
      windows.close();
      expect(await asked).toMatchObject({ code: "CONNECTION_LOST", preEffect: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a window that stopped asking", async () => {
    let now = 0;
    const windows = new VoiceWindows(undefined, () => now);
    windows.close();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    windows.notify("room", { type: "step", taskId: "t", action: "mail.list" });
    await poll;
    now = 36_000;
    expect(windows.attached("room", "pc")).toBe(false);
  });

  it("refuses a change through the read action and an unknown tool", async () => {
    const windows = new VoiceWindows();
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    const options = { readOnly: true, signal: signal() };
    await expect(
      windows.call("room", "pc", "workspace.views.open", {}, options),
    ).rejects.toMatchObject({ code: "VOICE_TOOL_INVALID_PARAMS", preEffect: true });
    await expect(windows.call("room", "pc", "nope", {}, options)).rejects.toMatchObject({
      code: "VOICE_TOOL_UNKNOWN",
      preEffect: true,
    });
    windows.close();
    await poll;
  });

  it("forwards the progress of its own conversation while it is open", async () => {
    let emit!: (work: { threadId: string; event: VoiceWorkEvent }) => void;
    const stop = vi.fn();
    const windows = new VoiceWindows((listener) => {
      emit = listener;
      return stop;
    });
    const poll = open(windows);
    await vi.waitFor(() => expect(windows.attached("room", "pc")).toBe(true));
    emit({ threadId: "other", event: { type: "step", taskId: "x", action: "mail.list" } });
    emit({ threadId: "room", event: { type: "step", taskId: "t", action: "files.search" } });
    expect((await poll).items).toEqual([
      { type: "step", seq: 1, taskId: "t", action: "files.search" },
    ]);
    windows.close();
    expect(stop).toHaveBeenCalledOnce();
  });
});
