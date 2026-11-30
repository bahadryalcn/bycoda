// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { registerRemoteSessionActions } from "../../../../features/connections/model/remoteSessionActions";
import { newSession } from "../../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../../features/sessions/model/sessionsStore";
import { useSubmitSession } from "./useSubmitSession";
import type { SubmitDeps } from "./submitTypes";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetSessionsStore([]);
});

async function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const session = newSession("codex", "/repo");
  resetSessionsStore([session]);
  const deps = {
    refs: {
      windowTransferPendingRef: { current: false },
      movingSessionIds: { current: new Set<string>() },
      editedResends: { isActive: () => false },
      retiringTurns: { current: new Map<string, number>() },
    },
    workspaceNavigation: { isSwitching: () => false },
  } as unknown as SubmitDeps;
  let api!: ReturnType<typeof useSubmitSession>;
  function Probe() {
    api = useSubmitSession(deps);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  return { api, id: session.id, close: () => act(async () => root.unmount()) };
}

const pane = (submit: () => boolean) => ({
  buildPlan: vi.fn(),
  submit: vi.fn(submit),
  saveDraft: vi.fn(),
  stop: vi.fn(),
  rewind: vi.fn(async () => true),
  compact: vi.fn(() => true),
  approve: vi.fn(),
  answer: vi.fn(),
});

it("sends once to a conversation whose pane is still opening", async () => {
  const { api, id, close } = await setup();
  const sent = api.submitWhenOpen(id, "Start here", []);
  const actions = pane(() => true);
  const release = registerRemoteSessionActions(id, actions);
  expect(await sent).toBe(true);
  expect(actions.submit).toHaveBeenCalledExactlyOnceWith("Start here", [], undefined);
  release();
  await close();
});

it("reports a message that no pane took", async () => {
  vi.useFakeTimers();
  const { api, id, close } = await setup();
  const sent = api.submitWhenOpen(id, "Start here", []);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await sent).toBe(false);
  await close();
});
