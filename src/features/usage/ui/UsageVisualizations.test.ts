// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  Contribution,
  ContributorBreakdown,
  TimeDistribution,
  UsageShare,
  UsageTrend,
} from "./UsageVisualizations";
import { zeroUsage, type UsageSample, type UsageWindow } from "../model/usageAnalytics";
import { usageProviderLabel } from "./UsageProviderIdentity";

const chartData = vi.hoisted(() => ({
  labels: [] as string[],
  emptyLabel: undefined as string | undefined,
  donutKeys: [] as string[],
  onActiveChange: undefined as
    | ((index: number | null, datum: { key: string } | null) => void)
    | undefined,
}));
vi.mock("../../../shared/ui/Charts", () => ({
  ActivityHeatmap: () => null,
  BarChart: () => null,
  HeatScale: () => null,
  DonutChart: ({ data }: { data: { key: string }[] }) => {
    chartData.donutKeys = data.map((d) => d.key);
    return null;
  },
  LineChart: ({
    data,
    emptyLabel,
    onActiveChange,
  }: {
    data: { label: string }[];
    emptyLabel?: string;
    onActiveChange: typeof chartData.onActiveChange;
  }) => {
    chartData.labels = data.map((point) => point.label);
    chartData.emptyLabel = emptyLabel;
    chartData.onActiveChange = onActiveChange;
    return null;
  },
}));
vi.mock("../../../shared/ui/Button", () => ({
  Button: ({
    children,
    tooltip: _tooltip,
    tooltipDetails,
    tooltipWide: _tooltipWide,
    iconOnly: _iconOnly,
    motion: _motion,
    variant: _variant,
    size: _size,
    selected: _selected,
    textTone: _textTone,
    align: _align,
    truncate: _truncate,
    pressed,
    startIcon,
    trailing,
    fullWidth: _fullWidth,
    label,
    disabledReason,
    ...props
  }: any) => {
    void _tooltip;
    void _tooltipWide;
    void _iconOnly;
    void _motion;
    void _variant;
    void _size;
    void _selected;
    void _textTone;
    void _align;
    void _truncate;
    void _fullWidth;
    return createElement(
      "button",
      {
        ...props,
        "aria-label": props["aria-label"] ?? label,
        "aria-pressed": props["aria-pressed"] ?? pressed,
        "data-disabled-reason": disabledReason,
        "data-details": tooltipDetails
          ?.map((node: any) => (typeof node === "string" ? node : renderToStaticMarkup(node)))
          .join(" "),
      },
      startIcon,
      children,
      trailing,
    );
  },
}));
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  vi.unstubAllGlobals();
});
async function renderDay(samples: UsageSample[] = []) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const start = new Date(2026, 10, 4).getTime();
  await act(async () =>
    root.render(
      createElement(TimeDistribution, {
        samples,
        metric: "cost",
        window: { start, end: start + 86_400_000 },
        onSelect: vi.fn(),
      }),
    ),
  );
  return host;
}
it("keeps one time column and one date column for a single day", async () => {
  const host = await renderDay();
  const grid = host.querySelector<HTMLElement>('[role="grid"]')!;
  expect(grid.style.getPropertyValue("--usage-week-columns")).toBe("1");
  expect(grid.hasAttribute("data-single-day")).toBe(false);
  expect(grid.querySelectorAll('[role="rowheader"]')).toHaveLength(24);
  expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(24);
  const firstCell = grid.querySelector<HTMLButtonElement>('[role="gridcell"]')!;
  await act(async () => {
    firstCell.focus();
    firstCell.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(document.activeElement).toBe(grid.querySelectorAll('[role="gridcell"]')[1]);
  expect(grid.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
  expect(grid.querySelector('[role="gridcell"][tabindex="0"]')).toBe(document.activeElement);
  expect(firstCell.tabIndex).toBe(-1);
});
it("exposes actual provider model and project on hour hover", async () => {
  const host = await renderDay([
    {
      ...zeroUsage(),
      source: "logs",
      at: new Date(2026, 10, 4, 14).getTime(),
      provider: "codex",
      account: "codex:default",
      accountLabel: "Default account",
      model: "gpt-5",
      project: "/projects/demo",
      projectLabel: "Demo",
      group: "",
      groupLabel: "",
      machine: "local",
      machineLabel: "This computer",
      priced: true,
      cost: 12,
    },
  ]);
  expect(host.querySelectorAll('[role="gridcell"]')[14].getAttribute("data-details")).toContain(
    "GPT-5",
  );
  expect(host.querySelectorAll('[role="gridcell"]')[14].getAttribute("data-details")).toContain(
    "Demo",
  );
});
it("mounts the trend table only while its disclosure is open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const start = new Date(2026, 10, 4).getTime();
  const values = { ...zeroUsage(), cost: 12 };
  const buckets = [0, 1].map((index) => ({
    ...values,
    key: String(index),
    start: start + index * 86400000,
    end: start + (index + 1) * 86400000,
    series: { codex: values },
  }));
  const series = [
    { ...values, key: "codex", label: "codex", unpricedTokens: 0, logSamples: 1, timedSamples: 0 },
  ];
  try {
    await act(async () =>
      root.render(
        createElement(UsageTrend, {
          buckets,
          series,
          metric: "cost",
          resolution: "day",
          percent: false,
          colors: new Map(),
          onSelect: vi.fn(),
        }),
      ),
    );
    const details = host.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(host.querySelector("tbody")).toBeNull();
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(host.querySelectorAll("tbody tr")).toHaveLength(2);
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(host.querySelector("tbody")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
it("uses canonical provider titles and preserves unknown identities", () => {
  expect(usageProviderLabel("codex")).toBe("Codex");
  expect(usageProviderLabel("claude")).toBe("Claude Code");
  expect(usageProviderLabel("custom-provider")).toBe("custom-provider");
});
it("keeps unpriced usage visible without reporting a zero cost", async () => {
  const base: UsageSample = {
    ...zeroUsage(),
    source: "logs",
    at: new Date(2026, 10, 4, 14).getTime(),
    provider: "codex",
    account: "codex:default",
    accountLabel: "Default account",
    model: "gpt-5",
    project: "/projects/demo",
    projectLabel: "Demo",
    group: "",
    groupLabel: "",
    machine: "local",
    machineLabel: "This computer",
    priced: false,
    tokens: 100,
  };
  const host = await renderDay([base, { ...base, priced: true, cost: 12 }]);
  const details = host.querySelectorAll('[role="gridcell"]')[14].getAttribute("data-details");
  expect(details).toContain("Unavailable");
  expect(details).toContain("$12.00");
  expect(details).not.toContain("$0.00");
});

it("updates cached trend date labels when language changes with identical data", async () => {
  const { setLanguagePreference } = await import("../../../shared/i18n");
  const { formatBucket } = await import("./UsageCharts");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const start = new Date(2026, 10, 4).getTime();
  const values = { ...zeroUsage(), cost: 12 };
  const buckets = [0, 1].map((index) => ({
    ...values,
    key: String(index),
    start: start + index * 86400000,
    end: start + (index + 1) * 86400000,
    series: { codex: values },
  }));
  const series = [
    { ...values, key: "codex", label: "codex", unpricedTokens: 0, logSamples: 1, timedSamples: 0 },
  ];
  try {
    await act(async () =>
      root.render(
        createElement(UsageTrend, {
          buckets,
          series,
          metric: "cost",
          resolution: "day",
          percent: false,
          colors: new Map(),
          onSelect: vi.fn(),
        }),
      ),
    );
    const english = chartData.labels[0];
    await act(async () => {
      await setLanguagePreference("tr");
    });
    expect(chartData.labels[0]).toBe(formatBucket(start, "day"));
    expect(chartData.labels[0]).not.toBe(english);
  } finally {
    act(() => root.unmount());
    host.remove();
    await setLanguagePreference("en");
  }
});

function dayBucket(index: number) {
  const values = { ...zeroUsage(), cost: 12 };
  const start = new Date(2026, 10, 4).getTime() + index * 86400000;
  return { ...values, key: String(index), start, end: start + 86400000, series: { codex: values } };
}
async function renderTrend(onSelect: (window: { start: number; end: number }) => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const series = [
    {
      ...zeroUsage(),
      cost: 12,
      key: "codex",
      label: "codex",
      unpricedTokens: 0,
      logSamples: 1,
      timedSamples: 0,
    },
  ];
  await act(async () =>
    root.render(
      createElement(UsageTrend, {
        buckets: [dayBucket(0), dayBucket(1)],
        series,
        metric: "cost",
        resolution: "day",
        percent: false,
        colors: new Map(),
        onSelect,
      }),
    ),
  );
  return host;
}
/** The chart's wrapper: clicking it (or Enter inside it) selects the active point's interval. */
function chartArea(host: HTMLElement) {
  return host.querySelector<HTMLElement>('[data-usage-chart="trend"] > div:not([class])')!;
}
it("has no select-interval button and clears the target when the chart reports no active point", async () => {
  const onSelect = vi.fn();
  const host = await renderTrend(onSelect);
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).not.toContain(
    "Select interval",
  );
  await act(async () => chartData.onActiveChange?.(1, { key: "1" }));
  await act(async () => chartData.onActiveChange?.(null, null));
  await act(async () => chartArea(host).click());
  expect(onSelect).not.toHaveBeenCalled();
});
it("applies the bucket the chart reports when the chart is clicked", async () => {
  const onSelect = vi.fn();
  const host = await renderTrend(onSelect);
  await act(async () => chartData.onActiveChange?.(1, { key: "1" }));
  await act(async () => chartArea(host).click());
  expect(onSelect).toHaveBeenCalledWith({ start: dayBucket(1).start, end: dayBucket(1).end });
});

it("keeps unpriced and duration-only providers visible in By provider without reporting $0.00", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const onSelect = vi.fn();
  const rows = [
    {
      ...zeroUsage(),
      cost: 20,
      tokens: 1_000,
      key: "codex",
      label: "codex",
      unpricedTokens: 0,
      logSamples: 5,
      timedSamples: 5,
    },
    {
      ...zeroUsage(),
      cost: 0,
      tokens: 3_100_000,
      duration: 90_000_000,
      key: "antigravity",
      label: "antigravity",
      unpricedTokens: 3_100_000,
      logSamples: 27,
      timedSamples: 116,
    },
    {
      ...zeroUsage(),
      cost: 0,
      tokens: 0,
      duration: 1_200_000,
      key: "opencode",
      label: "opencode",
      unpricedTokens: 0,
      logSamples: 0,
      timedSamples: 7,
    },
  ];
  await act(async () =>
    root.render(
      createElement(UsageShare, {
        rows,
        metric: "cost",
        colors: new Map(),
        onSelect,
      }),
    ),
  );
  // Donut slices stay positive-only, while all active providers appear in the selectable list.
  expect(chartData.donutKeys).toEqual(["codex"]);
  const buttons = [...host.querySelectorAll(".usage-share-row button")];
  expect(buttons).toHaveLength(3);
  expect(buttons[0].textContent).toContain("Codex");
  expect(buttons[0].textContent).toContain("$20.00");
  expect(buttons[1].textContent).toContain("Antigravity");
  expect(buttons[1].textContent).toContain("No list price");
  expect(buttons[1].textContent).not.toContain("$0.00");
  expect(buttons[2].textContent).toContain("OpenCode");
  expect(buttons[2].textContent).toContain("Not reported");
  expect(buttons[2].textContent).not.toContain("$0.00");
  await act(async () => (buttons[1] as HTMLButtonElement).click());
  expect(onSelect).toHaveBeenCalledWith("antigravity");
});

it("shows unavailable cost instead of $0.00 in Contribution and trend empty state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const unpricedSeries = [
    {
      ...zeroUsage(),
      cost: 0,
      tokens: 500_000,
      duration: 60_000,
      key: "antigravity",
      label: "antigravity",
      unpricedTokens: 500_000,
      logSamples: 3,
      timedSamples: 3,
    },
  ];
  await act(async () =>
    root.render(
      createElement("div", null, [
        createElement(UsageTrend, {
          key: "trend",
          buckets: [dayBucket(0), dayBucket(1)],
          series: unpricedSeries,
          metric: "cost",
          resolution: "day",
          percent: false,
          colors: new Map(),
          onSelect: vi.fn(),
        }),
        createElement(Contribution, {
          key: "contrib",
          title: "By model",
          rows: unpricedSeries,
          metric: "cost",
          colors: new Map(),
          onSelect: vi.fn(),
        }),
      ]),
    ),
  );
  expect(chartData.emptyLabel).toBe("Estimated cost: No list price");
  expect(host.textContent).toContain("—");
  expect(host.textContent).not.toContain("$0.00");
});

it("names connected providers without usage under the provider shares", () => {
  const html = renderToStaticMarkup(
    createElement(UsageShare, {
      rows: [
        {
          ...zeroUsage(),
          cost: 5,
          tokens: 100,
          key: "codex",
          label: "codex",
          unpricedTokens: 0,
          logSamples: 1,
          timedSamples: 0,
        },
      ],
      connected: ["codex", "cursor"],
      metric: "cost",
      colors: new Map(),
      onSelect: vi.fn(),
    }),
  );
  const idle = html.split("usage-idle-providers")[1]!;
  expect(idle).toContain("Cursor");
  expect(idle).not.toContain("Codex");
});

it("toggles off a selected heatmap cell on re-click and restores full period via Back to all days", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const start = new Date(2026, 10, 4).getTime();
  const fullWindow: UsageWindow = { start, end: start + 3 * 86_400_000 };
  const sample: UsageSample = {
    ...zeroUsage(),
    source: "logs",
    at: new Date(2026, 10, 5, 14).getTime(),
    provider: "claude",
    account: "claude:personal",
    accountLabel: "Personal",
    model: "claude-sonnet-4-6",
    project: "/projects/demo",
    projectLabel: "Demo",
    group: "",
    groupLabel: "",
    machine: "local",
    machineLabel: "This computer",
    priced: true,
    cost: 42,
  };
  function Harness() {
    const [window, setWindow] = useState(fullWindow);
    return createElement(TimeDistribution, {
      samples: [sample],
      metric: "cost",
      window,
      onSelect: setWindow,
    });
  }
  await act(async () => root.render(createElement(Harness)));
  const grid = () => host.querySelector<HTMLElement>('[role="grid"]')!;
  const backButton = () =>
    [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Back to all days"),
    );

  expect(grid().style.getPropertyValue("--usage-week-columns")).toBe("3");
  expect(backButton()).toBeUndefined();
  expect(host.textContent).not.toContain("Colors are relative to the busiest hour of the period.");

  // Drill into day 2 (Nov 5), hour 14.
  const targetCell = () =>
    grid().querySelector<HTMLButtonElement>('[data-usage-hour="14:1"]') ??
    grid().querySelector<HTMLButtonElement>('[data-usage-hour="14:0"]')!;
  await act(async () => targetCell().click());

  expect(grid().style.getPropertyValue("--usage-week-columns")).toBe("1");
  expect(grid().classList.contains("max-w-xs")).toBe(true);
  expect(backButton()).toBeDefined();
  expect(targetCell().getAttribute("aria-selected")).toBe("true");
  expect(targetCell().getAttribute("aria-label")).toContain("Clear selection");

  // Re-clicking the already-selected cell toggles the selection off.
  await act(async () => targetCell().click());
  expect(grid().style.getPropertyValue("--usage-week-columns")).toBe("3");
  expect(backButton()).toBeUndefined();

  // Drill in again and use the header Back to all days button to return.
  await act(async () => targetCell().click());
  expect(grid().style.getPropertyValue("--usage-week-columns")).toBe("1");
  await act(async () => backButton()!.click());
  expect(grid().style.getPropertyValue("--usage-week-columns")).toBe("3");
  expect(backButton()).toBeUndefined();
});

it("keeps >= out of tight heatmap cells while retaining partial provenance in aria-label", async () => {
  const base: UsageSample = {
    ...zeroUsage(),
    source: "logs",
    at: new Date(2026, 10, 4, 14).getTime(),
    provider: "claude",
    account: "claude:personal",
    accountLabel: "Personal",
    model: "claude-sonnet-4-6",
    project: "/projects/demo",
    projectLabel: "Demo",
    group: "",
    groupLabel: "",
    machine: "local",
    machineLabel: "This computer",
    priced: false,
    tokens: 500,
  };
  const host = await renderDay([base, { ...base, priced: true, cost: 12.5 }]);
  const cell = host.querySelectorAll<HTMLButtonElement>('[role="gridcell"]')[14];
  expect(cell.textContent).not.toContain("≥");
  expect(cell.textContent).toContain("$12.5");
  expect(cell.getAttribute("aria-label")).toContain("≥ $12.50");
});

it("merges duplicate same-machine Whole period legend items and disambiguates across machines", async () => {
  const at = new Date(2026, 10, 4, 14).getTime();
  const base: UsageSample = {
    ...zeroUsage(),
    source: "logs",
    at,
    provider: "claude",
    account: "claude:default",
    accountLabel: "Personal",
    model: "claude-sonnet-4-6",
    project: "/projects/demo",
    projectLabel: "Demo",
    group: "",
    groupLabel: "",
    machine: "local",
    machineLabel: "This computer",
    priced: true,
    cost: 60,
  };
  const host = await renderDay([
    base,
    { ...base, account: "claude:personal", accountLabel: "Personal", cost: 40 },
  ]);
  const wholePeriodMatches = host.textContent?.match(/Claude Code, Personal/g) ?? [];
  expect(wholePeriodMatches).toHaveLength(1);
  expect(host.textContent).toContain("$100.00");

  const crossMachineMarkup = renderToStaticMarkup(
    createElement(ContributorBreakdown, {
      metric: "cost",
      contributors: [
        {
          key: "claude:local",
          provider: "claude",
          label: "Personal",
          value: 60,
          machine: "local",
          machineLabel: "This computer",
        },
        {
          key: "claude:office",
          provider: "claude",
          label: "Personal",
          value: 40,
          machine: "office",
          machineLabel: "Office",
        },
      ],
    }),
  );
  expect(crossMachineMarkup).toContain("Claude Code, This computer, Personal");
  expect(crossMachineMarkup).toContain("Claude Code, Office, Personal");
});
