// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  readVoiceOutputLevel,
  routeVoiceOutput,
  VOICE_OUTPUT_PROBLEMS,
  VOICE_OUTPUT_RESUME_MS,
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
  for (let turn = 0; turn < 30; turn++) await Promise.resolve();
};

beforeEach(() => {
  devices = [output("default", "speakers"), output("speakers"), output("headset")];
  media = Object.assign(new EventTarget(), { enumerateDevices: async () => devices });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: media });
});
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  if (original) Object.defineProperty(navigator, "mediaDevices", original);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

function fakeContext(setSinkId: (id: Sink) => Promise<void> = async () => {}) {
  const context = Object.assign(new EventTarget(), {
    state: "running" as AudioContextState,
    setSinkId: vi.fn(setSinkId),
    resume: vi.fn(async () => {}),
    to(state: AudioContextState) {
      context.state = state;
      context.dispatchEvent(new Event("statechange"));
    },
  });
  return context;
}
const route = (context: unknown, problem = vi.fn()) => {
  routeVoiceOutput(context as AudioContext, problem);
  return problem;
};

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
  const problem = route(context);
  await settle();
  plug([output("default", "speakers"), output("speakers")]);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("");
  plug([output("default", "speakers"), output("speakers"), output("headset")]);
  await settle();
  expect(context.setSinkId).toHaveBeenLastCalledWith("headset");
  // The speaker list already says that a missing device is unavailable.
  expect(problem).not.toHaveBeenCalled();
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

it("reports an output that cannot be opened once, and a default that cannot either", async () => {
  choose("headset");
  let blockDefault = false;
  const context = fakeContext(async (id) => {
    if (id === "headset" || blockDefault) throw new DOMException("no", "NotAllowedError");
  });
  const problem = route(context);
  await settle();
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  expect(problem.mock.calls).toEqual([[VOICE_OUTPUT_PROBLEMS.selected]]);
  blockDefault = true;
  media.dispatchEvent(new Event("devicechange"));
  await settle();
  expect(problem).toHaveBeenLastCalledWith(VOICE_OUTPUT_PROBLEMS.default);
});

it("says so when the platform cannot play on the chosen output", async () => {
  const context = Object.assign(new EventTarget(), { state: "running" });
  const quiet = route(context);
  await settle();
  expect(quiet).not.toHaveBeenCalled();
  choose("headset");
  await settle();
  expect(quiet).toHaveBeenCalledWith(VOICE_OUTPUT_PROBLEMS.unsupported);
});

it("starts a stopped audio clock again and reports one that stays stopped", async () => {
  vi.useFakeTimers();
  const context = fakeContext();
  const problem = route(context);
  context.to("suspended");
  expect(context.resume).toHaveBeenCalledOnce();
  context.to("running");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
  expect(problem).not.toHaveBeenCalled();
  context.to("suspended");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS);
  expect(problem).toHaveBeenCalledWith(VOICE_OUTPUT_PROBLEMS.suspended);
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
