// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));
vi.mock("../model/chatCitationHighlight", () => ({ highlightChatCitation: vi.fn(() => true) }));
import { Composer } from "./Composer";
import { ComposerCitations } from "./ComposerCitations";
import {
  extractChatCitations,
  serializeChatCitation,
  withChatCitations,
  type ChatCitation,
  type ComposerCitation,
} from "../model/chatCitation";
const citation: ChatCitation = {
  version: 1,
  id: "c1",
  sessionId: "s1",
  blockId: "b1",
  text: "Exact selected words",
  sourceText: "Full reply. Exact selected words",
  occurrence: 0,
  comment: "Make this shorter",
};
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
  vi.unstubAllGlobals();
});
async function render(props: Partial<ComponentProps<typeof Composer>> = {}) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        focused: true,
        harness: "claude",
        model: "m",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        sessionId: "s1",
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: () => true,
        ...props,
      }),
    ),
  );
  return container.querySelector("textarea")!;
}
async function enter(input: HTMLTextAreaElement) {
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
}

describe("composer citations", () => {
  it("writes only an inline quote token into the text and persists the reference with the draft", async () => {
    const onDraftChange = vi.fn();
    const input = await render({
      initialDraft: "My existing draft",
      quoteRequest: { id: 1, text: serializeChatCitation(citation) },
      onDraftChange,
    });
    expect(input.value).toBe("My existing draft [quote1] ");
    expect(input.value).not.toContain("bycoda-citation:");
    expect(container.textContent).toContain(citation.comment);
    expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0])).toEqual({
      text: "My existing draft [quote1] ",
      citations: [citation],
    });
  });

  it("removes only the removed reference's token and renumbers the rest", async () => {
    const onDraftChange = vi.fn();
    const second = { ...citation, id: "citation-2", comment: "Second" };
    const input = await render({
      initialDraft: withChatCitations("Compare [quote1] with [quote2] now", [citation, second]),
      onDraftChange,
    });
    await act(async () =>
      (container.querySelector('[aria-label="Remove citation"]') as HTMLButtonElement).click(),
    );
    expect(input.value).toBe("Compare with [quote1] now");
    expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0])).toEqual({
      text: "Compare with [quote1] now",
      citations: [second],
    });
  });

  describe("file comments", () => {
    const comment: ComposerCitation = {
      version: 1,
      id: "f1",
      text: "match (mode.as_str(), index) {",
      comment: "Cover the timeout case too",
      file: { path: "tests/wave2.rs", line: 244, kind: "add" },
    };

    /** Backspace with the caret right after a chip: the composer deletes the whole token. */
    function backspaceAt(input: HTMLTextAreaElement, caret: number) {
      input.setSelectionRange(caret, caret);
      input.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true }),
      );
    }

    it("shows the comment row while its chip is in the text", async () => {
      await render({ initialDraft: withChatCitations("See [quote1] now", [comment]) });
      expect(container.querySelector('[aria-label="Remove citation"]')).not.toBeNull();
      expect(container.textContent).toContain("Cover the timeout case too");
    });

    it("drops the comment when a user edit deletes its last chip", async () => {
      const onDraftChange = vi.fn();
      const second = { ...comment, id: "f2", comment: "Second" };
      const input = await render({
        initialDraft: withChatCitations("See [quote1] and [quote2]", [comment, second]),
        onDraftChange,
      });
      await act(async () => backspaceAt(input, "See [quote1]".length));
      // The open draft keeps its numbers for undo; the saved draft has no gap.
      expect(input.value).toBe("See and [quote2]");
      expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0])).toEqual({
        text: "See and [quote1]",
        citations: [second],
      });
      expect(container.textContent).not.toContain("Cover the timeout case too");
    });

    it("brings a dropped comment back on undo and removes it again on redo", async () => {
      const onDraftChange = vi.fn();
      const second = { ...comment, id: "f2", comment: "Second" };
      const initial = "See [quote1] and [quote2]";
      const input = await render({
        initialDraft: withChatCitations(initial, [comment, second]),
        onDraftChange,
      });
      const saved = () => extractChatCitations(onDraftChange.mock.calls.at(-1)![0]);
      /** What the browser does for Ctrl+Z / Ctrl+Y: beforeinput, new value, input. */
      async function step(inputType: "historyUndo" | "historyRedo", value: string) {
        await act(async () => {
          input.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true }));
          input.value = value;
          input.dispatchEvent(new InputEvent("input", { inputType, bubbles: true }));
        });
      }
      await act(async () => backspaceAt(input, "See [quote1]".length));
      expect(saved().citations).toEqual([second]);

      await step("historyUndo", initial);
      expect(saved()).toEqual({ text: initial, citations: [comment, second] });
      expect(container.textContent).toContain("Cover the timeout case too");

      await step("historyRedo", "See and [quote2]");
      expect(saved()).toEqual({ text: "See and [quote1]", citations: [second] });
    });

    it("does not touch comments when the draft is replaced outside an undo", async () => {
      const onDraftChange = vi.fn();
      const input = await render({
        initialDraft: withChatCitations("See [quote1]", [comment]),
        onDraftChange,
      });
      await act(async () => backspaceAt(input, "See [quote1]".length));
      await act(async () => {
        input.value = "See [quote1]";
        input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
      });
      expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0]).citations).toEqual([]);
    });

    it("keeps a message quote when its chip is deleted", async () => {
      const onDraftChange = vi.fn();
      const input = await render({
        initialDraft: withChatCitations("See [quote1]", [citation]),
        onDraftChange,
      });
      await act(async () => backspaceAt(input, "See [quote1]".length));
      expect(input.value).toBe("See ");
      expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0]).citations).toEqual([
        citation,
      ]);
    });

    it("keeps one message quote when its chip is cut and pasted back", async () => {
      const onDraftChange = vi.fn();
      const input = await render({
        initialDraft: withChatCitations("See [quote1] now", [citation]),
        onDraftChange,
      });
      const clipboard = new DataTransfer();
      input.focus();
      input.setSelectionRange(4, 12);
      const cut = new ClipboardEvent("cut", {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => input.dispatchEvent(cut));
      // Native cut and paste handle a message quote's token; its quote stays in the draft.
      expect(cut.defaultPrevented).toBe(false);
      expect(clipboard.getData("application/x-bycoda-citations")).toBe("");
      expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0]).citations).toEqual([
        citation,
      ]);
    });

    it("cuts a chip with its comment and pastes both back", async () => {
      const onDraftChange = vi.fn();
      const input = await render({
        initialDraft: withChatCitations("See [quote1] now", [comment]),
        onDraftChange,
      });
      const clipboard = new DataTransfer();
      input.focus();
      input.setSelectionRange(4, 12);
      await act(async () =>
        input.dispatchEvent(
          new ClipboardEvent("cut", { clipboardData: clipboard, bubbles: true, cancelable: true }),
        ),
      );
      expect(input.value).toBe("See  now");
      expect(clipboard.getData("text/plain")).toBe("wave2.rs L244");
      expect(extractChatCitations(onDraftChange.mock.calls.at(-1)![0]).citations).toEqual([]);

      input.setSelectionRange(input.value.length, input.value.length);
      await act(async () =>
        input.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: clipboard,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      // Against a word the chip would be plain text, so a space goes in between.
      expect(input.value).toBe("See  now [quote2]");
      const restored = extractChatCitations(onDraftChange.mock.calls.at(-1)![0]);
      expect(restored.text).toBe("See  now [quote1]");
      expect(restored.citations).toHaveLength(1);
      expect(restored.citations[0]).toMatchObject({
        comment: "Cover the timeout case too",
        file: { path: "tests/wave2.rs", line: 244 },
      });
    });
  });

  it("restores durable references on remount and removes them without changing message text", async () => {
    const onDraftChange = vi.fn();
    const input = await render({
      initialDraft: withChatCitations("Keep this", [citation]),
      onDraftChange,
    });
    expect(input.value).toBe("Keep this");
    await act(async () =>
      (container.querySelector('[aria-label="Remove citation"]') as HTMLButtonElement).click(),
    );
    expect(input.value).toBe("Keep this");
    expect(onDraftChange.mock.calls.at(-1)![0]).toBe("Keep this");
  });

  it("sends a citation-only message and keeps its metadata for the provider path", async () => {
    const onSubmit = vi.fn((_text: string) => true);
    const input = await render({ initialDraft: withChatCitations("", [citation]), onSubmit });
    await enter(input);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(extractChatCitations(onSubmit.mock.calls[0][0])).toEqual({
      text: "",
      citations: [citation],
    });
    expect(container.querySelector('[aria-label="Remove citation"]')).toBeNull();
  });

  it("preserves the citation and text when a send is rejected", async () => {
    const onSubmit = vi.fn((_text: string) => false);
    const input = await render({
      initialDraft: withChatCitations("Keep text too", [citation]),
      onSubmit,
    });
    await enter(input);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(input.value).toBe("Keep text too");
    expect(container.textContent).toContain(citation.comment);
  });

  it("never overwrites a newer citation-only draft after late send rejection", async () => {
    let reject: (() => boolean) | undefined;
    const onSubmit: ComponentProps<typeof Composer>["onSubmit"] = (_text, _files, options) => {
      reject = options?.onSendRejected;
      return true;
    };
    const input = await render({
      initialDraft: withChatCitations("Original request", [citation]),
      onSubmit,
    });
    await enter(input);
    const newer = { ...citation, id: "newer", comment: "Keep the newer reference" };
    await render({ quoteRequest: { id: 2, text: serializeChatCitation(newer) }, onSubmit });
    await act(async () => expect(reject?.()).toBe(false));
    expect(input.value).toBe("[quote1] ");
    expect(container.textContent).toContain(newer.comment);
    expect(container.textContent).not.toContain(citation.comment);
  });

  it("includes a citation-only message in the explicit queue shortcut", async () => {
    const onSubmit = vi.fn((_text: string) => true);
    const input = await render({
      initialDraft: withChatCitations("", [citation]),
      busy: true,
      onSubmit,
    });
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(extractChatCitations(onSubmit.mock.calls[0][0]).citations).toEqual([citation]);
  });

  it("keeps attached quotes when a command cannot carry conversation context", async () => {
    const onSubmit = vi.fn((_text: string) => true);
    const input = await render({ initialDraft: withChatCitations("/clear", [citation]), onSubmit });
    await enter(input);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe("/clear");
    expect(container.textContent).toContain(citation.comment);
    expect(container.textContent).toContain("Remove quoted replies before running this command.");
  });

  it("explains why citation row and dialog controls are disabled instead of showing generic unavailable copy", async () => {
    const reason = "This queued message is no longer available.";
    const comment: ComposerCitation = {
      version: 1,
      id: "f-disabled",
      text: "const x = 1;",
      comment: "Check x",
      file: { path: "src/app.ts", line: 10, kind: "add" },
    };
    const anchor = document.createElement("button");
    document.body.append(anchor);
    try {
      await act(async () =>
        root.render(
          createElement(ComposerCitations, {
            citations: [comment],
            disabled: true,
            disabledReason: reason,
            onChange: vi.fn(),
          }),
        ),
      );
      const editBtn = container.querySelector<HTMLButtonElement>(
        '[aria-label="Edit citation comment"]',
      )!;
      const removeBtn = container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove citation"]',
      )!;
      expect(editBtn.getAttribute("aria-disabled")).toBe("true");
      expect(editBtn.getAttribute("aria-description")).toBe(reason);
      expect(removeBtn.getAttribute("aria-disabled")).toBe("true");
      expect(removeBtn.getAttribute("aria-description")).toBe(reason);

      await act(async () =>
        root.render(
          createElement(ComposerCitations, {
            key: "dialog",
            citations: [comment],
            disabled: true,
            disabledReason: reason,
            openFileComment: { id: comment.id, anchor },
            onChange: vi.fn(),
          }),
        ),
      );
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const dialogRemove = dialog.querySelector<HTMLButtonElement>(
        '[aria-label="Remove citation"]',
      )!;
      const saveBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save comment",
      )!;
      expect(dialogRemove.getAttribute("aria-description")).toBe(reason);
      expect(saveBtn.getAttribute("aria-description")).toBe(reason);
    } finally {
      anchor.remove();
    }
  });
});
