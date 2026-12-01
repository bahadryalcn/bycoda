import { describe, expect, it, vi } from "vitest";
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: (fn: unknown) => fn,
}));
import { useClosePaneActions, type ClosePaneActionDeps } from "./useClosePaneActions";
import { newTab, splitPane, leafIds, leaf } from "../../../features/workspace/model/layout";
import type { Session } from "../../../features/sessions/model/session";

const unsent = vi.hoisted(() => ({
  later: false,
  close: undefined as (() => boolean) | undefined,
}));
vi.mock("../helpers/unsentClose", () => ({
  closeUnlessUnsent: (_ids: string[], close: () => boolean) => {
    unsent.close = close;
    if (!unsent.later) close();
  },
}));

function setup() {
  const active = newTab("active");
  const background = newTab("target");
  background.layout = splitPane(background.layout, "target", "right", "sibling");
  const tabsRef = { current: [active, background] };
  const deps: ClosePaneActionDeps = {
    activeTab: active,
    tabsRef,
    sessionsRef: {
      current: ["active", "target", "sibling"].map(
        (id) => ({ id, cwd: "/project", blocks: [] }) as unknown as Session,
      ),
    },
    activeTabIdRef: { current: active.id },
    movingTabIds: { current: new Set() },
    windowTransferPendingRef: { current: false },
    onCloseFile: vi.fn(),
    onCloseTab: vi.fn(),
    onClearTabSession: vi.fn(),
    refreshHistory: vi.fn(async () => undefined),
    sidebarCwd: "/project",
    tabCloseScope: "workspace",
    tabWorktreeOf: () => null,
    setTabs: (update) => {
      tabsRef.current = typeof update === "function" ? update(tabsRef.current) : update;
    },
    setComposerFocused: vi.fn(),
  };
  return { deps, active, background, ...useClosePaneActions(deps) };
}

describe("explicit voice pane closure", () => {
  it("closes a pane only if it still can after the question about its message", () => {
    unsent.later = true;
    const { deps, background, onClosePane } = setup();
    onClosePane("target", background.id);
    unsent.later = false;
    expect(leafIds(deps.tabsRef.current[1].layout)).toEqual(["target", "sibling"]);
    deps.movingTabIds.current.add(background.id);
    expect(unsent.close!()).toBe(false);
    deps.movingTabIds.current.clear();
    expect(unsent.close!()).toBe(true);
    expect(leafIds(deps.tabsRef.current[1].layout)).toEqual(["sibling"]);
    expect(unsent.close!()).toBe(false);
  });

  it("keeps the visible project when closing its final projectless title tab", () => {
    const { deps, active } = setup();
    deps.tabCloseScope = "project";
    deps.sessionsRef.current[0].cwd = "~";
    for (const session of deps.sessionsRef.current.slice(1)) session.cwd = "/old-project";
    const { onCloseTitleTab } = useClosePaneActions(deps);
    onCloseTitleTab(active.id);
    expect(deps.onCloseTab).not.toHaveBeenCalled();
    expect(deps.onClearTabSession).toHaveBeenCalledExactlyOnceWith(active.id);
  });

  it("closes the requested background session while retaining its sibling and active tab", () => {
    const { deps, active, background, onClosePane } = setup();
    onClosePane("target", background.id);
    expect(
      leafIds(deps.tabsRef.current.find((entry) => entry.id === background.id)!.layout),
    ).toEqual(["sibling"]);
    expect(deps.tabsRef.current.find((entry) => entry.id === active.id)).toBe(active);
    expect(deps.onCloseTab).not.toHaveBeenCalled();
    expect(deps.setComposerFocused).not.toHaveBeenCalled();
  });
  it("does not fall back to the active tab for a stale target tab", () => {
    const { deps, onClosePane } = setup();
    const before = deps.tabsRef.current;
    onClosePane("target", "retired-tab");
    expect(deps.tabsRef.current).toBe(before);
  });
  it("retains movement guards for explicit targets", () => {
    const { deps, background, onClosePane } = setup();
    deps.movingTabIds.current.add(background.id);
    onClosePane("target", background.id);
    expect(leafIds(deps.tabsRef.current[1].layout)).toEqual(["target", "sibling"]);
  });
  it("routes a final background pane through the existing tab close safeguards", () => {
    const { deps, background, onClosePane } = setup();
    background.layout = leaf("target");
    onClosePane("target", background.id);
    expect(deps.onCloseTab).toHaveBeenCalledWith(background.id);
    expect(deps.onClearTabSession).not.toHaveBeenCalled();
  });
});
