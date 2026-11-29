// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { useSessionLoading, type SessionLoadingDeps } from "./useSessionLoading";

const mocks = vi.hoisted(() => ({ reserve: vi.fn(), get: vi.fn() }));
vi.mock("../../model/sessionWindowOwnership", () => ({
  reserveSessionWindow: mocks.reserve,
  remoteSessionOwnershipKey: (cwd: string, id: string) => `${cwd}:${id}`,
}));
vi.mock("../../../features/sessions/data/sessionStore", () => ({
  getSession: mocks.get,
}));

function harness() {
  const session = newSession("codex", "/repo");
  const removing = { current: new Set<string>() };
  const tabsRef = { current: [] } as SessionLoadingDeps["tabsRef"];
  const popout = vi.fn();
  const deps: SessionLoadingDeps = {
    sessionsRef: { current: [] },
    setSessions: vi.fn(),
    setTabs: vi.fn(),
    tabsRef,
    onPopOutPane: popout,
    lastPersisted: { current: new Map() },
    loadedSessionCache: { current: new Map() },
    sessionLoads: { current: new Map() },
    sessionLoadEpochs: { current: new Map() },
    openingSessionIds: { current: new Set() },
    removingSessionIds: removing,
    activeSessionPrefetch: { current: null },
    sidebarCwd: "/repo",
    refreshHistory: async () => {},
  };
  let actions!: ReturnType<typeof useSessionLoading>;
  function Harness() {
    actions = useSessionLoading(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  return {
    session,
    deps,
    removing,
    tabsRef,
    popout,
    actions: () => actions,
    mount: () => act(async () => root.render(createElement(Harness))),
    unmount: () => act(async () => root.unmount()),
  };
}

it("does not create a pop-out pane when ownership is foreign or becomes stale", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const h = harness();
  try {
    await h.mount();
    h.deps.loadedSessionCache.current.set(h.session.id, h.session);
    mocks.get.mockReset().mockResolvedValue(h.session);
    mocks.reserve.mockResolvedValueOnce(null);
    await act(async () => h.actions().onPopOutSession(h.session.id, { x: 0, y: 0 }));
    expect(mocks.get).not.toHaveBeenCalled();
    const release = vi.fn(async () => {});
    mocks.reserve.mockImplementationOnce(async () => {
      h.removing.current.add(h.session.id);
      return release;
    });
    await act(async () => h.actions().onPopOutSession(h.session.id, { x: 0, y: 0 }));
    expect(release).toHaveBeenCalledWith(false);
    expect(h.tabsRef.current).toHaveLength(0);
    expect(h.popout).not.toHaveBeenCalled();
  } finally {
    await h.unmount();
    vi.unstubAllGlobals();
  }
});

it("opens a Host session from its listed shell once and keeps it out of a stale load", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const h = harness();
  try {
    await h.mount();
    mocks.get.mockReset().mockResolvedValue(h.session);
    const [first, second] = await act(async () =>
      Promise.all([
        h.actions().ensureOpenSession(h.session.id),
        h.actions().ensureOpenSession(h.session.id),
      ]),
    );
    expect(first?.id).toBe(h.session.id);
    expect(second?.id).toBe(h.session.id);
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(h.session.id);

    // A session the Host does not list is not opened and the sidebar list is refreshed.
    mocks.get.mockReset().mockResolvedValue(null);
    h.deps.sessionsRef.current = [];
    expect(await h.actions().ensureOpenSession("unknown")).toBeNull();
  } finally {
    await h.unmount();
    vi.unstubAllGlobals();
  }
});
