// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_SESSION_SIDEBAR_FILTERS,
  type SessionSidebarFilters,
} from "../model/sessionFilters";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { useSessionFilterItems, useSessionLayoutItems } from "./SessionFiltersMenu";
import { loadSessionListDisplay, updateSessionListDisplay } from "../model/sessionListDisplay";
import { OPEN_SESSION_IMPORT_EVENT } from "../import/importModel";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(),
}));

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

// The View menu closes on pick by default; the section rows decide whether they keep it open.
function FilterMenu({
  onClose = () => {},
  ...options
}: Parameters<typeof useSessionFilterItems>[0] & { onClose?: () => void }) {
  const { items, pick } = useSessionFilterItems(options);
  return createElement(DropdownMenu, {
    anchor: { x: 0, y: 0 },
    label: "Filter sessions",
    items,
    closeOnSelect: true,
    onPick: pick,
    onClose,
  });
}

function LayoutMenu({
  onClose,
  ...options
}: Parameters<typeof useSessionLayoutItems>[0] & { onClose: () => void }) {
  const { items, pick } = useSessionLayoutItems(options);
  return createElement(DropdownMenu, {
    anchor: { x: 0, y: 0 },
    label: "Layout",
    items,
    closeOnSelect: true,
    onPick: pick,
    onClose,
  });
}

it("limits global time choices and clears back to seven days", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const defaults: SessionSidebarFilters = {
    ...DEFAULT_SESSION_SIDEBAR_FILTERS,
    time: "7d",
  };
  function Fixture() {
    const [filters, setFilters] = useState(defaults);
    return createElement(FilterMenu, {
      harnesses: [],
      local: false,
      filters,
      onChange: setFilters,
      allowedTimeFilters: ["today", "7d"],
      defaultFilters: defaults,
    });
  }
  await act(async () => root.render(createElement(Fixture)));
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
  expect(button("All time")).toBeUndefined();
  expect(button("Compact")).toBeUndefined();
  expect(button("Show model")).toBeUndefined();
  expect(button("Last 30 days")).toBeUndefined();
  expect(button("Last 7 days")?.getAttribute("aria-checked")).toBe("true");
  expect(button("Clear filters")).toBeUndefined();
  await act(async () => button("Today")!.click());
  expect(button("Today")?.getAttribute("aria-checked")).toBe("true");
  await act(async () => button("Clear filters")!.click());
  expect(button("Last 7 days")?.getAttribute("aria-checked")).toBe("true");
  expect(button("Clear filters")).toBeUndefined();
  await act(async () => root.unmount());
});

it("keeps layout preferences in their own section and preserves their saved selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = loadSessionListDisplay();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
  updateSessionListDisplay({ density: "standard", showModel: false });
  const onImport = vi.fn();
  const onClose = vi.fn();
  window.addEventListener(OPEN_SESSION_IMPORT_EVENT, onImport);
  try {
    await act(async () => root.render(createElement(LayoutMenu, { onClose, canImport: true })));
    expect(button("Working")).toBeUndefined();
    expect(button("Standard")?.getAttribute("aria-checked")).toBe("true");
    await act(async () => button("Compact")!.click());
    await act(async () => button("Providers")!.click());
    expect(loadSessionListDisplay()).toMatchObject({ density: "compact", showModel: true });
    expect(button("Compact")?.getAttribute("aria-checked")).toBe("true");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => button("Import history")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(OPEN_SESSION_IMPORT_EVENT, onImport);
    await act(async () => root.unmount());
    updateSessionListDisplay(previous);
  }
});

it("keeps the menu open after toggling Archived and Settled like other filters", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const onClose = vi.fn();
  function Fixture() {
    const [filters, setFilters] = useState(DEFAULT_SESSION_SIDEBAR_FILTERS);
    return createElement(FilterMenu, {
      harnesses: [],
      local: false,
      settled: true,
      filters,
      onChange: (next: SessionSidebarFilters) => {
        onChange(next);
        setFilters(next);
      },
      onClose,
    });
  }
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
  await act(async () => root.render(createElement(Fixture)));
  await act(async () => button("Archived")!.click());
  expect(onChange).toHaveBeenLastCalledWith({
    ...DEFAULT_SESSION_SIDEBAR_FILTERS,
    showArchived: true,
  });
  expect(button("Archived")?.getAttribute("aria-checked")).toBe("true");
  await act(async () => button("Settled")!.click());
  expect(onChange).toHaveBeenLastCalledWith({
    ...DEFAULT_SESSION_SIDEBAR_FILTERS,
    showArchived: true,
    showSettled: true,
  });
  expect(button("Settled")?.getAttribute("aria-checked")).toBe("true");
  await act(async () => button("Working")!.click());
  expect(button("Working")?.getAttribute("aria-checked")).toBe("true");
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

it("offers the Settled filter only for this computer's sessions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const render = (settled: boolean) =>
    root.render(
      createElement(FilterMenu, {
        harnesses: [],
        local: false,
        settled,
        filters: DEFAULT_SESSION_SIDEBAR_FILTERS,
        onChange,
      }),
    );
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
  await act(async () => render(false));
  expect(button("Settled")).toBeUndefined();
  await act(async () => render(true));
  await act(async () => button("Settled")!.click());
  expect(onChange).toHaveBeenCalledWith({
    ...DEFAULT_SESSION_SIDEBAR_FILTERS,
    showSettled: true,
  });
  await act(async () => root.unmount());
});

it("leaves ids it does not own to the next section", () => {
  let filterPick: ((id: string) => boolean) | undefined;
  let layoutPick: ((id: string) => boolean) | undefined;
  function Probe() {
    filterPick = useSessionFilterItems({
      harnesses: [],
      filters: DEFAULT_SESSION_SIDEBAR_FILTERS,
      onChange: () => {},
    }).pick;
    layoutPick = useSessionLayoutItems({}).pick;
    return null;
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  expect(filterPick!("compact")).toBe(false);
  expect(filterPick!("select")).toBe(false);
  expect(layoutPick!("archived")).toBe(false);
  expect(layoutPick!("import")).toBe(false);
  act(() => root.unmount());
});
