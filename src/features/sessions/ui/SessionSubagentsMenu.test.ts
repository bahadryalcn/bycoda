// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DockAgent } from "../model/activityDock";
import { SessionSubagentsMenu } from "./SessionSubagentsMenu";
import { SubagentAvatarStack } from "./SubagentAvatarStack";

const grouping = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../model/activityDock", async (original) => {
  const actual = await original<typeof import("../model/activityDock")>();
  return {
    ...actual,
    groupDockAgents(...args: Parameters<typeof actual.groupDockAgents>) {
      grouping.calls++;
      return actual.groupDockAgents(...args);
    },
  };
});

let container: HTMLDivElement;
let root: Root;

const row = (blockId: string, status: DockAgent["status"]): DockAgent => ({
  blockId,
  name: `Agent ${blockId}`,
  kind: "agent",
  status,
  model: "Sonnet",
  detail: "",
  startedAt: 1_000,
  endedAt: 66_000,
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(agents: DockAgent[], onOpen = vi.fn()) {
  act(() => root.render(createElement(SessionSubagentsMenu, { agents, onOpen })));
  return onOpen;
}

describe("SessionSubagentsMenu", () => {
  it("orders and groups the runs only while its list is open", () => {
    grouping.calls = 0;
    render([row("a", "done"), row("b", "running")]);
    expect(grouping.calls).toBe(0);
    act(() => container.querySelector<HTMLElement>("[data-composer-subagents-trigger]")!.click());
    expect(
      [...container.querySelectorAll("[data-dock-agent]")].map((item) =>
        item.getAttribute("data-dock-agent"),
      ),
    ).toEqual(["b", "a"]);
  });

  it("picks the few avatars it shows without sorting every run", () => {
    let reads = 0;
    const agents = Array.from({ length: 50 }, (_, index) => ({
      blockId: String(index),
      harness: "claude" as const,
      model: "Sonnet",
      get status(): DockAgent["status"] {
        reads++;
        return index === 40 || index === 45 ? "running" : "done";
      },
    }));
    act(() => root.render(createElement(SubagentAvatarStack, { agents })));
    expect(reads).toBeLessThan(60);
    expect(
      [...container.querySelectorAll("[data-avatar-stack-item]")].map((item) =>
        item.getAttribute("data-avatar-stack-item"),
      ),
    ).toEqual(["active", "active", "silent"]);
    expect(container.querySelector("[data-avatar-stack-overflow]")?.textContent).toBe("+47");
  });

  it("renders nothing without subagents", () => {
    render([]);
    expect(container.querySelector("[data-composer-subagents-trigger]")).toBeNull();
  });

  it("shows active avatars in color, finished avatars in silent monochrome, and overflow count", () => {
    render([
      { ...row("a", "running"), harness: "claude" },
      { ...row("b", "done"), harness: "codex" },
      { ...row("c", "done"), harness: "antigravity" },
      { ...row("d", "done"), harness: "grok" },
      { ...row("e", "done"), harness: "claude" },
    ]);
    const trigger = container.querySelector("[data-composer-subagents-trigger]");
    expect(trigger?.getAttribute("aria-label")).toContain("1 running of 5");
    expect(trigger?.querySelectorAll('[data-avatar-stack-item="active"]')).toHaveLength(1);
    expect(trigger?.querySelectorAll('[data-avatar-stack-item="silent"]')).toHaveLength(2);
    expect(trigger?.querySelector("[data-avatar-stack-overflow]")?.textContent).toBe("+2");
  });

  it("opens the standard docked list and selecting a row calls the open handler", () => {
    const onOpen = render([row("a", "done"), row("b", "failed")]);
    const trigger = container.querySelector<HTMLElement>("[data-composer-subagents-trigger]")!;
    act(() => trigger.click());
    const items = [...container.querySelectorAll<HTMLElement>("[data-dock-agent]")];
    expect(items).toHaveLength(2);
    act(() => items[1].click());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ blockId: "b" }));
  });

  it("shows model identity, duration and provider icon in the standard dock row", () => {
    render([{ ...row("a", "done"), harness: "claude" }]);
    act(() => container.querySelector<HTMLElement>("[data-composer-subagents-trigger]")!.click());
    const item = container.querySelector('[data-dock-agent="a"]');
    expect(item?.getAttribute("aria-label")).toContain("Agent a");
    expect(item?.getAttribute("aria-label")).toContain("Done");
    expect(item?.textContent).toContain("Sonnet");
    expect(item?.textContent).toContain("1m 5s");
    expect(item?.querySelector('img[alt=""]')).not.toBeNull();
  });
});
