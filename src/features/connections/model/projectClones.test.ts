// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cancelProjectClone,
  dismissProjectClone,
  projectMoveHeld,
  retryProjectClone,
  startProjectClone,
  useProjectClones,
  type ProjectClone,
} from "./projectClones";

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(),
  enabled: vi.fn(),
  machine: vi.fn(),
  request: vi.fn(),
  open: vi.fn(),
  copy: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("./connections", () => ({
  knownRemoteMachine: mocks.machine,
  remoteMachinesLoaded: () => true,
  loadRemoteCapabilities: mocks.capabilities,
  remoteRequest: mocks.request,
}));
vi.mock("./machineEnabled", () => ({ isMachineEnabled: mocks.enabled }));
vi.mock("./localHost", () => ({
  ensureLocalHost: async () => ({ machineId: "home", environmentId: "local" }),
}));
vi.mock("./remoteProjects", () => ({ openRemoteProject: mocks.open }));
vi.mock("./addProjectToMachine", () => ({
  repositoryNames: () => ({ folder: "app" }),
  copyIgnoredFiles: mocks.copy,
}));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: mocks.toast } }));

const input = {
  target: { machineId: "m", environmentId: "env", label: "Office" },
  url: "https://example.org/team/app.git",
  parent: " /work ",
  sessionId: "draft",
};
const path = "/work/app";
const running = {
  state: "running",
  phase: "Receiving objects",
  percent: 42,
  receivedBytes: 1024,
  bytesPerSecond: 512,
  path,
  error: null,
};
const done = { clone: { ...running, state: "done" } };
const offline = new Error("RPC_CONNECTION_INTERRUPTED");
let root: Root;
let rows: readonly ProjectClone[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.capabilities.mockResolvedValue(["projects.clone.jobs.v1"]);
  mocks.enabled.mockReturnValue(true);
  mocks.machine.mockReturnValue({ id: "m" });
  mocks.open.mockResolvedValue({ key: "remote://env/work/app" });
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      createElement(function Probe() {
        rows = useProjectClones();
        return null;
      }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(options: Parameters<typeof startProjectClone>[0] = input) {
  const result = vi.fn();
  act(() => {
    void startProjectClone(options).then(result, result);
  });
  return result;
}

const tick = (ms = 1_000) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it("reuses a lost start, retains progress on disconnect and never overlaps status reads", async () => {
  const slow = Promise.withResolvers<typeof done>();
  mocks.request
    .mockRejectedValueOnce(offline)
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ clone: running })
    .mockRejectedValueOnce(offline)
    .mockReturnValueOnce(slow.promise);
  const result = start();
  await tick(0);
  expect(rows[0].phase).toBe("Reconnecting");
  await tick();
  expect(mocks.request.mock.calls[0]).toEqual(mocks.request.mock.calls[1]);
  expect(mocks.request.mock.calls[0]).toEqual([
    "m",
    "projects.clone.start",
    { url: input.url, parentPath: "/work", name: "app", operationId: expect.any(String) },
    false,
    true,
    "env",
  ]);
  await tick();
  expect(rows[0]).toMatchObject({ phase: "Reconnecting", percent: 42, receivedBytes: 1024 });
  await tick(5_000);
  expect(mocks.request).toHaveBeenCalledTimes(5);
  expect(result).not.toHaveBeenCalled();
  await act(async () => slow.resolve(done));
  expect(result).toHaveBeenCalledExactlyOnceWith("remote://env/work/app");
  expect(mocks.open).toHaveBeenCalledWith(expect.any(Function), "env", path);
  expect(rows).toHaveLength(0);
  await tick();
  expect(mocks.request).toHaveBeenCalledTimes(5);
});

it("cancels only the draft’s running job and rejects duplicate picks", async () => {
  mocks.request
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ clone: running })
    .mockRejectedValueOnce(offline)
    .mockResolvedValueOnce({ cancelled: true });
  const result = start();
  await tick(0);
  await expect(startProjectClone(input)).resolves.toBeUndefined();
  await expect(startProjectClone({ ...input, target: { label: "Home" } })).resolves.toBeUndefined();
  expect(rows).toHaveLength(1);
  const id = rows[0].id;
  await act(async () => {
    dismissProjectClone(id);
    const pending = cancelProjectClone(id);
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
  });
  expect(mocks.request.mock.calls[3]).toEqual([
    "m",
    "projects.clone.cancel",
    { operationId: mocks.request.mock.calls[0][2].operationId },
    false,
    false,
    "env",
  ]);
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(rows).toHaveLength(0);
  expect(mocks.open).not.toHaveBeenCalled();
});

it("releases an offline draft immediately and bounds quiet cancellation attempts", async () => {
  mocks.request.mockResolvedValueOnce({ path }).mockRejectedValue(offline);
  const result = start();
  await tick(0);
  expect(rows[0].phase).toBe("Reconnecting");
  await act(async () => cancelProjectClone(rows[0].id));
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(projectMoveHeld("draft")).toBe(false);
  expect(rows).toHaveLength(0);
  await tick(60_000);
  const cancels = mocks.request.mock.calls.slice(2);
  expect(cancels).toHaveLength(4);
  for (const call of cancels)
    expect(call).toEqual([
      "m",
      "projects.clone.cancel",
      { operationId: mocks.request.mock.calls[0][2].operationId },
      false,
      false,
      "env",
    ]);
  expect(mocks.open).not.toHaveBeenCalled();
});

it("releases a draft after three seconds even if the status request is stuck and later reports done", async () => {
  const slow = Promise.withResolvers<typeof done>();
  mocks.request
    .mockResolvedValueOnce({ path })
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ cancelled: false });
  const result = start({ ...input, copyFrom: { cwd: "/old", files: [".env"] } });
  await tick(0);
  await act(async () => {
    const pending = cancelProjectClone(rows[0].id);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(projectMoveHeld("draft")).toBe(false);
    await pending;
  });
  expect(rows).toHaveLength(0);
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  await act(async () => slow.resolve(done));
  await tick(10_000);
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.copy).not.toHaveBeenCalled();
  expect(result).toHaveBeenCalledTimes(1);
});

it("releases the draft while a slow cancellation continues in the background", async () => {
  const slow = Promise.withResolvers<{ cancelled: boolean }>();
  mocks.request
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ clone: running })
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ cancelled: false });
  const result = start();
  await tick(0);
  await act(async () => {
    const pending = cancelProjectClone(rows[0].id);
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
  });
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(rows).toHaveLength(0);
  expect(mocks.request).toHaveBeenCalledTimes(3);
  slow.reject(offline);
  await tick();
  expect(mocks.request.mock.calls[3][1]).toBe("projects.clone.cancel");
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();
  expect(result).toHaveBeenCalledTimes(1);
});

it("reports unconfirmed cancellation once after all retries reject without opening late", async () => {
  mocks.request
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ clone: running })
    .mockRejectedValue(offline);
  const result = start();
  await tick(0);
  await act(async () => {
    const pending = cancelProjectClone(rows[0].id);
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
  });
  // Row disappears within 3 s, while background retries finish and emit one persistent warning.
  expect(rows).toHaveLength(0);
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  await tick(10_000);
  expect(mocks.toast).toHaveBeenCalledTimes(1);
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "warning",
      durationMs: null,
      message: expect.stringContaining("app"),
    }),
  );
  expect(mocks.open).not.toHaveBeenCalled();
});

it("does not copy ignored files after cancelling a disconnected registration", async () => {
  const slow = Promise.withResolvers<{ key: string }>();
  mocks.request.mockResolvedValueOnce({ path }).mockResolvedValueOnce(done);
  mocks.open.mockRejectedValueOnce(offline).mockReturnValueOnce(slow.promise);
  const result = start({ ...input, copyFrom: { cwd: "/old", files: [".env"] } });
  await tick();
  expect(mocks.open).toHaveBeenCalledTimes(2);
  await act(async () => cancelProjectClone(rows[0].id));
  await act(async () => slow.resolve({ key: "remote://env/work/app" }));
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(mocks.copy).not.toHaveBeenCalled();
});

it("stops retrying an uncertain start once the owner cancels", async () => {
  mocks.request.mockRejectedValueOnce(offline).mockResolvedValue({ cancelled: true });
  const result = start();
  await tick(0);
  await act(async () => cancelProjectClone(rows[0].id));
  await tick(10_000);
  expect(result).toHaveBeenCalledWith(undefined);
  expect(mocks.request.mock.calls.map((call) => call[1])).toEqual([
    "projects.clone.start",
    "projects.clone.cancel",
  ]);
});

it.each(["off", "removed", "replaced"])("stops polling a machine that was %s", async (change) => {
  mocks.request.mockResolvedValueOnce({ path }).mockResolvedValue({ clone: running });
  const result = start();
  await tick(0);
  if (change === "off") mocks.enabled.mockReturnValue(false);
  else mocks.machine.mockReturnValue(change === "removed" ? undefined : { id: "another" });
  await tick(30_000);
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(projectMoveHeld("draft")).toBe(false);
  expect(rows).toHaveLength(0);
});

it("recognizes an existing destination in a Host start refusal", async () => {
  mocks.request.mockRejectedValue(new Error("Host rejected request: /work/app already exists"));
  start();
  await tick(0);
  expect(rows[0].error?.code).toBe("exists");
  await act(async () => dismissProjectClone(rows[0].id));
});

it("keeps one answer through failure and Retry, using a fresh operation and only chosen files", async () => {
  const error = { code: "access", message: "Permission denied" };
  mocks.request
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce({ clone: { ...running, state: "failed", error } })
    .mockResolvedValueOnce({ path })
    .mockResolvedValueOnce(done);
  mocks.copy.mockResolvedValue([".env"]);
  const result = start({ ...input, copyFrom: { cwd: "/old", files: [".env"] } });
  await tick(3_000);
  expect(rows[0]).toMatchObject({ state: "failed", error });
  expect(result).not.toHaveBeenCalled();
  expect(mocks.copy).not.toHaveBeenCalled();
  await act(async () => retryProjectClone(rows[0].id));
  expect(mocks.request.mock.calls[2][2].operationId).not.toBe(
    mocks.request.mock.calls[0][2].operationId,
  );
  expect(mocks.copy).toHaveBeenCalledExactlyOnceWith("/old", "remote://env/work/app", [".env"]);
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "warning" }));
  expect(result).toHaveBeenCalledExactlyOnceWith("remote://env/work/app");
});

it("keeps a missing job until dismissed and never redirects its result to a superseding draft", async () => {
  mocks.request.mockResolvedValueOnce({ path }).mockResolvedValueOnce({ clone: null });
  const result = start();
  await tick(2_000);
  expect(rows[0]).toMatchObject({ state: "failed", error: { code: "missing" } });
  expect(result).not.toHaveBeenCalled();
  const id = rows[0].id;
  await act(async () => dismissProjectClone(id));
  mocks.request.mockResolvedValueOnce({ path }).mockResolvedValueOnce(done);
  const next = start({ ...input, target: { label: "Home" } });
  await tick(0);
  expect(result).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(next).toHaveBeenCalledExactlyOnceWith(path);
  expect(mocks.request.mock.calls[2][0]).toBe("home");
  expect(mocks.open).not.toHaveBeenCalled();
});

it("retries opening a completed copy without ever cloning it again", async () => {
  mocks.request.mockResolvedValueOnce({ path }).mockResolvedValueOnce(done);
  mocks.open.mockRejectedValueOnce(offline).mockRejectedValueOnce(new Error("Project is locked"));
  const result = start();
  await tick(0);
  expect(rows[0].phase).toBe("Opening offline");
  await tick();
  expect(rows[0].error?.code).toBe("open");
  await act(async () => retryProjectClone(rows[0].id));
  expect(result).toHaveBeenCalledExactlyOnceWith("remote://env/work/app");
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(mocks.open).toHaveBeenCalledTimes(3);
});

it("does not run on this computer when the remote target is incomplete", async () => {
  const result = start({ ...input, target: { machineId: "m", label: "Office" } });
  await tick(0);
  expect(rows[0].state).toBe("failed");
  expect(mocks.request).not.toHaveBeenCalled();
  await act(async () => dismissProjectClone(rows[0].id));
  expect(result).toHaveBeenCalledWith(undefined);
});

it("requires the jobs capability before starting", async () => {
  mocks.capabilities.mockResolvedValue([]);
  const result = start();
  await tick(0);
  expect(rows[0].error?.code).toBe("unsupported");
  expect(mocks.request).not.toHaveBeenCalled();
  await act(async () => dismissProjectClone(rows[0].id));
  expect(result).toHaveBeenCalledWith(undefined);
});
