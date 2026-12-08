// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

let container: HTMLDivElement;
let root: Root;
let observers: Array<{
  targets: Element[];
  resize: (entries?: unknown[]) => void;
}>;

beforeEach(() => {
  observers = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      targets: Element[] = [];
      constructor(readonly resize: (entries?: unknown[]) => void) {
        observers.push(this);
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      unobserve(target: Element) {
        this.targets = this.targets.filter((item) => item !== target);
      }
      disconnect() {
        this.targets = [];
      }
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

describe("subagent click behavior", () => {
  it("opens the subagent view directly instead of expanding an inline scroll window inside chat", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Investigate auth" },
      {
        id: "spawn",
        role: "tool",
        text: "Auth review",
        tool: { callId: "spawn", kind: "agent", status: "in_progress" },
        agentRun: {
          name: "Auth review",
          steps: [
            { id: "intro", kind: "message", text: "Inspecting files." },
            ...Array.from({ length: 8 }, (_, index) => ({
              id: `step-${index}`,
              kind: "tool" as const,
              text: `Read file-${index}.ts`,
              toolKind: "read",
              status: "completed",
            })),
          ],
        },
      },
    ];
    const opened: string[] = [];
    const onView = (event: Event) => opened.push(String((event as CustomEvent).detail ?? ""));
    window.addEventListener("bycoda:view-subagent", onView);
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    const button = container.querySelector<HTMLButtonElement>("button[data-subagent-open]");
    expect(button).not.toBeNull();
    act(() => button!.click());
    window.removeEventListener("bycoda:view-subagent", onView);
    expect(opened).toEqual(["spawn"]);
    expect(container.querySelector(".zen-phase-live")).toBeNull();
    expect(container.querySelector("[data-subagent-trail]")).toBeNull();
  });
});

describe("transcript scrolling", () => {
  it.each(["growth", "fold then growth"])(
    "keeps following when %s queues a scroll before the resize observer",
    (change) => {
      act(() =>
        root.render(
          createElement(AgentTranscript, {
            blocks: [{ id: "user", role: "user", text: "Keep working" }],
            busy: true,
          }),
        ),
      );
      const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
      let height = 3000;
      let top = 0;
      Object.defineProperties(scroller, {
        scrollHeight: { get: () => height },
        clientHeight: { get: () => 400 },
        scrollTop: {
          get: () => top,
          set: (value: number) => {
            top = Math.max(0, Math.min(value, height - 400));
          },
        },
      });
      const observer = observers.find((item) => item.targets.includes(scroller))!;
      act(() => observer.resize());
      expect(top).toBe(2600);
      act(() => scroller.dispatchEvent(new Event("scroll")));
      if (change === "fold then growth") {
        height = 1000;
        top = 600; // The browser clamps the offset when the work folds.
        act(() => scroller.dispatchEvent(new Event("scroll")));
        act(() => observer.resize());
      }
      height += 800;
      // Layout can queue scroll before ResizeObserver has pinned the new end.
      act(() => scroller.dispatchEvent(new Event("scroll")));
      act(() => observer.resize());
      expect(top).toBe(height - 400);
      height += 100;
      act(() => observer.resize());
      expect(top).toBe(height - 400);
    },
  );

  it("pauses following for an upward scrollbar or keyboard scroll", () => {
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "user", role: "user", text: "Keep working" }],
          busy: true,
        }),
      ),
    );
    const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
    let height = 3000;
    let top = 0;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => 400 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height - 400));
        },
      },
    });
    const observer = observers.find((item) => item.targets.includes(scroller))!;
    act(() => observer.resize());
    // No wheel event: scrollbar, touch or keyboard navigation, which a browser
    // always precedes with its pointer, touch or key input.
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" })));
    top -= 4;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    const readingTop = top;
    height += 800;
    act(() => observer.resize());
    expect(top).toBe(readingTop);
    top = height - 400;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    height += 100;
    act(() => observer.resize());
    expect(top).toBe(height - 400);
  });

  it("lets a wheel up inside the bottom margin leave a streaming reply", () => {
    const blocks = (text: string): Block[] => [
      { id: "user", role: "user", text: "Explain auth" },
      { id: "reply", role: "assistant", text },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks: blocks("One"), busy: true })));
    const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
    let height = 1000;
    let top = 0;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => 400 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height - 400));
        },
      },
    });
    const observer = observers.find((item) => item.targets.includes(scroller))!;
    act(() => observer.resize());
    expect(top).toBe(600);

    // A trackpad's first ticks move only a few pixels.
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4 }));
      top = 596;
      scroller.dispatchEvent(new Event("scroll"));
    });
    // A queued layout scroll inside the bottom margin must not re-enable
    // following while the reader is still moving away.
    height = 1008;
    act(() => observer.resize());
    act(() => scroller.dispatchEvent(new Event("scroll")));
    height = 1012;
    act(() => observer.resize());
    expect(top).toBe(596);
    height = 1040;
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: blocks("One\n\nTwo"),
          busy: true,
        }),
      ),
    );
    act(() => observer.resize());
    expect(top).toBe(596);

    // Scrolling back down to the end follows the stream again.
    act(() => {
      top = 640;
      scroller.dispatchEvent(new Event("scroll"));
    });
    height = 1080;
    act(() => observer.resize());
    expect(top).toBe(680);
  });

  it("holds the reader's place when a turn above the view lays out", () => {
    const blocks: Block[] = Array.from({ length: 3 }, (_, index) => [
      { id: `user-${index}`, role: "user" as const, text: `Question ${index}` },
      { id: `reply-${index}`, role: "assistant" as const, text: "Answer" },
    ]).flat();
    act(() => root.render(createElement(AgentTranscript, { blocks })));
    const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
    let height = 3000;
    let top = 0;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => 400 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height - 400));
        },
      },
    });
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
      top = 1000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const [above, reading] = scroller.querySelectorAll(".transcript-turn");
    const observer = observers.find((item) => item.targets.includes(above))!;
    expect(observer).toBeDefined();
    above.getBoundingClientRect = () => ({ top: -800 }) as DOMRect;
    let readingTop = -100;
    reading.getBoundingClientRect = () => ({ top: readingTop }) as DOMRect;
    const size = (target: Element, blockSize: number) => ({
      target,
      borderBoxSize: [{ blockSize }],
      contentRect: { height: blockSize },
    });
    // Off-screen turns report their placeholder size first.
    act(() => observer.resize([size(above, 240), size(reading, 240)]));
    expect(top).toBe(1000);

    // Scrolling up lays them out. Only the turn wholly above the view moves
    // the reader; the one on screen grows below where they are reading.
    height = 4420;
    readingTop += 900 - 240;
    act(() => observer.resize([size(above, 900), size(reading, 1000)]));
    expect(top).toBe(1660);
  });
});
it("anchors multiple turns using their position before the resize batch", () => {
  const blocks: Block[] = Array.from({ length: 3 }, (_, index) => [
    { id: `user-${index}`, role: "user" as const, text: `Question ${index}` },
    { id: `reply-${index}`, role: "assistant" as const, text: "Answer" },
  ]).flat();
  act(() => root.render(createElement(AgentTranscript, { blocks })));
  const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
  let top = 1000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => 4000 },
    clientHeight: { get: () => 400 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    },
  });
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    scroller.dispatchEvent(new Event("scroll"));
  });
  const [first, second] = scroller.querySelectorAll(".transcript-turn");
  const observer = observers.find((item) => item.targets.includes(first))!;
  const size = (target: Element, blockSize: number) => ({
    target,
    borderBoxSize: [{ blockSize }],
    contentRect: { height: blockSize },
  });
  act(() => observer.resize([size(first, 240), size(second, 240)]));
  first.getBoundingClientRect = () => ({ top: -1000 }) as DOMRect;
  // Before layout this turn ended at -510. Growing the first turn by
  // 660 pushes its new top to -90, though it was wholly above the view.
  second.getBoundingClientRect = () => ({ top: -90 }) as DOMRect;
  // ResizeObserver entries need not be in DOM order.
  act(() => observer.resize([size(second, 500), size(first, 900)]));
  expect(top).toBe(1920);
});

function mountScroller() {
  const blocks: Block[] = [
    { id: "user", role: "user", text: "Explain auth" },
    { id: "reply", role: "assistant", text: "One", streaming: true },
  ];
  act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
  const scroller = container.querySelector<HTMLDivElement>(".agent-transcript")!;
  const geometry = { height: 1000, viewport: 400, top: 0 };
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => geometry.height },
    clientHeight: { get: () => geometry.viewport },
    scrollTop: {
      get: () => geometry.top,
      set: (value: number) => {
        geometry.top = Math.max(0, Math.min(value, geometry.height - geometry.viewport));
      },
    },
  });
  const observer = observers.find((item) => item.targets.includes(scroller))!;
  act(() => observer.resize());
  expect(geometry.top).toBe(600);
  return { scroller, geometry, observer };
}

it.each(["wheel", "keyboard", "touch"])(
  "keeps following after a recent upward gesture returns to the end, but respects fresh %s input",
  (gesture) => {
    let now = 1000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const { scroller, geometry, observer } = mountScroller();
      act(() => {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -400 }));
        geometry.top = 200;
        scroller.dispatchEvent(new Event("scroll"));
      });
      geometry.height = 2000;
      act(() => observer.resize());
      expect(geometry.top).toBe(200);
      now = 1100;
      act(() => {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 20000 }));
        geometry.top = 1600;
        scroller.dispatchEvent(new Event("scroll"));
      });
      geometry.height = 2100;
      now = 1120;
      act(() => observer.resize());
      expect(geometry.top).toBe(1700);
      // An off-thread browser scroll replays an older programmatic bottom.
      // The preceding upward input is still inside its 1000ms window.
      now = 1140;
      geometry.top = 1600;
      act(() => scroller.dispatchEvent(new Event("scroll")));
      geometry.height = 2200;
      act(() => observer.resize());
      expect(geometry.top).toBe(1800);

      // A new real reader action still outranks automatic bottom following.
      now = 1160;
      act(() => {
        if (gesture === "wheel") scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4 }));
        else if (gesture === "keyboard")
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
        else scroller.dispatchEvent(new Event("touchstart"));
        geometry.top = 1796;
        scroller.dispatchEvent(new Event("scroll"));
      });
      geometry.height = 2300;
      act(() => observer.resize());
      expect(geometry.top).toBe(1796);
    } finally {
      clock.mockRestore();
    }
  },
);

it("keeps following when a slow streamed layout replays an older bottom offset", () => {
  let now = 1000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { scroller, geometry, observer } = mountScroller();
    geometry.height = 2000;
    act(() => observer.resize());
    expect(geometry.top).toBe(1600);

    // The reader stays at the end while a later streamed layout takes time.
    now = 2600;
    geometry.height = 2100;
    act(() => observer.resize());
    expect(geometry.top).toBe(1700);
    now = 2620;
    geometry.top = 1600;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    geometry.height = 2200;
    act(() => observer.resize());
    expect(geometry.top).toBe(1800);

    // Once following has settled, a new upward scroll must still be honored.
    now = 4000;
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" })));
    geometry.top = 1790;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    geometry.height = 2300;
    act(() => observer.resize());
    expect(geometry.top).toBe(1790);
  } finally {
    clock.mockRestore();
  }
});

it.each([1600, 300])("repins an input-free upward offset of %s after idle", (offset) => {
  let now = 1000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { scroller, geometry, observer } = mountScroller();
    geometry.height = 2000;
    act(() => observer.resize());
    now = 32_000;
    geometry.height = 2100;
    act(() => observer.resize());
    now = 32_020;
    geometry.top = offset;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    expect(geometry.top).toBe(1700);
    expect(scroller.hasAttribute("data-jump-pill")).toBe(false);
    geometry.height = 2200;
    act(() => observer.resize());
    expect(geometry.top).toBe(1800);
  } finally {
    clock.mockRestore();
  }
});

it("does not resume paused history merely because a newer wheel points downward", () => {
  const { scroller, geometry, observer } = mountScroller();
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -400 }));
    geometry.top = 200;
    scroller.dispatchEvent(new Event("scroll"));
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    geometry.top = 300;
    scroller.dispatchEvent(new Event("scroll"));
  });
  geometry.height = 1100;
  act(() => observer.resize());
  expect(geometry.top).toBe(300);
});

it("keeps following when a queued scroll event lands after content grows", () => {
  const { scroller, geometry, observer } = mountScroller();
  // scrollTop was written by the previous pin, but its event can arrive
  // after Markdown has already grown the transcript again.
  geometry.height = 1100;
  act(() => scroller.dispatchEvent(new Event("scroll")));
  act(() => observer.resize());
  expect(geometry.top).toBe(700);
});

it("holds following until a directionless trackpad gesture resolves", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { scroller, geometry, observer } = mountScroller();
    act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 })));
    geometry.height = 1100;
    act(() => observer.resize());
    expect(geometry.top).toBe(600);
    act(() => vi.advanceTimersByTime(150));
    expect(geometry.top).toBe(700);
  } finally {
    vi.useRealTimers();
  }
});

it("does not snap back when a directionless gesture becomes an upward scroll", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { scroller, geometry, observer } = mountScroller();
    act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 })));
    geometry.height = 1100;
    act(() => observer.resize());
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4 }));
      geometry.top = 596;
      scroller.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(150);
    });
    expect(geometry.top).toBe(596);
  } finally {
    vi.useRealTimers();
  }
});

it("pauses following for a scrollbar move inside the bottom margin", () => {
  const { scroller, geometry, observer } = mountScroller();
  act(() => scroller.dispatchEvent(new Event("pointerdown")));
  geometry.top = 596;
  act(() => scroller.dispatchEvent(new Event("scroll")));
  geometry.height = 1100;
  act(() => observer.resize());
  expect(geometry.top).toBe(596);
});

it.each(["viewport grows", "content shrinks"])(
  "keeps following when the browser clamps to the bottom as %s",
  (change) => {
    const { scroller, geometry, observer } = mountScroller();
    if (change === "viewport grows") geometry.viewport = 440;
    else geometry.height = 960;
    // The browser adjusts the offset before ResizeObserver runs.
    geometry.top = 560;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    act(() => observer.resize());
    geometry.viewport = 400;
    geometry.height = 1000;
    act(() => observer.resize());
    expect(geometry.top).toBe(600);
  },
);

it("keeps following paused when a resize clamps a reader to the bottom", () => {
  const { scroller, geometry, observer } = mountScroller();
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4 }));
    geometry.top = 596;
    scroller.dispatchEvent(new Event("scroll"));
  });
  geometry.viewport = 440;
  geometry.top = 560;
  act(() => scroller.dispatchEvent(new Event("scroll")));
  act(() => observer.resize());
  geometry.viewport = 400;
  act(() => observer.resize());
  expect(geometry.top).toBe(560);
});

it("does not resume following when a paused wheel's queued pin event arrives", () => {
  const { scroller, geometry, observer } = mountScroller();
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4 }));
    // The browser has not applied the wheel yet. This event belongs to
    // the earlier programmatic pin and still reports the bottom.
    scroller.dispatchEvent(new Event("scroll"));
  });
  geometry.height = 1100;
  act(() => observer.resize());
  expect(geometry.top).toBe(600);
});

it("keeps following when a wheel gesture is consumed by a code scroller", () => {
  const { scroller, geometry, observer } = mountScroller();
  const code = document.createElement("pre");
  code.style.overflowY = "auto";
  Object.defineProperties(code, {
    scrollHeight: { value: 900 },
    clientHeight: { value: 200 },
    scrollTop: { value: 400, writable: true },
  });
  scroller.append(code);
  act(() => code.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true })));
  geometry.height = 1100;
  act(() => observer.resize());
  expect(geometry.top).toBe(700);

  // At the code's top the gesture reaches the transcript instead.
  code.scrollTop = 0;
  act(() => code.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true })));
  geometry.height = 1200;
  act(() => observer.resize());
  expect(geometry.top).toBe(700);
});

it("keeps jump-pill clearance on resize when paused inside the bottom margin", () => {
  const { scroller, geometry, observer } = mountScroller();
  expect(geometry.top).toBe(600);
  expect(scroller.hasAttribute("data-jump-pill")).toBe(false);

  // PromptOutline pauses follow with an upward wheel, adding the 32px jump-pill bottom padding,
  // then scrolls 18px into that clearance to align the last turn (14px from the padded end).
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    geometry.height = 1032;
    geometry.top = 618;
    scroller.dispatchEvent(new Event("scroll"));
  });
  expect(scroller.hasAttribute("data-jump-pill")).toBe(true);

  // The border-box ResizeObserver fires for the padding growth; removing data-jump-pill here
  // would shrink scrollHeight by 32px and clamp scrollTop back up off the aligned turn.
  act(() => observer.resize());
  expect(scroller.hasAttribute("data-jump-pill")).toBe(true);
});

describe("bounded activity and work-fold scroll windows", () => {
  it("bounds settled opened activity groups with Show more / Show less and wraps expanded work folds", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Check mobile files" },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `read-${index}`,
        role: "tool" as const,
        text: `Read /repo/file-${index}.ts`,
        tool: { callId: `read-${index}`, kind: "read" as const, status: "completed" as const },
      })),
      { id: "reply", role: "assistant", text: "All files checked." },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: false })));

    // Open the settled turn's outer work fold first.
    const foldToggle = container.querySelector<HTMLElement>('summary[aria-label="Show the work"]');
    expect(foldToggle).not.toBeNull();
    act(() => foldToggle!.click());
    expect(container.querySelector(".zen-fold-window")).not.toBeNull();

    // Open the settled inner activity phase group.
    const phaseSummary = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show the steps for"]',
    );
    expect(phaseSummary).not.toBeNull();
    act(() => phaseSummary!.click());

    expect(container.querySelector(".zen-phase-live")).not.toBeNull();
    const showMore = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Show more",
    );
    expect(showMore).toBeDefined();

    // Expanding in full removes the bounded phase window and offers Show less.
    act(() => showMore!.click());
    expect(container.querySelector(".zen-phase-live")).toBeNull();
    const showLess = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Show less",
    );
    expect(showLess).toBeDefined();

    // Collapsing back restores the bounded inner scroll window.
    act(() => showLess!.click());
    expect(container.querySelector(".zen-phase-live")).not.toBeNull();
  });
});
