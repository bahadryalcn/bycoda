// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginResizeGesture } from "../../../shared/lib/resizeGesture";
import { useTurnScrollAnchor } from "./useTurnScrollAnchor";

let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let observed: Element[];
let unobserved: Element[];
let root: Root;
let host: HTMLDivElement;
let turn: HTMLDivElement;
let fontSize: string;
let computed: ReturnType<typeof vi.spyOn>;

function flushFrames() {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
}

async function settleMutations() {
  // MutationObserver callbacks are delivered asynchronously.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function Probe({ el }: { el: HTMLDivElement }) {
  useTurnScrollAnchor(el, true, { current: false }, () => {});
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = new Map();
  nextFrameId = 1;
  observed = [];
  unobserved = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(readonly callback: unknown) {}
      observe(target: Element) {
        observed.push(target);
      }
      unobserve(target: Element) {
        unobserved.push(target);
      }
      disconnect() {}
    },
  );
  fontSize = "16px";
  computed = vi.spyOn(globalThis, "getComputedStyle").mockImplementation(
    () =>
      ({
        fontFamily: "serif",
        fontSize,
        fontWeight: "400",
        lineHeight: "24px",
        letterSpacing: "0px",
      }) as unknown as CSSStyleDeclaration,
  );

  host = document.createElement("div");
  const inner = document.createElement("div");
  inner.setAttribute("data-transcript-content", "");
  turn = document.createElement("div");
  turn.className = "transcript-turn";
  inner.append(turn);
  host.append(inner);
  document.body.append(host);
  root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe, { el: host })));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.removeAttribute("class");
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useTurnScrollAnchor appearance checks", () => {
  it("checks the font at most once per frame for a burst of root mutations", async () => {
    const baseline = computed.mock.calls.length;
    for (let i = 0; i < 5; i++) {
      document.documentElement.style.setProperty("--burst", String(i));
      document.documentElement.classList.toggle("theme-light", i % 2 === 0);
    }
    await settleMutations();
    expect(frames.size).toBe(1);
    expect(computed.mock.calls.length).toBe(baseline);

    flushFrames();
    expect(computed.mock.calls.length).toBe(baseline + 1);
  });

  it("still re-measures turns when the computed font changes", async () => {
    flushFrames();
    const observedBefore = observed.filter((node) => node === turn).length;

    fontSize = "20px";
    document.documentElement.classList.add("density-test");
    await settleMutations();
    flushFrames();

    expect(observed.filter((node) => node === turn).length).toBe(observedBefore + 1);
  });

  it("does not re-measure turns when the font is unchanged", async () => {
    const observedBefore = observed.filter((node) => node === turn).length;

    document.documentElement.classList.add("unrelated-class");
    await settleMutations();
    flushFrames();

    expect(observed.filter((node) => node === turn).length).toBe(observedBefore);
  });
});

describe("useTurnScrollAnchor width changes", () => {
  let callback: ResizeObserverCallback;
  const widthEntry = (width: number) =>
    ({
      target: turn,
      contentRect: new DOMRect(0, 0, width, 100),
      borderBoxSize: [{ inlineSize: width, blockSize: 100 }],
    }) as unknown as ResizeObserverEntry;
  const report = (width: number) => act(() => callback([widthEntry(width)], {} as ResizeObserver));
  const turnObservations = () => observed.filter((node) => node === turn).length;

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          callback = cb;
        }
        observe(target: Element) {
          observed.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    act(() => root.unmount());
    root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe, { el: host })));
    report(500);
    expect(turn.style.contentVisibility).toBe("auto");
  });

  it("keeps a contained turn's placeholder when zoom rounding re-reports it a fraction smaller", () => {
    const report = (height: number) =>
      act(() =>
        callback(
          [
            {
              target: turn,
              contentRect: new DOMRect(0, 0, 500, height),
              borderBoxSize: [{ inlineSize: 500, blockSize: height }],
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        ),
      );
    // At 120% the browser lays a 100px placeholder out as 99.995px; writing that back each
    // frame shrank every offscreen turn without end and dragged the followed transcript.
    report(99.995);
    report(99.99);
    expect(turn.style.containIntrinsicBlockSize).toBe("100px");

    report(140);
    expect(turn.style.containIntrinsicBlockSize).toBe("140px");
  });

  it("re-measures a contained turn at once when the width changes outside a resize", () => {
    const before = turnObservations();
    report(400);
    expect(turnObservations()).toBe(before + 1);
    expect(turn.style.contentVisibility).toBe("");
  });

  it("keeps turns contained through a live resize and re-measures them once at its end", () => {
    const before = turnObservations();
    const end = beginResizeGesture();
    report(450);
    report(400);
    report(350);
    expect(turnObservations()).toBe(before);
    expect(turn.style.contentVisibility).toBe("auto");
    expect(turn.style.containIntrinsicBlockSize).toBe("100px");

    act(() => end());
    expect(turnObservations()).toBe(before + 1);
    expect(turn.style.contentVisibility).toBe("");
  });

  it("does not read the computed font while a resize is live", async () => {
    flushFrames();
    const end = beginResizeGesture();
    const baseline = computed.mock.calls.length;
    fontSize = "20px";
    document.documentElement.classList.add("density-live");
    await settleMutations();
    flushFrames();
    expect(computed.mock.calls.length).toBe(baseline);

    const before = turnObservations();
    act(() => end());
    expect(computed.mock.calls.length).toBeGreaterThan(baseline);
    expect(turnObservations()).toBe(before + 1);
  });
});

describe("useTurnScrollAnchor class mutations", () => {
  const contain = () => {
    turn.style.contentVisibility = "auto";
    turn.style.containIntrinsicBlockSize = "100px";
  };

  it("keeps a settled turn contained when its class list is rewritten with the same names", async () => {
    turn.className = "transcript-turn a b";
    await settleMutations();
    contain();
    const before = observed.filter((node) => node === turn).length;

    turn.className = "transcript-turn b a";
    turn.className = "transcript-turn a b";
    await settleMutations();

    expect(turn.style.contentVisibility).toBe("auto");
    expect(turn.style.containIntrinsicBlockSize).toBe("100px");
    expect(observed.filter((node) => node === turn).length).toBe(before);
  });

  it("re-measures a settled turn when a class name is added inside it", async () => {
    const child = document.createElement("span");
    turn.append(child);
    await settleMutations();
    contain();
    const before = observed.filter((node) => node === turn).length;

    child.className = "fold-open";
    await settleMutations();

    expect(turn.style.contentVisibility).toBe("");
    expect(turn.style.containIntrinsicBlockSize).toBe("");
    expect(observed.filter((node) => node === turn).length).toBe(before + 1);
  });

  it("re-measures a settled turn when a class name is removed inside it", async () => {
    const child = document.createElement("span");
    child.className = "line-clamp-4";
    turn.append(child);
    await settleMutations();
    contain();

    child.className = "";
    await settleMutations();

    expect(turn.style.contentVisibility).toBe("");
  });

  it("skips class comparisons for changes inside the live turn", async () => {
    turn.classList.add("transcript-turn-live");
    const child = document.createElement("span");
    turn.append(child);
    await settleMutations();
    const attribute = vi.spyOn(child, "getAttribute");
    child.className = "word-fade";
    attribute.mockClear();
    await settleMutations();
    expect(attribute).not.toHaveBeenCalled();
  });

  it("keeps a settled turn contained when a live clock ticks, while other text mutations still re-measure", async () => {
    const clock = document.createElement("span");
    clock.setAttribute("data-live-clock", "");
    clock.textContent = "59s";
    const status = document.createElement("span");
    status.textContent = "Running";
    turn.append(clock, status);
    await settleMutations();
    contain();
    const before = observed.filter((node) => node === turn).length;

    clock.firstChild!.nodeValue = "1m";
    clock.firstChild!.nodeValue = "1m 1s";
    await settleMutations();

    expect(turn.style.contentVisibility).toBe("auto");
    expect(turn.style.containIntrinsicBlockSize).toBe("100px");
    expect(observed.filter((node) => node === turn).length).toBe(before);

    status.firstChild!.nodeValue = "Done";
    await settleMutations();

    expect(turn.style.contentVisibility).toBe("");
    expect(turn.style.containIntrinsicBlockSize).toBe("");
    expect(observed.filter((node) => node === turn).length).toBe(before + 1);
  });

  it("re-measures a settled turn when a live clock element is added or removed", async () => {
    const clock = document.createElement("span");
    clock.setAttribute("data-live-clock", "");
    clock.textContent = "1s";
    await settleMutations();
    contain();
    const before = observed.filter((node) => node === turn).length;

    turn.append(clock);
    await settleMutations();
    expect(turn.style.contentVisibility).toBe("");
    expect(observed.filter((node) => node === turn).length).toBe(before + 1);

    contain();
    clock.remove();
    await settleMutations();
    expect(turn.style.contentVisibility).toBe("");
    expect(observed.filter((node) => node === turn).length).toBe(before + 2);
  });
});

it("keeps existing resize subscriptions when a page replaces or reorders turns", async () => {
  const inner = turn.parentElement!;
  const kept = document.createElement("div");
  kept.className = "transcript-turn";
  inner.append(kept);
  await settleMutations();
  observed.length = 0;

  const added = kept.cloneNode() as HTMLElement;
  turn.replaceWith(added);
  inner.prepend(kept);
  await settleMutations();

  expect(observed).toEqual([added]);
  expect(unobserved).toEqual([turn]);
});

it("puts the reader's row back when the turn on screen changes above it, but never undoes a jump", () => {
  let report: ResizeObserverCallback = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        report = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // The turn starts at the top of the content; the row sits below `above` px of folding notes.
  let above = 500;
  let height = 2000;
  const row = document.createElement("div");
  turn.append(row);
  vi.spyOn(host, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 500, 400));
  vi.spyOn(turn, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, -host.scrollTop, 500, height),
  );
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, above - host.scrollTop, 500, 100),
  );
  Object.defineProperty(host, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(host, "scrollHeight", { configurable: true, get: () => height });
  host.scrollTop = 480;
  const rows = { firstVisibleRow: () => row };
  const Reader = () => {
    useTurnScrollAnchor(host, true, { current: false }, () => {}, rows);
    return null;
  };
  act(() => root.unmount());
  root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Reader)));
  const resized = () =>
    report(
      [
        {
          target: turn,
          contentRect: new DOMRect(0, 0, 500, height),
          borderBoxSize: [{ inlineSize: 500, blockSize: height }],
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    );
  resized();

  above = 300;
  height = 1800;
  resized();
  expect(host.scrollTop).toBe(280);

  // Something else moved the view in the same frame: that is where the reader wants to be.
  host.scrollTop = 900;
  above = 200;
  height = 1700;
  resized();
  expect(host.scrollTop).toBe(900);
});
