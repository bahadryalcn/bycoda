// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  delegatedDiscoveryFailure,
  listDelegatedRunSummaries,
  useDelegatedRunDiscovery,
} from "./useDelegatedRunDiscovery";
import { remoteRequest } from "./connections";
import {
  getSessions,
  resetSessionsStore,
  setSessions,
  subscribeSessionCommits,
} from "../../sessions/model/sessionsStore";
import { registerRemoteSessionActions } from "./remoteSessionActions";
import { notifyRemoteRecovered, recordRemoteConnection, resetRemoteHealth } from "./remoteHealth";
import { remotePath } from "./remoteProjects";
import type { Session } from "../../sessions/model/session";

const discover = vi.hoisted(() => vi.fn(async (_parent: { id: string }): Promise<Session[]> => []));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("./delegatedRunDiscovery", () => ({ discoverDelegatedRuns: discover }));
vi.mock("./connections", () => ({ remoteRequest: vi.fn(), loadRemoteSession: vi.fn() }));
function Probe({ id }: { id: string }) {
  const discovery = useDelegatedRunDiscovery(id, true);
  return discovery.error ?? null;
}

it("waits for a project in a new window before looking for delegated runs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const parent = { id: "p", cwd: "~", modelSettings: {} } as Session;
  const container = document.createElement("div");
  const root = createRoot(container);
  discover.mockClear();
  resetSessionsStore([parent]);
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    expect(discover).not.toHaveBeenCalled();

    discover.mockRejectedValueOnce(new Error("Could not load delegated runs."));
    await act(async () => setSessions([{ ...parent, cwd: "C:/projects/demo" }]));
    expect(discover).toHaveBeenCalledOnce();
    expect(discover.mock.calls[0][0]).toMatchObject({ cwd: "C:/projects/demo" });
    expect(container.textContent).toBe("Could not load delegated runs.");

    await act(async () => setSessions([parent]));
    expect(discover).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("hydrates children and resumes background updates after the live sheet owner closes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const child = { id: "c", cwd: "/p", blocks: [], modelSettings: {} } as unknown as Session;
  const completed = {
    ...child,
    title: "Completed",
    blocks: [{ id: "done", role: "assistant", text: "Done" }],
  } as Session;
  resetSessionsStore([parent]);
  discover.mockResolvedValueOnce([child]);
  const root = createRoot(document.createElement("div"));
  let release = () => {};
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    expect(getSessions()).toEqual([parent, child]);
    release = registerRemoteSessionActions(child.id, {} as never);
    discover.mockResolvedValueOnce([completed]);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(getSessions()[1]).toBe(child);
    release();
    discover.mockResolvedValueOnce([completed]);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(getSessions()[1]).toEqual(completed);
  } finally {
    release();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("publishes a burst of live children before slow reads and keeps progress on failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const children = Array.from({ length: 269 }, (_, i) => ({
    ...parent,
    id: String(i),
    continuingElsewhere: i < 9,
  }));
  resetSessionsStore([parent]);
  const commits = vi.fn();
  const stop = subscribeSessionCommits(commits);
  let offer!: (child: Session) => void;
  let fail!: (error: Error) => void;
  discover.mockImplementationOnce((...args: unknown[]) => {
    offer = args[5] as typeof offer;
    children.slice(0, 9).forEach(offer);
    return new Promise((_, reject) => (fail = reject));
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    expect(getSessions()[1]).toBe(children[0]);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(getSessions()).toEqual([parent, ...children.slice(0, 9)]);
    expect(commits).toHaveBeenCalledTimes(2);
    await act(async () => {
      children.slice(9).forEach(offer);
      fail(new Error("One read failed"));
    });
    expect(getSessions()).toEqual([parent, ...children]);
    expect(commits).toHaveBeenCalledTimes(3);
    expect(container.textContent).toBe("One read failed");
  } finally {
    stop();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("gathers finished children for a second but never holds back a running one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const child = (id: string, continuingElsewhere = false) => ({
    ...parent,
    id,
    continuingElsewhere,
  });
  resetSessionsStore([parent]);
  let offer!: (child: Session) => void;
  discover.mockImplementationOnce((...args: unknown[]) => {
    offer = args[5] as typeof offer;
    offer(child("first"));
    offer(child("done-1"));
    return new Promise(() => {});
  });
  const shown = () => getSessions().map((session) => session.id);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    await act(async () => vi.advanceTimersByTimeAsync(600));
    await act(async () => offer(child("done-2")));
    expect(shown()).toEqual(["p", "first"]);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(shown()).toEqual(["p", "first", "done-1", "done-2"]);
    await act(async () => offer(child("done-3")));
    await act(async () => offer(child("live-1", true)));
    await act(async () => vi.advanceTimersByTimeAsync(60));
    await act(async () => offer(child("live-2", true)));
    await act(async () => vi.advanceTimersByTimeAsync(40));
    expect(shown().slice(4)).toEqual(["done-3", "live-1", "live-2"]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("drops a pending batch when the pane moves to another parent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const other = { ...parent, id: "other" };
  const first = { ...parent, id: "first" };
  const pending = { ...parent, id: "pending" };
  resetSessionsStore([parent, other]);
  let finish!: (children: Session[]) => void;
  discover.mockImplementationOnce((...args: unknown[]) => {
    const offer = args[5] as (child: Session) => void;
    offer(first);
    offer(pending);
    return new Promise((resolve) => (finish = resolve));
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: parent.id })));
    await act(async () => root.render(createElement(Probe, { id: other.id })));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    await act(async () => finish([first, pending]));
    expect(getSessions()).toEqual([parent, other, first]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows the first child immediately and does not bring back one removed meanwhile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const child = (id: string) => ({ id, cwd: "/p", modelSettings: {} }) as Session;
  const [first, second] = [child("first"), child("second")];
  resetSessionsStore([parent]);
  let finish!: (children: Session[]) => void;
  discover.mockImplementationOnce((...args: unknown[]) => {
    (args[5] as (child: Session) => void)(first);
    return new Promise((resolve) => (finish = resolve));
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    expect(getSessions()).toEqual([parent, first]);
    await act(async () => setSessions([parent]));
    await act(async () => finish([first, second]));
    expect(getSessions()).toEqual([parent, second]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("keeps 53 unchanged children stable and publishes only a changed child", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const children = Array.from(
    { length: 53 },
    (_, i) =>
      ({
        id: String(i),
        cwd: "/p",
        modelSettings: {},
      }) as Session,
  );
  resetSessionsStore([parent]);
  const burst = async (...args: unknown[]) => {
    children.forEach(args[5] as (child: Session) => void);
    return children;
  };
  discover.mockImplementationOnce(burst).mockImplementationOnce(burst);
  const commits = vi.fn();
  const stop = subscribeSessionCommits(commits);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    const initial = getSessions();
    expect(initial).toHaveLength(54);
    expect(commits).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(getSessions()).toBe(initial);
    discover.mockResolvedValueOnce([{ ...children[0], title: "Updated" }, ...children.slice(1)]);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(getSessions()[1].title).toBe("Updated");
    expect(getSessions().filter((row, i) => row !== initial[i])).toHaveLength(1);
  } finally {
    stop();
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("leaves unchanged children alone when their chat is hidden and shown again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const row = { id: "c", cwd: "/p", modelSettings: {}, title: "Old" } as Session;
  const child = { ...row, title: "Finished" } as Session;
  resetSessionsStore([parent, row]);
  discover.mockResolvedValueOnce([child]).mockResolvedValueOnce([child]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { key: "first", id: "p" })));
    const shown = getSessions();
    expect(shown[1].title).toBe("Finished");
    await act(async () => root.render(createElement(Probe, { key: "second", id: "p" })));
    expect(getSessions()).toBe(shown);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("clears a stale local busy flag when discovery reports the delegated turn settled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
  const blocks = [{ id: "reply", role: "assistant", text: "Finished" }] as Session["blocks"];
  const child = {
    id: "c",
    cwd: "/p",
    modelSettings: {},
    blocks,
    busy: true,
    continuingElsewhere: true,
    adoptedRunId: "host-turn",
  } as Session;
  resetSessionsStore([parent, child]);
  // desktopCopyOf omits the native busy flag. The Host may settle without a transcript update.
  const { busy: _busy, ...settled } = child;
  discover.mockResolvedValueOnce([
    { ...settled, continuingElsewhere: undefined, adoptedRunId: undefined },
  ]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    const updated = getSessions()[1];
    expect(updated.busy).toBeFalsy();
    expect(updated.continuingElsewhere).toBeUndefined();
    expect(updated.adoptedRunId).toBeUndefined();
    expect(updated.blocks).toBe(blocks);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it.each(["streamed", "owner", "removed", "arrived"])(
  "does not replace a child's %s state with a delayed discovery result",
  async (mode) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const parent = { id: "p", cwd: "/p", modelSettings: {} } as Session;
    const oldChild = {
      id: "c",
      cwd: "/p",
      modelSettings: {},
      blocks: [{ id: "reply", role: "assistant", text: "Old reply" }],
    } as Session;
    const latest = {
      ...oldChild,
      blocks: [{ id: "reply", role: "assistant", text: "Newest reply" }],
    } as Session;
    resetSessionsStore(
      mode === "arrived" ? [parent] : [parent, mode === "owner" ? latest : oldChild],
    );
    let resolve!: (children: Session[]) => void;
    discover.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const root = createRoot(document.createElement("div"));
    let release = () => {};
    try {
      await act(async () => root.render(createElement(Probe, { id: "p" })));
      if (mode === "owner") release = registerRemoteSessionActions("c", {} as never);
      else await act(async () => setSessions(mode === "removed" ? [parent] : [parent, latest]));
      await act(async () => resolve([oldChild]));
      expect(getSessions()).toEqual(mode === "removed" ? [parent] : [parent, latest]);
    } finally {
      release();
      await act(async () => root.unmount());
      resetSessionsStore([]);
      vi.unstubAllGlobals();
    }
  },
);
it("discovers historical children after delegation settings are removed, without querying a child as a parent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const marker = JSON.stringify({
    parentSessionId: "p",
    runId: "r",
    kind: "advisor",
    model: "m",
    startedAt: 1,
  });
  resetSessionsStore([
    { id: "p", cwd: "/p", modelSettings: {} } as Session,
    { id: "c", cwd: "/p", modelSettings: { delegationParent: marker } } as Session,
  ]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    expect(discover).toHaveBeenCalledOnce();
    expect(discover.mock.calls[0][0].id).toBe("p");
    discover.mockClear();
    await act(async () => root.render(createElement(Probe, { id: "c" })));
    expect(discover).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it.each([
  "Host rejected request: Host read capacity is busy; retry later.",
  "RPC_WS_OVERLOAD: Host read capacity is busy; retry later.",
  "RPC_WS_INTERRUPTED: Host connection ended before the result was known",
  "Machine is unreachable. Check that it is on.",
])("leaves a busy or unreachable machine to the next poll: %s", (text) => {
  expect(delegatedDiscoveryFailure(new Error(text))).toBeUndefined();
});

it("reports a failure of the check itself without the Host prefix", () => {
  expect(delegatedDiscoveryFailure("Host rejected request: Project is not registered")).toBe(
    "Project is not registered",
  );
});

it("lists delegated runs with the last etag so an unchanged project costs the Host no scan", async () => {
  const summary = { id: "child", title: "Child" } as never;
  vi.mocked(remoteRequest)
    .mockResolvedValueOnce({ etag: "e1", sessions: [summary] } as never)
    .mockResolvedValueOnce({ unchanged: true, etag: "e1" } as never)
    .mockResolvedValueOnce({ etag: "e2", sessions: [] } as never);
  expect(await listDelegatedRunSummaries("m", "p", "parent")).toEqual([summary]);
  expect(remoteRequest).toHaveBeenLastCalledWith("m", "sessions.list", {
    projectId: "p",
    parentSessionId: "parent",
    known: "",
  });
  expect(await listDelegatedRunSummaries("m", "p", "parent")).toEqual([summary]);
  expect(remoteRequest).toHaveBeenLastCalledWith("m", "sessions.list", {
    projectId: "p",
    parentSessionId: "parent",
    known: "e1",
  });
  expect(await listDelegatedRunSummaries("m", "p", "parent")).toEqual([]);
});

it("does not poll a conversation the Host has not created, and starts once it is", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const owner = (created: boolean) =>
    ({
      id: "p",
      cwd: "/p",
      modelSettings: {},
      hostBinding: {
        kind: "local-host",
        machineId: "m",
        environmentId: "e",
        projectId: "project",
        sessionId: "p",
        authorityGeneration: null,
        created,
      },
    }) as unknown as Session;
  resetSessionsStore([owner(false)]);
  discover.mockClear();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p" })));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(discover).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => setSessions([owner(true)]));
    expect(discover).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("stops its 5-second remote discovery loop while the machine is offline and resumes on reconnect", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetRemoteHealth();
  const remoteCwd = remotePath("env-win-del", "C:/repo");
  const parent = { id: "p-remote", cwd: remoteCwd, modelSettings: {} } as Session;
  resetSessionsStore([parent]);
  discover.mockReset().mockResolvedValue([]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p-remote" })));
    expect(discover).toHaveBeenCalledTimes(1);

    await act(async () =>
      recordRemoteConnection(
        "env-win-del",
        "Machine is unreachable. Automatic reconnect is off; reconnect it yourself.",
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(discover).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => notifyRemoteRecovered("env-win-del"));
    expect(discover).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("pauses delegated discovery while hidden and backs off repeated failures instead of polling every 5 seconds", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let hidden = false;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const parent = { id: "p-backoff", cwd: "/p", modelSettings: {} } as Session;
  resetSessionsStore([parent]);
  discover.mockReset().mockRejectedValue(new Error("Host rejected request: [RPC_TIMEOUT]"));
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { id: "p-backoff" })));
    expect(discover).toHaveBeenCalledTimes(1);

    // Failure backoff: 6 s, then 12 s, then 24 s (3 calls over 25 s instead of 6 at 5 s flat).
    await act(async () => vi.advanceTimersByTimeAsync(5_999));
    expect(discover).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(discover).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(11_999));
    expect(discover).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(discover).toHaveBeenCalledTimes(3);

    // Hiding the window pauses timers completely until visible again.
    hidden = true;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(discover).toHaveBeenCalledTimes(3);

    discover.mockResolvedValue([]);
    hidden = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTimeAsync(24_000));
    expect(discover).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
