// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useMarkdownRenderBlocks } from "./useMarkdownRenderBlocks";
import { PresentationVisibility } from "./presentationVisibility";

it("renders large documents in batches, keeps selected nodes, and cancels obsolete work", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Probe({ blocks, stream }: { blocks: string[]; stream: string }) {
    const rendered = useMarkdownRenderBlocks(blocks, stream);
    return createElement(
      "div",
      { "data-pending": rendered.pending },
      rendered.blocks.map((text, index) => createElement("p", { key: index }, text)),
    );
  }
  const blocks = Array.from({ length: 150 }, (_, index) => `Paragraph ${index}`);
  const render = (next: string[], stream: string, visible = true) =>
    act(() =>
      root.render(
        createElement(
          PresentationVisibility.Provider,
          { value: visible },
          createElement(Probe, { blocks: next, stream }),
        ),
      ),
    );
  try {
    render(blocks, "first");
    expect(container.querySelectorAll("p")).toHaveLength(64);
    const first = container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(first);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    render(blocks, "first", false);
    act(() => vi.advanceTimersByTime(96));
    expect(container.querySelectorAll("p")).toHaveLength(64);
    expect(vi.getTimerCount()).toBe(0);
    render(blocks, "first");
    act(() => vi.advanceTimersByTime(16));
    expect(container.querySelectorAll("p")).toHaveLength(128);
    expect(container.querySelector("p")).toBe(first);
    expect(document.getSelection()!.toString()).toBe("Paragraph 0");
    act(() => vi.advanceTimersByTime(16));
    expect(container.querySelectorAll("p")).toHaveLength(150);
    expect(container.firstElementChild?.getAttribute("data-pending")).toBe("false");

    render(blocks, "replacement");
    expect(container.querySelectorAll("p")).toHaveLength(64);
    render(["New document"], "short");
    act(() => vi.advanceTimersByTime(100));
    expect(container.textContent).toBe("New document");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
