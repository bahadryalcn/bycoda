// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";
import { ReplySectionNav } from "./ReplySectionNav";

// Created outside render so the harness never reads a hook ref while rendering.
const ref = createRef<HTMLDivElement>();

function Harness({ text }: { text: string }) {
  return createElement(
    "div",
    { ref },
    createElement(ReplySectionNav, { text, containerRef: ref }),
    createElement(AgentMarkdown, { text }),
  );
}

it("reads rendered h2/h3 headings from the DOM (including quotes) and scrolls to the exact heading", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const scrolled: string[] = [];
  const originalScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this.textContent?.trim() ?? "");
  };

  const text = [
    "> ## Quoted Heading",
    "",
    "### Second Heading",
    "",
    "```md",
    "## Inside Code Fence",
    "```",
    "",
    "Third Heading",
    "---",
  ].join("\n");

  const container = document.createElement("div");
  container.className = "agent-transcript";
  const left = vi.fn();
  container.addEventListener("wheel", left);
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Harness, { text })));
    const nav = container.querySelector("[data-reply-section-nav]");
    expect(nav).not.toBeNull();
    expect(nav!.querySelector("summary")).toBeNull();
    const buttons = [...nav!.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      "Quoted Heading",
      "Second Heading",
      "Third Heading",
    ]);
    await act(async () => buttons[2]!.click());
    expect(scrolled).toEqual(["Third Heading"]);
    // Counts as the reader scrolling up, so the transcript does not pull back to its end.
    expect(left).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    Element.prototype.scrollIntoView = originalScroll;
    container.remove();
    vi.unstubAllGlobals();
  }
});
