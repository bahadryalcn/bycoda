// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabList, Tabs } from "../../shared/ui/Tabs";
import { setLanguagePreference } from "../../shared/i18n";
import { passTimeouts } from "../../shared/ui/testing/tooltipText.test-support";
import { TOOLTIP_DELAY_MS } from "../../shared/ui/Tooltip";
import { chooseSidebarDiffStatFit, useSidebarTabs } from "./useSidebarTabs";

const resizeListeners = new Map<Element, Set<(entry: ResizeObserverEntry) => void>>();

vi.mock("../../shared/lib/observeResize", () => ({
  observeResize: (element: Element, listener: (entry: ResizeObserverEntry) => void) => {
    let set = resizeListeners.get(element);
    if (!set) {
      set = new Set();
      resizeListeners.set(element, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) resizeListeners.delete(element);
    };
  },
}));

function triggerResize(target: Element) {
  const entry = {
    target,
    borderBoxSize: [],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
    contentRect: target.getBoundingClientRect(),
  } as unknown as ResizeObserverEntry;
  for (const listener of resizeListeners.get(target) ?? []) listener(entry);
}

let root: Root;
let container: HTMLDivElement;

function TabsHarness(props: {
  files: number;
  additions: number;
  deletions: number;
  includesNestedRepositories?: boolean;
}) {
  const { workspaceTabItems } = useSidebarTabs({
    workingSessionCount: 0,
    changeStats: {
      files: props.files,
      additions: props.additions,
      deletions: props.deletions,
    },
    changeScope: { title: "main", branch: true },
    changeScopeLabel: "main",
    includesNestedRepositories: props.includesNestedRepositories,
    onTabChange: vi.fn(),
  });
  return (
    <Tabs value="changes" onValueChange={vi.fn()}>
      <TabList label="Workspace">{workspaceTabItems}</TabList>
    </Tabs>
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  await setLanguagePreference("en");
  resizeListeners.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resizeListeners.clear();
  await setLanguagePreference("en");
  vi.unstubAllGlobals();
});

describe("chooseSidebarDiffStatFit", () => {
  it("keeps exact numbers when they fit, compacts when they overflow, and hides when compact overflows", () => {
    expect(
      chooseSidebarDiffStatFit({
        availableWidth: 120,
        fullWidth: 96,
        compactWidth: 68,
        hasCompact: true,
      }),
    ).toBe("full");
    expect(
      chooseSidebarDiffStatFit({
        availableWidth: 80,
        fullWidth: 96,
        compactWidth: 68,
        hasCompact: true,
      }),
    ).toBe("compact");
    expect(
      chooseSidebarDiffStatFit({
        availableWidth: 50,
        fullWidth: 96,
        compactWidth: 68,
        hasCompact: true,
      }),
    ).toBe("none");
    // Numbers under 1,000 have no shorter compact form and hide rather than clip.
    expect(
      chooseSidebarDiffStatFit({
        availableWidth: 30,
        fullWidth: 48,
        compactWidth: null,
        hasCompact: false,
      }),
    ).toBe("none");
  });
});

describe("useSidebarTabs", () => {
  it("switches the Changes tab numbers to compact instead of clipping them when space is tight", async () => {
    await act(async () =>
      root.render(createElement(TabsHarness, { files: 12, additions: 10764, deletions: 2095 })),
    );
    const tab = container.querySelector<HTMLElement>('[role="tab"][aria-label^="Changes"]')!;
    const stats = tab.querySelector<HTMLElement>(".workspace-tab-stats")!;
    expect(stats.getAttribute("data-fit")).toBe("full");
    expect(stats.textContent).toBe("+10,764−2,095");

    // Simulate a tab too narrow for full "+10,764 −2,095" (100px) but wide enough for "+10.8K −2.1K" (72px).
    Object.defineProperty(tab, "clientWidth", { configurable: true, value: 84 });
    const contentSpan = stats.firstElementChild as HTMLElement;
    Object.defineProperty(contentSpan, "scrollWidth", { configurable: true, value: 100 });
    await act(async () => {
      triggerResize(tab);
    });
    expect(stats.getAttribute("data-fit")).toBe("compact");
    expect(stats.textContent).toBe("+10.8K−2.1K");

    // If even the compact form does not fit, hide the churn rather than clip digits.
    const compactSpan = stats.firstElementChild as HTMLElement;
    Object.defineProperty(compactSpan, "scrollWidth", { configurable: true, value: 72 });
    Object.defineProperty(tab, "clientWidth", { configurable: true, value: 50 });
    await act(async () => {
      triggerResize(tab);
    });
    expect(stats.getAttribute("data-fit")).toBe("none");
    expect(stats.textContent).toBe("");
  });

  it("keeps compact mode across count updates without flashing full and re-measures when the file count badge grows", async () => {
    await act(async () =>
      root.render(createElement(TabsHarness, { files: 9, additions: 10764, deletions: 2095 })),
    );
    const tab = container.querySelector<HTMLElement>('[role="tab"][aria-label^="Changes"]')!;
    const stats = tab.querySelector<HTMLElement>(".workspace-tab-stats")!;
    const badge = tab.querySelector<HTMLElement>("[data-workspace-tab-file-count]")!;

    Object.defineProperty(tab, "clientWidth", { configurable: true, value: 120 });
    let badgeWidth = 18;
    badge.parentElement!.style.display = "contents";
    badge.getBoundingClientRect = () =>
      ({
        width: badgeWidth,
        height: 16,
        top: 0,
        left: 0,
        right: badgeWidth,
        bottom: 16,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const fullSpan = stats.firstElementChild as HTMLElement;
    Object.defineProperty(fullSpan, "scrollWidth", { configurable: true, value: 96 });
    await act(async () => {
      triggerResize(tab);
    });
    expect(stats.getAttribute("data-fit")).toBe("full");

    // File badge grows from 1 digit to 3 digits ("999+"), reducing the budget without resizing the tab.
    badgeWidth = 42;
    await act(async () =>
      root.render(createElement(TabsHarness, { files: 1200, additions: 10764, deletions: 2095 })),
    );
    expect(stats.getAttribute("data-fit")).toBe("compact");
    expect(stats.textContent).toBe("+10.8K−2.1K");

    // Subsequent same-length churn updates stay compact instead of reverting to full.
    const seenFits: (string | null)[] = [];
    const observer = new MutationObserver(() => seenFits.push(stats.getAttribute("data-fit")));
    observer.observe(stats, { attributes: true, attributeFilter: ["data-fit"] });
    await act(async () =>
      root.render(createElement(TabsHarness, { files: 1200, additions: 10765, deletions: 2096 })),
    );
    observer.disconnect();
    expect(seenFits).not.toContain("full");
    expect(stats.getAttribute("data-fit")).toBe("compact");
    expect(stats.textContent).toBe("+10.8K−2.1K");
  });

  it("mentions nested repositories only when the total includes some", async () => {
    await act(async () =>
      root.render(createElement(TabsHarness, { files: 12, additions: 10764, deletions: 2095 })),
    );
    expect(
      container.querySelector('[role="tab"][aria-label^="Changes"]')!.getAttribute("aria-label"),
    ).not.toContain("Includes nested repositories");
    await act(async () =>
      root.render(
        createElement(TabsHarness, {
          files: 12,
          additions: 10764,
          deletions: 2095,
          includesNestedRepositories: true,
        }),
      ),
    );
    const tab = container.querySelector<HTMLElement>('[role="tab"][aria-label^="Changes"]')!;
    expect(tab.getAttribute("aria-label")).toContain("Includes nested repositories");

    await passTimeouts(TOOLTIP_DELAY_MS + 70, () => {
      tab.dispatchEvent(new Event("pointerover", { bubbles: true }));
    });
    const tooltipEl = document.querySelector('[role="tooltip"]');
    expect(tooltipEl?.textContent).toContain("Includes nested repositories");
  });
});
