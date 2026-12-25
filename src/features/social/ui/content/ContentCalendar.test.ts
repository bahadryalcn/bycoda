// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ContentCalendar } from "./ContentCalendar";
import { startOfDay, type CalendarEntry } from "./calendarModel";

const post = (id: string, patch: Record<string, unknown> = {}) =>
  ({
    kind: "post",
    id,
    campaignId: `campaign-${id}`,
    at: 0,
    status: "queued",
    accountIds: ["a1"],
    platforms: ["linkedin"],
    text: `Post ${id}`,
    ...patch,
  }) as CalendarEntry;

function renderCalendar(view: "week" | "month", anchor: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  act(() =>
    root.render(
      createElement(ContentCalendar, {
        view,
        anchor,
        entries: [],
        onOpen: vi.fn(),
        onPickDay: vi.fn(),
      }),
    ),
  );
  const cleanup = () => {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  };
  return { element, cleanup };
}

it("names the reason in the menu of a post whose time a program sets", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const anchor = new Date(2026, 10, 13, 10).getTime();
  const onChangeTime = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(ContentCalendar, {
          view: "week",
          anchor,
          entries: [post("1", { at: anchor, fixed: "program" })],
          onOpen: vi.fn(),
          onPickDay: vi.fn(),
          onChangeTime,
          onMoveToDay: vi.fn(),
        }),
      ),
    );
    expect(element.querySelector('.content-chip-host[draggable="true"]')).toBeNull();
    act(() =>
      element.querySelector<HTMLButtonElement>('[aria-label="Actions for Post 1"]')!.click(),
    );
    const item = [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(
      (node) => node.textContent?.includes("Change time"),
    )!;
    expect(item.disabled).toBe(true);
    expect(item.textContent).toContain("A program already queued this post");
    act(() => item.click());
    expect(onChangeTime).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});

it("exposes each day as a list item named by its full date, with no region landmarks", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 13, 10));
  const { element, cleanup } = renderCalendar("month", new Date(2026, 10, 13, 10).getTime());
  try {
    expect(element.querySelectorAll("section")).toHaveLength(0);
    expect(element.querySelector('[role="list"]')).not.toBeNull();
    const items = element.querySelectorAll('[role="listitem"]');
    expect(items).toHaveLength(42);
    // Month cells start on Monday 26 October 2026; 13 November is index 18.
    expect(items[18]!.getAttribute("aria-current")).toBe("date");
    expect(items[18]!.querySelector(".sr-only")!.textContent).toContain("13");
    expect(items[18]!.querySelector(".content-day-weekday")?.textContent).toContain("Nov 13");
    expect(items[17]!.hasAttribute("aria-current")).toBe(false);
    // The "New post" action keeps its date label.
    expect(items[18]!.querySelector(".content-day-add")!.getAttribute("aria-label")).toContain(
      "13",
    );
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it("moves the today marker to the new day at local midnight while open", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 13, 23, 59, 30));
  const { element, cleanup } = renderCalendar("week", new Date(2026, 10, 13, 12).getTime());
  try {
    const todayName = () =>
      element.querySelector('[aria-current="date"] .sr-only')?.textContent ?? "";
    expect(todayName()).toContain("13");
    act(() => vi.advanceTimersByTime(30_000));
    expect(todayName()).toContain("14");
    expect(element.querySelectorAll('[aria-current="date"]')).toHaveLength(1);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it("toggles a day's overflow with one button that keeps aria-expanded in step", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const anchor = new Date(2026, 10, 13, 10).getTime();
  const entriesFor = (count: number): CalendarEntry[] =>
    Array.from({ length: count }, (_, i) => post(String(i), { at: anchor + i * 60000 }));
  const render = (count: number) =>
    act(() =>
      root.render(
        createElement(ContentCalendar, {
          view: "month",
          anchor,
          entries: entriesFor(count),
          onOpen: vi.fn(),
          onPickDay: vi.fn(),
        }),
      ),
    );
  const toggle = () =>
    element.querySelector<HTMLButtonElement>("[aria-expanded]:not([aria-haspopup])");
  try {
    render(5);
    const button = toggle();
    expect(button).not.toBeNull();
    expect(button!.textContent).toBe("2 more");
    expect(button!.getAttribute("aria-expanded")).toBe("false");
    act(() => button!.click());
    expect(toggle()).toBe(button);
    expect(button!.isConnected).toBe(true);
    expect(button!.textContent).toBe("Show less");
    expect(button!.getAttribute("aria-expanded")).toBe("true");
    expect(button!.getAttribute("aria-label")).toContain("Show fewer posts on");
    expect(element.querySelectorAll(".content-entry")).toHaveLength(5);
    act(() => button!.click());
    expect(toggle()).toBe(button);
    expect(button!.textContent).toBe("2 more");
    expect(button!.getAttribute("aria-expanded")).toBe("false");
    expect(element.querySelectorAll(".content-entry")).toHaveLength(3);
    render(3);
    expect(toggle()).toBeNull();
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});

it("expands all month posts and opens a previously hidden post", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const anchor = new Date(2026, 10, 13, 10).getTime();
  const entries = Array.from({ length: 5 }, (_, i) => post(String(i), { at: anchor + i * 60000 }));
  const onOpen = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(ContentCalendar, {
          view: "month",
          anchor,
          entries,
          onOpen,
          onPickDay: vi.fn(),
        }),
      ),
    );
    expect(element.querySelectorAll(".content-entry")).toHaveLength(3);
    const more = [...element.querySelectorAll("button")].find(
      (node) => node.textContent === "2 more",
    );
    expect(more).toBeDefined();
    act(() => more!.click());
    expect(element.querySelectorAll(".content-entry")).toHaveLength(5);
    act(() => element.querySelectorAll<HTMLButtonElement>(".content-entry")[4]!.click());
    expect(onOpen).toHaveBeenCalledWith(entries[4]);
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});

it("renders thumbnail and all platform icons for a grouped multi-channel entry", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const anchor = new Date(2026, 10, 13, 10).getTime();
  const entry = post("j1", {
    at: anchor,
    platforms: ["x", "instagram", "linkedin"],
    thumbnailUrl: "https://cdn.example.test/card.png",
    text: "Cross-channel announcement",
  });
  try {
    act(() =>
      root.render(
        createElement(ContentCalendar, {
          view: "week",
          anchor,
          entries: [entry],
          onOpen: vi.fn(),
          onPickDay: vi.fn(),
        }),
      ),
    );
    const thumb = element.querySelector<HTMLImageElement>("img.content-entry-thumb");
    expect(thumb?.getAttribute("src")).toBe("https://cdn.example.test/card.png");
    expect(element.querySelectorAll(".content-chip-platforms svg")).toHaveLength(3);
    expect(element.textContent).toContain("Cross-channel announcement");
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});

it("moves planned posts by drag and by menu, and ignores past days and sent posts", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const now = new Date(2026, 10, 11, 10, 0).getTime(); // Wednesday 11 Nov 2026
  vi.setSystemTime(now);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const onMoveToDay = vi.fn();
  const onChangeTime = vi.fn();
  const entries = [
    post("j-q", { at: new Date(2026, 10, 11, 14, 0).getTime() }),
    post("j-s", { at: new Date(2026, 10, 11, 15, 0).getTime(), status: "succeeded" }),
  ];
  try {
    act(() =>
      root.render(
        createElement(ContentCalendar, {
          view: "week",
          anchor: now,
          entries,
          onOpen: vi.fn(),
          onPickDay: vi.fn(),
          onChangeTime,
          onMoveToDay,
        }),
      ),
    );
    const hosts = [...element.querySelectorAll<HTMLElement>(".content-chip-host")];
    expect(hosts).toHaveLength(2);
    expect(hosts[0]!.getAttribute("draggable")).toBe("true");
    expect(hosts[1]!.getAttribute("draggable")).toBeNull();

    const dayCells = [...element.querySelectorAll<HTMLElement>(".content-day")];
    // Week starts Monday Nov 9 (index 0 = past), Thursday Nov 12 is index 3 (future).
    const pastCell = dayCells[0]!;
    const futureCell = dayCells[3]!;

    const dragData = new Map<string, string>();
    const makeDragEvent = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          effectAllowed: "",
          dropEffect: "",
          setData: (key: string, val: string) => dragData.set(key, val),
          getData: (key: string) => dragData.get(key) ?? "",
        },
      });
      return event;
    };

    act(() => {
      hosts[0]!.dispatchEvent(makeDragEvent("dragstart"));
    });
    // Past day cell ignores drop.
    act(() => {
      pastCell.dispatchEvent(makeDragEvent("dragover"));
      pastCell.dispatchEvent(makeDragEvent("drop"));
    });
    expect(onMoveToDay).not.toHaveBeenCalled();

    // Future day cell highlights data-drop-target on dragover and invokes onMoveToDay on drop.
    act(() => {
      futureCell.dispatchEvent(makeDragEvent("dragover"));
    });
    expect(futureCell.hasAttribute("data-drop-target")).toBe(true);
    act(() => {
      futureCell.dispatchEvent(makeDragEvent("drop"));
    });
    expect(futureCell.hasAttribute("data-drop-target")).toBe(false);
    expect(onMoveToDay).toHaveBeenCalledWith(
      entries[0],
      startOfDay(new Date(2026, 10, 12, 10, 0).getTime()),
    );

    // The same move without a pointer drag: only the post that can still move offers it.
    const menuItem = async (host: HTMLElement) => {
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!;
      await act(async () => trigger.click());
      return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === "Change time",
      );
    };
    expect(await menuItem(hosts[1]!)).toBeUndefined();
    await act(async () => document.body.click());
    const change = await menuItem(hosts[0]!);
    await act(async () => change!.click());
    expect(onChangeTime).toHaveBeenCalledWith(entries[0]);
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
