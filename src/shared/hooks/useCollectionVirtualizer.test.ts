// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCollectionVirtualizer } from "./useCollectionVirtualizer";

function List({ count }: { count: number }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useCollectionVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 40,
  });
  return createElement(
    "div",
    { ref: scrollRef, "data-scroller": "" },
    virtualizer
      .getVirtualItems()
      .map((item) => createElement("div", { key: item.key, "data-row": item.index })),
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rows = () =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-row]"), (row) =>
    Number(row.dataset.row),
  );

it("renders a scrolled range after the scroll event instead of flushing inside it", async () => {
  await act(async () => root.render(createElement(List, { count: 500 })));
  expect(rows()).toContain(0);
  const scroller = container.querySelector<HTMLElement>("[data-scroller]")!;

  // A real scroll is not wrapped in act: React schedules the update like any other.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  scroller.scrollTop = 8_000;
  scroller.dispatchEvent(new Event("scroll"));
  // flushSync would have committed the new range before dispatchEvent returned.
  expect(rows()).toContain(0);
  expect(rows()).not.toContain(200);

  await vi.waitFor(() => expect(rows()).toContain(200));
  expect(rows()).not.toContain(0);
});
