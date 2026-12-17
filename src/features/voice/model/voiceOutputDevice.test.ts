// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  readVoiceOutputLevel,
  routeVoiceOutput,
  VOICE_OUTPUT_NOTICES,
  VOICE_OUTPUT_PROBLEMS,
  VOICE_OUTPUT_RESUME_MS,
  VOICE_OUTPUT_SWITCH_MS,
  VoiceOutput,
} from "./voiceOutputDevice";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";

type Sink = string | { type: "none" };
let media: EventTarget & { enumerateDevices: () => Promise<unknown[]> };
let devices: { kind: string; deviceId: string; groupId: string; label: string }[];
const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
const output = (deviceId: string, groupId = deviceId) => ({
  kind: "audiooutput",
  deviceId,
  groupId,
  label: groupId,
});
const choose = (speakerOutputId: string) =>
  saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId });
const plug = (next: typeof devices) => {
  devices = next;
  media.dispatchEvent(new Event("devicechange"));
};
/** Lets the queued device reads and switches finish. */
const settle = async () => {
  for (let turn = 0; turn < 100; turn++) await Promise.resolve();
};
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  devices = [output("default", "speakers"), output("speakers"), output("headset")];
  media = Object.assign(new EventTarget(), { enumerateDevices: async () => devices });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: media });
});
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(navigator, "mediaDevices", original);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

function fakeContext(setSinkId: (id: Sink) => Promise<void> = async () => {}) {
  const context = Object.assign(new EventTarget(), {
    state: "running" as AudioContextState,
    setSinkId: vi.fn(setSinkId),
    suspend: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    to(state: AudioContextState) {
      context.state = state;
      context.dispatchEvent(new Event("statechange"));
    },
  });
  return context;
}
const route = (context: unknown, previous?: { choice: string; notice?: string }) => {
  const reports = { problem: vi.fn(), notice: vi.fn(), stuck: vi.fn() };
  return { ...reports, ...routeVoiceOutput(context as AudioContext, reports, previous) };
};

it("gives up a speaker that never opens, with its notice, and ignores its late result", async () => {
  vi.useFakeTimers();
  choose("headset");
  let open = () => {};
  const context = fakeContext(() => new Promise((resolve) => (open = resolve)));
  const { notice, problem, stuck } = route(context);
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS - 1);
  expect(stuck).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(stuck.mock.calls).toEqual([["headset", VOICE_OUTPUT_NOTICES.selected]]);
  open();
  choose("speakers");
  await settle();
  expect(notice).not.toHaveBeenCalled();
  expect(problem).not.toHaveBeenCalled();
  expect(context.setSinkId).toHaveBeenCalledOnce();
});

it.each([
  ["the switch to none", 1],
  ["the switch back from none", 2],
])("never stays silent when %s does not settle", async (_name, hangs) => {
  vi.useFakeTimers();
  let call = 0;
  const context = fakeContext(() => (++call === hangs ? never() : Promise.resolve()));
  const { stuck } = route(context);
  await settle();
  plug([output("default", "headset"), output("headset")]);
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(stuck.mock.calls).toEqual([["", VOICE_OUTPUT_NOTICES.restarted]]);
});

it("starts over when the default is refused after the stream was dropped", async () => {
  const context = fakeContext(async (id) => {
    if (id === "") throw new DOMException("no", "NotAllowedError");
  });
  const { problem, stuck } = route(context);
  await settle();
  plug([output("default", "headset"), output("headset")]);
  await settle();
  // It is a problem only if the replacement fails too.
  expect(problem).not.toHaveBeenCalled();
  expect(stuck.mock.calls).toEqual([["", VOICE_OUTPUT_NOTICES.restarted]]);
});

it("bounds the fallback of a refused speaker too", async () => {
  vi.useFakeTimers();
  choose("headset");
  const context = fakeContext((id) =>
    id === "headset" ? Promise.reject(new DOMException("no", "NotAllowedError")) : never(),
  );
  const { stuck } = route(context);
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(stuck.mock.calls).toEqual([["headset", VOICE_OUTPUT_NOTICES.selected]]);
});

it("gives each refused speaker its own notice and withdraws it with the choice", async () => {
  choose("headset");
  const context = fakeContext(async (id) => {
    if (id) throw new DOMException("no", "NotAllowedError");
  });
  const { notice } = route(context);
  await settle();
  choose("speakers");
  await settle();
  choose("");
  await settle();
  expect(notice.mock.calls).toEqual([
    [VOICE_OUTPUT_NOTICES.selected, "headset"],
    ["", "speakers"],
    [VOICE_OUTPUT_NOTICES.selected, "speakers"],
    ["", ""],
  ]);
});

it("does nothing more once it is stopped, also when its context stays open", async () => {
  vi.useFakeTimers();
  let call = 0;
  let dropped = () => {};
  const context = fakeContext(() =>
    ++call === 1 ? new Promise<void>((resolve) => (dropped = resolve)) : Promise.resolve(),
  );
  const { stop, notice, problem, stuck } = route(context);
  await settle();
  plug([output("default", "headset"), output("headset")]);
  await settle();
  expect(context.setSinkId).toHaveBeenCalledOnce();
  context.to("suspended");
  context.resume.mockClear();
  stop();
  dropped();
  choose("headset");
  plug([output("default", "speakers"), output("speakers")]);
  context.to("suspended");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + VOICE_OUTPUT_RESUME_MS);
  expect(context.setSinkId).toHaveBeenCalledOnce();
  for (const report of [context.resume, notice, problem, stuck])
    expect(report).not.toHaveBeenCalled();
});

it("tries a stuck speaker again only after the devices or the choice change", async () => {
  choose("headset");
  const context = fakeContext();
  route(context, { choice: "headset" });
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  expect(context.setSinkId).not.toHaveBeenCalledWith("headset");
  plug([...devices, output("monitor")]);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("headset");
});

it("switches although the device list never arrives", async () => {
  vi.useFakeTimers();
  media.enumerateDevices = never;
  choose("headset");
  const context = fakeContext();
  route(context);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(context.setSinkId).toHaveBeenCalledWith("headset");
});

it("resumes a clock that stayed stopped when the devices change", async () => {
  vi.useFakeTimers();
  const context = fakeContext();
  route(context);
  context.to("suspended");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
  context.resume.mockClear();
  media.dispatchEvent(new Event("devicechange"));
  expect(context.resume).toHaveBeenCalledOnce();
});

function stubContexts(setSinkId: (id: Sink) => Promise<void>) {
  const contexts: (ReturnType<typeof fakeContext> & {
    close: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    volume: { value: number };
  })[] = [];
  vi.stubGlobal("AudioContext", function () {
    const volume = { value: 1 };
    const disconnect = vi.fn();
    const context = Object.assign(fakeContext(setSinkId), {
      volume,
      disconnect,
      destination: {},
      createGain: () => ({ connect: vi.fn(), disconnect, gain: volume }),
      createAnalyser: () => ({ connect: vi.fn() }),
      close: vi.fn(async () => context.to("closed")),
    });
    contexts.push(context);
    return context;
  });
  return contexts;
}

it("replaces a stuck output with one on the default, keeps it muted and closes the old one", async () => {
  vi.useFakeTimers();
  choose("headset");
  let open = () => {};
  const contexts = stubContexts(() => new Promise((resolve) => (open = resolve)));
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  voice.setMuted(true);
  let started = false;
  void voice.start(new AbortController().signal).then(() => (started = true));
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS - 1);
  // Nothing starts on the default while the switch to the chosen speaker runs.
  expect(started).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toBe(true);
  expect(reports.replaced).toHaveBeenCalledOnce();
  expect(contexts).toHaveLength(2);
  expect(contexts[0]!.close).toHaveBeenCalledOnce();
  // It is silent even if it never closes.
  expect(contexts[0]!.disconnect).toHaveBeenCalledBefore(contexts[0]!.close);
  expect(reports.notice.mock.calls).toEqual([[VOICE_OUTPUT_NOTICES.selected, "headset"]]);
  expect(contexts[1]!.volume.value).toBe(0);
  open();
  await settle();
  expect(voice.context).toBe(contexts[1]);
  expect(contexts[1]!.setSinkId).not.toHaveBeenCalled();
  expect(voice.closed).toBe(false);
  await voice.close();
  expect(voice.closed).toBe(true);
});

it("uses a newer choice when the one before it gets stuck", async () => {
  vi.useFakeTimers();
  choose("headset");
  const contexts = stubContexts((id) => (id === "headset" ? never() : Promise.resolve()));
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  await settle();
  choose("speakers");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(contexts[1]!.setSinkId.mock.calls).toEqual([["speakers"]]);
  expect(reports.notice.mock.calls).toEqual([["", "speakers"]]);
  await voice.close();
});

it("only gives a notice when the dropped default is refused and its replacement works", async () => {
  const contexts = stubContexts(async (id) => {
    if (id === "") throw new DOMException("no", "NotAllowedError");
  });
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  await settle();
  plug([output("default", "headset"), output("headset")]);
  await settle();
  expect(contexts).toHaveLength(2);
  expect(reports.problem).not.toHaveBeenCalled();
  expect(reports.notice.mock.calls).toEqual([[VOICE_OUTPUT_NOTICES.restarted, ""]]);
  await voice.close();
});

it("is silent and reacts to nothing once it is closed, also when closing never finishes", async () => {
  const contexts = stubContexts(async () => {});
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  await settle();
  contexts[0]!.close.mockImplementation(never);
  void voice.close();
  expect(contexts[0]!.disconnect).toHaveBeenCalledBefore(contexts[0]!.close);
  choose("headset");
  plug([output("default", "headset"), output("headset")]);
  await settle();
  expect(contexts[0]!.setSinkId).not.toHaveBeenCalled();
  expect(reports.notice).not.toHaveBeenCalled();
  expect(voice.closed).toBe(false);
  void voice.close();
  expect(contexts[0]!.close).toHaveBeenCalledOnce();
});

it("reports a replacement whose clock does not start", async () => {
  vi.useFakeTimers();
  choose("headset");
  const contexts = stubContexts(never);
  const reports = {
    problem: vi.fn(),
    notice: vi.fn(),
    // The next context starts stopped and stays so.
    replaced: () => {
      const Running = AudioContext;
      vi.stubGlobal("AudioContext", function () {
        const context = new Running();
        Reflect.set(context, "state", "suspended");
        return context;
      });
    },
  };
  const voice = new VoiceOutput(false, reports);
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(contexts[1]!.resume).toHaveBeenCalled();
  expect(reports.problem).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
  expect(reports.problem.mock.calls).toEqual([[VOICE_OUTPUT_PROBLEMS.suspended]]);
  // Nothing plays, so the notice about the default is no longer true.
  expect(reports.notice).toHaveBeenLastCalledWith("", "headset");
  await voice.close();
});

it("opens no new output once it is closed", async () => {
  vi.useFakeTimers();
  choose("headset");
  const contexts = stubContexts(never);
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  await vi.advanceTimersByTimeAsync(1_000);
  await voice.close();
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(contexts).toHaveLength(1);
  expect(reports.replaced).not.toHaveBeenCalled();
  expect(reports.notice).not.toHaveBeenCalled();
});

it("reports a problem when a stuck output cannot be replaced", async () => {
  vi.useFakeTimers();
  choose("headset");
  stubContexts(never);
  const reports = { problem: vi.fn(), notice: vi.fn(), replaced: vi.fn() };
  const voice = new VoiceOutput(false, reports);
  vi.stubGlobal("AudioContext", function () {
    throw new Error("no more contexts");
  });
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
  expect(reports.problem).toHaveBeenCalledWith(VOICE_OUTPUT_PROBLEMS.default);
  expect(reports.notice).not.toHaveBeenCalled();
  await expect(voice.start(new AbortController().signal)).rejects.toThrow(
    VOICE_OUTPUT_PROBLEMS.default,
  );
});

it("plays on the saved output and follows later changes until the context closes", async () => {
  choose("headset");
  const context = fakeContext();
  route(context);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("headset");
  choose("");
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("");

  context.to("closed");
  choose("speakers");
  plug([output("default", "headset"), output("headset")]);
  await settle();
  expect(context.setSinkId).toHaveBeenCalledTimes(2);
});

it("opens the stream again when the system default becomes another device", async () => {
  const context = fakeContext();
  route(context);
  await settle();
  // A new context is already on the default, so nothing is switched.
  expect(context.setSinkId).not.toHaveBeenCalled();

  plug([output("default", "headset"), output("speakers"), output("headset")]);
  await settle();
  expect(context.setSinkId.mock.calls).toEqual([[{ type: "none" }], [""]]);

  // Another device changed, but the default is the same: playback is not interrupted.
  plug([output("default", "headset"), output("headset")]);
  await settle();
  expect(context.setSinkId).toHaveBeenCalledTimes(2);
});

it("falls back while the chosen output is gone and uses it again when it returns", async () => {
  choose("headset");
  const context = fakeContext();
  const { problem, notice } = route(context);
  await settle();
  plug([output("default", "speakers"), output("speakers")]);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("");
  plug([output("default", "speakers"), output("speakers"), output("headset")]);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("headset");
  // The speaker list already says that a missing device is unavailable.
  expect(problem).not.toHaveBeenCalled();
  expect(notice.mock.calls.filter(([message]) => message)).toEqual([]);
});

it("never lets a slow failure undo a newer choice", async () => {
  let fail = () => {};
  choose("headset");
  const context = fakeContext((id) =>
    id === "headset"
      ? new Promise((_, reject) => {
          fail = () => reject(new DOMException("busy", "InvalidAccessError"));
        })
      : Promise.resolve(),
  );
  route(context);
  await settle();
  choose("speakers");
  fail();
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("speakers");
});

it("gives one notice for a refused speaker, withdraws it, and reports a dead default as a problem", async () => {
  choose("headset");
  let blockHeadset = true;
  let blockDefault = false;
  const context = fakeContext(async (id) => {
    if (id === "headset" ? blockHeadset : blockDefault)
      throw new DOMException("no", "NotAllowedError");
  });
  const { problem, notice } = route(context);
  await settle();
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  expect(notice.mock.calls).toEqual([[VOICE_OUTPUT_NOTICES.selected, "headset"]]);
  expect(problem).not.toHaveBeenCalled();
  blockHeadset = false;
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  expect(notice).toHaveBeenLastCalledWith("", "headset");
  blockHeadset = true;
  blockDefault = true;
  choose("speakers");
  await settle();
  expect(problem.mock.calls).toEqual([[VOICE_OUTPUT_PROBLEMS.default]]);
});

it("says so when the platform cannot play on the chosen output", async () => {
  const context = Object.assign(new EventTarget(), { state: "running" });
  const { problem, notice } = route(context);
  await settle();
  expect(notice).not.toHaveBeenCalled();
  choose("headset");
  await settle();
  expect(notice.mock.calls).toEqual([[VOICE_OUTPUT_NOTICES.unsupported, "headset"]]);
  expect(problem).not.toHaveBeenCalled();
});

it("keeps a deliberately paused clock stopped through device changes", async () => {
  vi.useFakeTimers();
  const context = fakeContext();
  const { setPaused, problem, stop } = route(context);
  setPaused(true);
  context.to("suspended");
  plug([output("speakers")]);
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS + 100);
  expect(context.resume).not.toHaveBeenCalled();
  expect(problem).not.toHaveBeenCalled();
  setPaused(false);
  expect(context.resume).toHaveBeenCalledOnce();
  stop();
});

it("starts a stopped audio clock again and reports each time it stays stopped", async () => {
  vi.useFakeTimers();
  const context = fakeContext();
  const { problem } = route(context);
  context.to("suspended");
  expect(context.resume).toHaveBeenCalledOnce();
  context.to("running");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
  expect(problem).not.toHaveBeenCalled();
  for (const times of [1, 2]) {
    context.to("suspended");
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
    expect(problem).toHaveBeenCalledTimes(times);
    expect(problem).toHaveBeenLastCalledWith(VOICE_OUTPUT_PROBLEMS.suspended);
    context.to("running");
  }
});

it("measures what plays, and nothing while the audio clock is stopped", () => {
  const meter = {
    fftSize: 4,
    context: { state: "running" },
    getFloatTimeDomainData: (target: Float32Array) => target.set([0.5, -0.5, 0.5, -0.5]),
  };
  expect(readVoiceOutputLevel(meter as unknown as AnalyserNode)).toBeCloseTo(0.5);
  meter.context.state = "suspended";
  expect(readVoiceOutputLevel(meter as unknown as AnalyserNode)).toBe(0);
  expect(readVoiceOutputLevel(undefined)).toBe(0);
});
