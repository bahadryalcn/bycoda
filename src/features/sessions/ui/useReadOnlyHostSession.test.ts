// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newDefaultSession } from "../model/session";
import type { HostSession } from "../../connections/model/protocol";
const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  load: vi.fn(),
  page: vi.fn(),
  block: vi.fn(),
  dispatch: vi.fn(),
  privacy: { lock: {} },
  locked: false,
  lazy: false,
  hidden: false,
}));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => mocks.privacy,
  subscribeGroupLock: () => () => {},
}));
vi.mock("../model/localSessionNavigation", () => ({
  resolveLocalSessionReference: mocks.resolve,
  assertReferenceProjectVisible: () => {
    if (mocks.locked) throw new Error("locked");
  },
}));
vi.mock("../../connections/model/connections", () => ({
  loadRemoteSession: mocks.load,
  loadRemoteHistoryPage: mocks.page,
  loadRemoteBlock: mocks.block,
  sessionAccessForMachine: () => ({ dispatch: mocks.dispatch }),
}));
vi.mock("../../connections/model/remoteSessionSnapshotCache", () => ({
  machineSupportsLazyHistory: () => mocks.lazy,
}));
vi.mock("../../connections/model/sessionExecutionClient", () => ({
  sessionExecutionClient: (environmentId: string) => ({ environmentId, dispatch: mocks.dispatch }),
}));
import { readOnlyPollDelay, useReadOnlyHostSession } from "./useReadOnlyHostSession";

let root: Root;
let container: HTMLDivElement;
let view: ReturnType<typeof useReadOnlyHostSession>;
let shell: ReturnType<typeof newDefaultSession>;
let snapshot: HostSession;
let visible: boolean;
function Harness() {
  view = useReadOnlyHostSession(shell, visible);
  return null;
}
async function render() {
  await act(async () => root.render(createElement(Harness)));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  mocks.privacy = { lock: {} };
  mocks.locked = false;
  mocks.lazy = false;
  mocks.hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => mocks.hidden);
  visible = true;
  shell = {
    ...newDefaultSession("/project"),
    id: "shell",
    hostBinding: {
      kind: "local-host",
      machineId: "machine",
      environmentId: "environment",
      projectId: "project",
      sessionId: "canonical",
      authorityGeneration: null,
      created: true,
    },
  };
  snapshot = {
    session: {
      ...shell,
      id: "canonical",
      title: "Authoritative worker",
      blocks: [{ id: "tail", role: "user", text: "Latest question" }],
    },
    projectId: "project",
    revision: 7,
    status: "idle",
    history: { before: 1, revision: 7, totalBlocks: 2 },
  } as HostSession;
  mocks.resolve.mockResolvedValue({
    cwd: "/project",
    host: {
      machine: { id: "machine" },
      project: { id: "project" },
    },
  });
  mocks.load.mockResolvedValue(snapshot);
  mocks.page.mockResolvedValue({
    ...snapshot,
    history: undefined,
    session: {
      ...snapshot.session,
      blocks: [{ id: "older", role: "user", text: "Cited question" }, ...snapshot.session.blocks],
    },
  });
  mocks.block.mockResolvedValue({ id: "tail", role: "user", text: "Expanded question" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function setHidden(hidden: boolean) {
  mocks.hidden = hidden;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

it("reads the exact local Host worker through bounded preview pages without mounting any dispatch owner", async () => {
  await render();
  expect(mocks.resolve).toHaveBeenCalledWith(
    { locator: { kind: "host", environmentId: "environment", sessionId: "canonical" } },
    { preserveTransientFailure: true },
  );
  expect(mocks.load).toHaveBeenCalledWith(
    "machine",
    "canonical",
    undefined,
    expect.objectContaining({
      pages: true,
      executionClient: expect.objectContaining({ environmentId: "environment" }),
    }),
  );
  expect(view.session.id).toBe("shell");
  expect(view.session.title).toBe("Authoritative worker");
  expect(view.session.blocks).toEqual(snapshot.session.blocks);
  expect(view.remoteHistoryHasMore).toBe(true);
  await act(async () => {
    await view.onLoadRemoteHistory();
  });
  expect(view.session.blocks.map((entry) => entry.id)).toEqual(["older", "tail"]);
  expect(view.remoteHistoryHasMore).toBe(false);
  await act(async () => {
    await view.onLoadRemoteBlock("tail");
  });
  expect(view.session.blocks[1].text).toBe("Expanded question");
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("offers retry after an initial read error without changing session ownership", async () => {
  vi.useFakeTimers();
  mocks.load.mockRejectedValueOnce(new Error("Disconnected"));
  await render();
  expect(view.error).toBeUndefined();
  await advance(3_000);
  expect(view.error).toBe("Disconnected");
  expect(view.session.blocks).toEqual([]);
  await act(async () => view.retry());
  expect(view.error).toBeUndefined();
  expect(view.session.blocks).toHaveLength(1);
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("recovers a five-second Host restart during initial session resolution without an error", async () => {
  vi.useFakeTimers();
  const started = Date.now();
  mocks.resolve.mockImplementation(async () => {
    if (Date.now() - started < 5_000) throw new Error("Host is stopping.");
    return { cwd: "/project", host: { machine: { id: "machine" }, project: { id: "project" } } };
  });
  await render();
  expect(view.session.historyLoading).toBe(true);
  expect(view.error).toBeUndefined();
  await advance(2_000);
  await advance(3_000);
  expect(view.error).toBeUndefined();
  expect(view.session.blocks).toEqual([]);
  await advance(1_000);
  expect(view.error).toBeUndefined();
  expect(view.session.blocks).toEqual(snapshot.session.blocks);
  expect(mocks.resolve).toHaveBeenCalledTimes(3);
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("retries a transient earlier-page read without showing a failure", async () => {
  vi.useFakeTimers();
  await render();
  mocks.page.mockRejectedValueOnce(new Error("Host database is closing."));
  await act(async () => view.onLoadRemoteHistory());
  expect(view.remoteHistoryLoading).toBe(true);
  expect(view.remoteHistoryError).toBeUndefined();
  await advance(2_000);
  expect(view.remoteHistoryLoading).toBe(false);
  expect(view.session.blocks.map((block) => block.id)).toEqual(["older", "tail"]);
  expect(view.remoteHistoryError).toBeUndefined();
});

it("does not read a mismatched machine or publish a mismatched project", async () => {
  mocks.resolve.mockResolvedValueOnce({
    cwd: "/project",
    host: { machine: { id: "foreign" }, project: { id: "project" } },
  });
  await render();
  expect(mocks.load).not.toHaveBeenCalled();
  expect(view.error).toContain("unavailable");
  mocks.load.mockResolvedValueOnce({ ...snapshot, projectId: "foreign-project" });
  await act(async () => view.retry());
  expect(view.session.blocks).toEqual([]);
  expect(view.error).toContain("unavailable");
});

it("discards pending reads and removes previous metadata after privacy changes", async () => {
  let finish!: (value: HostSession) => void;
  mocks.load.mockImplementationOnce(
    () =>
      new Promise<HostSession>((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  mocks.privacy = { lock: {} };
  visible = false;
  await render();
  await act(async () => finish(snapshot));
  expect(view.session.blocks).toEqual([]);
  expect(view.session.title).not.toBe("Authoritative worker");
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("leaves failed history reads recoverable", async () => {
  await render();
  mocks.page.mockRejectedValueOnce(new Error("Page unavailable"));
  await act(async () => {
    await view.onLoadRemoteHistory();
  });
  expect(view.remoteHistoryError).toBe("Page unavailable");
  expect(view.remoteHistoryHasMore).toBe(true);
  expect(view.remoteHistoryLoading).toBe(false);
  await act(async () => {
    await view.onLoadRemoteHistory();
  });
  expect(view.remoteHistoryError).toBeUndefined();
  expect(view.session.blocks).toHaveLength(2);
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("retains loaded worker history while hidden and during the next refresh", async () => {
  await render();
  const blocks = view.session.blocks;
  visible = false;
  await render();
  expect(view.session.blocks).toBe(blocks);
  mocks.load.mockImplementationOnce(() => new Promise(() => {}));
  visible = true;
  await render();
  expect(view.session.blocks).toBe(blocks);
  expect(view.session.historyLoading).toBe(false);
});

it("polls a running session often and an idle one rarely", async () => {
  vi.useFakeTimers();
  await render();
  expect(mocks.load).toHaveBeenCalledTimes(1);
  await advance(9_999);
  expect(mocks.load).toHaveBeenCalledTimes(1);
  mocks.load.mockResolvedValue({ ...snapshot, status: "running" });
  await advance(1);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  await advance(2_500);
  expect(mocks.load).toHaveBeenCalledTimes(3);
  expect(readOnlyPollDelay(true, 0)).toBe(2_500);
  expect(readOnlyPollDelay(false, 0)).toBe(10_000);
});

it.each([
  ["shows a full output that arrives after the session moved on", false],
  ["drops a full output whose block has changed since", true],
])("%s", async (_name, blockChanged) => {
  vi.useFakeTimers();
  const preview = { id: "tail", role: "user", text: "Latest question" } as const;
  const withTail = (revision: number, previewRevision: number, extra: boolean) =>
    ({
      ...snapshot,
      status: "running",
      revision,
      session: {
        ...snapshot.session,
        blocks: [
          { ...preview, remoteContent: { revision: previewRevision, bytes: 9000 } },
          ...(extra ? [{ id: "next", role: "assistant", text: "More" }] : []),
        ],
      },
    }) as HostSession;
  mocks.load.mockResolvedValue(withTail(7, 7, false));
  await render();
  let reply!: (block: unknown) => void;
  mocks.block.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  let reading!: Promise<unknown>;
  await act(async () => {
    reading = Promise.resolve(view.onLoadRemoteBlock("tail"));
  });
  mocks.load.mockResolvedValue(withTail(8, blockChanged ? 8 : 7, true));
  await advance(2_500);
  expect(view.session.blocks).toHaveLength(2);
  await act(async () => {
    reply({ ...preview, text: "Full question" });
    await reading;
  });
  expect(view.session.blocks.map((block) => block.text)).toEqual([
    blockChanged ? "Latest question" : "Full question",
    "More",
  ]);
});

it("pauses while the window is hidden and polls at once when it is shown", async () => {
  vi.useFakeTimers();
  mocks.load.mockResolvedValue({ ...snapshot, status: "running" });
  await render();
  const blocks = view.session.blocks;
  await setHidden(true);
  await advance(60_000);
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(view.session.blocks).toBe(blocks);
  await setHidden(false);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  await advance(2_500);
  expect(mocks.load).toHaveBeenCalledTimes(3);
});

it("does not poll a loaded session that mounts into a hidden window", async () => {
  vi.useFakeTimers();
  await render();
  visible = false;
  await render();
  mocks.hidden = true;
  visible = true;
  await render();
  await advance(60_000);
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(view.session.blocks).toHaveLength(1);
  await setHidden(false);
  expect(mocks.load).toHaveBeenCalledTimes(2);
});

it("backs off after consecutive failures, keeps the snapshot and resets on success", async () => {
  vi.useFakeTimers();
  mocks.load.mockResolvedValue({ ...snapshot, status: "running" });
  await render();
  mocks.load.mockRejectedValue(new Error("Disconnected"));
  await advance(2_500);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(view.session.blocks).toHaveLength(1);
  await advance(4_999);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(mocks.load).toHaveBeenCalledTimes(3);
  await advance(9_999);
  expect(mocks.load).toHaveBeenCalledTimes(3);
  mocks.load.mockResolvedValue({ ...snapshot, status: "running" });
  await advance(1);
  expect(mocks.load).toHaveBeenCalledTimes(4);
  await advance(2_500);
  expect(mocks.load).toHaveBeenCalledTimes(5);
  expect(view.error).toBeUndefined();
  expect(readOnlyPollDelay(true, 1)).toBe(5_000);
  expect(readOnlyPollDelay(true, 20)).toBe(60_000);
});

it("asks capable Hosts for a revision check instead of a repeated tail read", async () => {
  mocks.lazy = true;
  await render();
  expect(mocks.load).toHaveBeenCalledWith(
    "machine",
    "canonical",
    undefined,
    expect.objectContaining({ pages: true, partialHistory: true }),
  );
  mocks.lazy = false;
  await act(async () => view.retry());
  expect(mocks.load).toHaveBeenLastCalledWith(
    "machine",
    "canonical",
    expect.anything(),
    expect.objectContaining({ partialHistory: false }),
  );
  expect(mocks.dispatch).not.toHaveBeenCalled();
});
