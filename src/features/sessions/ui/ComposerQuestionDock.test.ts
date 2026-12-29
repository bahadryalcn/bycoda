// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke, isTauri: () => false }));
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
import { latestTrailingChoices } from "../model/inlineChoiceOptions";
import type { ComposerInlineChoices } from "./ComposerQuestionDock";
import { clearComposerDraft } from "../model/draftCache";
import { discardQuestionDraft, writeQuestionDraft } from "../model/questionDrafts";
import type { Attachment, ComposerTurnOptions } from "../model/session";
import type { UserQuestionPrompt, UserQuestionReply } from "../model/userQuestion";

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

function makePrompt(over: Partial<UserQuestionPrompt> = {}): UserQuestionPrompt {
  return {
    requestId: 42,
    callId: "call-42",
    dismissAction: "cancel",
    questions: [
      {
        id: "theme",
        header: "Tema yönü",
        prompt: "Nasıl ilerleyeyim?",
        multiSelect: false,
        allowCustom: true,
        options: [
          {
            id: "dev",
            label: "dev'in tasarımı esas (Önerilen)",
            description: "Koyu temada beyaz dolgu kalır.",
          },
          { id: "demo", label: "Benim demoo teması esas" },
        ],
      },
    ],
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let sessionId: string;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  tauriMocks.invoke.mockReset().mockResolvedValue([]);
  sessionId = `question-dock-${crypto.randomUUID()}`;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  clearComposerDraft(sessionId);
  discardQuestionDraft(sessionId, makePrompt());
  vi.unstubAllGlobals();
});

type SubmitSpy = (
  text: string,
  attachments: Attachment[],
  options?: ComposerTurnOptions,
) => boolean | void;

async function renderComposer({
  onSubmit = vi.fn<SubmitSpy>(() => true),
  onInlineChoicesDismiss = vi.fn(),
  inlineChoices = undefined as ComposerInlineChoices | undefined,
  question = undefined as UserQuestionPrompt | undefined,
  onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>(),
  initialDraft = undefined as string | undefined,
  busy = false,
  onStop = vi.fn(),
} = {}) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Composer, {
          sessionId,
          focused: true,
          focusToken: 0,
          cwd: "/repo",
          executionCwd: "/repo",
          harness: "claude",
          model: "claude:opus",
          runtimeMode: "auto-accept-edits",
          initialDraft,
          busy,
          inlineChoices,
          onInlineChoicesDismiss,
          question,
          questionOpen: !!question,
          questionDraftScope: sessionId,
          onQuestionReply,
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit,
          onStop,
        }),
      ),
    );
  });
  return { onSubmit, onInlineChoicesDismiss, onQuestionReply, onStop };
}

function sendButton() {
  return container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
}

function buttonByText(label: string) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === label,
  );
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

describe("Composer unified question dock — inline choices", () => {
  it("steps through a printed question set and sends one reply directly without leaving answers in the composer", async () => {
    const text = [
      "Summary",
      "Kriterler listesi nasıl görünsün?",
      "- [1] (Recommended) Tek ekran — Grupları koru",
      "- [2] Tablo",
      "",
      "Yeni kural nasıl eklensin?",
      "- [1] Form",
      "- [2] Pencere",
      "",
      "Skor testi kalsın mı?",
      "- [1] Kalsın",
      "- [2] Kaldır",
    ].join("\n");
    const inlineChoices = latestTrailingChoices([{ role: "assistant", id: "a", text }])!;
    expect(inlineChoices.questions?.body).toBe("Summary");
    const { onSubmit, onQuestionReply, onInlineChoicesDismiss } = await renderComposer({
      inlineChoices,
    });
    const dock = () => container.querySelector("[data-composer-question-dock]")!;
    const choose = (index: number) =>
      act(() => dock().querySelectorAll<HTMLInputElement>('input[type="radio"]')[index]!.click());
    const click = (label: string) => act(() => buttonByText(label)!.click());
    expect(dock().textContent).toContain("Kriterler listesi nasıl görünsün?");
    expect(dock().textContent).not.toContain("Yeni kural");
    expect(dock().textContent).toContain("Recommended");
    expect(
      tauriMocks.invoke.mock.calls.some(([name]) => String(name).includes("question_attachment")),
    ).toBe(false);
    expect(buttonByText("Next")!.getAttribute("aria-disabled")).toBe("true");
    choose(0);
    typeInComposer("Kompakt");
    click("Next");
    expect(dock().textContent).toContain("Yeni kural");
    expect(textarea().value).toBe("");
    choose(2);
    typeInComposer("Yan panel");
    click("Back");
    expect(textarea().value).toBe("Kompakt");
    expect(dock().querySelector("input:checked")).toBeTruthy();
    click("Next");
    expect(textarea().value).toBe("Yan panel");
    click("Next");
    expect(dock().textContent).toContain("Skor testi");
    choose(1);
    expect(onInlineChoicesDismiss).not.toHaveBeenCalled();
    expect(buttonByText("Add to chat")).toBeUndefined();
    click("Send answer");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      "1) [1] Tek ekran — Grupları koru\nKompakt\n2) Yan panel\n3) [2] Kaldır",
      [],
      expect.objectContaining({ intent: "default" }),
    );
    expect(onInlineChoicesDismiss).toHaveBeenCalledExactlyOnceWith();
    expect(onQuestionReply).not.toHaveBeenCalled();
  });

  it("keeps printed question answers and allows retry when submission is rejected, and dismisses without sending", async () => {
    const text = [
      "İlk sürümde ne yapalım?",
      "- [1] (Önerilen) TOTP + kurtarma kodları",
      "- [2] WebAuthn açalım",
      "",
      "Geçiş nasıl yürüsün?",
      "- [1] (Önerilen) Tek dikey dilim",
      "- [2] Hemen kapat",
    ].join("\n");
    const inlineChoices = latestTrailingChoices([{ role: "assistant", id: "a", text }])!;
    const onSubmit = vi.fn<SubmitSpy>(() => false);
    const { onInlineChoicesDismiss } = await renderComposer({
      inlineChoices,
      onSubmit,
    });
    const dock = () => container.querySelector("[data-composer-question-dock]")!;
    const choose = (index: number) =>
      act(() => dock().querySelectorAll<HTMLInputElement>('input[type="radio"]')[index]!.click());

    typeInComposer("bu nedemek");
    act(() => buttonByText("Next")!.click());
    choose(0);
    act(() => {
      textarea().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toBe("1) bu nedemek\n2) [1] Tek dikey dilim");
    expect(onInlineChoicesDismiss).not.toHaveBeenCalled();
    expect(dock().textContent).toContain("The message was not accepted.");

    onSubmit.mockReturnValueOnce(true);
    act(() => buttonByText("Send answer")!.click());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onInlineChoicesDismiss).toHaveBeenCalledExactlyOnceWith();

    // Dismissing a printed question never sends a message.
    onSubmit.mockClear();
    const dismissOnly = vi.fn();
    await renderComposer({
      inlineChoices: { ...inlineChoices, blockId: "a-dismiss" },
      onSubmit,
      onInlineChoicesDismiss: dismissOnly,
    });
    act(() => buttonByText("Dismiss")!.click());
    expect(dismissOnly).toHaveBeenCalledExactlyOnceWith();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("renders a headerless prompt once as the option group's accessible name", async () => {
    const question = makePrompt();
    delete question.questions[0]!.header;
    await renderComposer({ question });
    expect(container.textContent?.split("Nasıl ilerleyeyim?")).toHaveLength(2);
    expect(container.querySelector("legend")?.textContent).toContain("Nasıl ilerleyeyim?");
  });

  it("submits a selected choice directly even when the composer textarea is empty", async () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    await renderComposer({ onSubmit, inlineChoices: CHOICES });

    expect(container.querySelector("[data-composer-question-dock]")).not.toBeNull();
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

  it("appends text typed in the composer as an optional note to the selected choice", async () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    await renderComposer({ onSubmit, inlineChoices: CHOICES });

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

  it("uses the composer directly when Other is picked", async () => {
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    await renderComposer({ onSubmit, inlineChoices: CHOICES });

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

  it("keeps the choice and restores only the typed note when submission is rejected", async () => {
    const onSubmit = vi.fn<SubmitSpy>(() => false);
    await renderComposer({ onSubmit, inlineChoices: CHOICES });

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

  it("dismisses the inline choice dock cleanly", async () => {
    const onInlineChoicesDismiss = vi.fn();
    await renderComposer({ onInlineChoicesDismiss, inlineChoices: CHOICES });

    act(() => {
      buttonByText("Dismiss")!.click();
    });

    expect(onInlineChoicesDismiss).toHaveBeenCalledOnce();
  });
});

describe("Composer unified question dock — live pendingQuestion", () => {
  it("renders one unified dock inside the composer with no duplicate textarea, and submits choice + note", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const onSubmit = vi.fn<SubmitSpy>(() => true);
    const prompt = makePrompt();
    await renderComposer({ question: prompt, onQuestionReply, onSubmit, busy: true });

    // Only one textarea exists — the real composer textarea itself.
    expect(container.querySelectorAll("textarea")).toHaveLength(1);
    const dock = container.querySelector("[data-composer-question-dock]")!;
    expect(dock).not.toBeNull();
    expect(dock.closest("[data-composer-box]")).not.toBeNull();
    expect(dock.textContent).toContain("Tema yönü");
    expect(dock.textContent).toContain("dev'in tasarımı esas (Önerilen)");

    const radios = Array.from(dock.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(3);
    act(() => {
      radios[0]!.click();
    });

    expect(textarea().placeholder).toBe("Additional note (optional)");
    typeInComposer("fairpay için hiçbir şey yapma");

    const submit = buttonByText("Send answer")!;
    expect(submit.disabled).toBe(false);
    act(() => {
      submit.click();
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onQuestionReply).toHaveBeenCalledOnce();
    expect(onQuestionReply).toHaveBeenCalledWith(42, {
      kind: "answered",
      answers: { theme: ["dev"] },
      notes: { theme: "fairpay için hiçbir şey yapma" },
    });
  });

  it("auto-selects Other when typing directly into the composer and sends custom text on Enter", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const prompt = makePrompt();
    await renderComposer({ question: prompt, onQuestionReply, busy: true });

    expect(textarea().placeholder).toBe("Type your answer");
    typeInComposer("Özel tema kararı");

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios[2]!.checked).toBe(true);

    act(() => {
      textarea().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    expect(onQuestionReply).toHaveBeenCalledOnce();
    expect(onQuestionReply).toHaveBeenCalledWith(42, {
      kind: "answered",
      answers: { theme: ["__custom__"] },
      custom: { theme: "Özel tema kararı" },
    });
  });

  it("walks multi-step questions with Next and Back while keeping per-step composer text", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const multiPrompt = makePrompt({
      requestId: 55,
      callId: "call-55",
      questions: [
        {
          id: "scope",
          prompt: "Which scope?",
          multiSelect: false,
          allowCustom: true,
          options: [
            { id: "small", label: "Small" },
            { id: "large", label: "Large" },
          ],
        },
        {
          id: "detail",
          prompt: "Anything else?",
          multiSelect: false,
          allowCustom: true,
          options: [],
        },
      ],
    });
    await renderComposer({ question: multiPrompt, onQuestionReply, busy: true });

    expect(container.textContent).toContain("1 / 2");
    act(() => {
      container.querySelector<HTMLInputElement>('input[type="radio"]')!.click();
    });
    typeInComposer("note on step 1");
    act(() => {
      buttonByText("Next")!.click();
    });

    expect(container.textContent).toContain("2 / 2");
    expect(container.textContent).toContain("Anything else?");
    expect(textarea().value).toBe("");
    typeInComposer("step 2 custom answer");

    act(() => {
      buttonByText("Back")!.click();
    });
    expect(textarea().value).toBe("note on step 1");

    act(() => {
      buttonByText("Next")!.click();
    });
    expect(textarea().value).toBe("step 2 custom answer");

    act(() => {
      buttonByText("Send answer")!.click();
    });

    expect(onQuestionReply).toHaveBeenCalledOnce();
    expect(onQuestionReply).toHaveBeenCalledWith(55, {
      kind: "answered",
      answers: { scope: ["small"] },
      notes: { scope: "note on step 1" },
      custom: { detail: "step 2 custom answer" },
    });
    discardQuestionDraft(sessionId, multiPrompt);
  });

  it("shows step-1 missing attachment notice in the dock when restored on step 2, and allows Back repair and submit", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const multiPrompt = makePrompt({
      requestId: 56,
      callId: "call-56",
      questions: [
        {
          id: "scope",
          prompt: "Which scope?",
          multiSelect: false,
          allowCustom: true,
          options: [
            { id: "small", label: "Small" },
            { id: "large", label: "Large" },
          ],
        },
        {
          id: "detail",
          prompt: "Anything else?",
          multiSelect: false,
          allowCustom: true,
          options: [],
        },
      ],
    });
    const missingFile: Attachment = {
      id: "missing-dock-1",
      name: "report.pdf",
      kind: "file",
      mimeType: "application/pdf",
      size: 10,
      path: "C:/tmp/report.pdf",
      missing: true,
    };
    writeQuestionDraft(sessionId, multiPrompt, {
      step: 1,
      answers: { scope: ["small"], detail: ["__custom__"] },
      custom: { detail: "step 2 answer" },
      attachments: { scope: [missingFile] },
    });
    await renderComposer({ question: multiPrompt, onQuestionReply, busy: true });

    expect(container.textContent).toContain("2 / 2");
    expect(container.textContent).toContain(
      "An attachment on step 1 is missing. Remove or re-attach it before sending.",
    );
    const sendButton = buttonByText("Send answer")!;
    expect(sendButton.getAttribute("aria-disabled")).toBe("true");
    expect(sendButton.getAttribute("aria-description")).toContain(
      "An attachment on step 1 is missing.",
    );

    // Go Back to step 1, remove the missing attachment, advance to step 2, and submit.
    act(() => {
      buttonByText("Back")!.click();
    });
    expect(container.textContent).toContain("1 / 2");
    const removeAttachment = container.querySelector<HTMLButtonElement>(
      'button[aria-label*="report.pdf"], button[aria-label*="Remove"]',
    )!;
    act(() => {
      removeAttachment.click();
    });
    act(() => {
      buttonByText("Next")!.click();
    });
    expect(container.textContent).toContain("2 / 2");
    expect(buttonByText("Send answer")!.getAttribute("aria-disabled")).toBeNull();
    act(() => {
      buttonByText("Send answer")!.click();
    });
    expect(onQuestionReply).toHaveBeenCalledWith(56, {
      kind: "answered",
      answers: { scope: ["small"], detail: ["__custom__"] },
      custom: { detail: "step 2 answer" },
    });
    discardQuestionDraft(sessionId, multiPrompt);
  });

  it("explains question-specific attachment restrictions in the composer add menu", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const choiceOnlyPrompt = makePrompt({
      requestId: 57,
      callId: "call-57",
      questions: [
        {
          id: "choice-only",
          prompt: "Pick one option",
          multiSelect: false,
          allowCustom: false,
          options: [{ id: "a", label: "Option A" }],
        },
      ],
    });
    await renderComposer({ question: choiceOnlyPrompt, onQuestionReply, busy: true });
    const uploadButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Upload file"]',
    )!;
    expect(uploadButton.getAttribute("aria-disabled")).toBe("true");
    expect(uploadButton.getAttribute("aria-description")).toContain(
      "This question accepts only the listed choices, not file attachments.",
    );
    discardQuestionDraft(sessionId, choiceOnlyPrompt);

    const typedPrompt = makePrompt({
      requestId: 58,
      callId: "call-58",
      questions: [
        {
          id: "typed-only",
          prompt: "Enter exact identifier",
          multiSelect: false,
          allowCustom: true,
          preserveCustomWhitespace: true,
          options: [],
        },
      ],
    });
    await renderComposer({ question: typedPrompt, onQuestionReply, busy: true });
    const uploadButtonTyped = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Upload file"]',
    )!;
    expect(uploadButtonTyped.getAttribute("aria-disabled")).toBe("true");
    expect(uploadButtonTyped.getAttribute("aria-description")).toContain(
      "This question expects typed text only and does not accept file attachments.",
    );
    discardQuestionDraft(sessionId, typedPrompt);
  });

  it("preserves the owner's normal chat draft while answering a question and restores it after", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    await renderComposer({ onQuestionReply });
    typeInComposer("unfinished follow-up message");
    expect(textarea().value).toBe("unfinished follow-up message");

    const prompt = makePrompt();
    await renderComposer({ question: prompt, onQuestionReply, busy: true });
    expect(textarea().value).toBe("");

    act(() => {
      buttonByText("Cancel question")!.click();
    });
    expect(onQuestionReply).toHaveBeenCalledWith(42, { kind: "skipped" });

    await renderComposer({ question: undefined, onQuestionReply, busy: false });
    expect(textarea().value).toBe("unfinished follow-up message");
  });

  it("hides the composer textarea when a live question does not allow custom text or notes", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const fixedPrompt = makePrompt({
      requestId: 60,
      callId: "call-60",
      questions: [
        {
          id: "confirm",
          prompt: "Continue?",
          multiSelect: false,
          allowCustom: false,
          options: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
        },
      ],
    });
    await renderComposer({ question: fixedPrompt, onQuestionReply, busy: true });

    expect(textarea().closest(".hidden")).not.toBeNull();
    act(() => {
      container.querySelector<HTMLInputElement>('input[type="radio"]')!.click();
    });
    act(() => {
      buttonByText("Send answer")!.click();
    });
    expect(onQuestionReply).toHaveBeenCalledWith(60, {
      kind: "answered",
      answers: { confirm: ["yes"] },
    });
    discardQuestionDraft(sessionId, fixedPrompt);
  });

  it("keeps an initial chat draft out of the live question field until the question closes", async () => {
    const onQuestionReply = vi.fn<(requestId: number, reply: UserQuestionReply) => void>();
    const prompt = makePrompt({ requestId: 61, callId: "call-61" });
    await renderComposer({
      question: prompt,
      onQuestionReply,
      initialDraft: "Summarise the failing tests",
      busy: true,
    });

    // The saved chat draft must not leak into the question textarea while Send answer is disabled.
    expect(textarea().value).toBe("");
    const submit = buttonByText("Send answer")!;
    expect(submit.getAttribute("aria-disabled")).toBe("true");

    // Typing a real answer immediately enables Send answer.
    typeInComposer("Use the transcript scope");
    expect(submit.getAttribute("aria-disabled")).not.toBe("true");
    expect(submit.disabled).toBe(false);

    // Closing the question restores the stashed chat draft.
    await renderComposer({
      question: undefined,
      onQuestionReply,
      initialDraft: "Summarise the failing tests",
      busy: false,
    });
    expect(textarea().value).toBe("Summarise the failing tests");
    discardQuestionDraft(sessionId, prompt);
  });

  it("scrolls the whole option row into view on keyboard navigation and keeps compact headerless chrome", async () => {
    const prompt = makePrompt({
      requestId: 62,
      callId: "call-62",
      questions: [
        {
          id: "target",
          prompt: "Select a target",
          multiSelect: false,
          allowCustom: true,
          options: [
            { id: "first", label: "First target", description: "First description." },
            { id: "second", label: "Second target", description: "Second description." },
          ],
        },
      ],
    });
    await renderComposer({ question: prompt, busy: true });

    const dock = container.querySelector<HTMLElement>("[data-composer-question-dock]")!;
    expect(dock.hasAttribute("data-headerless")).toBe(true);
    expect(dock.querySelector("[data-question-options-scroll]")).not.toBeNull();

    const radios = Array.from(dock.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(3);
    const lastLabel = radios[2]!.closest("label")!;
    const scrolled = vi.fn();
    lastLabel.scrollIntoView = scrolled;

    act(() => {
      radios[0]!.focus();
      radios[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
      );
    });

    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement).toBe(radios[2]);
    discardQuestionDraft(sessionId, prompt);
  });
});
