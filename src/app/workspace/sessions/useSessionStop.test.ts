// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { useSessionStop, type SessionStopDeps } from "./useSessionStop";
import { appendPreparingHandoff } from "../../../features/sessions/model/handoff";
import { isSessionErrorBlock, sessionIssue } from "../../../features/sessions/model/sessionIssue";
import { registerRemoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { noteShownRun, resetShownRunsForTests } from "../control/shownRuns";

const {
  cancel,
  notify,
  noteStop,
  cancelAdopted,
  adoptedStopping,
  showToast,
  remoteProject,
  orchestrationRun,
  orchestratorStop,
} = vi.hoisted(() => ({
  cancel: vi.fn(),
  cancelAdopted: vi.fn(),
  adoptedStopping: vi.fn(),
  showToast: vi.fn(),
  notify: vi.fn(),
  noteStop: vi.fn(),
  remoteProject: vi.fn(),
  orchestrationRun: vi.fn(),
  orchestratorStop: vi.fn(),
}));
vi.mock("../../../features/connections/model/adoptedSessionCommands", () => ({
  cancelAdoptedTurn: cancelAdopted,
  isAdoptedTurnStopping: adoptedStopping,
}));
vi.mock("../../../shared/ui/ToastRegion", () => ({
  toast: { dismiss: vi.fn(), show: showToast },
}));
vi.mock("../../../features/connections/model/useSharedLocalQueues", () => ({
  noteSharedLocalStop: noteStop,
}));
vi.mock("../../../integrations/harness", async (original) => ({
  ...(await original<typeof import("../../../integrations/harness")>()),
  cancelHarnessTurn: cancel,
}));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { stopForSession: orchestratorStop, forSession: orchestrationRun },
}));
vi.mock("../../../features/connections/model/remoteProjects", () => ({
  remoteProjectFor: remoteProject,
}));
vi.mock("../helpers/workspaceNotify", () => ({ notifyFinishedWorkspace: notify }));
const { hostStop } = vi.hoisted(() => ({ hostStop: vi.fn() }));
vi.mock("../control/stopWithoutPane", () => ({ stopWithoutPane: hostStop }));

let root: Root;
let container: HTMLDivElement;
let stop: ReturnType<typeof useSessionStop>["onStop"];
let stopRoom: (id: string) => Promise<void>;
let deps: SessionStopDeps;
const current = () => deps.sessionsRef.current[0];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  cancel.mockReset();
  hostStop.mockReset().mockResolvedValue(undefined);
  resetShownRunsForTests();
  remoteProject.mockReset();
  orchestrationRun.mockReset();
  orchestratorStop.mockReset();
  notify.mockReset();
  noteStop.mockReset();
  cancelAdopted.mockReset().mockResolvedValue(undefined);
  adoptedStopping.mockReset().mockReturnValue(false);
  showToast.mockClear();
  const session: Session = {
    ...newSession("claude", "/repo"),
    busy: true,
    queuedMessages: [{ id: "q", text: "next", attachments: [] }],
  };
  const sessionsRef = { current: [session] };
  deps = {
    sessionsRef,
    setSessions: (update) => {
      sessionsRef.current = typeof update === "function" ? update(sessionsRef.current) : update;
    },
    turnGen: { current: new Map([[session.id, 1]]) },
    retiringTurns: { current: new Map() },
    flushHarnessEvents: vi.fn(),
    deferWorkspaceWork: vi.fn(),
    tabsRef: { current: [] },
    activeTabIdRef: { current: "" },
    projectTerminalFocusedRef: { current: false },
    onStopRef: { current: () => undefined },
  };
  function Harness() {
    const owner = useSessionStop(deps);
    stop = owner.onStop;
    stopRoom = owner.onStopForRoom;
    return null;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
});

it("looks at no tab or session for a key that is not Escape", () => {
  let reads = 0;
  for (const ref of [deps.tabsRef, deps.sessionsRef] as { current: unknown }[]) {
    const value = ref.current;
    Object.defineProperty(ref, "current", {
      configurable: true,
      get: () => (reads++, value),
    });
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  expect(reads).toBe(0);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(reads).toBeGreaterThan(0);
});

it("waits for the local cancellation owner and reports an unaccepted Room stop", async () => {
  let release!: () => void;
  cancel.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const stopping = stopRoom(current().id);
  let finished = false;
  void stopping.then(() => {
    finished = true;
  });
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(finished).toBe(false);
  release();
  await stopping;
  expect(current().busy).toBe(false);
  cancel.mockRejectedValueOnce(new Error("cancel rejected"));
  await expect(stopRoom(current().id)).rejects.toThrow("cancel rejected");
});
it("holds the turn retirement fence until cancellation settles", async () => {
  let release!: () => void;
  cancel.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const stopping = stopRoom(current().id);
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(deps.retiringTurns.current.has(current().id)).toBe(true);
  release();
  await stopping;
  expect(deps.retiringTurns.current.has(current().id)).toBe(false);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("does not cancel a replacement turn after flushing pending events", () => {
  let original = true;
  deps.flushHarnessEvents = () => {
    original = false;
  };
  act(() =>
    root.render(
      createElement(function Fixture() {
        stop = useSessionStop(deps).onStop;
        return null;
      }),
    ),
  );
  stop(current().id, false, () => original);
  expect(cancel).not.toHaveBeenCalled();
});

it("applies output queued while cancellation was in flight before marking the turn stopped", async () => {
  let release!: () => void;
  cancel.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  // The queue applies whatever arrived since its last flush.
  let pending = false;
  vi.mocked(deps.flushHarnessEvents).mockImplementation(() => {
    if (!pending) return;
    pending = false;
    deps.setSessions((sessions) =>
      sessions.map((session) => ({
        ...session,
        blocks: [
          ...session.blocks,
          { id: "late", role: "assistant", text: "late delta", streaming: true },
        ],
      })),
    );
  });
  stop(current().id);
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  // The provider emits one more delta before it acknowledges Stop.
  pending = true;
  release();
  await vi.waitFor(() => expect(current().busy).toBe(false));
  expect(current().blocks.find((block) => block.id === "late")?.text).toBe("late delta");
  expect(current().blocks.some((block) => block.streaming)).toBe(false);
  // A later flush has nothing left to reopen the stopped turn with.
  deps.flushHarnessEvents();
  expect(current().blocks.some((block) => block.streaming)).toBe(false);
});

it("does not redirect a guarded desktop stop to a new remote or orchestration owner", () => {
  const guard = () => true;
  remoteProject.mockReturnValue({ id: "remote" });
  stop(current().id, false, guard);
  expect(orchestratorStop).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  remoteProject.mockReturnValue(undefined);
  orchestrationRun.mockReturnValue({ leadId: current().id });
  stop(current().id, false, guard);
  expect(orchestratorStop).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it("pauses the queue immediately and keeps events and Stop actionable after delivery failure", async () => {
  let reject!: (error: Error) => void;
  cancel.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
  );
  stop(current().id);
  expect(current().queueStatus).toBe("paused");
  expect(current().busy).toBe(true);
  expect(deps.turnGen.current.get(current().id)).toBe(1);
  reject(new Error("pipe unavailable"));
  await vi.waitFor(() => expect(current().blocks.at(-1)?.text).toContain("pipe unavailable"));
  // AgentTranscript renders this established error block contract as an alert.
  expect(isSessionErrorBlock(current().blocks.at(-1)!)).toBe(true);
  expect(sessionIssue(current())).toBe("failed");
  expect(current().busy).toBe(true);
  expect(deps.turnGen.current.get(current().id)).toBe(1);
  expect(notify).not.toHaveBeenCalled();
  cancel.mockResolvedValueOnce(undefined);
  stop(current().id);
  await vi.waitFor(() => expect(current().busy).toBe(false));
  expect(sessionIssue(current())).toBeUndefined();
  expect(deps.turnGen.current.get(current().id)).toBe(2);
  expect(cancel).toHaveBeenCalledTimes(2);
});

it("cancels the original preparing handoff without clearing its unresolved cleanup source", async () => {
  const source = {
    from: "claude" as const,
    fromModel: "claude:sonnet",
    fromSettings: { thinking: "high" },
    fromProviderSessionId: "claude-original",
  };
  const id = current().id;
  deps.sessionsRef.current = [
    appendPreparingHandoff({ ...current(), pendingSwitch: source }, "claude", "codex", source),
  ];
  stop(id);
  await vi.waitFor(() => expect(current().busy).toBe(false));
  expect(current().blocks.at(-1)?.handoff).toMatchObject({
    status: "cancelled",
    pending: false,
    source,
  });
  expect(current().pendingSwitch).toEqual(source);
  expect(deps.turnGen.current.get(id)).toBe(2);
  expect(cancel).toHaveBeenCalledWith("claude", id);
});

it("stops only the mirrored host run and fences follow-ups preparing on the desktop", async () => {
  const id = current().id;
  deps.sessionsRef.current = [
    { ...current(), busy: false, continuingElsewhere: true, adoptedRunId: "seen-host-run" },
  ];
  stop(id);
  expect(current().queueStatus).toBe("paused");
  expect(deps.turnGen.current.get(id)).toBe(2);
  expect(cancelAdopted).toHaveBeenCalledWith(id, "seen-host-run", undefined);
  expect(cancel).not.toHaveBeenCalled();
  // Only the host mirror may announce that its turn actually finished.
  expect(current().continuingElsewhere).toBe(true);
});

it("binds adopted Stop to the generation displayed when the owner clicks it", () => {
  const id = current().id;
  deps.sessionsRef.current = [
    {
      ...current(),
      busy: false,
      continuingElsewhere: true,
      adoptedRunId: "seen-host-run",
      adoptedAuthorityGeneration: 2,
    },
  ];
  stop(id);
  expect(cancelAdopted).toHaveBeenCalledWith(id, "seen-host-run", 2);
});

it("keeps an adopted Stop failure out of the synchronized transcript", async () => {
  deps.sessionsRef.current = [
    { ...current(), busy: false, continuingElsewhere: true, adoptedRunId: "host-run" },
  ];
  cancelAdopted.mockRejectedValueOnce(new Error("Stop delivery could not be confirmed"));
  await act(async () => stop(current().id));
  expect(current().blocks).toEqual([]);
  expect(showToast).toHaveBeenCalledWith(
    expect.objectContaining({
      title: expect.stringContaining("Stop delivery could not be confirmed"),
    }),
  );
  expect(current().continuingElsewhere).toBe(true);
  expect(current().queueStatus).toBe("paused");
});

it("ignores repeated Stop while the same adopted turn is being stopped", () => {
  deps.sessionsRef.current = [
    { ...current(), busy: false, continuingElsewhere: true, adoptedRunId: "host-run" },
  ];
  stop(current().id);
  adoptedStopping.mockReturnValue(true);
  stop(current().id);
  expect(cancelAdopted).toHaveBeenCalledOnce();
  expect(deps.turnGen.current.get(current().id)).toBe(2);
});

it.each(["success", "failure"])(
  "does not overwrite a newer turn when an old Stop settles with %s",
  async (outcome) => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    cancel.mockImplementationOnce(
      () =>
        new Promise<void>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    const id = current().id;
    stop(id);
    deps.turnGen.current.set(id, 2);
    deps.sessionsRef.current = [{ ...current(), busy: true, queueStatus: undefined }];
    if (outcome === "success") resolve();
    else reject(new Error("old failure"));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(current().busy).toBe(true);
    expect(sessionIssue(current())).toBeUndefined();
    expect(deps.turnGen.current.get(id)).toBe(2);
    expect(notify).not.toHaveBeenCalled();
  },
);

it("tells the shared queue about Stop so an unsettled send pauses it when it settles", () => {
  const id = current().id;
  stop(id);
  expect(noteStop).toHaveBeenCalledExactlyOnceWith(id);
});

function ownByHost(): string {
  const id = current().id;
  deps.sessionsRef.current = [
    {
      ...current(),
      hostBinding: {
        kind: "local-host",
        machineId: "local",
        environmentId: "home",
        projectId: "project",
        sessionId: id,
        authorityGeneration: 1,
        created: true,
      },
    },
  ];
  return id;
}

it("stops a Host chat through its pane, and through the Host without one", () => {
  const id = ownByHost();
  const ownerStop = vi.fn();
  const detach = registerRemoteSessionActions(id, { stop: ownerStop } as never);
  stop(id);
  expect(ownerStop).toHaveBeenCalledOnce();
  expect(hostStop).not.toHaveBeenCalled();
  detach();
  stop(id);
  expect(ownerStop).toHaveBeenCalledOnce();
  expect(hostStop).toHaveBeenCalledExactlyOnceWith(id, current(), expect.any(Function));
  expect(cancel).not.toHaveBeenCalled();
  expect(cancelAdopted).not.toHaveBeenCalled();
  expect(noteStop).not.toHaveBeenCalled();
});

it("stops the shown run through the Host while the pane has only cached messages", () => {
  const id = ownByHost();
  const ownerStop = vi.fn();
  let source: unknown;
  const detach = registerRemoteSessionActions(id, {
    stop: ownerStop,
    approvalSource: () => source,
  } as never);
  // Without a shown run there is nothing to stop but a message the pane is preparing.
  stop(id);
  expect(ownerStop).toHaveBeenCalledOnce();
  expect(hostStop).not.toHaveBeenCalled();
  noteShownRun(id, { status: "running", runId: "run-1", updatedAt: 1 });
  stop(id);
  expect(hostStop).toHaveBeenCalledOnce();
  // A current pane stops its own run.
  source = {};
  stop(id);
  expect(ownerStop).toHaveBeenCalledTimes(3);
  expect(hostStop).toHaveBeenCalledOnce();
  detach();
});

it("stops a Host chat for the Room through its Host and reports the Host's answer", async () => {
  const id = ownByHost();
  const ownerStop = vi.fn();
  const detach = registerRemoteSessionActions(id, {
    stop: ownerStop,
    approvalSource: () => ({}),
  } as never);
  await stopRoom(id);
  expect(ownerStop).toHaveBeenCalledOnce();
  expect(hostStop).toHaveBeenCalledExactlyOnceWith(id, current(), expect.any(Function));
  hostStop.mockRejectedValueOnce(new Error("Permission denied"));
  await expect(stopRoom(id)).rejects.toThrow("Permission denied");
  expect(cancel).not.toHaveBeenCalled();
  detach();
});

it("stops a closed chat through its Host", () => {
  stop("closed-chat");
  expect(hostStop).toHaveBeenCalledExactlyOnceWith("closed-chat", undefined, expect.any(Function));
  expect(cancel).not.toHaveBeenCalled();
});

it("shows why a Stop without a pane failed, or gives the reason to a caller that waits", async () => {
  const id = ownByHost();
  hostStop.mockRejectedValue(new Error("Permission denied"));
  await act(async () => void stop(id));
  expect(showToast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: expect.stringContaining("Permission denied") }),
  );
  await expect(stop(id, false, undefined, true)).rejects.toThrow("Permission denied");
  expect(showToast).toHaveBeenCalledOnce();
  hostStop.mockImplementation(async (_id, _session, onUnconfirmed) => onUnconfirmed());
  await stop(id, false, undefined, true);
  expect(showToast).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Could not stop it. Try again." }),
  );
});
