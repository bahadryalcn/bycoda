// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContextMeter } from "./ContextMeter";
import type { Block } from "../model/session";

const names = vi.hoisted(() => ({ reads: 0 }));
vi.mock("../model/transcriptActivity", async (original) => {
  const actual = await original<typeof import("../model/transcriptActivity")>();
  return {
    ...actual,
    subagentName(block: Parameters<typeof actual.subagentName>[0]) {
      names.reads++;
      return actual.subagentName(block);
    },
  };
});

let container: HTMLDivElement;
let root: Root;
const usage = { used: 231_000, window: 1_000_000 };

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

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function agent(id: string, name: string, used?: number): Block {
  return {
    id,
    role: "tool",
    text: "Agent",
    tool: {
      callId: id,
      kind: "agent",
      title: "Agent",
      status: "completed",
      ...(used === undefined ? {} : { agentContext: { used } }),
    },
    agentRun: { name, steps: [] },
  };
}

it("shows each subagent's latest context across turns without counting commands or duplicates", async () => {
  const blocks: Block[] = [
    agent("a", "Review", 12_000),
    { id: "next", role: "user", text: "Continue" },
    agent("b", "Research", 0),
    agent("c", "Pending measurement"),
    { id: "command", role: "tool", text: "shell", tool: { kind: "shell", title: "shell" } },
    { ...agent("a", "Review", 24_000), id: "a-update" },
  ];
  await act(async () => root.render(createElement(ContextMeter, { usage, contextBlocks: blocks })));
  await act(async () => container.querySelector("button")!.click());
  const rows = () => [...dialog()!.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows()).toEqual([
    "Review24K tokens",
    "Research0 tokens",
    "Pending measurementUnavailable",
  ]);
  expect(dialog()!.textContent).toContain("Subagents, 3");
  expect(dialog()!.querySelector('[role="meter"]')!.getAttribute("aria-valuenow")).toBe("23");
  await act(async () =>
    root.render(
      createElement(ContextMeter, { usage, contextBlocks: [agent("a", "Review", 8_000)] }),
    ),
  );
  expect(rows()).toEqual(["Review8K tokens"]);
});

it("keeps subagent readings accessible when parent usage is unknown and rejects invalid readings", async () => {
  await act(async () =>
    root.render(
      createElement(ContextMeter, {
        contextBlocks: [agent("a", "Review", 1234), agent("b", "Invalid", Number.NaN)],
      }),
    ),
  );
  await act(async () => container.querySelector("button")!.click());
  expect(dialog()!.textContent).toContain("Review1.2K tokens");
  expect(dialog()!.textContent).toContain("InvalidUnavailable");
  expect(dialog()!.querySelector('[role="meter"]')).toBeNull();
  expect(container.querySelector("button")!.getAttribute("aria-label")).toContain("Unknown");
});

it("uses each child's reported capacity for its percentage and never the parent's capacity", async () => {
  const child = agent("a", "Review", 40_000);
  child.tool!.agentContext = { used: 40_000, window: 200_000 };
  await act(async () =>
    root.render(
      createElement(ContextMeter, {
        usage,
        contextBlocks: [child, agent("b", "Research", 40_000)],
      }),
    ),
  );
  await act(async () => container.querySelector("button")!.click());
  expect([...dialog()!.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
    "Review20%40K / 200K tokens",
    "Research40K tokens",
  ]);
});

it("shows usage without a compact capability and supports click, Escape and focus return", async () => {
  await act(async () => root.render(createElement(ContextMeter, { usage })));
  const trigger = container.querySelector("button")!;
  expect(trigger.getAttribute("aria-label")).toContain("23%");
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(dialog()?.textContent).toContain("231K / 1M");
  expect(dialog()?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("23");
  expect(dialog()?.querySelector(".context-meter-actions button")).toBeNull();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("keeps the hover panel reachable across the portal gap and compacts once", async () => {
  vi.useFakeTimers();
  const onCompact = vi.fn();
  await act(async () => root.render(createElement(ContextMeter, { usage, onCompact })));
  const trigger = container.querySelector("button")!;
  const card = () => document.querySelector<HTMLElement>("[data-hover-card]");
  await act(async () => {
    trigger.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(450);
  });
  expect(card()).not.toBeNull();
  await act(async () => {
    trigger.dispatchEvent(new Event("pointerout", { bubbles: true }));
    vi.advanceTimersByTime(100);
    card()!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(250);
  });
  expect(card()).not.toBeNull();
  await act(async () =>
    card()!.querySelector<HTMLButtonElement>(".context-meter-actions button")!.click(),
  );
  expect(onCompact).toHaveBeenCalledTimes(1);
  expect(card()).toBeNull();
});

it("explains why compact is unavailable and preserves cost and API duration", async () => {
  const onCompact = vi.fn();
  await act(async () =>
    root.render(
      createElement(ContextMeter, {
        usage,
        onCompact,
        compactDisabled: true,
        sessionUsage: {
          costUsd: 1.8,
          apiMs: 290_000,
          lastProcessCostUsd: 1.8,
          lastProcessApiMs: 290_000,
        },
      }),
    ),
  );
  await act(async () => container.querySelector("button")!.click());
  expect(dialog()?.textContent).toContain("$1.80");
  expect(dialog()?.textContent).toContain("4m 50s");
  const compact = dialog()!.querySelector<HTMLButtonElement>(".context-meter-actions button")!;
  expect(compact.getAttribute("aria-disabled")).toBe("true");
  expect(compact.getAttribute("aria-description")).toBe("Wait for the current operation to finish");
  await act(async () => compact.click());
  expect(onCompact).not.toHaveBeenCalled();
});

it("distinguishes confirmed empty context from unknown usage", async () => {
  await act(async () => root.render(createElement(ContextMeter, { empty: true })));
  expect(container.querySelector("[aria-label]")!.getAttribute("aria-label")).toContain("0%");

  await act(async () => root.render(createElement(ContextMeter, { working: true })));
  const trigger = container.querySelector("button")!;
  expect(trigger.getAttribute("aria-label")).toContain("Unknown");
  expect(trigger.getAttribute("aria-label")).toContain("Unavailable");
  expect(trigger.querySelector("[aria-valuenow]")).toBeNull();
  await act(async () => trigger.click());
  expect(dialog()?.textContent).toContain("Unknown");

  await act(async () =>
    root.render(createElement(ContextMeter, { working: true, usage: { used: 123 } })),
  );
  expect(container.querySelector("button")).toBe(trigger);
  expect(dialog()?.textContent).toContain("123 tokens");
  expect(dialog()?.querySelector('[role="meter"]')).toBeNull();

  await act(async () => root.render(createElement(ContextMeter, { usage })));
  expect(dialog()?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("23");
});

it("keeps the signal icon uncluttered and exposes completed TPS, context and compact in its panel", async () => {
  const onCompact = vi.fn();
  await act(async () =>
    root.render(
      createElement(ContextMeter, {
        usage,
        onCompact,
        contextBlocks: [
          {
            id: "turn",
            role: "user",
            text: "hello",
            durationMs: 4000,
            turnMetrics: { outputTokens: 200 },
          },
        ],
      }),
    ),
  );
  const trigger = container.querySelector("button")!;
  expect(trigger.textContent).toBe("");
  expect(trigger.getAttribute("aria-label")).toContain("23%");
  expect(trigger.getAttribute("aria-label")).toContain("50.0 TPS");
  expect(trigger.querySelector("[data-speed-fill]")!.getAttribute("data-speed-fill")).toBe("0.75");
  await act(async () => trigger.click());
  expect(dialog()!.textContent).toContain("50.0 TPS");
  expect(dialog()!.textContent).not.toContain("output tokens");
  expect(dialog()!.textContent).not.toContain("Speed scale");
  expect(dialog()!.textContent).not.toContain("Zero or unavailable");
  expect(dialog()!.querySelector('[role="img"][aria-label="Help"]')).not.toBeNull();
  expect(dialog()!.querySelector("button[aria-controls]")).toBeNull();
  await act(async () =>
    [...dialog()!.querySelectorAll("button")]
      .find((button) => button.textContent === "Compact now")!
      .click(),
  );
  expect(onCompact).toHaveBeenCalledTimes(1);
});

it("changes bolt fill with the completed speed while keeping context independent", async () => {
  for (const [tps, fill] of [
    [5, 0.25],
    [20, 0.5],
    [40, 0.75],
    [80, 1],
    [0, 0],
  ]) {
    await act(async () =>
      root.render(
        createElement(ContextMeter, {
          usage,
          contextBlocks: [
            {
              id: "turn",
              role: "user",
              text: "hello",
              durationMs: 1000,
              turnMetrics: { outputTokens: tps },
            },
          ],
        }),
      ),
    );
    const trigger = container.querySelector("button")!;
    expect(trigger.getAttribute("aria-label")).toContain("23%");
    expect(trigger.querySelector("[data-speed-fill]")!.getAttribute("data-speed-fill")).toBe(
      String(fill),
    );
  }
});

it("animates only the HTML pulse box around the bolt SVG, and only while working", async () => {
  await act(async () => root.render(createElement(ContextMeter, { usage, working: true })));
  const frame = container.querySelector(".context-signal-frame")!;
  expect(frame.getAttribute("data-working")).toBe("true");
  const pulse = frame.querySelector("span.context-speed-pulse")!;
  expect(pulse.querySelector(":scope > svg.context-speed-bolt")).not.toBeNull();
  // The signal ring keeps its own fill contract.
  expect(
    container.querySelector("[data-speed-fill]")!.getAttribute("data-speed-fill"),
  ).not.toBeNull();

  await act(async () => root.render(createElement(ContextMeter, { usage, working: false })));
  expect(container.querySelector(".context-signal-frame")!.hasAttribute("data-working")).toBe(
    false,
  );
  // At rest the ring is bare and keeps its working size, so the composer row never shifts.
  expect(container.querySelector(".context-speed-pulse")).toBeNull();
  expect(container.querySelector(".context-signal")!.getAttribute("data-size")).toBe("md");
});

it("shows the percentage in the meter's tone only from the warning ratio", async () => {
  const trigger = () => container.querySelector("button")!;
  for (const [used, text, tone] of [
    [74, "", "neutral"],
    [75, "75%", "warning"],
    [90, "90%", "danger"],
  ] as const) {
    await act(async () =>
      root.render(createElement(ContextMeter, { usage: { used, window: 100 } })),
    );
    expect(trigger().textContent).toBe(text);
    expect(trigger().getAttribute("data-button-tone")).toBe(tone);
    expect(trigger().getAttribute("aria-label")).toContain(`Context usage: ${used}%`);
  }
});

it("reads the subagents only while its panel shows, and then the current ones", async () => {
  const render = (contextBlocks: Block[]) =>
    act(async () => root.render(createElement(ContextMeter, { usage, contextBlocks })));
  names.reads = 0;
  await render([agent("a", "Review", 1000)]);
  await render([agent("a", "Review", 2000), agent("b", "Research", 3000)]);
  expect(names.reads).toBe(0);
  await act(async () => container.querySelector("button")!.click());
  expect(dialog()!.textContent).toContain("Subagents, 2");
  expect(dialog()!.textContent).toContain("Review2K tokens");
});

it("still shows the ring for an empty conversation that has a subagent", async () => {
  await act(async () =>
    root.render(
      createElement(ContextMeter, { empty: true, contextBlocks: [agent("a", "Review", 1000)] }),
    ),
  );
  expect(container.querySelector("button")).not.toBeNull();
});
