// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: {
      current: "main",
      detached: false,
      branches: [{ name: "main", remote: null, current: true }],
    },
    settled: true,
  }),
}));

import { Composer } from "./Composer";
import type { ComposerInlineChoices } from "./ComposerChoiceDock";
import { clearComposerDraft } from "../model/draftCache";
import type { Attachment, ComposerTurnOptions } from "../model/session";

const CHOICES: ComposerInlineChoices = {
  blockId: "a1",
  options: [
    {
      index: "1",
      title: "Yalnızca hazır admin sürümünü yayınla",
      description: "staging ve production",
      recommended: true,
      insertText: "1. Yalnızca hazır admin sürümünü yayınla",
    },
    {
      index: "2",
      title: "Bekleyen değişiklikleri de commitle ve yayınla",
      recommended: false,
      insertText: "2. Bekleyen değişiklikleri de commitle ve yayınla",
    },
  ],
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  clearComposerDraft("choice-session");
  vi.unstubAllGlobals();
});

type SubmitSpy = (
  text: string,
  attachments: Attachment[],
  options?: ComposerTurnOptions,
) => boolean | void;

function renderComposer({
  onSubmit = vi.fn<SubmitSpy>(() => true),
  onInlineChoicesDismiss = vi.fn(),
  inlineChoices = CHOICES as ComposerInlineChoices | undefined,
} = {}) {
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Composer, {
          sessionId: "choice-session",
          focused: true,
          focusToken: 0,
          cwd: "/repo",
          executionCwd: "/repo",
          harness: "antigravity",
          model: "antigravity:orchestrator-neon",
          runtimeMode: "auto-accept-edits",
          inlineChoices,
          onInlineChoicesDismiss,
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit,
          onStop: vi.fn(),
        }),
      ),
    ),
  );
  return { onSubmit, onInlineChoicesDismiss };
}

function sendButton() {
  return container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
}

function textarea() {
  return container.querySelector<HTMLTextAreaElement>("textarea")!;
}

function typeInComposer(text: string) {
  const el = textarea();
  act(() => {
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Composer unified inline choices dock", () => {
  it("submits a selected choice directly even when the composer textarea is empty", () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    renderComposer({ onSubmit });

    expect(container.querySelector("[data-composer-choices]")).not.toBeNull();
    expect(container.textContent).toContain("Recommended");
    expect(container.textContent).toContain("Other");

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(3);

    act(() => {
      radios[0]!.click();
    });

    expect(textarea().placeholder).toBe("Additional note (optional)");
    expect(sendButton().disabled).toBe(false);

    act(() => {
      sendButton().click();
    });

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0]).toBe("1. Yalnızca hazır admin sürümünü yayınla");
  });

  it("appends text typed in the composer as an optional note to the selected choice", () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    renderComposer({ onSubmit });

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    act(() => {
      radios[0]!.click();
    });
    typeInComposer("Önce staging ortamını doğrula");

    act(() => {
      sendButton().click();
    });

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0]).toBe(
      "1. Yalnızca hazır admin sürümünü yayınla\nÖnce staging ortamını doğrula",
    );
  });

  it("uses the composer directly when Other is picked or the choice chip is cleared", () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    renderComposer({ onSubmit });

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    act(() => {
      radios[2]!.click();
    });

    expect(textarea().placeholder).toBe("Type your answer");
    typeInComposer("Önce migration dosyasını kontrol edelim");

    act(() => {
      sendButton().click();
    });

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0]).toBe("Önce migration dosyasını kontrol edelim");
  });

  it("keeps the choice and restores only the typed note when submission is rejected", () => {
    const onSubmit = vi.fn<SubmitSpy>(() => false);
    renderComposer({ onSubmit });

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    act(() => {
      radios[1]!.click();
    });
    typeInComposer("Notumu koru");

    act(() => {
      sendButton().click();
    });

    expect(onSubmit.mock.calls[0]![0]).toBe(
      "2. Bekleyen değişiklikleri de commitle ve yayınla\nNotumu koru",
    );
    expect(textarea().value).toBe("Notumu koru");
    expect(radios[1]!.checked).toBe(true);
  });

  it("dismisses the choice dock cleanly", () => {
    const onInlineChoicesDismiss = vi.fn();
    renderComposer({ onInlineChoicesDismiss });

    const dismiss = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Dismiss",
    )!;
    act(() => {
      dismiss.click();
    });

    expect(onInlineChoicesDismiss).toHaveBeenCalledOnce();
  });
});
