// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";
import { toolVisibility } from "../../settings/public/appearance";
import { REVEAL_MAX_LAG_MS } from "./wordFade";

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
  vi.useRealTimers();
});

function tool(id: string): Block {
  return {
    id,
    role: "tool",
    text: `Inspect ${id}`,
    tool: { kind: "shell", status: "completed" },
  };
}

describe("assistant messages around folded work", () => {
  it("applies visibility changes to the open transcript without altering its source", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Question" },
      { id: "note", role: "assistant", text: "Progress note" },
      tool("command"),
      { id: "answer", role: "assistant", text: "Final answer" },
    ];
    const previous = toolVisibility.load();
    try {
      act(() => root.render(createElement(AgentTranscript, { blocks, busy: false })));
      act(() => {
        toolVisibility.save("hide-all");
      });
      expect(container.textContent).toContain("Progress note");
      expect(container.textContent).not.toContain("Inspect command");
      act(() => {
        toolVisibility.save("zen");
      });
      expect(container.textContent).not.toContain("Progress note");
      expect(container.textContent).toContain("Final answer");
      act(() => {
        toolVisibility.save("all");
      });
      const toggle = container.querySelector<HTMLElement>('summary[aria-label="Show the work"]');
      expect(toggle).not.toBeNull();
      act(() => toggle!.click());
      expect(container.textContent).toContain("Inspect command");
    } finally {
      act(() => {
        toolVisibility.save(previous);
      });
    }
  });
  it("shows a progress note while the turn runs and folds it with the work once it settles", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Keep me posted" },
      tool("t1"),
      { id: "note", role: "assistant", text: "Trying the other config." },
      tool("t2"),
      {
        id: "answer",
        role: "assistant",
        text: "The investigation is complete.",
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    expect(container.textContent).toContain("Trying the other config.");
    expect(container.querySelector(".zen-fold-prose")).toBeNull();

    act(() => root.render(createElement(AgentTranscript, { blocks, busy: false })));
    expect(container.textContent).not.toContain("Trying the other config.");
    expect(container.textContent).not.toContain("Inspect t1");
    expect(container.textContent).toContain("The investigation is complete.");
    const toggle = container.querySelector<HTMLElement>('summary[aria-label="Show the work"]')!;
    expect(toggle).not.toBeNull();

    act(() => toggle.click());
    expect(container.querySelectorAll(".zen-fold-prose")).toHaveLength(1);
    expect(container.textContent?.match(/Trying the other config\./g)).toHaveLength(1);
    expect(container.textContent).toContain("Inspect t1");
    expect(container.textContent).toContain("Inspect t2");

    // The answer renders the same markdown root, outside the demoted wrapper.
    const answer = Array.from(container.querySelectorAll(".agent-markdown")).find((el) =>
      el.textContent?.includes("The investigation is complete."),
    );
    expect(answer).not.toBeUndefined();
    expect(answer?.closest(".zen-fold-prose")).toBeNull();
  });

  // A question or a structured part-answer is meant for the reader, not a note on the work.
  it.each(["Should I also change the API?", "Findings so far:\n\n- one\n- two"])(
    "keeps a settled turn's message in the reply when it is more than a note: %s",
    (text) => {
      const blocks: Block[] = [
        { id: "user", role: "user", text: "Keep me posted" },
        tool("t1"),
        { id: "note", role: "assistant", text },
        tool("t2"),
        { id: "answer", role: "assistant", text: "The investigation is complete." },
      ];
      act(() => root.render(createElement(AgentTranscript, { blocks, busy: false })));
      expect(container.textContent).toContain(text.split("\n")[0]);
    },
  );

  it("retains earlier updates when more Codex messages and tools arrive", () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    const user: Block = {
      id: "u",
      role: "user",
      text: "Fix the missing messages",
    };
    const first: Block = {
      id: "a1",
      role: "assistant",
      text: "Inspecting session history.",
    };
    const second: Block = {
      id: "a2",
      role: "assistant",
      text: "Found the cause. Checking the fix.",
    };
    const final: Block = {
      id: "a3",
      role: "assistant",
      text: "The fix is verified.",
    };
    for (const [blocks, busy] of [
      [[user, first, tool("t1")], true],
      [[user, first, tool("t1"), second, tool("t2")], true],
      [[user, first, tool("t1"), second, tool("t2"), final], false],
    ] as [Block[], boolean][]) {
      act(() => root.render(createElement(AgentTranscript, { blocks, busy, harness: "codex" })));
      // Newly arriving prose reveals at a bounded pace. This test checks
      // retention and fold placement once the reveal has reached its text.
      act(() => vi.advanceTimersByTime(REVEAL_MAX_LAG_MS + 32));
      if (!busy) {
        // Opening the settled trail must keep every earlier update, in order.
        const toggle = container.querySelector<HTMLElement>('summary[aria-label="Show the work"]')!;
        expect(toggle).not.toBeNull();
        act(() => toggle.click());
        act(() => vi.advanceTimersByTime(REVEAL_MAX_LAG_MS + 32));
      }
      const texts = Array.from(
        container.querySelectorAll(".agent-markdown"),
        (el) => el.textContent,
      );
      expect(texts).toContain(first.text);
      if (blocks.includes(second)) expect(texts).toContain(second.text);
      if (blocks.includes(final)) expect(texts).toContain(final.text);
      expect(texts.indexOf(first.text)).toBeLessThan(
        texts.indexOf(second.text) < 0 ? texts.length : texts.indexOf(second.text),
      );
    }
  });

  it("keeps a running command visible outside the fold when progress prose arrives after it", () => {
    const running: Block = {
      id: "bg",
      role: "tool",
      text: "Ship demo images",
      streaming: true,
      tool: { kind: "execute", title: "Ship demo images", status: "in_progress" },
    };
    const blocks: Block[] = [
      { id: "u", role: "user", text: "Deploy" },
      tool("t1"),
      { id: "n1", role: "assistant", text: "Build passed." },
      running,
      { id: "n2", role: "assistant", text: "Images are uploading now." },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));

    expect(container.textContent).toContain("Ship demo images");
    expect(container.textContent).toContain("Images are uploading now.");

    const completed: Block[] = [
      blocks[0],
      blocks[1],
      blocks[2],
      { ...running, streaming: false, tool: { ...running.tool!, status: "completed" } },
      blocks[4],
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks: completed, busy: false })));

    expect(container.textContent).not.toContain("Ship demo images");
    expect(container.querySelector('summary[aria-label="Show the work"]')).not.toBeNull();
  });
});
// CI timing trial, not for merge.
