// @vitest-environment happy-dom
import { act, createElement, createRef, useRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  buildGlobalSessionSections,
  type GlobalSessionCatalogTotals,
} from "../../features/sessions/model/globalSessionSections";
import type { GlobalSessionListView } from "../../features/sessions/model/sessionFilters";
import type { SessionRowStatusKind } from "../../features/sessions/ui/SessionRowStatus";
import {
  GlobalSessionListWindow,
  PROJECT_GROUP_RECENT_WINDOW_MS,
  selectProjectGroupSessions,
  type GlobalSessionPaging,
} from "./GlobalSessionListWindow";

const NOW = new Date(2026, 11, 27, 12).getTime();

const makeSessions = (): SessionSummary[] =>
  Array.from({ length: 1000 }, (_, index) => ({
    id: `session-${index % 500}`,
    cwd: index < 500 ? "/workspace/one" : "/workspace/two",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
    title: `Conversation ${index}`,
    createdAt: 1,
    updatedAt: 1000 - index,
  }));

function Window({
  sessions,
  view = { groupBy: [], sort: "newest" },
  catalog,
  paging,
  stateOf,
  collapsed = false,
  onToggleCollapsed = () => {},
}: {
  sessions: SessionSummary[];
  view?: GlobalSessionListView;
  catalog?: GlobalSessionCatalogTotals;
  paging?: GlobalSessionPaging;
  stateOf?: (session: SessionSummary) => SessionRowStatusKind;
  collapsed?: boolean;
  onToggleCollapsed?: (key: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return createElement(
    "div",
    {
      ref: scrollRef,
      "data-scroll-owner": "",
      className: "overflow-y-auto",
    },
    createElement(GlobalSessionListWindow, {
      sections: buildGlobalSessionSections(
        sessions,
        view,
        stateOf ?? (() => "idle"),
        undefined,
        catalog,
        { now: NOW },
      ),
      scrollRef: scrollRef as RefObject<HTMLDivElement | null>,
      view,
      paging,
      stateOf,
      isCollapsed: () => collapsed,
      expandCollapsed: false,
      onToggleCollapsed,
      busyIds: new Set<string>(),
      doneIds: new Set<string>(),
      approvalIds: new Set<string>(),
      isActive: (session) => session.cwd === "/workspace/two" && session.id === "session-250",
      renderSession: (session, active) =>
        createElement(
          "div",
          {
            "data-session-cwd": session.cwd,
            "data-session-id": session.id,
            "data-session-index": session.title.replace("Conversation ", ""),
            "data-global-active": active ? "true" : undefined,
            tabIndex: 0,
          },
          session.title,
        ),
    }),
  );
}

let container: HTMLDivElement;
let root: Root;
let sessions: SessionSummary[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessions = makeSessions();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 64 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps global history bounded and scrollable while retaining exact active row", async () => {
  await act(async () => root.render(createElement(Window, { sessions })));
  const viewport = container.querySelector<HTMLElement>("[data-scroll-owner]")!;
  const list = container.querySelector<HTMLElement>("[data-session-list]")!;
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 100_000 });
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 640, 320);
  list.getBoundingClientRect = () => new DOMRect(0, 0, 640, 64_000);

  const activeRows = () => container.querySelectorAll('[data-global-active="true"]');
  expect(activeRows()).toHaveLength(1);
  expect(activeRows()[0].getAttribute("data-session-cwd")).toBe("/workspace/two");
  expect(activeRows()[0].getAttribute("data-session-index")).toBe("750");
  expect(container.querySelectorAll("[data-index]").length).toBeLessThan(100);
  expect(list.parentElement).toBe(viewport);

  viewport.scrollTop = 25_000;
  await act(async () => viewport.dispatchEvent(new Event("scroll")));
  const indices = Array.from(container.querySelectorAll<HTMLElement>("[data-index]"), (row) =>
    Number(row.dataset.index),
  );
  expect(indices.some((index) => index > 300 && index < 500)).toBe(true);
  expect(indices).toContain(750);
  expect(activeRows()).toHaveLength(1);
  expect(container.querySelectorAll("[data-index]").length).toBeLessThan(100);
  expect(viewport.scrollTop).toBe(25_000);
});

it("renders no per-project spinners, expands Settled via Show more/Show less, and starts new project sessions from headers", async () => {
  const settledRows = Array.from({ length: 14 }, (_, index) => ({
    id: `settled-${index}`,
    cwd: "/workspace/one",
    title: `Settled ${index}`,
    harness: "codex" as const,
    model: "gpt-5.4",
    runtimeMode: "supervised" as const,
    createdAt: 100 - index,
    updatedAt: 100 - index,
  }));
  const loadMore = vi.fn();
  const onNewProjectSession = vi.fn();
  const sections = buildGlobalSessionSections(
    [...sessions.slice(0, 3), ...settledRows],
    { groupBy: ["project"], sort: "newest" },
    () => "idle",
    (session) => session.id.startsWith("settled-"),
    {
      projects: [
        { key: "/workspace/one", cwd: "/workspace/one", count: 3, latestActivityAt: 1000 },
      ],
      settledCount: 40,
    },
  );
  // Created outside render so the harness never reads a hook ref while rendering.
  const scrollRef = createRef<HTMLDivElement>();
  function Harness({ jumpHintsVisible = false }: { jumpHintsVisible?: boolean }) {
    return createElement(
      "div",
      { ref: scrollRef, className: "overflow-y-auto" },
      createElement(GlobalSessionListWindow, {
        sections,
        scrollRef: scrollRef as RefObject<HTMLDivElement | null>,
        isActive: () => false,
        view: { groupBy: ["project"], sort: "newest" },
        isCollapsed: () => false,
        expandCollapsed: false,
        onToggleCollapsed: () => {},
        busyIds: new Set<string>(),
        doneIds: new Set<string>(),
        approvalIds: new Set<string>(),
        jumpHintsVisible,
        onNewProjectSession,
        paging: {
          segment: () => ({ status: "idle" }),
          loadMore,
        } as GlobalSessionPaging,
        renderSession: (session, _active, _pinned, _grouped, jumpHint) =>
          createElement(
            "div",
            { "data-session-id": session.id, "data-jump": jumpHint ?? "" },
            session.title,
          ),
      }),
    );
  }
  await act(async () => root.render(createElement(Harness)));
  // Active projects never mount auto-spinning loaders.
  expect(loadMore).not.toHaveBeenCalled();
  expect(container.querySelector("[data-session-list-loader]")).toBeNull();
  // Project headers show no total count and expose a direct New session action.
  expect(
    container.querySelector('[data-global-project-group="project:/workspace/one"]')?.textContent,
  ).not.toContain("90");
  // Settled shelf initially caps at 10 rows with an explicit "Show 25 more" button.
  expect(container.querySelectorAll('[data-session-id^="settled-"]')).toHaveLength(10);
  const tail = container.querySelector("[data-session-list-settled-tail]");
  expect(tail?.textContent).toContain("Show 25 more");
  const showMoreButton = tail?.querySelector("button");
  await act(async () => showMoreButton?.click());
  expect(loadMore).toHaveBeenCalledWith("settled");
  expect(container.querySelectorAll('[data-session-id^="settled-"]')).toHaveLength(14);
  expect(container.querySelector("[data-session-list-settled-tail]")?.textContent).toContain(
    "Show less",
  );
  // Show less returns to the initial 10-row Settled tail.
  const showLessButton = Array.from(
    container.querySelectorAll<HTMLButtonElement>("[data-session-list-settled-tail] button"),
  ).find((button) => button.textContent?.includes("Show less"));
  await act(async () => showLessButton?.click());
  expect(container.querySelectorAll('[data-session-id^="settled-"]')).toHaveLength(10);
  // Jump hints label the first nine visible rows when Alt is held.
  await act(async () => root.render(createElement(Harness, { jumpHintsVisible: true })));
  const hinted = Array.from(container.querySelectorAll<HTMLElement>("[data-jump]"))
    .map((el) => el.dataset.jump)
    .filter(Boolean);
  expect(hinted).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
});

it("marks a folded project header with its rows' failed, interrupted and draft states", async () => {
  const view = { groupBy: ["project"], sort: "newest" } as const;
  const all = makeSessions();
  const one = all.slice(0, 3);
  const two = all.slice(500, 502);
  const states: Record<string, SessionRowStatusKind> = {
    "/workspace/one:session-0": "interrupted",
    "/workspace/one:session-1": "failed",
    "/workspace/one:session-2": "draft",
    "/workspace/two:session-0": "interrupted",
  };
  await act(async () =>
    root.render(
      createElement(Window, {
        sessions: [...one, ...two],
        view,
        collapsed: true,
        stateOf: (session) => states[`${session.cwd}:${session.id}`] ?? "idle",
      }),
    ),
  );
  const marks = (cwd: string) =>
    [
      ...container.querySelectorAll(`[data-global-project-group="project:${cwd}"] [role="img"]`),
    ].map((mark) => mark.getAttribute("aria-label"));
  // Failed outranks interrupted, as on a session row; a folded group also shows its draft.
  expect(marks("/workspace/one")).toEqual(["Failed", "Draft"]);
  expect(marks("/workspace/two")).toEqual(["Interrupted"]);
});

it("keeps the newest session of a collapsed failed section in view and folds Idle completely", async () => {
  const onToggleCollapsed = vi.fn();
  // Session 0 is idle; 1 to 3 failed, newest first.
  await act(async () =>
    root.render(
      createElement(Window, {
        sessions: makeSessions().slice(0, 4),
        view: { groupBy: ["state"], sort: "newest" },
        collapsed: true,
        stateOf: (session) => (session.id === "session-0" ? "idle" : "failed"),
        onToggleCollapsed,
      }),
    ),
  );
  const header = (state: string) =>
    container.querySelector<HTMLButtonElement>(
      `[data-global-section="state:${state}"] [data-folder-row]`,
    )!;
  expect(header("failed").getAttribute("aria-expanded")).toBe("false");
  expect(header("failed").textContent).toContain("Failed3");
  expect(header("idle").textContent).toContain("Idle1");
  expect(
    [...container.querySelectorAll("[data-session-id]")].map((row) => row.textContent),
  ).toEqual(["Conversation 1"]);
  await act(async () => header("failed").click());
  expect(onToggleCollapsed).toHaveBeenCalledWith("state:failed");
});

it("lists status rows in order without headers when they are hidden", async () => {
  const states: Record<string, SessionRowStatusKind> = {
    "session-1": "working",
    "session-2": "failed",
  };
  await act(async () =>
    root.render(
      createElement(Window, {
        sessions: makeSessions()
          .slice(0, 4)
          .map((session) => ({ ...session, pinned: session.id === "session-3" })),
        view: { groupBy: ["state"], sort: "newest", hideStateHeaders: true },
        collapsed: true,
        stateOf: (session) => states[session.id] ?? "idle",
      }),
    ),
  );
  expect(
    [...container.querySelectorAll("[data-session-list] > li")].map((row) => row.textContent),
  ).toEqual(["Conversation 3", "Conversation 1", "Conversation 2", "Conversation 0"]);
});

it("lists days without headers after current work when grouped by date", async () => {
  await act(async () =>
    root.render(
      createElement(Window, {
        sessions: makeSessions()
          .slice(0, 3)
          .map((session) => ({ ...session, updatedAt: NOW })),
        view: { groupBy: ["date"], sort: "newest" },
        stateOf: (session) => (session.id === "session-2" ? "working" : "idle"),
      }),
    ),
  );
  expect(
    [...container.querySelectorAll("[data-session-list] > li")].map((row) => row.textContent),
  ).toEqual(["Conversation 2", "Conversation 0", "Conversation 1"]);
});

it("windows a medium-sized list while keeping its focused row mounted after scrolling", async () => {
  await act(async () => root.render(createElement(Window, { sessions: sessions.slice(0, 48) })));
  const viewport = container.querySelector<HTMLElement>("[data-scroll-owner]")!;
  const focused = container.querySelector<HTMLElement>('[data-session-index="0"]')!;
  expect(container.querySelectorAll("[data-session-index]").length).toBeLessThan(28);
  act(() => focused.focus());
  viewport.scrollTop = 2100;
  await act(async () => viewport.dispatchEvent(new Event("scroll")));
  expect(document.activeElement).toBe(focused);
  expect(container.querySelector('[data-session-index="34"]')).not.toBeNull();
});

it("keeps short lists in normal flow", async () => {
  await act(async () => root.render(createElement(Window, { sessions: sessions.slice(0, 12) })));
  expect(container.querySelectorAll("[data-session-index]")).toHaveLength(12);
  expect(container.querySelectorAll("[data-index]")).toHaveLength(0);
});

it("keeps a fixed list offset across filters and follows preceding content when it moves", async () => {
  const resized = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private deliver: (entries: Partial<ResizeObserverEntry>[]) => void) {}
      observe(target: Element, options?: ResizeObserverOptions) {
        // The virtualizer separately observes rows and the scroll viewport with explicit boxes.
        if (options) return;
        resized.set(target, () =>
          this.deliver([{ target, contentRect: new DOMRect(0, 0, 300, 20) }]),
        );
      }
      unobserve(target: Element) {
        resized.delete(target);
      }
      disconnect() {}
    },
  );
  const render = async (count: number) =>
    act(async () => root.render(createElement(Window, { sessions: sessions.slice(0, count) })));
  await render(400);
  const viewport = container.querySelector<HTMLElement>("[data-scroll-owner]")!;
  const list = container.querySelector<HTMLElement>("[data-session-list]")!;
  const offsets: number[] = [];
  const banner = document.createElement("div");
  let height = 48;
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => {
    const top = banner.isConnected ? height : 0;
    offsets.push(top);
    return new DOMRect(0, top, 300, 5000);
  });
  await act(async () => resized.get(viewport)!());
  expect(offsets).toEqual([0]);
  offsets.length = 0;
  await render(160);
  await render(72);
  expect(offsets).toEqual([]);
  // Changing rows changes the UL's height without moving its top.
  await act(async () => resized.get(list)?.());
  await act(async () => resized.get(viewport)!());
  expect(offsets).toEqual([]);
  await act(async () => {
    viewport.insertBefore(banner, list);
  });
  await vi.waitFor(() => expect(offsets).toContain(48));
  height = 24;
  await act(async () => resized.get(banner)!());
  await vi.waitFor(() => expect(offsets).toContain(24));
  await act(async () => banner.remove());
  await vi.waitFor(() => expect(offsets[offsets.length - 1]).toBe(0));
  const previousOffsets = offsets.length;
  await act(async () => root.render(null));
  await render(120);
  const replacement = container.querySelector<HTMLElement>("[data-session-list]")!;
  expect(replacement).not.toBe(list);
  const replacementRead = vi.spyOn(replacement, "getBoundingClientRect");
  await act(async () => resized.get(replacement.parentElement!)!());
  expect(replacementRead).toHaveBeenCalledTimes(1);
  expect(offsets).toHaveLength(previousOffsets);
});

it("takes row heights from the observer batch and reuses them when a filter remounts a row", async () => {
  const observed = new Map<Element, (entry: ResizeObserverEntry) => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private deliver: (entries: ResizeObserverEntry[]) => void) {}
      observe(element: Element) {
        if (element.hasAttribute("data-index"))
          observed.set(element, (entry) => this.deliver([entry]));
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
      disconnect() {}
    },
  );
  const rowReads = vi.fn();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (!this.hasAttribute("data-index")) return 480;
    rowReads();
    return 64;
  });
  const render = async (items: SessionSummary[]) =>
    act(async () => root.render(createElement(Window, { sessions: items })));
  const row = (index: number) => container.querySelector<HTMLElement>(`li[data-index="${index}"]`)!;
  await render(sessions);
  expect(rowReads).toHaveBeenCalledTimes(0);
  const first = row(0);
  const resize = async (element: HTMLElement, height: number) =>
    act(async () =>
      observed.get(element)!({
        target: element,
        borderBoxSize: [{ blockSize: height, inlineSize: 300 }],
      } as unknown as ResizeObserverEntry),
    );
  await resize(first, 83.8);
  expect(row(1).style.transform).toBe("translateY(92px)");
  await render(sessions.slice(1));
  await render(sessions);
  expect(row(0)).not.toBe(first);
  expect(row(1).style.transform).toBe("translateY(92px)");
  await resize(row(0), 44);
  expect(row(1).style.transform).toBe("translateY(52px)");
  expect(rowReads).toHaveBeenCalledTimes(0);
  // Older observers only provide a content box; the library reads the actual border box then.
  await act(async () =>
    observed.get(row(0))!({
      target: row(0),
      contentRect: new DOMRect(0, 0, 300, 64),
      contentBoxSize: [{ blockSize: 64, inlineSize: 300 }],
      borderBoxSize: [],
      devicePixelContentBoxSize: [],
    }),
  );
  expect(row(1).style.transform).toBe("translateY(72px)");
  expect(rowReads).toHaveBeenCalledTimes(1);
});

it("keeps row heights while another sidebar tab hides the list", async () => {
  const observed = new Map<Element, (entry: ResizeObserverEntry) => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private deliver: (entries: ResizeObserverEntry[]) => void) {}
      observe(element: Element) {
        if (element.hasAttribute("data-index"))
          observed.set(element, (entry) => this.deliver([entry]));
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
      disconnect() {}
    },
  );
  await act(async () => root.render(createElement(Window, { sessions })));
  const row = (index: number) => container.querySelector<HTMLElement>(`li[data-index="${index}"]`)!;
  const resize = async (index: number, height: number) =>
    act(async () =>
      observed.get(row(index))!({
        target: row(index),
        borderBoxSize: [{ blockSize: height, inlineSize: height ? 300 : 0 }],
      } as unknown as ResizeObserverEntry),
    );
  await resize(0, 80);
  expect(row(1).style.transform).toBe("translateY(88px)");
  // display: none reports an empty border box for every row.
  await resize(0, 0);
  expect(row(1).style.transform).toBe("translateY(88px)");
});

it("measures the actual row on mount when ResizeObserver is unavailable", async () => {
  vi.stubGlobal("ResizeObserver", undefined);
  await act(async () => root.render(createElement(Window, { sessions })));
  expect(container.querySelector<HTMLElement>('li[data-index="1"]')?.style.transform).toBe(
    "translateY(72px)",
  );
});

it("bounds the first paint around the restored scroll position before viewport measurement", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(0);
  await act(async () => root.render(createElement(Window, { sessions })));
  const viewport = container.querySelector<HTMLElement>("[data-scroll-owner]")!;
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 58_046 });
  viewport.scrollTop = 58 * 250 + 6;
  await act(async () => root.render(createElement(Window, { sessions: [...sessions] })));
  const indexes = [...container.querySelectorAll<HTMLElement>("[data-index]")].map((row) =>
    Number(row.dataset.index),
  );
  expect(indexes).toContain(250);
  expect(indexes).toContain(750);
  expect(indexes.length).toBeLessThanOrEqual(17);
});

it("caps project group sessions to urgent + last 24h (max 10, min 3) and supports expanding", () => {
  const now = 1_700_000_000_000;
  const hour = 60 * 60 * 1000;
  const mk = (id: string, ageHours: number): SessionSummary => ({
    id,
    cwd: "/workspace/one",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
    title: id,
    createdAt: now - ageHours * hour,
    updatedAt: now - ageHours * hour,
  });

  // 14 recent sessions + 1 older urgent session => max 10, urgent always kept
  const manyRecent = [
    ...Array.from({ length: 14 }, (_, i) => mk(`recent-${i}`, i + 1)),
    mk("old-busy", 72),
  ];
  const capped = selectProjectGroupSessions(manyRecent, {
    now,
    expanded: false,
    busyIds: new Set(["old-busy"]),
    approvalIds: new Set(),
    isActive: () => false,
  });
  expect(capped.visible).toHaveLength(10);
  expect(capped.visible.some((s) => s.id === "old-busy")).toBe(true);
  expect(capped.hiddenCount).toBe(5);
  expect(capped.canCollapse).toBe(false);

  // Expanded reveals all and offers Show less
  const expanded = selectProjectGroupSessions(manyRecent, {
    now,
    expanded: true,
    busyIds: new Set(["old-busy"]),
    approvalIds: new Set(),
    isActive: () => false,
  });
  expect(expanded.visible).toHaveLength(15);
  expect(expanded.hiddenCount).toBe(0);
  expect(expanded.canCollapse).toBe(true);

  // All older than 24h => shows newest 3 so the expanded project group is never empty
  const allOld = Array.from({ length: 7 }, (_, i) =>
    mk(`old-${i}`, Math.ceil(PROJECT_GROUP_RECENT_WINDOW_MS / hour) + i + 1),
  );
  const oldCapped = selectProjectGroupSessions(allOld, {
    now,
    expanded: false,
    busyIds: new Set(),
    approvalIds: new Set(),
    isActive: () => false,
  });
  expect(oldCapped.visible.map((s) => s.id)).toEqual(["old-0", "old-1", "old-2"]);
  expect(oldCapped.hiddenCount).toBe(4);

  // A session waiting on background work is in neither id set, but still runs: it is never hidden.
  const waiting = selectProjectGroupSessions(allOld, {
    now,
    expanded: false,
    busyIds: new Set(),
    approvalIds: new Set(),
    isActive: () => false,
    isCurrent: (session) => session.id === "old-6",
  });
  expect(waiting.visible.map((s) => s.id)).toEqual(["old-0", "old-1", "old-6"]);
});

it("toggles Show more and Show less for a project group in All sessions", async () => {
  const now = Date.now();
  const projectSessions: SessionSummary[] = Array.from({ length: 6 }, (_, index) => ({
    id: `old-${index}`,
    cwd: "/workspace/one",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
    title: `Conversation ${index}`,
    createdAt: now - (48 + index) * 60 * 60 * 1000,
    updatedAt: now - (48 + index) * 60 * 60 * 1000,
  }));

  await act(async () =>
    root.render(
      createElement(Window, {
        sessions: projectSessions,
        view: { groupBy: ["project"], sort: "newest" },
      }),
    ),
  );

  expect(container.querySelectorAll("[data-session-id]").length).toBe(3);
  const showMore = container.querySelector<HTMLButtonElement>("[data-global-project-tail] button");
  expect(showMore?.textContent).toBe("Show 3 more");

  await act(async () => {
    showMore?.click();
  });
  expect(container.querySelectorAll("[data-session-id]").length).toBe(6);
  const showLess = container.querySelector<HTMLButtonElement>("[data-global-project-tail] button");
  expect(showLess?.textContent).toBe("Show less");

  await act(async () => {
    showLess?.click();
  });
  expect(container.querySelectorAll("[data-session-id]").length).toBe(3);
});
