// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useTooltip } from "./Tooltip";
import { inspectTooltipAnchor } from "./tooltipVisibility";
import { passTimeouts } from "./testing/tooltipText.test-support";

const roots: Root[] = [];

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function Anchor({ onRender }: { onRender: () => void }) {
  onRender();
  const hint = useTooltip({ when: "overflow", label: "Long label" });
  return createElement(
    "div",
    { ...hint.trigger, id: "anchor" },
    createElement("span", { id: "child" }, "child"),
  );
}

async function mount() {
  const onRender = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(createElement(Anchor, { onRender })));
  const anchor = host.querySelector<HTMLElement>("#anchor")!;
  anchor.style.overflow = "hidden";
  Object.defineProperty(anchor, "clientWidth", { configurable: true, value: 100 });
  Object.defineProperty(anchor, "scrollWidth", { configurable: true, value: 200 });
  // The overflow observer exists only while the tooltip is open: hover the anchor past the open delay.
  await passTimeouts(1000, () => {
    host
      .querySelector("#anchor")!
      .dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  onRender.mockClear();
  return { host, onRender };
}

async function flushMutations() {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

it("does not re-render an overflow anchor when a descendant's inline style changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { host, onRender } = await mount();
  const child = host.querySelector<HTMLElement>("#child")!;
  child.style.opacity = "0.5";
  await flushMutations();
  child.style.opacity = "1";
  await flushMutations();
  expect(onRender).not.toHaveBeenCalled();
});

it("ignores a decorative copy of the label when reading text and clipping", () => {
  const anchor = document.createElement("span");
  anchor.textContent = "Running 2 commands";
  const copy = document.createElement("span");
  copy.setAttribute("data-tooltip-ignore", "");
  copy.style.overflow = "hidden";
  copy.textContent = "Running 2 commands";
  Object.defineProperty(copy, "clientWidth", { configurable: true, value: 100 });
  Object.defineProperty(copy, "scrollWidth", { configurable: true, value: 300 });
  anchor.append(copy);
  document.body.append(anchor);
  expect(inspectTooltipAnchor(anchor)).toEqual({ text: "Running 2 commands", clipped: false });
});

it("still re-renders an overflow anchor when a descendant's class or hidden attribute changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { host, onRender } = await mount();
  const child = host.querySelector<HTMLElement>("#child")!;
  child.className = "truncated";
  await flushMutations();
  expect(onRender).toHaveBeenCalled();
  onRender.mockClear();
  child.hidden = true;
  await flushMutations();
  expect(onRender).toHaveBeenCalled();
});

it("reads overflow layout only when the pointer has rested, never as rows pass under it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const onRender = vi.fn();
    await act(async () => root.render(createElement(Anchor, { onRender })));
    const anchor = host.querySelector<HTMLElement>("#anchor")!;
    anchor.style.overflow = "hidden";
    Object.defineProperty(anchor, "clientWidth", { configurable: true, value: 100 });
    Object.defineProperty(anchor, "scrollWidth", { configurable: true, value: 200 });
    const styles = vi.spyOn(window, "getComputedStyle");
    const pointer = (type: string) =>
      anchor.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    // A scroll slides the row under the resting pointer and away again before the open delay.
    act(() => {
      pointer("pointerover");
      pointer("pointerout");
    });
    expect(styles).not.toHaveBeenCalled();
    act(() => pointer("pointerover"));
    expect(styles).not.toHaveBeenCalled();
    onRender.mockClear();
    act(() => vi.advanceTimersByTime(1000));
    expect(styles).toHaveBeenCalled();
    // The clipped anchor opens its hint.
    expect(onRender).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("does not open an overflow hint whose label is fully visible when the delay ends", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const onRender = vi.fn();
    await act(async () => root.render(createElement(Anchor, { onRender })));
    const anchor = host.querySelector<HTMLElement>("#anchor")!;
    act(() =>
      anchor.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      ),
    );
    onRender.mockClear();
    act(() => vi.advanceTimersByTime(1000));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(onRender).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
