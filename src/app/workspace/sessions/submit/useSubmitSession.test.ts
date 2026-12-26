// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  publishRemoteSessionActionSource,
  registerRemoteSessionActions,
} from "../../../../features/connections/model/remoteSessionActions";
import { newSession } from "../../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../../features/sessions/model/sessionsStore";
import { useSubmitSession } from "./useSubmitSession";
import { beginProjectMove } from "../../../../features/connections/model/projectClones";
import type { SubmitOptions } from "../../helpers/types";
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

it("refuses keyboard and queued sends to the old Host while a draft is moving", async () => {
  const { api, id, close } = await setup();
  const actions = pane(() => true);
  const release = registerRemoteSessionActions(id, actions);
  const finishMove = beginProjectMove(id);
  const onRefused = vi.fn();
  expect(api.onSubmit(id, "keep typing", [], { onRefused })).toBe(false);
  expect(api.submitSession(id, "queued", [], { queuedMessageId: "q" })).toBe(false);
  expect(onRefused).toHaveBeenCalledWith(expect.stringContaining("selected computer"));
  expect(actions.submit).not.toHaveBeenCalled();
  finishMove();
  expect(api.onSubmit(id, "keep typing", [])).toBe(true);
  expect(actions.submit).toHaveBeenCalledOnce();
  release();
  await close();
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

/** Makes the chat a started one, whose pane may still show only cached messages. */
function startChat(id: string) {
  const session = {
    ...newSession("codex", "/repo"),
    id,
    hostBinding: {
      kind: "local-host" as const,
      machineId: "local" as const,
      environmentId: "home",
      projectId: "project",
      sessionId: id,
      authorityGeneration: 1,
      created: true,
    },
  };
  resetSessionsStore([session]);
}

it("waits for a started chat's current messages, then sends once", async () => {
  const { api, id, close } = await setup();
  startChat(id);
  let source: unknown;
  const actions = { ...pane(() => true), approvalSource: () => source as never };
  const release = registerRemoteSessionActions(id, actions);
  const sent = api.submitWhenOpen(id, "Start here", []);
  await Promise.resolve();
  publishRemoteSessionActionSource(id, actions);
  expect(actions.submit).not.toHaveBeenCalled();
  source = { snapshot: {} };
  publishRemoteSessionActionSource(id, actions);
  expect(await sent).toBe(true);
  expect(actions.submit).toHaveBeenCalledOnce();
  release();
  await close();
});

it("lets the pane refuse when the messages never load", async () => {
  vi.useFakeTimers();
  const { api, id, close } = await setup();
  startChat(id);
  const actions = { ...pane(() => false), approvalSource: () => undefined };
  const release = registerRemoteSessionActions(id, actions);
  const sent = api.submitWhenOpen(id, "Start here", []);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await sent).toBe(false);
  expect(actions.submit).toHaveBeenCalledOnce();
  release();
  await close();
});

it("does not wait for the messages of a chat that has not started", async () => {
  const { api, id, close } = await setup();
  const actions = { ...pane(() => true), approvalSource: () => undefined };
  const release = registerRemoteSessionActions(id, actions);
  expect(await api.submitWhenOpen(id, "Start here", [])).toBe(true);
  release();
  await close();
});

it("gives the caller the reason when the message is refused before a pane", async () => {
  const { api, id, close } = await setup();
  startChat(id);
  const onRefused = vi.fn();
  const options: SubmitOptions = { onRefused };
  expect(api.onSubmit(id, "Start here", [], options)).toBe(false);
  expect(onRefused).toHaveBeenCalledExactlyOnceWith(expect.any(String));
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
