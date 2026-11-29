// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "../../../features/sessions/model/session";
import {
  resetSessionsStore,
  setSessions,
  useWorkspaceSessions,
} from "../../../features/sessions/model/sessionsStore";
import { useSessionPersistence, useSessionPersistenceRefs } from "./useSessionPersistence";

const saveSessionIdle = vi.hoisted(() => vi.fn(async (_session: unknown) => ({ summary: null })));
vi.mock("../../../features/sessions/data/sessionStore", () => ({
  persistFingerprint: () => "",
  saveSessionIdle,
  shouldPersistSession: () => true,
  upsertSessionLive: vi.fn(async () => undefined),
}));
vi.mock("../../../features/sessions/data/sessionOutputProjection", () => ({
  needsSessionOutputWrite: () => false,
  pendingSessionOutputSnapshots: () => [],
  subscribePendingSessionOutput: () => () => {},
}));

afterEach(() => {
  vi.unstubAllGlobals();
  saveSessionIdle.mockClear();
});

it("saves an idle session's context reading that Workspace does not re-render for", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const idle = { id: "s1", title: "s1", cwd: "/p", blocks: [] } as unknown as Session;
  resetSessionsStore([idle]);
  let renders = 0;
  function Workspace() {
    renders += 1;
    useSessionPersistence({
      refs: useSessionPersistenceRefs(),
      sessions: useWorkspaceSessions(),
      tabsRef: { current: [] },
      sidebarCwdRef: { current: "/p" },
      removingSessionIds: { current: new Set() },
      switchingWorktrees: { current: new Map() },
      setHistory: vi.fn(),
      localHostReachable: { current: true },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Workspace)));
  // Let the mount's debounced flush (which reads the live store) settle first.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
  const saves = saveSessionIdle.mock.calls.length;
  const before = renders;

  await act(async () => {
    setSessions((current) => [{ ...current[0], context: { used: 42 } } as Session]);
  });

  expect(renders).toBe(before);
  await vi.waitFor(() => expect(saveSessionIdle).toHaveBeenCalledTimes(saves + 1));
  expect((saveSessionIdle.mock.calls[saves][0] as Session).context).toEqual({ used: 42 });
  await act(async () => root.unmount());
});
