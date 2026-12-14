// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  callbacks: null as any,
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  cancel: vi.fn(),
  finishForSend: vi.fn(async () => ({ complete: true })),
  args: [] as unknown[],
}));
vi.mock("../model/dictation", () => ({
  Dictation: class {
    constructor(callbacks: unknown, ...args: unknown[]) {
      mock.callbacks = callbacks;
      mock.args = args;
    }
    start = mock.start;
    stop = mock.stop;
    cancel = mock.cancel;
    finishForSend = mock.finishForSend;
  },
}));
import { DictationButton, type DictationHandle } from "./DictationButton";
import { loadVoiceSettings, saveVoiceSettings } from "../model/voiceSettings";
import * as activity from "../model/dictationActivity";
import * as island from "../model/dictationIsland";
import * as shortcut from "../model/dictationShortcut";

let root: Root | undefined;
let element: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  element?.remove();
  localStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it("holds the default dictation key only in its focused composer without taking Split Down", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true, dictationHoldMs: 200 });
  const editor = document.createElement("textarea");
  document.body.append(editor);
  const held = () => act(async () => new Promise((resolve) => setTimeout(resolve, 260)));
  try {
    await render({ editorRef: { current: editor }, projectId: "project-a" });
    const press = (key: string) =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code: `Key${key.toUpperCase()}`,
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    const release = () => {
      editor.dispatchEvent(new KeyboardEvent("keyup", { key: "m", code: "KeyM", bubbles: true }));
      editor.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Shift", code: "ShiftLeft", bubbles: true }),
      );
    };
    await act(async () => {
      press("m");
    });
    await held();
    expect(mock.start).not.toHaveBeenCalled();
    release();
    editor.focus();
    await act(async () => {
      press("d");
    });
    await held();
    expect(mock.start).not.toHaveBeenCalled();
    await act(async () => {
      press("m");
    });
    expect(mock.start).not.toHaveBeenCalled();
    await held();
    expect(mock.start).toHaveBeenCalledOnce();
    expect(mock.args[5]).toMatchObject({ projectId: "project-a" });
  } finally {
    editor.remove();
  }
});
async function render(props: Partial<Parameters<typeof DictationButton>[0]> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  const onText = vi.fn();
  const onError = vi.fn();
  await act(async () =>
    root!.render(createElement(DictationButton, { onText, onError, ...props })),
  );
  return { onText, onError, button: () => element.querySelector("button") };
}

it("uses its own setting independently of the voice companion", async () => {
  const { button } = await render();
  expect(button()).toBeNull();
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), enabled: true }));
  expect(button()).toBeNull();
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), enabled: false, dictationEnabled: true }),
  );
  expect(button()?.getAttribute("aria-label")).toBe("Dictate");
});

it("finishes active dictation only when its own setting is disabled", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), enabled: true, dictationEnabled: true });
  const { button } = await render();
  await act(async () => button()!.click());
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), enabled: false }));
  expect(button()).not.toBeNull();
  expect(mock.stop).not.toHaveBeenCalled();
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: false }));
  expect(button()).toBeNull();
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(mock.cancel).not.toHaveBeenCalled();
});

it("shows dictation for an existing enabled voice preference", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true }));
  const { button } = await render();
  expect(button()?.getAttribute("aria-label")).toBe("Dictate");
});

it("shows dictation after explicitly enabling it", async () => {
  const { button } = await render();
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true }));
  expect(button()?.getAttribute("aria-label")).toBe("Dictate");
});

it("toggles local dictation and hands recognized phrases to the composer", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true, natural: false });
  const { onText, onError, button } = await render();
  await act(async () => button()!.click());
  expect(mock.start).toHaveBeenCalledOnce();
  expect(mock.args[1]).toMatchObject({ natural: false });
  expect(mock.args[3]).toBe("local");
  await act(async () => mock.callbacks.state("listening"));
  expect(button()?.getAttribute("aria-pressed")).toBe("true");
  expect(button()?.getAttribute("aria-label")).toBe("Stop dictation");
  const say = (text: string, final: boolean) =>
    act(async () => mock.callbacks.utterance({ id: "one", source: "microphone", text, final }));
  const announced = () =>
    [...element.querySelectorAll('[role="status"]')].map((node) => node.textContent);
  expect(announced()).toEqual(["Listening", ""]);
  await say("Merhaba", false);
  // Screen readers never hear partial text.
  expect(announced()).toEqual(["Listening", ""]);
  await say("Merhaba dünya", true);
  expect(announced()).toEqual(["Listening", "Merhaba dünya"]);
  // Both calls carry the same utterance, so the partial text is replaced in place.
  expect(onText.mock.calls).toEqual([
    ["Merhaba", false, "one", undefined],
    ["Merhaba dünya", true, "one", undefined],
  ]);
  await act(async () => mock.callbacks.error("Speech recognition failed. Please try again."));
  expect(onError).toHaveBeenCalledWith("Speech recognition failed. Please try again.");
  await act(async () => button()!.click());
  expect(mock.stop).toHaveBeenCalledOnce();
});

it("uses an explicitly selected local model only for dictation", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    whisperPath: "legacy/automatic",
    dictationLocalModelPath: "owned/small",
  });
  expect(loadVoiceSettings().dictationLocalModelPath).toBe("owned/small");
  const { button } = await render();
  await act(async () => button()!.click());
  expect(mock.args[1]).toMatchObject({ whisperPath: "owned/small", whisperExact: true });
});

it("shows each state, and that dictation stopped because of a problem", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const { button } = await render();
  const status = () => element.querySelector('[role="status"]')!.textContent;
  expect(status()).toBe("");
  await act(async () => button()!.click());
  for (const [state, text] of [
    ["starting", "Getting ready…"],
    ["listening", "Listening"],
    ["finishing", "Finishing…"],
  ]) {
    await act(async () => mock.callbacks.state(state));
    expect(status()).toBe(text);
  }
  await act(async () => {
    mock.callbacks.error("The microphone was disconnected. Dictation stopped.");
    mock.callbacks.state("idle");
  });
  expect(status()).toBe("Dictation stopped");
});

it("finishes with Escape before the message box sees it, and only there", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const editor = document.createElement("textarea");
  document.body.append(editor);
  const composer = vi.fn();
  editor.addEventListener("keydown", composer);
  const escape = () =>
    act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  try {
    const { button } = await render({ editorRef: { current: editor } });
    await act(async () => button()!.click());
    await act(async () => mock.callbacks.state("listening"));
    await escape();
    expect(mock.stop).not.toHaveBeenCalled();
    expect(composer).toHaveBeenCalledOnce();
    editor.focus();
    await escape();
    expect(mock.stop).toHaveBeenCalledOnce();
    expect(mock.cancel).not.toHaveBeenCalled();
    expect(composer).toHaveBeenCalledOnce();
    // While it finishes, Escape belongs to the message box again.
    await act(async () => mock.callbacks.state("finishing"));
    await escape();
    expect(composer).toHaveBeenCalledTimes(2);
  } finally {
    editor.remove();
  }
});

it("finishes dictation when the composer becomes unavailable", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  await render();
  await act(async () => element.querySelector("button")!.click());
  await act(async () =>
    root!.render(
      createElement(DictationButton, { onText: vi.fn(), onError: vi.fn(), disabled: true }),
    ),
  );
  expect(mock.stop).toHaveBeenCalled();
  expect(mock.cancel).not.toHaveBeenCalled();
});

it("keeps preparation cancellable and lets a click cancel a stuck transcription", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const { button } = await render();
  await act(async () => button()!.click());
  await act(async () => mock.callbacks.state("starting"));
  expect(button()?.getAttribute("aria-label")).toBe("Preparing dictation…");
  expect(button()?.getAttribute("aria-busy")).toBe("true");
  expect(button()?.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => button()!.click());
  expect(mock.stop).toHaveBeenCalledOnce();
  await act(async () => mock.callbacks.state("finishing"));
  expect(button()?.getAttribute("aria-label")).toBe("Stop transcription");
  expect(button()?.getAttribute("aria-disabled")).not.toBe("true");
  expect(mock.cancel).not.toHaveBeenCalled();
  await act(async () => button()!.click());
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(mock.cancel).toHaveBeenCalledOnce();
  await act(async () => mock.callbacks.state("idle"));
  expect(button()?.getAttribute("aria-label")).toBe("Dictate");
  expect(button()?.getAttribute("aria-busy")).toBeNull();
});

it("responds to microphone level, resets on stop, and ignores an old capture", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const { button } = await render();
  await act(async () => button()!.click());
  const old = mock.callbacks;
  await act(async () => old.state("listening"));
  const visual = () => button()!.querySelector<HTMLElement>("[data-state]")!;
  expect(visual().getAttribute("aria-hidden")).toBe("true");
  old.level(0.1);
  expect(Number(visual().style.getPropertyValue("--dictation-level"))).toBeCloseTo(0.7);
  old.level(2);
  expect(visual().style.getPropertyValue("--dictation-level")).toBe("1");
  old.level(-1);
  expect(visual().style.getPropertyValue("--dictation-level")).toBe("0");
  old.level(0.1);
  await act(async () => old.state("finishing"));
  expect(visual().style.getPropertyValue("--dictation-level")).toBe("0");
  await act(async () => old.state("idle"));
  await act(async () => button()!.click());
  await act(async () => mock.callbacks.state("listening"));
  old.level(1);
  await act(async () => old.state("finishing"));
  expect(button()?.getAttribute("data-dictation-state")).toBe("listening");
  expect(visual().style.getPropertyValue("--dictation-level")).toBe("0");
});

it("starts dictation with the chosen cloud recognizer and model", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    dictationEngine: "openai",
    dictationModels: { openai: "whisper-1" },
  });
  const { button } = await render();
  await act(async () => button()!.click());
  expect(mock.args.slice(3, 5)).toEqual(["openai", "whisper-1"]);
  expect(mock.args[5]).toMatchObject({ dictionary: [], removeFillers: false });
});

it("reports its run with the session and whether its message box is on screen", async () => {
  let observed!: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof observed) {
        observed = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const runs: unknown[][] = [];
  const spy = vi.spyOn(activity, "reportDictation").mockImplementation((...args) => {
    runs.push(args);
  });
  const { button } = await render({ sessionId: "s1" });
  await act(async () => button()!.click());
  await act(async () => mock.callbacks.state("listening"));
  expect(runs.at(-1)?.[1]).toMatchObject({ sessionId: "s1", state: "listening", visible: true });
  await act(async () => observed([{ isIntersecting: false }]));
  expect(runs.at(-1)?.[1]).toMatchObject({ visible: false });
  (runs.at(-1)![1] as { stop: () => void }).stop();
  expect(mock.stop).toHaveBeenCalledOnce();
  await act(async () => mock.callbacks.state("idle"));
  expect(runs.at(-1)?.[1]).toBeUndefined();
  spy.mockRestore();
  vi.unstubAllGlobals();
});

it("chooses the dictation language from the composer and disables it while listening", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true, dictationEngine: "xai" });
  await render();
  const options = () =>
    element.querySelector<HTMLButtonElement>('button[aria-label="Dictation language"]')!;
  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(name),
    );
  const footerButton = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("[data-picker-footer] button")].find(
      (button) => button.textContent?.includes(name),
    );
  await act(async () => options().click());
  expect(option("Dictation recognition")).toBeUndefined();
  await act(async () => option("Türkçe")!.click());
  expect(loadVoiceSettings().dictationLanguage).toBe("tr");
  expect(option("Türkçe")).toBeUndefined();
  const opened = vi.fn();
  window.addEventListener("bycoda:open-settings", opened, { once: true });
  await act(async () => options().click());
  const settingsBtn = footerButton("Dictation settings")!;
  expect(settingsBtn.querySelector("svg")).not.toBeNull();
  await act(async () => settingsBtn.click());
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ detail: "dictation" }));
  expect(loadVoiceSettings().dictationLanguage).toBe("tr");
  await act(async () => element.querySelector("button")!.click());
  await act(async () => mock.callbacks.state("listening"));
  expect(mock.args[0]).toBe("tr");
  expect(options().getAttribute("aria-disabled")).toBe("true");
});

it("joins the microphone and its language choice in one group", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  await render();
  const group = element.querySelector('[role="group"][data-button-group="joined"]')!;
  expect(group.getAttribute("aria-label")).toBe("Dictation");
  expect(
    [...group.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Dictate", "Dictation language"]);
});

it("always unloads the idle local model after five minutes", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const { button } = await render();
  await act(async () => button()!.click());
  expect(mock.args[1]).toMatchObject({ idleUnloadMinutes: 5 });
});

/** Renders a box whose dictation key target the test drives directly. */
async function renderKeyBox(props: Partial<Parameters<typeof DictationButton>[0]> = {}) {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  let target!: shortcut.DictationKeyTarget;
  vi.spyOn(shortcut, "registerDictationKey").mockImplementation((registered) => {
    target = registered;
    return () => {};
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const editor = document.createElement("textarea");
  document.body.append(editor);
  editor.focus();
  const ref: { current: DictationHandle | null } = { current: null };
  const onSendOnRelease = vi.fn(() => void ref.current!.finish());
  const rendered = await render({
    ref,
    editorRef: { current: editor },
    selected: true,
    sendOnReleaseReady: () => true,
    onSendOnRelease,
    ...props,
  });
  const say = (text: string) =>
    act(async () =>
      mock.callbacks.utterance({ id: text, source: "microphone", text, final: true }),
    );
  return { ...rendered, target: () => target, editor, ref, onSendOnRelease, say };
}

it.each(["hold", "tap"] as const)(
  "sends a %s recording only on an opted-in second shortcut press",
  async (dictationMode) => {
    saveVoiceSettings({ ...loadVoiceSettings(), dictationMode, dictationSendOnSecondPress: true });
    const { target, editor, onSendOnRelease, say } = await renderKeyBox();
    try {
      await act(async () => target().start({ background: false }));
      await act(async () => mock.callbacks.state("listening"));
      await say("hello");
      await act(async () => activity.activeDictations()[0].stopFromShortcut?.());
      expect(onSendOnRelease).toHaveBeenCalledOnce();
      expect(mock.finishForSend).toHaveBeenCalledOnce();
    } finally {
      editor.remove();
    }
  },
);

it("keeps a microphone-button recording in the draft even with second-press sending enabled", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationSendOnSecondPress: true });
  const { button, editor, onSendOnRelease, say } = await renderKeyBox();
  try {
    await act(async () => button()!.click());
    await act(async () => mock.callbacks.state("listening"));
    await say("draft");
    await act(async () => activity.activeDictations()[0].stopFromShortcut?.());
    expect(onSendOnRelease).not.toHaveBeenCalled();
    expect(mock.stop).toHaveBeenCalledOnce();
  } finally {
    editor.remove();
  }
});

it("push-to-talk release sends through Send only after new words, and refuses an empty run", async () => {
  const { target, editor, onSendOnRelease, ref, say } = await renderKeyBox();
  try {
    expect(target().selected?.()).toBe(true);
    await act(async () => target().start({ background: false }));
    await act(async () => mock.callbacks.state("listening"));
    await say("hello");
    await act(async () => target().release?.(true));
    expect(onSendOnRelease).toHaveBeenCalledOnce();
    expect(mock.finishForSend).toHaveBeenCalledOnce();
    expect(mock.stop).not.toHaveBeenCalled();

    // A second run that heard nothing: Send is told why it must not go.
    await act(async () => mock.callbacks.state("idle"));
    await act(async () => target().start({ background: false }));
    await act(async () => mock.callbacks.state("listening"));
    let finished: Promise<unknown> | undefined;
    onSendOnRelease.mockImplementationOnce(() => {
      finished = ref.current!.finish();
    });
    await act(async () => target().release?.(true));
    await expect(finished).resolves.toEqual({ complete: true, problem: "Nothing was dictated." });
  } finally {
    editor.remove();
  }
});

it.each([
  ["the setting is off", { send: false }],
  ["the draft refused it at the start", { ready: false }],
  ["the owner typed during the run", { typed: true }],
  ["dictation failed", { failed: true }],
  ["the box lost the focus", { blurred: true }],
])("push-to-talk release only stops when %s", async (_name, when) => {
  const { target, editor, onSendOnRelease, say } = await renderKeyBox({
    sendOnReleaseReady: () => !("ready" in when),
  });
  try {
    await act(async () => target().start({ background: false }));
    await act(async () => mock.callbacks.state("listening"));
    await say("hello");
    if ("typed" in when) editor.dispatchEvent(new Event("beforeinput", { bubbles: true }));
    if ("failed" in when) await act(async () => mock.callbacks.error("Microphone lost"));
    if ("blurred" in when) editor.blur();
    await act(async () => target().release?.(!("send" in when)));
    expect(onSendOnRelease).not.toHaveBeenCalled();
    expect(mock.stop).toHaveBeenCalledOnce();
  } finally {
    editor.remove();
  }
});

it("push-to-talk in the background sends only while its session stays selected", async () => {
  const { target, editor, onSendOnRelease, say } = await renderKeyBox();
  editor.blur();
  vi.mocked(document.hasFocus).mockReturnValue(false);
  const sendable = vi.fn(() => true);
  try {
    await renderAgain({ sendOnReleaseReady: sendable });
    await act(async () => target().start({ background: true }));
    expect(sendable).toHaveBeenCalledExactlyOnceWith(true);
    await act(async () => mock.callbacks.state("listening"));
    await say("hello");
    // Another session was selected before the release.
    await renderAgain({ sendOnReleaseReady: sendable, selected: false });
    expect(target().selected?.()).toBe(false);
    await act(async () => target().release?.(true));
    expect(onSendOnRelease).not.toHaveBeenCalled();
    expect(mock.stop).toHaveBeenCalledOnce();
  } finally {
    editor.remove();
  }

  async function renderAgain(props: Partial<Parameters<typeof DictationButton>[0]>) {
    await act(async () =>
      root!.render(
        createElement(DictationButton, {
          onText: vi.fn(),
          onError: vi.fn(),
          editorRef: { current: editor },
          selected: true,
          onSendOnRelease,
          ...props,
        }),
      ),
    );
  }
});

it("stops when Send cannot start, so a refused release never leaves the microphone on", async () => {
  const { target, editor, say } = await renderKeyBox({ onSendOnRelease: vi.fn() });
  try {
    await act(async () => target().start({ background: false }));
    await act(async () => mock.callbacks.state("listening"));
    await say("hello");
    await act(async () => target().release?.(true));
    expect(mock.finishForSend).not.toHaveBeenCalled();
    expect(mock.stop).toHaveBeenCalledOnce();
  } finally {
    editor.remove();
  }
});

it("reports its title, a cancel that discards, and the raw level for the floating indicator", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const runs: unknown[][] = [];
  vi.spyOn(activity, "reportDictation").mockImplementation((...args) => {
    runs.push(args);
  });
  const level = vi.spyOn(island, "reportIslandLevel").mockImplementation(() => {});
  const { button } = await render({ sessionId: "s1", title: "Fix the build" });
  await act(async () => button()!.click());
  await act(async () => mock.callbacks.state("listening"));
  const run = runs.at(-1)![1] as { title?: string; cancel?: () => void };
  expect(run).toMatchObject({ sessionId: "s1", title: "Fix the build" });
  mock.callbacks.level(0.1);
  expect(level).toHaveBeenLastCalledWith(0.1);
  run.cancel?.();
  expect(mock.cancel).toHaveBeenCalledOnce();
  expect(mock.stop).not.toHaveBeenCalled();
});

it("passes the recognized text on and lets a message wait for the last words", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  const ref: { current: DictationHandle | null } = { current: null };
  const { button, onText } = await render({ ref });
  // There is nothing to wait for while dictation is off.
  expect(ref.current!.finish()).toBeUndefined();
  await act(async () => button()!.click());
  await act(async () => mock.callbacks.state("listening"));
  await act(async () =>
    mock.callbacks.utterance({
      id: "one",
      source: "microphone",
      text: "Hello please",
      raw: "Hello um please",
      final: true,
    }),
  );
  expect(onText).toHaveBeenCalledWith("Hello please", true, "one", "Hello um please");
  await act(async () => {
    expect(await ref.current!.finish()).toEqual({ complete: true });
  });
  expect(mock.finishForSend).toHaveBeenCalledOnce();
});
