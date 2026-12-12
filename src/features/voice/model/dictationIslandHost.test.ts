// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DictationKeyTarget } from "./dictationShortcut";
import type { IslandView } from "./dictationIsland";

const native = vi.hoisted(() => ({
  update: vi.fn(),
  copy: vi.fn(),
  control: undefined as ((event: { payload: [string, string] }) => void) | undefined,
  target: undefined as DictationKeyTarget | undefined,
  capture: vi.fn(),
  callbacks: undefined as
    | {
        state: (state: string) => void;
        utterance: (utterance: { id: string; text: string; final: boolean }) => void;
        error: (error: string) => void;
      }
    | undefined,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: native.update,
}));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: native.copy }));
vi.mock("../../../platform/tauri/listenWindow", () => ({
  listenWindow: (_event: string, callback: typeof native.control) => {
    native.control = callback;
    return () => {
      native.control = undefined;
    };
  },
}));
vi.mock("./dictationShortcut", () => ({
  registerExternalDictationTarget: (target: DictationKeyTarget) => {
    native.target = target;
    return () => {
      native.target = undefined;
    };
  },
}));
vi.mock("./dictation", () => ({
  Dictation: class {
    constructor(callbacks: typeof native.callbacks) {
      native.callbacks = callbacks;
    }
    start() {
      native.capture();
      native.callbacks!.state("listening");
    }
    stop() {
      native.callbacks!.state("finishing");
      native.callbacks!.state("idle");
    }
    cancel() {
      native.callbacks!.state("idle");
    }
  },
}));

import { reportDictation } from "./dictationActivity";
import { mountDictationIsland } from "./dictationIslandHost";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";

const owner = Symbol("chat");
let dispose: () => void;
function latest(): IslandView | null {
  return native.update.mock.calls.filter(([key]) => key === "dictation_island_update").pop()?.[1]
    .view;
}
function control(action: string, id: string) {
  native.control!({ payload: [action, id] });
}

beforeEach(() => {
  vi.clearAllMocks();
  native.update.mockImplementation(async (name: string) =>
    name === "dictation_insert_target" ? "editable" : true,
  );
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    dictationGlobal: true,
    dictationDestination: "insert",
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  dispose = mountDictationIsland();
});
afterEach(() => {
  dispose();
  reportDictation(owner, undefined);
  localStorage.clear();
  vi.restoreAllMocks();
});

it("stops hidden capture if the native indicator never becomes ready", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  try {
    reportDictation(owner, { state: "listening", visible: false, cancel, stop: vi.fn() });
    await vi.advanceTimersByTimeAsync(5001);
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the receiving title while minimized, mirrors visibility and rejects a stale stop", async () => {
  const stop = vi.fn();
  const run = {
    title: "Project roadmap",
    sessionId: "chat-a",
    state: "listening" as const,
    visible: true,
    stop,
  };
  reportDictation(owner, run);
  await vi.waitFor(() => expect(latest()?.title).toBe("Project roadmap"));
  const first = latest()!;
  control("stop", first.id);
  expect(stop).toHaveBeenCalledTimes(1);
  reportDictation(owner, { ...run, sessionId: "chat-b", title: "Other" });
  await vi.waitFor(() => expect(latest()?.title).toBe("Other"));
  control("stop", first.id);
  expect(stop).toHaveBeenCalledTimes(1);
  vi.mocked(document.hasFocus).mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(latest()).toBeNull());
});

it("inserts only final words once, falling back to explicit copy if the target changed", async () => {
  native.update.mockImplementation(async (name: string) =>
    name === "dictation_insert_target" ? "editable" : false,
  );
  native.target!.start();
  await vi.waitFor(() => expect(latest()?.state).toBe("listening"));
  native.callbacks!.utterance({ id: "1", text: "interim", final: false });
  native.callbacks!.utterance({ id: "1", text: "final", final: true });
  const first = latest()!;
  control("stop", first.id);
  control("stop", first.id);
  await vi.waitFor(() => expect(latest()?.canCopy).toBe(true));
  const inserts = native.update.mock.calls.filter(([key]) => key === "dictation_insert_text");
  expect(inserts).toHaveLength(1);
  expect(inserts[0][1].text).toBe("final");
  expect(native.copy).not.toHaveBeenCalled();
  control("copy", latest()!.id);
  await vi.waitFor(() => expect(native.copy).toHaveBeenCalledWith("final"));
});

it("never opens the microphone on a known private field or after cancellation during target lookup", async () => {
  native.update.mockImplementation(async () => "private");
  native.target!.start();
  await vi.waitFor(() => expect(latest()?.state).toBe("error"));
  expect(native.capture).not.toHaveBeenCalled();
  let resolve!: (value: string) => void;
  native.update.mockImplementation(async (name: string) =>
    name === "dictation_insert_target"
      ? new Promise<string>((done) => {
          resolve = done;
        })
      : true,
  );
  native.target!.start();
  await vi.waitFor(() => expect(latest()?.state).toBe("starting"));
  control("cancel", latest()!.id);
  resolve("editable");
  await vi.waitFor(() => expect(latest()?.state).toBe("done"));
  expect(native.capture).not.toHaveBeenCalled();
});
