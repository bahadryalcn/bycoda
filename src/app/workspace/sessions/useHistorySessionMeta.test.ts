// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHistorySessionMeta, type HistorySessionMetaDeps } from "./useHistorySessionMeta";

const storage = vi.hoisted(() => ({ pin: vi.fn(), message: vi.fn() }));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: storage.message } }));
vi.mock("../../../features/sessions/data/sessionStore", () => ({
  setSessionPinned: storage.pin,
  shouldPersistSession: () => true,
  setSessionLinkedWorkItem: vi.fn(),
}));
let root: Root;
let deps: HistorySessionMetaDeps;
let actions: ReturnType<typeof useHistorySessionMeta>;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  storage.pin.mockReset().mockResolvedValue(undefined);
  storage.message.mockReset().mockResolvedValue(undefined);
  deps = {
    sessionsRef: { current: [] },
    setSessions: vi.fn(),
    history: ["one", "two"].map((id) => ({
      id,
      cwd: "/repo",
      harness: "claude",
      model: "",
      runtimeMode: "auto",
      title: id,
      createdAt: 1,
      updatedAt: 1,
      pinned: false,
    })),
    setHistory: (update) => {
      deps.history = typeof update === "function" ? update(deps.history) : update;
    },
    setStoredLinkedSessions: vi.fn(),
    loadedSessionCache: { current: new Map() },
    invalidateLoadedSession: vi.fn(),
    setLinkedWorkItemPanels: vi.fn(),
    refreshHistory: vi.fn(async () => undefined),
    sidebarCwd: "/repo",
  };
  function Harness() {
    actions = useHistorySessionMeta(deps);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "keeps the previous pin state when saving pinned=%s fails and permits retry",
  async (pinned) => {
    deps.history[0] = { ...deps.history[0], pinned: !pinned };
    storage.pin.mockRejectedValueOnce(new Error("Disk unavailable"));
    await actions.onPinHistorySession("one", pinned);
    expect(deps.history.find((entry) => entry.id === "one")?.pinned).toBe(!pinned);
    expect(storage.message).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "danger",
        message: expect.stringContaining("Disk unavailable"),
      }),
    );
    await actions.onPinHistorySession("one", pinned);
    expect(deps.history.find((entry) => entry.id === "one")?.pinned).toBe(pinned);
  },
);

it("retains successful bulk pins while failed IDs remain available for retry", async () => {
  storage.pin.mockImplementation(async (id: string) => {
    if (id === "two") throw new Error("Disk unavailable");
  });
  await actions.onPinHistorySessions(["one", "two"], true);
  expect(deps.history.find((entry) => entry.id === "one")?.pinned).toBe(true);
  expect(deps.history.find((entry) => entry.id === "two")?.pinned).toBe(false);
  expect(storage.message).toHaveBeenCalledOnce();
});
