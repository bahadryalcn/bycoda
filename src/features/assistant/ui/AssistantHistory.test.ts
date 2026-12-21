// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AssistantActivity,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";

vi.mock("../../../shared/i18n", () => ({
  dateTimeFormat: (locale: string, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options),
  formatDate: (value: number | Date, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", options).format(value),
  formatNumber: (value: number) => String(value),
  t: (key: string, params?: Record<string, unknown>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`)),
  useT: () => (key: string, params?: Record<string, unknown>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`)),
  useLocale: () => "en",
}));

vi.mock("./AssistantNotificationRecovery", () => ({
  AssistantNotificationRecovery: () =>
    createElement("div", { "data-testid": "notification-recovery" }),
}));

import { AssistantHistory, isHistoryProblem, matchesHistoryCategory } from "./AssistantHistory";
import { AssistantRoomContext, type AssistantRoom } from "./room/assistantRoomContext";
import { HistoryTab } from "./room/HistoryTab";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function entry(
  id: string,
  kind: string,
  summary: string,
  createdAt = Date.now() - 60_000,
): AssistantActivity {
  return {
    id,
    version: 1,
    kind,
    summary,
    createdAt,
    updatedAt: createdAt,
  };
}

function tab(name: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (node) => node.querySelector('[data-tab-part="label"]')?.textContent === name,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("maps every history category according to the activity kind contract", () => {
  for (const kind of [
    "job.problem",
    "job.unknown",
    "job.stalled",
    "action.failed",
    "action.unknown",
    "action.refused",
    "budget.exhausted",
  ]) {
    expect(isHistoryProblem(kind)).toBe(true);
    expect(matchesHistoryCategory(kind, "problems")).toBe(true);
  }
  expect(isHistoryProblem("job.started")).toBe(false);
  expect(matchesHistoryCategory("job.started", "jobs")).toBe(true);
  expect(matchesHistoryCategory("task.started", "jobs")).toBe(true);
  expect(matchesHistoryCategory("chief.woke", "jobs")).toBe(true);
  expect(matchesHistoryCategory("action.completed", "actions")).toBe(true);
  expect(matchesHistoryCategory("action.failed", "actions")).toBe(true);
  expect(matchesHistoryCategory("conversation.replied", "conversations")).toBe(true);
  expect(matchesHistoryCategory("memory.saved", "conversations")).toBe(true);
  expect(matchesHistoryCategory("profile.updated", "conversations")).toBe(true);
  expect(matchesHistoryCategory("memory.saved", "jobs")).toBe(false);
});

it("filters history entries across All, Problems, Jobs, Actions and Conversations tabs", async () => {
  const now = Date.now() - 60_000;
  const entries = [
    entry("e-prob-job", "job.problem", "Job crashed", now),
    entry("e-prob-budget", "budget.exhausted", "Budget reached", now - 1000),
    entry("e-job-task", "task.started", "Task kicked off", now - 2000),
    entry("e-job-chief", "chief.woke", "Supervisor checked in", now - 3000),
    entry("e-act-ok", "action.completed", "Action succeeded", now - 4000),
    entry("e-act-fail", "action.refused", "Action blocked", now - 5000),
    entry("e-conv-reply", "conversation.replied", "Replied to owner", now - 6000),
    entry("e-conv-mem", "memory.saved", "Remembered preference", now - 7000),
    entry("e-conv-prof", "profile.updated", "Updated work hours", now - 8000),
  ];

  await act(() =>
    root.render(
      createElement(AssistantHistory, {
        entries,
        filtered: false,
        showCategories: true,
        onJob: vi.fn(),
      }),
    ),
  );

  // All entries visible initially, and Problems tab displays the count badge (3 problems).
  expect(container.querySelectorAll("ol > li")).toHaveLength(9);
  const problemsTab = tab("Problems");
  expect(problemsTab?.querySelector('[data-tab-part="count"]')?.textContent).toBe("3");

  await act(() => problemsTab!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(3);
  expect(container.textContent).toContain("Job crashed");
  expect(container.textContent).toContain("Budget reached");
  expect(container.textContent).toContain("Action blocked");
  expect(container.textContent).not.toContain("Replied to owner");

  await act(() => tab("Jobs")!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(3);
  expect(container.textContent).toContain("Job crashed");
  expect(container.textContent).toContain("Task kicked off");
  expect(container.textContent).toContain("Supervisor checked in");
  // Problem badge persists while viewing another category tab.
  expect(tab("Problems")?.querySelector('[data-tab-part="count"]')?.textContent).toBe("3");

  await act(() => tab("Actions")!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(2);
  expect(container.textContent).toContain("Action succeeded");
  expect(container.textContent).toContain("Action blocked");

  await act(() => tab("Conversations")!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(3);
  expect(container.textContent).toContain("Replied to owner");
  expect(container.textContent).toContain("Remembered preference");
  expect(container.textContent).toContain("Updated work hours");

  await act(() => tab("All")!.click());
  expect(container.querySelectorAll("ol > li")).toHaveLength(9);
});

it("omits the Problems badge when there are no problem events and resets a filtered empty category", async () => {
  const onReset = vi.fn();
  await act(() =>
    root.render(
      createElement(AssistantHistory, {
        entries: [entry("e-1", "job.started", "Started cleanly")],
        filtered: false,
        showCategories: true,
        onReset,
        onJob: vi.fn(),
      }),
    ),
  );

  expect(tab("Problems")?.querySelector('[data-tab-part="count"]')).toBeNull();
  await act(() => tab("Problems")!.click());
  expect(container.textContent).toContain("No results");
  const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Clear filters",
  );
  expect(clearButton).toBeTruthy();
  await act(() => clearButton!.click());
  expect(onReset).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Started cleanly");
});

it("renders the 7-day trend chart with a dashed Problems series only when recent problems exist", async () => {
  const now = Date.now() - 60_000;
  await act(() =>
    root.render(
      createElement(AssistantHistory, {
        entries: [entry("e-1", "job.started", "Started cleanly", now)],
        trendEntries: [entry("e-1", "job.started", "Started cleanly", now)],
        filtered: false,
        showCategories: true,
        onJob: vi.fn(),
      }),
    ),
  );

  const chart = container.querySelector('figure[aria-label="Updates per day"]');
  expect(chart).toBeTruthy();
  expect(chart?.querySelector('[data-dashed="true"]')).toBeNull();

  // Adding a recent problem adds the dashed Problems series to the chart.
  const withProblem = [
    entry("e-1", "job.started", "Started cleanly", now),
    entry("e-2", "action.failed", "Tool failed", now - 30_000),
  ];
  await act(() =>
    root.render(
      createElement(AssistantHistory, {
        entries: withProblem,
        trendEntries: withProblem,
        filtered: false,
        showCategories: true,
        onJob: vi.fn(),
      }),
    ),
  );
  const updatedChart = container.querySelector('figure[aria-label="Updates per day"]');
  expect(updatedChart).toBeTruthy();
  expect(updatedChart?.textContent).toContain("Problems");
  expect(updatedChart?.querySelector('[data-dashed="true"]')).toBeTruthy();
});

it("shows the unfiltered empty state without the trend chart when no activity exists", async () => {
  await act(() =>
    root.render(
      createElement(AssistantHistory, {
        entries: [],
        trendEntries: [],
        filtered: false,
        showCategories: true,
        onJob: vi.fn(),
      }),
    ),
  );
  expect(container.textContent).toContain("No activity yet");
  expect(container.querySelector('figure[aria-label="Updates per day"]')).toBeNull();
  expect(container.querySelector('[role="tablist"]')).toBeNull();
});

it("combines HistoryTab search query, exact filter and category tabs alongside recovery", async () => {
  const now = Date.now() - 60_000;
  const setQuery = vi.fn();
  const setFilter = vi.fn();
  const snapshot = {
    activity: [
      entry("e-1", "action.failed", "Deploy failed", now),
      entry("e-2", "job.problem", "Deploy job errored", now - 1000),
      entry("e-3", "conversation.replied", "Unrelated chat", now - 2000),
    ],
  } as unknown as AssistantSnapshot;

  const room = {
    environmentId: "env-1",
    assistantRequest: vi.fn(),
    projects: [],
    privacy: { key: "scope-1" },
    view: "History",
    query: "Deploy",
    setQuery,
    filter: "action.failed",
    setFilter,
    setDetail: vi.fn(),
    onOpenSession: vi.fn(),
  } as unknown as AssistantRoom;

  await act(() =>
    root.render(
      createElement(
        AssistantRoomContext.Provider,
        { value: room },
        createElement(HistoryTab, { snapshot }),
      ),
    ),
  );

  // Only the entry matching both query and exact filter is shown.
  expect(container.querySelectorAll("ol > li")).toHaveLength(1);
  expect(container.textContent).toContain("Deploy failed");
  expect(container.textContent).not.toContain("Deploy job errored");
  // Trend card still reflects the full snapshot activity.
  expect(container.querySelector('figure[aria-label="Updates per day"]')).toBeTruthy();
  // Notification recovery remains mounted.
  expect(container.querySelector('[data-testid="notification-recovery"]')).toBeTruthy();

  // Switching to Conversations leaves 0 entries; Clear filters resets query & filter too.
  await act(() => tab("Conversations")!.click());
  expect(container.textContent).toContain("No results");
  const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Clear filters",
  );
  await act(() => clearButton!.click());
  expect(setQuery).toHaveBeenCalledWith("");
  expect(setFilter).toHaveBeenCalledWith("");
});
