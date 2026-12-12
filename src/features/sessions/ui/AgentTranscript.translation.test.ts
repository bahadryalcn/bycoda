import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentTranscript } from "./AgentTranscript";
import { registerHarness } from "../../../integrations/harness/core/registry";
import { codexAdapter } from "../../../integrations/harness/providers/codex/codexAdapter";
import { copyMessage } from "../../../platform/tauri/clipboard";
vi.mock("../../../platform/tauri/clipboard", () => ({
  copyMessage: vi.fn().mockResolvedValue(undefined),
}));
import { saveLastModelChoice } from "../model/models";

it.each(["Translate", "Reprompt"] as const)(
  "opens a compact popover for %s in one click and sends the result to chat without mutating the saved block",
  async (action) => {
    vi.mocked(copyMessage).mockClear();
    localStorage.removeItem("bycoda.translationTarget");
    saveLastModelChoice("codex", "codex:gpt-6.1");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const run = vi.fn(async () => "Hello PID 40828");
    const onAddToChat = vi.fn();
    registerHarness({ ...codexAdapter, runTextPrompt: run });
    // Includes inline code so raw markdown differs from rendered text — Add to chat must still work.
    const block = { id: "prompt", role: "user" as const, text: "Before `PID 40828` after" };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    notifyManager.setScheduler((callback) => callback());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await act(async () =>
        root.render(
          createElement(
            QueryClientProvider,
            { client },
            createElement(AgentTranscript, {
              blocks: [block],
              cwd: "/project",
              harness: "codex",
              providerAccountId: "default",
              onAddToChat,
            }),
          ),
        ),
      );
      const message = () => container.querySelector('[data-selectable-agent-response="prompt"]');
      const paragraph = message()!.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      vi.spyOn(range, "getClientRects").mockReturnValue({ length: 0 } as DOMRectList);
      vi.spyOn(range, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 120, 20));
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      await act(async () => {
        document.dispatchEvent(new Event("selectionchange"));
        await new Promise((done) => requestAnimationFrame(done));
      });
      expect(run).not.toHaveBeenCalled();
      const trigger = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button'),
      ].find((button) => button.getAttribute("aria-label") === action)!;
      await act(async () => trigger.click());

      const popover = document.querySelector<HTMLElement>("[data-translation-popover]");
      expect(popover).not.toBeNull();
      expect(popover?.textContent).toContain("Hello PID 40828");
      expect(popover?.textContent).not.toContain("Original text");

      const copy = [...popover!.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.includes("Copy"),
      )!;
      await act(async () => copy.click());
      expect(copyMessage).toHaveBeenCalledWith("Hello PID 40828");

      const addToChat = [...popover!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Add to chat",
      )!;
      await act(async () => addToChat.click());
      expect(onAddToChat).toHaveBeenCalledWith("Hello PID 40828");
      expect(document.querySelector("[data-translation-popover]")).toBeNull();
      expect(block.text).toBe("Before `PID 40828` after");
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ providerAccountId: "default" }));
    } finally {
      act(() => root.unmount());
      client.clear();
      notifyManager.setScheduler((callback) => setTimeout(callback, 0));
      container.remove();
      window.getSelection()?.removeAllRanges();
      registerHarness(codexAdapter);
      vi.unstubAllGlobals();
    }
  },
);
