// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  observeRemoteStop,
  REMOTE_STOP_CONFIRM_MS,
  resetRemoteStopsForTests,
} from "../../../features/connections/model/remoteTurnStop";
import { noteShownRun, resetShownRunsForTests } from "../control/shownRuns";
import { useStopSessionForRemoval } from "./useSessionMoveGuards";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { appendPreparingHandoff } from "../../../features/sessions/model/handoff";

const host = vi.hoisted(() => ({
  read: vi.fn(),
  dispatch: vi.fn(),
  listed: vi.fn(),
  cancel: vi.fn(),
  remote: vi.fn(),
  sessions: { current: [] as Session[] },
}));
vi.mock("../../../features/connections/model/connections", () => ({
  remoteSessionFor: host.remote,
}));
vi.mock("../../../features/connections/model/localHostState", () => ({
  localHostSessionRow: host.listed,
  subscribeLocalHost: () => () => {},
}));
vi.mock("../../../features/sessions/model/sessionsStore", () => ({ sessionsRef: host.sessions }));
vi.mock("../../../features/sessions/data/sessionStore", () => ({
  getSession: async () => ({ id: "closed" }),
}));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { stopForSession: host.cancel },
}));
vi.mock("../../../integrations/harness", () => ({ cancelHarnessTurn: host.cancel }));
vi.mock("../control/startedChat", () => ({
  findStartedChat: async () => ({ sessionId: "closed", environmentId: "here" }),
  readStartedChat: host.read,
  startedChatClient: () => ({ dispatchCommand: host.dispatch }),
}));

let root: Root;
let stop: ReturnType<typeof useStopSessionForRemoval>;
const running = { status: "running", runId: "seen", updatedAt: 2, revision: 5 } as const;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.listed.mockReset().mockReturnValue({ summary: running });
  host.read.mockReset().mockResolvedValue(running);
  host.dispatch.mockReset().mockResolvedValue({ revision: 6 });
  host.cancel.mockReset();
  host.remote.mockReset();
  host.sessions.current = [];
  noteShownRun("closed", running);
  function Probe() {
    stop = useStopSessionForRemoval({
      turnGen: { current: new Map() },
      flushHarnessEvents: vi.fn(),
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  resetRemoteStopsForTests();
  resetShownRunsForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("a tab-close confirmation cannot cancel a running chat without a tab", async () => {
  await expect(stop("closed", {})).rejects.toThrow("Wait for the current run");
  await expect(stop("closed")).rejects.toThrow("Wait for the current run");
  expect(host.dispatch).not.toHaveBeenCalled();
  expect(host.cancel).not.toHaveBeenCalled();
});

it("does not retarget Stop if the displayed run changed during confirmation", async () => {
  noteShownRun("closed", { ...running, runId: "new", updatedAt: 3 });
  await expect(stop("closed", { stopRunId: "seen" })).rejects.toThrow("not stopped");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("waits for the confirmed turn to end after Stop is accepted", async () => {
  const removed = vi.fn();
  const pending = stop("closed", { stopRunId: "seen" }).then(removed);
  await vi.waitFor(() => expect(host.dispatch).toHaveBeenCalledOnce());
  expect(host.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "closed", type: "cancel", runId: "seen" }),
  );
  expect(removed).not.toHaveBeenCalled();
  observeRemoteStop("closed", { status: "idle", runId: "seen", revision: 7 });
  await pending;
  expect(removed).toHaveBeenCalledOnce();
  expect(host.cancel).not.toHaveBeenCalled();
});

it("keeps the chat when a different turn starts as Stop settles", async () => {
  const pending = stop("closed", { stopRunId: "seen" });
  await vi.waitFor(() => expect(host.dispatch).toHaveBeenCalledOnce());
  const next = { ...running, runId: "next", revision: 7, updatedAt: 3 };
  noteShownRun("closed", next);
  observeRemoteStop("closed", next);
  await expect(pending).rejects.toThrow("Wait for the current run");
  expect(host.dispatch).toHaveBeenCalledOnce();
});

it("does not try to stop a run that ended while its confirmation was open", async () => {
  const idle = { ...running, status: "idle", updatedAt: 3 } as const;
  noteShownRun("closed", idle);
  host.listed.mockReturnValue({ summary: idle });
  await expect(stop("closed", { stopRunId: "seen" })).resolves.toBeUndefined();
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("requires a reviewed run for a busy open tab or a preparing handoff", async () => {
  const session = newSession("cursor", "/home/project");
  host.listed.mockReturnValue(undefined);
  host.sessions.current = [{ ...session, busy: true }];
  await expect(stop(session.id, {})).rejects.toThrow("Wait for the current run");
  host.sessions.current = [appendPreparingHandoff(session, "cursor", "claude")];
  await expect(stop(session.id, {})).rejects.toThrow("Wait for the current run");
  expect(host.cancel).not.toHaveBeenCalled();
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("allows a finished copy with a stale continuingElsewhere flag", async () => {
  const session = { ...newSession("cursor", "/home/project"), continuingElsewhere: true };
  host.sessions.current = [session];
  host.listed.mockReturnValue(undefined);
  await expect(stop(session.id, {})).resolves.toBe(session);
  expect(host.cancel).not.toHaveBeenCalled();
});

it("stops the Host id shown in a busy remote tab, never its desktop provider", async () => {
  const session = { ...newSession("cursor", "remote://here/shop"), busy: true };
  host.sessions.current = [session];
  host.remote.mockReturnValue("closed");
  host.listed.mockReturnValue({ summary: { ...running, runId: "unrelated" } });
  const pending = stop(session.id, { stopRunId: "seen" });
  await vi.waitFor(() => expect(host.dispatch).toHaveBeenCalledOnce());
  observeRemoteStop(session.id, { status: "idle", runId: "seen", revision: 7 });
  await expect(pending).resolves.toBe(session);
  expect(host.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "closed", runId: "seen", type: "cancel" }),
  );
  expect(host.cancel).not.toHaveBeenCalled();
});

it("defers to the Host when Stop was accepted but the list still says running", async () => {
  vi.useFakeTimers();
  const pending = expect(stop("closed", { stopRunId: "seen" })).resolves.toBeUndefined();
  await vi.advanceTimersByTimeAsync(REMOTE_STOP_CONFIRM_MS + 1);
  await pending;
  expect(host.dispatch).toHaveBeenCalledOnce();
});
