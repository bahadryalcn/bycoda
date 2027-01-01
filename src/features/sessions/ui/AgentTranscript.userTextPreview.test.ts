// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentTranscript } from "./AgentTranscript";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each(["chat", "focus"] as const)(
  "keeps questions and answers together without duplicate message bubbles in %s layout",
  (layout) => {
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          layout,
          blocks: [
            {
              id: "reply",
              role: "user",
              text: "How should we release?\nFix tests first\n\nAny details?\nKeep the API",
              questionAnswers: [
                { prompt: "How should we release?", answers: ["Fix tests first"] },
                { prompt: "Any details?", answers: ["Keep the API"] },
              ],
            },
          ],
        }),
      ),
    );
    const questions = container.querySelectorAll('[aria-label="AI question"]');
    expect(questions).toHaveLength(2);
    expect(questions[0].textContent).toContain("How should we release?");
    expect(questions[1].textContent).toContain("Any details?");
    const card = container.querySelector("[data-question-answer]")!;
    expect(card.getAttribute("aria-label")).toBe("Question and answer");
    expect(card.querySelectorAll(".user-message-bubble")).toHaveLength(0);
    expect(card.querySelectorAll('[data-selectable-agent-response="reply"]')[0].textContent).toBe(
      "Fix tests first",
    );
    expect(card.querySelectorAll('[data-selectable-agent-response="reply"]')[1].textContent).toBe(
      "Keep the API",
    );
    expect(card.querySelectorAll('[aria-label="Copy message"]')).toHaveLength(1);
    expect(card.textContent).toContain("Answered");
    expect(card.querySelectorAll('section[aria-label="Your answer"]')).toHaveLength(2);
  },
);

it("renders the card and dialog as Markdown, skips hover, and copies the original", async () => {
  const text = "# Start\n\n" + "Long content ".repeat(200) + "\nEND OF MESSAGE";
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ id: "prompt", role: "user", text }],
      }),
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Show full long text"]')!;
  expect(trigger).not.toBeNull();
  expect(container.querySelector("h1")?.textContent).toBe("Start");
  expect(container.textContent).not.toContain("END OF MESSAGE");
  await act(async () => {
    trigger.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  act(() => trigger.focus());
  expect(document.querySelector("[data-hover-card]")).toBeNull();
  act(() => trigger.click());
  expect(container.textContent).toContain("END OF MESSAGE");
  const expand = container.querySelector<HTMLButtonElement>('[aria-label="Expand"]')!;
  expect(document.activeElement).toBe(expand);
  act(() => expand.click());
  expect(document.querySelector('[role="dialog"] h1')?.textContent).toBe("Start");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("END OF MESSAGE");
  await navigator.clipboard.writeText("");
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Copy message"]')!
      .click(),
  );
  expect(await navigator.clipboard.readText()).toBe(text);
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(expand);
  expect(trigger.getAttribute("aria-describedby")).toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click(),
  );
  expect(await navigator.clipboard.readText()).toBe(text);
});

it("uses the save-note and edit message actions in the long text dialog", async () => {
  const text = "Long content ".repeat(200).trimEnd();
  const onSaveNote = vi.fn();
  const onEditLastTurn = vi.fn();
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ id: "prompt", role: "user", text }],
        onSaveNote,
        onEditLastTurn,
      }),
    ),
  );
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand"]')!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  const copy = dialog.querySelector('[aria-label="Copy message"]')!;
  expect(copy.textContent).toBe("Copy message");
  expect(dialog.querySelector('[aria-label="Save as note"]')?.textContent).toBe("Save as note");
  expect(
    dialog.querySelector(".agent-markdown")!.compareDocumentPosition(copy) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Save as note"]')!
      .click(),
  );
  expect(onSaveNote).toHaveBeenCalledWith(text);
  expect(dialog.querySelector('[aria-label="Saved to Notes"]')?.textContent).toBe("Saved to Notes");
  act(() =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Message actions"]')!
      .click(),
  );
  act(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent?.includes("Edit and resend"))!
      .click(),
  );
  expect(onEditLastTurn).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("opens another session's long instructions from one Show more, beside no owner actions", () => {
  const text = "Long content ".repeat(200) + "\nEND OF MESSAGE";
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text,
            author: {
              kind: "conversation",
              id: "sender",
              name: "Benchmark agents",
              reason: "kickoff",
              operationId: "request",
            },
          },
        ],
      }),
    ),
  );
  const toggle = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].filter((entry) =>
      /^Show (more|less)$/.test(entry.textContent ?? ""),
    );
  expect(container.querySelector('[aria-label="Show full long text"]')).toBeNull();
  expect(container.textContent).not.toContain("END OF MESSAGE");
  expect(toggle()).toHaveLength(1);
  act(() => toggle()[0].click());
  expect(container.textContent).toContain("END OF MESSAGE");
  act(() => toggle()[0].click());
  expect(container.textContent).not.toContain("END OF MESSAGE");
});

it("detects JSON in a message while keeping the surrounding instructions visible", () => {
  const text = 'Review this:\n```json\n{"a":1}\n```\nKeep the key.';
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ id: "json", role: "user", text }],
      }),
    ),
  );
  expect(container.textContent).toContain("Review this:");
  expect(container.textContent).toContain("Keep the key.");
  expect(container.querySelector('[aria-label="Show full JSON"]')).not.toBeNull();
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand"]')!.click());
  // The dialog opens the JSON as a tree; Raw shows the exact text without the fence.
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const views = dialog.querySelector('[role="tablist"][aria-label="JSON view"]');
  expect(views).not.toBeNull();
  const raw = [...views!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (tab) => (tab.getAttribute("aria-label") ?? tab.textContent) === "Raw",
  )!;
  act(() => raw.click());
  expect(dialog.textContent).toContain('{"a":1}');
  expect(dialog.textContent).not.toContain("```");
});

it("renders Markdown and keeps attachment tokens interactive in ordinary messages", () => {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "## Details\n- **Photo** [image1]\n- `[image1]`\n- [Docs](https://example.com/docs)",
            attachments: [
              {
                id: "photo",
                kind: "image",
                name: "photo.png",
                mimeType: "image/png",
                size: 1,
                path: "/fixture/photo.png",
              },
            ],
          },
        ],
      }),
    ),
  );
  const message = container.querySelector('[data-selectable-agent-response="prompt"]')!;
  expect(message.querySelector("h2")?.textContent).toBe("Details");
  expect(message.querySelector('li [data-streamdown="strong"]')?.textContent).toBe("Photo");
  expect(message.querySelector("li button")?.getAttribute("aria-label")).toContain("photo.png");
  expect(message.querySelector("li code")?.textContent).toBe("[image1]");
  expect(message.querySelector('a[href="https://example.com/docs"]')?.textContent).toBe("Docs");
});

it("shows attachment tokens as pills in a collapsed long message", () => {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "Look at [image1] here. " + "Long content ".repeat(200),
            attachments: [
              {
                id: "photo",
                kind: "image",
                name: "photo.png",
                mimeType: "image/png",
                size: 1,
                path: "/fixture/photo.png",
              },
            ],
          },
        ],
      }),
    ),
  );
  const card = container.querySelector('[aria-label="Show full long text"]')!.parentElement!;
  expect(card.querySelector('[data-attachment-kind="image"]')).not.toBeNull();
  expect(card.textContent).toContain("Look at");
});
