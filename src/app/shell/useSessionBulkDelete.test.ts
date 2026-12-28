// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAppConfirmHost, type AppConfirmRequest } from "../../shared/model/appConfirm";
import { noteShownRun, resetShownRunsForTests } from "../workspace/control/shownRuns";
import { useSessionBulkDelete, type SessionBulkDeleteOptions } from "./useSessionBulkDelete";

const host = vi.hoisted(() => ({ dispatch: vi.fn(), remove: vi.fn(), read: vi.fn() }));
vi.mock("../../features/connections/model/connections", () => ({
  refreshRemoteProjectSessions: vi.fn(),
  remoteRequest: host.read,
  sessionAccessForMachine: () => ({ dispatch: host.dispatch, delete: host.remove }),
}));
vi.mock("../../features/connections/model/useRemoteQueue", () => ({ forgetRemoteQueue: vi.fn() }));

const confirm = vi.fn<(request: AppConfirmRequest) => Promise<boolean>>();
const remove = vi.fn(async () => true);
const deleted = vi.fn();
const row = {
  id: "busy",
  title: "Review",
  status: "running",
  runId: "run",
  updatedAt: 2,
  authorityGeneration: 4,
  projectId: "project",
  revision: 3,
} as const;
const snapshot = { ...row, session: { id: row.id } };
let unregister: () => void;
let root: Root;
let actions: ReturnType<typeof useSessionBulkDelete>;

function mount(remote = false) {
  const options = {
    cwd: "/shop",
    sessions: [row],
    remoteProject: remote,
    remote: {
      sessions: remote ? [row] : [],
      machine: { id: "machine", environmentId: "env" },
      refresh: vi.fn(),
    } as unknown as SessionBulkDeleteOptions["remote"],
    hostProject: {
      key: "remote://env/shop",
      cwd: "/shop",
      projectId: "project",
      environmentId: "env",
    },
    runningSessionIds: new Set(["busy"]),
    onDeleteLocalSessionNow: remove,
    onDeleted: deleted,
  };
  function Probe() {
    actions = useSessionBulkDelete(options);
    return null;
  }
  act(() => root.render(createElement(Probe)));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
  confirm.mockReset().mockResolvedValue(true);
  unregister = registerAppConfirmHost(confirm);
  noteShownRun(row.id, row);
});

afterEach(() => {
  act(() => root.unmount());
  unregister();
  resetShownRunsForTests();
  vi.unstubAllGlobals();
});

it("asks once for the exact running conversation and respects cancellation", async () => {
  mount();
  confirm.mockResolvedValueOnce(false);
  await act(async () => actions.bulkDeleteSessions(["busy"]));
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ confirmLabel: "Stop and delete", tone: "danger" }),
  );
  expect(remove).not.toHaveBeenCalled();
  await act(async () => actions.bulkDeleteSessions(["busy"]));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledExactlyOnceWith("busy", false, "run");
  expect(deleted).toHaveBeenCalledWith(new Set(["busy"]));
});

it("keeps a running conversation when deleting a selection", async () => {
  mount();
  await act(async () => actions.bulkDeleteSessions(["busy", "idle"]));
  expect(remove).toHaveBeenCalledExactlyOnceWith("idle");
  expect(actions.bulkNotice).toContain("1 running conversation was skipped.");
});

it("stops the remote card's exact turn on its own Host before deletion", async () => {
  mount(true);
  host.read
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValue({ ...snapshot, status: "idle", revision: 5 });
  host.dispatch.mockResolvedValue({ revision: 4 });
  await act(async () => actions.bulkDeleteSessions(["busy"]));
  expect(host.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "cancel",
      sessionId: "busy",
      runId: "run",
      authorityGeneration: 4,
    }),
  );
  expect(host.remove).toHaveBeenCalledExactlyOnceWith("busy", "project", 4);
  expect(remove).not.toHaveBeenCalled();
});

it("leaves a new remote turn alone if it replaced the one in the dialog", async () => {
  mount(true);
  host.read.mockResolvedValue({ ...snapshot, runId: "replacement" });
  await act(async () => actions.bulkDeleteSessions(["busy"]));
  expect(confirm).toHaveBeenCalledOnce();
  expect(host.dispatch).not.toHaveBeenCalled();
  expect(host.remove).not.toHaveBeenCalled();
});

it("keeps the remote conversation if a new turn arrives during Stop", async () => {
  mount(true);
  host.read
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValue({ ...snapshot, runId: "next", revision: 5 });
  host.dispatch.mockResolvedValue({ revision: 4 });
  await act(async () => actions.bulkDeleteSessions(["busy"]));
  expect(host.dispatch).toHaveBeenCalledOnce();
  expect(host.remove).not.toHaveBeenCalled();
});
