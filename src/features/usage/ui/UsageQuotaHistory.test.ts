// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const { history, historyState } = vi.hoisted(() => ({
  history: [] as Record<string, unknown>[],
  historyState: { value: "ready" },
}));
const prefs = vi.hoisted(() => ({ remaining: false }));
vi.mock("../../providers/model/rateLimitHistory", () => ({
  useRateLimitHistory: () => ({ samples: history, state: historyState.value }),
}));
vi.mock("../../settings/model/displayPrefs", () => ({
  useShowRemainingUsage: () => prefs.remaining,
}));
import { QuotaHistory } from "./UsageQuotaHistory";
const at = (s: string) => Date.parse(s);
// The table mounts only while its disclosure is open; open it the way a native toggle does.
const openTable = (host: HTMLElement) =>
  act(async () => {
    const details = host.querySelector("details")!;
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
it("shows distinct accounts together by default and obeys provider/account filters", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.splice(
    0,
    history.length,
    { at: 100, account: "codex:default", kind: "session", used: 10, minutes: 300, resetsAt: null },
    { at: 100, account: "claude:work", kind: "session", used: 80, minutes: 300, resetsAt: null },
    { at: 300, account: "claude:work", kind: "session", used: 99, minutes: 300, resetsAt: null },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const accounts = [
    { id: "default", provider: "codex" as const, label: "Personal", color: "pink" as const },
    { id: "work", provider: "claude" as const, label: "Work", color: "teal" as const },
    { id: "empty", provider: "claude" as const, label: "Unused" },
    { id: "default", provider: "antigravity" as const, label: "Default account" },
  ];
  const render = (provider: string[] = [], account: string[] = []) =>
    act(async () =>
      root.render(
        createElement(QuotaHistory, {
          window: { start: 0, end: 200 },
          filters: {
            provider,
            account,
            accountKind: [],
            actorKind: [],
            project: [],
            model: [],
            group: [],
            machine: [],
          },
          accounts,
        }),
      ),
    );
  try {
    await render();
    // The page's Filters own the account choice; the panel has no second one.
    expect(host.textContent).not.toContain("All accounts");
    expect(host.querySelectorAll(".usage-quota-point")).toHaveLength(2);
    const legend = () =>
      [...host.querySelectorAll(".usage-quota-legend-item")].map(
        (node) =>
          `${node.children[1].textContent}${node.querySelector(".usage-quota-legend-value")!.textContent}`,
      );
    expect(legend()).toEqual([
      "Codex, Personal10%",
      "Claude Code, Work80%",
      "Claude Code, UnusedNo records",
      "Antigravity, Default accountNo records",
    ]);
    // The legend follows the page's remaining/used switch, as the account rows do.
    prefs.remaining = true;
    await render();
    expect(legend()).toEqual([
      "Codex, Personal90%",
      "Claude Code, Work20%",
      "Claude Code, UnusedNo records",
      "Antigravity, Default accountNo records",
    ]);
    prefs.remaining = false;
    await render();
    await openTable(host);
    expect(
      new Set(
        [...host.querySelectorAll("tbody tr")].map((row) =>
          row.getAttribute("data-row-key")?.replace(/^codex:default:session:/, ""),
        ),
      ).size,
    ).toBe(2);
    expect(host.querySelector("tbody")?.textContent).toContain("Claude Code, Work");
    await render(["claude"]);
    expect(host.querySelectorAll(".usage-quota-point")).toHaveLength(1);
    expect(host.textContent).not.toContain("Codex, Personal");
    await render([], ["codex:default"]);
    expect(host.querySelectorAll(".usage-quota-point")).toHaveLength(1);
    expect(host.querySelector("tbody")?.textContent).toContain("Codex, Personal");
    history.push({
      at: 150,
      account: "antigravity:default",
      kind: "session",
      used: 35,
      minutes: 300,
      resetsAt: null,
    });
    await render(["antigravity"], ["antigravity:default"]);
    expect(legend()).toEqual(["Antigravity, Default account35%"]);
    expect(host.querySelector("tbody")?.textContent).toContain("Antigravity, Default account");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("mounts the history table only while its disclosure is open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.splice(0, history.length, {
    at: 100,
    account: "codex:default",
    kind: "session",
    used: 10,
    minutes: 300,
    resetsAt: null,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(QuotaHistory, {
          window: { start: 0, end: 200 },
          filters: {
            provider: [],
            account: [],
            accountKind: [],
            actorKind: [],
            project: [],
            model: [],
            group: [],
            machine: [],
          },
          accounts: [{ id: "default", provider: "codex", label: "Default", color: "pink" }],
        }),
      ),
    );
    const details = host.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(host.querySelector("tbody")).toBeNull();
    await openTable(host);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(host.querySelector("tbody")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("sorts Time and Reset chronologically over year boundaries, with missing resets last", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = at("2025-12-31T12:00:00Z"),
    recent = at("2026-01-01T12:00:00Z");
  history.splice(
    0,
    history.length,
    {
      at: old,
      account: "codex:default",
      kind: "session",
      used: 10,
      minutes: 300,
      resetsAt: recent,
    },
    {
      at: recent,
      account: "codex:default",
      kind: "session",
      used: 20,
      minutes: 300,
      resetsAt: old,
    },
    {
      at: recent + 1000,
      account: "codex:default",
      kind: "session",
      used: 30,
      minutes: 300,
      resetsAt: null,
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(QuotaHistory, {
          window: { start: old - 1000, end: recent + 2000 },
          filters: {
            provider: [],
            account: [],
            accountKind: [],
            actorKind: [],
            project: [],
            model: [],
            group: [],
            machine: [],
          },
          accounts: [{ id: "default", provider: "codex", label: "Default", color: "pink" }],
        }),
      ),
    );
    await openTable(host);
    const order = () =>
      [...host.querySelectorAll("tbody tr")].map((row) =>
        row.getAttribute("data-row-key")?.replace(/^codex:default:session:/, ""),
      );
    const sort = async (label: string) => {
      const button = [...host.querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === `Sort by ${label}`,
      )!;
      expect(button).toBeTruthy();
      await act(async () => button.click());
    };
    await sort("Time");
    expect(order()).toEqual([String(old), String(recent), String(recent + 1000)]);
    await sort("Time");
    expect(order()).toEqual([String(recent + 1000), String(recent), String(old)]);
    await sort("Reset");
    expect(order()).toEqual([String(recent), String(old), String(recent + 1000)]);
    await sort("Reset");
    expect(order()).toEqual([String(old), String(recent), String(recent + 1000)]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it.each([
  ["unavailable", "bycoda on this computer does not keep limit history yet"],
  ["error", "Limit history could not be read"],
  ["loading", "Limit history"],
  ["ready", "No limit history yet"],
])("tells a %s history apart from an empty one", async (state, message) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.splice(0, history.length);
  historyState.value = state;
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(QuotaHistory, {
          window: { start: 0, end: 200 },
          filters: {
            provider: [],
            account: [],
            accountKind: [],
            actorKind: [],
            project: [],
            model: [],
            group: [],
            machine: [],
          },
          accounts: [{ id: "work", provider: "claude" as const, label: "Work" }],
          // Without any reading there is nothing for a date range or a chart type to change.
          rangeControls: createElement("button", null, "Range control"),
        }),
      ),
    );
    expect(host.textContent).toContain(message);
    expect(host.textContent).not.toContain("Range control");
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    // No per-account "No records" rows repeat or contradict that state.
    expect(host.querySelector(".usage-quota-legend-item")).toBeNull();
  } finally {
    historyState.value = "ready";
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("bounds plot nodes for thousands of samples while the review table and count keep the data", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom has no layout: give the windowed table a viewport and row heights.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 40 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  history.splice(
    0,
    history.length,
    ...Array.from({ length: 5000 }, (_, i) => ({
      at: i,
      account: "codex:default",
      kind: "session",
      used: i % 100,
      minutes: 300,
      resetsAt: null,
    })),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(QuotaHistory, {
          window: { start: 0, end: 5000 },
          filters: {
            provider: [],
            account: [],
            accountKind: [],
            actorKind: [],
            project: [],
            model: [],
            group: [],
            machine: [],
          },
          accounts: [{ id: "default", provider: "codex", label: "Default", color: "pink" }],
        }),
      ),
    );
    expect(host.querySelectorAll(".usage-quota-point").length).toBeLessThanOrEqual(180);
    expect(host.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain("5000");
    // The 100 retained rows stay in the data; the table mounts only the visible window,
    // and only while its disclosure is open (#1204).
    await openTable(host);
    const mountedRows = host.querySelectorAll("tbody tr").length;
    expect(mountedRows).toBeGreaterThan(0);
    expect(mountedRows).toBeLessThan(100);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
