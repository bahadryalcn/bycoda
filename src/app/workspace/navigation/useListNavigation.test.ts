// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListNavigation, type ListNavigationDeps } from "./useListNavigation";
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import type { Session } from "../../../features/sessions/model/session";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import type { SessionNavigationItem } from "../../../features/sessions/model/sessionNavigation";

const PC = "G:/Projects/shop";
const MAC = "remote://mac-env/Users/me/shop";

const items: SessionNavigationItem[] = [
  { id: "L1", cwd: PC },
  { id: "same", cwd: PC },
  { id: "same", cwd: MAC },
  { id: "R-host-2", cwd: MAC },
];

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

/** The open session, a shell of the given project: its Host id is the one the list names. */
function mount(shell: { id: string; cwd: string }, hostId?: string) {
  if (hostId) rememberRemoteSession(shell.id, hostId);
  const select = {
    history: vi.fn(async () => undefined),
    remote: vi.fn(),
    prefetch: vi.fn(),
  };
  const deps = {
    tabs: [],
    tabsRef: { current: [{ id: "tab", focusedId: shell.id } as unknown as WorkspaceTab] },
    activeTabIdRef: { current: "tab" },
    sessionsRef: { current: [{ id: shell.id, cwd: shell.cwd } as Session] },
    sessionNavigationIdsRef: { current: items },
    projectCwdRef: { current: PC },
    linkedSessionUpdatesRef: { current: new Map() },
    setComposerFocused: vi.fn(),
    setTabs: vi.fn(),
    ensureOpenSession: vi.fn(async () => null),
    onPrefetchHistorySession: select.prefetch,
    onSelectHistorySession: select.history,
    onSelectRemoteSession: select.remote,
    revealLinkedSessionUpdate: vi.fn(),
    onSelectProject: vi.fn(),
  } satisfies ListNavigationDeps;
  let navigation!: ReturnType<typeof useListNavigation>;
  const root = createRoot(document.createElement("div"));
  function Harness() {
    navigation = useListNavigation(deps);
    return null;
  }
  act(() => root.render(createElement(Harness)));
  return { navigation, select, deps, dispose: () => act(() => root.unmount()) };
}

describe("keyboard stepping through a project's list on two computers", () => {
  it("steps down from this computer's last row into the other computer's first, same id included", async () => {
    // This computer's "same"; the next row is the other computer's session with the same id.
    const open = mount({ id: "same", cwd: PC });
    await act(async () => open.navigation.onNavigateSessionList(1));
    expect(open.select.remote).toHaveBeenCalledExactlyOnceWith(MAC, "same");
    expect(open.select.history).not.toHaveBeenCalled();
    open.dispose();
  });

  it("steps up from the other computer's first row back onto this computer's last", async () => {
    const open = mount({ id: "shell-1", cwd: MAC }, "same");
    await act(async () => open.navigation.onNavigateSessionList(-1));
    expect(open.select.history).toHaveBeenCalledExactlyOnceWith("same");
    expect(open.select.remote).not.toHaveBeenCalled();
    open.dispose();
  });

  it("keeps a step inside one computer on that computer", async () => {
    const open = mount({ id: "shell-2", cwd: MAC }, "same");
    await act(async () => open.navigation.onNavigateSessionList(1));
    expect(open.select.remote).toHaveBeenCalledExactlyOnceWith(MAC, "R-host-2");
    expect(open.select.history).not.toHaveBeenCalled();
    open.dispose();
  });

  it("steps inside the current tab when its session runs in a checkout of the project", async () => {
    const open = mount({ id: "L1", cwd: `${PC}-worktree` });
    await act(async () => open.navigation.onNavigateSessionList(1, true));
    expect(open.deps.ensureOpenSession).toHaveBeenCalledWith("same");
    expect(open.select.history).not.toHaveBeenCalled();
    open.dispose();
  });

  it("wraps from the last row to the first across the two computers", async () => {
    const open = mount({ id: "shell-3", cwd: MAC }, "R-host-2");
    await act(async () => open.navigation.onNavigateSessionList(1));
    expect(open.select.history).toHaveBeenCalledExactlyOnceWith("L1");
    open.dispose();
  });

  it("publishes the drawn rows with their owners for the next step", () => {
    const open = mount({ id: "L1", cwd: PC });
    open.navigation.onSessionNavigationOrder([{ id: "only", cwd: MAC }]);
    expect(open.deps.sessionNavigationIdsRef.current).toEqual([{ id: "only", cwd: MAC }]);
    open.dispose();
  });
});
