// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  presence: "active" as string,
  inspect: vi.fn(),
  close: vi.fn(),
  closeRecognizer: vi.fn(),
  recognize: vi.fn(),
  open: vi.fn(),
}));
vi.mock("../model/voicePresence", () => ({ useVoicePresence: () => mocks.presence }));
vi.mock("../model/localVoiceClient", () => ({ localVoiceBackend: { inspect: mocks.inspect } }));
vi.mock("../model/voiceWakeAdapters", () => ({
  localWakeDeps: vi.fn(() => ({
    openCapture: mocks.open,
    recognize: mocks.recognize,
    closeRecognizer: mocks.closeRecognizer,
  })),
}));
import { claimVoiceConversationActivity } from "../model/voiceActivity";
import { localWakeDeps } from "../model/voiceWakeAdapters";
import { reportDictation } from "../model/dictationActivity";
import { loadVoiceSettings, saveVoiceSettings } from "../model/voiceSettings";
import { useVoiceWake } from "./useVoiceWake";
import { VOICE_WAKE_EVENT } from "./useVoiceTalkEvent";

const voiced = () =>
  Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 16000)),
  );
let onFrame: (frame: Int16Array) => void;
const profile = { name: "Emir", language: "en-US" };
const talk = vi.fn();
let root: ReturnType<typeof createRoot>;
let seen: ReturnType<typeof useVoiceWake>;
function Fixture(props: { wakeEnabled?: boolean; manualPresence?: string }) {
  seen = useVoiceWake({
    settings: { ...loadVoiceSettings(), wakeEnabled: props.wakeEnabled ?? true },
    profile,
    manualPresence: props.manualPresence,
  });
  return null;
}
const render = (props: Parameters<typeof Fixture>[0] = {}) =>
  act(async () => root.render(createElement(Fixture, props)));
const speak = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) onFrame(voiced());
    for (let i = 0; i < 40; i++) onFrame(new Int16Array(1024));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.presence = "active";
  mocks.inspect.mockResolvedValue({ missing: [], ready: true });
  mocks.open.mockImplementation(async (callback) => {
    onFrame = callback;
    return { rate: 16000, close: mocks.close };
  });
  root = createRoot(document.createElement("div"));
  window.addEventListener(VOICE_WAKE_EVENT, talk);
});
afterEach(async () => {
  window.removeEventListener(VOICE_WAKE_EVENT, talk);
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
});

it("retries a transient recognition failure and stops retrying when the desktop locks", async () => {
  vi.useFakeTimers();
  mocks.recognize.mockRejectedValue(new Error("Recognition is busy"));
  await render();
  await speak();
  expect(seen.indicator).toEqual({ kind: "error" });
  expect(mocks.close).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(mocks.open).toHaveBeenCalledTimes(2);
  await speak();
  mocks.presence = "away";
  await render();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.open).toHaveBeenCalledTimes(2);
  expect(seen.indicator).toBeNull();
});

it("does not listen unless the owner enabled the wake phrase", async () => {
  await render({ wakeEnabled: false });
  expect(mocks.open).not.toHaveBeenCalled();
  expect(seen.indicator).toBeNull();
});

it("listens with a visible indicator and stops while a conversation is live", async () => {
  await render();
  await vi.waitFor(() => expect(seen.indicator).toEqual({ kind: "listening", phrase: "Hey Emir" }));
  let release!: () => void;
  await act(async () => {
    release = claimVoiceConversationActivity();
  });
  expect(mocks.close).toHaveBeenCalledTimes(1);
  expect(seen.indicator).toBeNull();
  await act(async () => release());
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
});

it.each([
  ["locked or away", () => (mocks.presence = "away"), undefined],
  ["unknown", () => (mocks.presence = "unknown"), undefined],
  ["manual Do not disturb", () => undefined, "dnd"],
  ["manual Away", () => undefined, "away"],
])("never listens while %s", async (_name, setup, manualPresence) => {
  setup();
  await render({ manualPresence });
  expect(mocks.open).not.toHaveBeenCalled();
});

it("starts while idle using the resolved phrase and assistant language", async () => {
  mocks.presence = "idle";
  saveVoiceSettings({ ...loadVoiceSettings(), wakePhrase: "Hello {name}" });
  await render();
  expect(localWakeDeps).toHaveBeenCalledWith(
    expect.objectContaining({ phrase: "Hello Emir", language: "en", languageLock: "en" }),
  );
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

it("keeps local wake armed through keyboard idle but hands off only a matching phrase", async () => {
  mocks.recognize.mockResolvedValue("Hey Emir");
  await render();
  mocks.presence = "idle";
  await render();
  expect(seen.indicator?.kind).toBe("listening");
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(mocks.close).not.toHaveBeenCalled();
  await speak();
  expect(talk).toHaveBeenCalledTimes(1);
  expect(mocks.close).toHaveBeenCalledTimes(1);
});

it.each(["away", "unknown"])(
  "releases the microphone while %s and resumes on activity",
  async (presence) => {
    await render();
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
    mocks.presence = presence;
    await render();
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(seen.indicator).toBeNull();
    mocks.presence = "active";
    await render();
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
  },
);

it("shows the voice pack notice without opening the microphone when recognition is missing", async () => {
  mocks.inspect.mockResolvedValue({ missing: ["faster-whisper"], ready: false });
  await render();
  await vi.waitFor(() => expect(seen.indicator).toEqual({ kind: "pack" }));
  expect(mocks.open).not.toHaveBeenCalled();
});

it("starts Talk once on a match, with the capture already released", async () => {
  mocks.recognize.mockResolvedValue("hey emir");
  await render();
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
  await speak();
  await vi.waitFor(() => expect(talk).toHaveBeenCalledTimes(1));
  expect(mocks.close).toHaveBeenCalledTimes(1);
  // Handoff: the listener does not reopen the microphone while Talk takes over.
  await render();
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(talk).toHaveBeenCalledTimes(1);
});

it("toggles the saved wake preference without replacing the saved phrase", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), wakePhrase: "Hello Emir" });
  await render();
  seen.setEnabled(true);
  expect(loadVoiceSettings().wakeEnabled).toBe(true);
  seen.setEnabled(false);
  expect(loadVoiceSettings().wakeEnabled).toBeUndefined();
  expect(loadVoiceSettings().wakePhrase).toBe("Hello Emir");
});

it("stops for dictation, rejects late ASR and rearms after dictation ends", async () => {
  let finish!: (text: string) => void;
  mocks.recognize.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await speak();
  const owner = Symbol();
  try {
    await act(async () =>
      reportDictation(owner, { state: "listening", visible: true, stop: () => {} }),
    );
    expect(mocks.close).toHaveBeenCalledTimes(1);
    await act(async () => finish("hey emir"));
    expect(talk).not.toHaveBeenCalled();
    expect(seen.indicator).toBeNull();
  } finally {
    await act(async () => reportDictation(owner, undefined));
  }
  expect(mocks.open).toHaveBeenCalledTimes(2);
});
