// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
const suggest = vi.hoisted(() => vi.fn());
vi.mock(import("../model/messageSuggestion"), async (original) => ({
  ...(await original()),
  generateMessageSuggestion: suggest,
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));

import { Composer } from "./Composer";
import { setHarnessModeLimits } from "../model/session";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHarnessModeLimits("antigravity", undefined);
  vi.unstubAllGlobals();
});

async function renderComposer(
  props: {
    harness?: "claude" | "antigravity";
    busy?: boolean;
    contextBlocks?: Block[];
    backgroundOnly?: boolean;
    remoteSession?: boolean;
    onResumeStoppedTurn?: () => void;
    onStop?: () => void;
  },
  onSubmit: (...args: unknown[]) => boolean | void = () => true,
) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        focused: true,
        harness: props.harness ?? "claude",
        model: "m",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        sessionId: "s1",
        busy: props.busy,
        contextBlocks: props.contextBlocks,
        backgroundOnly: props.backgroundOnly,
        remoteSession: props.remoteSession,
        onResumeStoppedTurn: props.onResumeStoppedTurn,
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: onSubmit as never,
        onStop: props.onStop,
      }),
    ),
  );
  return container.querySelector("textarea")!;
}

async function type(textarea: HTMLTextAreaElement, text: string) {
  await act(async () => {
    textarea.value = text;
    textarea.setSelectionRange(text.length, text.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(textarea: HTMLTextAreaElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    textarea.dispatchEvent(event);
  });
  return event;
}

describe("message suggestions", () => {
  const contextBlocks: Block[] = [
    { id: "u", role: "user", text: "Testleri çalıştır" },
    { id: "a", role: "assistant", text: "Bir test başarısız." },
  ];
  async function complete(onSubmit = vi.fn()) {
    suggest.mockReset().mockResolvedValue("Hatayı düzeltir misin?");
    await renderComposer({ busy: true, contextBlocks }, onSubmit);
    const field = await renderComposer({ busy: false, contextBlocks }, onSubmit);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    return field;
  }
  it("suggests on opening a remote stopped conversation without waiting for a new turn", async () => {
    suggest.mockReset().mockResolvedValue("Kontrol eder misin?");
    const resume = vi.fn();
    const field = await renderComposer({
      contextBlocks: contextBlocks.slice(1),
      remoteSession: true,
      onResumeStoppedTurn: resume,
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Kontrol eder misin?"));
    press(field, { key: "Tab" });
    expect(field.value).toBe("Kontrol eder misin?");
    expect(resume).not.toHaveBeenCalled();
  });
  it("waits for visibility and an empty draft, then ignores trailing status updates", async () => {
    suggest.mockReset().mockResolvedValue("Tekrar dene");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      const field = await renderComposer({ contextBlocks: contextBlocks.slice(1) });
      await type(field, "Taslak");
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((resolve) => setTimeout(resolve, 320));
      expect(suggest).not.toHaveBeenCalled();
      await type(field, "");
      await vi.waitFor(() => expect(container.textContent).toContain("Tekrar dene"));
      await renderComposer({
        contextBlocks: [...contextBlocks, { id: "s", role: "system", text: "idle" }],
      });
      expect(container.textContent).toContain("Tekrar dene");
      expect(suggest).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
    }
  });
  it("accepts ghost text into the draft without sending or intercepting Shift+Tab", async () => {
    const submit = vi.fn();
    const field = await complete(submit);
    expect(container.textContent).toContain("Hatayı düzeltir misin?");
    expect(field.value).toBe("");
    expect(press(field, { key: "Tab", shiftKey: true }).defaultPrevented).toBe(false);
    await type(field, "ha");
    expect(press(field, { key: "ArrowRight", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(field.value).toBe("hatayı ");
    expect(press(field, { key: "Tab" }).defaultPrevented).toBe(true);
    expect(field.value).toBe("hatayı düzeltir misin?");
    expect(submit).not.toHaveBeenCalled();
    expect(suggest).toHaveBeenCalledTimes(1);
  });
  it("dismisses on Escape and leaves Tab available", async () => {
    const field = await complete();
    expect(press(field, { key: "Escape" }).defaultPrevented).toBe(true);
    expect(container.textContent).not.toContain("Hatayı düzeltir misin?");
    expect(press(field, { key: "Tab" }).defaultPrevented).toBe(false);
    expect(field.value).toBe("");
  });
  it("cancels pending suggestions when disabled and remembers the choice", async () => {
    suggest.mockReset().mockImplementation(() => new Promise(() => {}));
    await renderComposer({ busy: true, contextBlocks });
    await renderComposer({ busy: false, contextBlocks });
    await vi.waitFor(() => expect(suggest).toHaveBeenCalledTimes(1));
    act(() => {
      localStorage.setItem("bycoda.messageSuggestions", "0");
      window.dispatchEvent(new Event("bycoda:message-suggestions"));
    });
    expect(suggest.mock.calls[0][2].aborted).toBe(true);
    await renderComposer({ busy: true, contextBlocks });
    await renderComposer({ busy: false, contextBlocks });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(suggest).toHaveBeenCalledTimes(1);
  });
  it("cancels a pending suggestion on input and ignores its late result", async () => {
    localStorage.setItem("bycoda.messageSuggestions", "1");
    let finish!: (text: string) => void;
    suggest.mockReset().mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    await renderComposer({ busy: true, contextBlocks });
    const field = await renderComposer({ busy: false, contextBlocks });
    await vi.waitFor(() => expect(suggest).toHaveBeenCalledTimes(1));
    await type(field, "Kendi taslağım");
    expect(suggest.mock.calls[0][2].aborted).toBe(true);
    await act(async () => finish("Geç gelen öneri"));
    expect(container.textContent).not.toContain("Geç gelen öneri");
    expect(field.value).toBe("Kendi taslağım");
  });
});

describe("Claude Code stop keys", () => {
  it("stops the running turn on Escape", async () => {
    const onStop = vi.fn();
    const textarea = await renderComposer({ busy: true, onStop });
    const event = press(textarea, { key: "Escape", code: "Escape" });
    expect(event.defaultPrevented).toBe(true);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("stops on Ctrl+C only when nothing is selected", async () => {
    const onStop = vi.fn();
    const textarea = await renderComposer({ busy: true, onStop });
    await type(textarea, "draft");
    textarea.setSelectionRange(0, 5);
    press(textarea, { key: "c", code: "KeyC", ctrlKey: true });
    expect(onStop).not.toHaveBeenCalled();

    textarea.setSelectionRange(5, 5);
    press(textarea, { key: "c", code: "KeyC", ctrlKey: true });
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("leaves Escape alone when idle", async () => {
    const onStop = vi.fn();
    const textarea = await renderComposer({ busy: false, onStop });
    press(textarea, { key: "Escape", code: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
  });

  it("keeps Shift+Tab queueing while a turn runs", async () => {
    const onStop = vi.fn();
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({ busy: true, onStop }, onSubmit);
    await type(textarea, "next");
    press(textarea, { key: "Tab", code: "Tab", shiftKey: true });
    await act(async () => {});
    expect(onSubmit).toHaveBeenCalledWith(
      "next",
      [],
      expect.objectContaining({ followUpBehavior: "queue" }),
    );
    expect(onStop).not.toHaveBeenCalled();
  });
});

it("keeps skill suggestions closed when selecting a draft that starts with a skill", async () => {
  const textarea = await renderComposer({});
  await type(textarea, "/plan Explain this");
  expect(document.querySelectorAll("[data-skill-picker]")).toHaveLength(0);

  act(() => {
    textarea.select();
    textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "a", ctrlKey: true, bubbles: true }));
  });
  expect(textarea.selectionStart).toBe(0);
  expect(textarea.selectionEnd).toBe(textarea.value.length);
  expect(document.querySelectorAll("[data-skill-picker]")).toHaveLength(0);
});

it("closes skill suggestions on selection and restores them at the same caret", async () => {
  const textarea = await renderComposer({});
  await type(textarea, "/plan");
  expect(document.querySelectorAll("[data-skill-picker]")).toHaveLength(1);

  const syncSelection = (end: number) =>
    act(() => {
      textarea.setSelectionRange(2, end);
      textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    });
  syncSelection(2);
  syncSelection(5);
  expect(document.querySelectorAll("[data-skill-picker]")).toHaveLength(0);
  syncSelection(2);
  expect(document.querySelectorAll("[data-skill-picker]")).toHaveLength(1);
});

it("keeps native draft text and selection intact when token styling toggles", async () => {
  const textarea = await renderComposer({});
  await type(textarea, "Plain draft");
  expect(textarea.dataset.composerPlain).toBe("true");
  expect(container.querySelector(".composer-highlight")).toBeNull();
  await type(textarea, "/plan Explain this");
  expect(textarea.dataset.composerPlain).toBeUndefined();
  expect(container.querySelector(".composer-highlight")?.textContent).toContain("Explain this");
  expect(textarea.value).toBe("/plan Explain this");
  expect(textarea.selectionStart).toBe(textarea.value.length);
  await type(textarea, "Plain again");
  expect(textarea.dataset.composerPlain).toBe("true");
  expect(textarea.value).toBe("Plain again");
  expect(textarea.selectionStart).toBe(textarea.value.length);
});
