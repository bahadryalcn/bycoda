// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../connections";
import { HOST_SPRINTS, type HostSprint, type SprintProjectRef } from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import { SprintCatalog } from "./SprintCatalog";

const mocks = vi.hoisted(() => ({ request: vi.fn(), capabilities: vi.fn() }));
vi.mock("../../connections/public/connections", () => ({ remoteRequest: mocks.request }));
vi.mock("../../automations/public/hostMachines", () => ({
  machineCapabilities: mocks.capabilities,
}));

const local: RemoteMachine = {
  id: "local",
  environmentId: "env-local",
  name: "PC",
  endpoint: "http://pc",
};
const remote: RemoteMachine = {
  id: "remote",
  environmentId: "env-remote",
  name: "Mac",
  endpoint: "http://mac",
};
const remoteProject: SprintProjectRef = {
  environmentId: "env-remote",
  projectId: "p-remote",
  cwd: "/mac/repo",
  name: "Repo",
};
const retainedSprint: HostSprint = {
  id: "sprint-1",
  name: "Release 1",
  state: "active",
  revision: 1,
  createdAt: 1000,
  updatedAt: 1000,
  projects: [remoteProject],
  capacityPoints: null,
  projectCapacities: {},
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.capabilities.mockResolvedValue([HOST_SPRINTS]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const boardStub = (patch: Partial<SprintBoardController> = {}): SprintBoardController =>
  ({
    supported: true,
    loading: false,
    initialLoading: false,
    error: null,
    coordinator: local,
    coordinatorEnvironmentId: local.environmentId,
    machines: [local, remote],
    sprints: [],
    refresh: vi.fn().mockResolvedValue(undefined),
    setCoordinatorEnvironmentId: vi.fn(),
    ...patch,
  }) as unknown as SprintBoardController;

const renderCatalog = (board: SprintBoardController, onSelect = vi.fn()) =>
  act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SprintCatalog, {
          board,
          projects: [remoteProject],
          onSelect,
          create: { onClick: vi.fn(), disabled: false, disabledReason: "" },
        }),
      ),
    ),
  );

const retryButtons = () =>
  Array.from(container.querySelectorAll("button")).filter(
    (entry) => entry.textContent?.trim() === "Try again" || entry.textContent?.trim() === "Retry",
  );
const sprintButton = (name: string) =>
  Array.from(container.querySelectorAll("button")).find((entry) =>
    entry.textContent?.includes(name),
  );

const isDisabled = (button: HTMLButtonElement | undefined) =>
  Boolean(button && (button.disabled || button.getAttribute("aria-disabled") === "true"));

it("retries a visible catalog rejection once on double-click, shows pending and re-enables the retained row without polling", async () => {
  vi.useFakeTimers();
  let attempt = 0;
  let retryDeferred: ReturnType<typeof Promise.withResolvers<unknown>> | null = null;
  mocks.request.mockImplementation(async () => {
    attempt++;
    if (attempt === 1) return { sprints: [retainedSprint] };
    if (attempt === 2) throw new Error("Host rejected request: Sprint store is locked");
    retryDeferred = Promise.withResolvers();
    return retryDeferred.promise;
  });

  await renderCatalog(boardStub());
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(isDisabled(sprintButton("Release 1"))).toBe(false);

  // One background poll fails with a visible Host rejection; the retained row stays disabled.
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(isDisabled(sprintButton("Release 1"))).toBe(true);
  expect(container.textContent).toContain("Sprint store is locked");
  const [retry] = retryButtons();
  expect(retry).toBeTruthy();

  // Clicking twice triggers only one immediate read and displays pending feedback without a poll.
  const callsBefore = mocks.request.mock.calls.length;
  await act(async () => {
    retry!.click();
    retry!.click();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(mocks.request.mock.calls.length - callsBefore).toBe(1);
  expect(retryButtons()[0]?.getAttribute("aria-busy")).toBe("true");
  expect(isDisabled(sprintButton("Release 1"))).toBe(true);

  await act(async () => {
    retryDeferred!.resolve({ sprints: [retainedSprint] });
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(isDisabled(sprintButton("Release 1"))).toBe(false);
  expect(retryButtons()).toHaveLength(0);
});

it("retries coordinator-only errors via board.refresh and refreshes both on deduplicated errors", async () => {
  const boardRefreshDeferred = Promise.withResolvers<void>();
  const refresh = vi.fn(() => boardRefreshDeferred.promise);
  mocks.request.mockResolvedValue({ sprints: [retainedSprint] });

  // Coordinator-only error: catalog source for coordinator succeeds (no catalog error), board.error shows.
  await renderCatalog(
    boardStub({
      error: "Coordinator rejected read",
      refresh,
    }),
  );
  await act(async () => {
    await Promise.resolve();
  });
  const [coordRetry] = retryButtons();
  expect(coordRetry).toBeTruthy();
  await act(async () => {
    coordRetry!.click();
    coordRetry!.click();
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(retryButtons()[0]?.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    boardRefreshDeferred.resolve();
    await Promise.resolve();
  });

  // Deduplicated error: both board.error and the coordinator's catalog read fail.
  const bothRefresh = vi.fn().mockResolvedValue(undefined);
  client.clear();
  mocks.request.mockImplementation(async (machineId: string) => {
    if (machineId === local.id) throw new Error("Host rejected request: Coordinator busy");
    return { sprints: [retainedSprint] };
  });
  await renderCatalog(
    boardStub({
      error: "Coordinator busy",
      refresh: bothRefresh,
    }),
  );
  await vi.waitFor(() => expect(container.textContent).toContain("PC: Coordinator busy"));
  expect(retryButtons()).toHaveLength(1);
  const callsBefore = mocks.request.mock.calls.filter(([id]) => id === local.id).length;
  await act(async () => {
    retryButtons()[0]!.click();
    await Promise.resolve();
  });
  expect(bothRefresh).toHaveBeenCalledTimes(1);
  await vi.waitFor(() =>
    expect(mocks.request.mock.calls.filter(([id]) => id === local.id).length - callsBefore).toBe(1),
  );
});

it("keeps a silent timeout row disabled without adding an extra local error banner", async () => {
  vi.useFakeTimers();
  let attempt = 0;
  mocks.request.mockImplementation(async () => {
    attempt++;
    if (attempt === 1) return { sprints: [retainedSprint] };
    throw new Error("[RPC_TIMEOUT] The Host did not answer.");
  });
  await renderCatalog(boardStub());
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(isDisabled(sprintButton("Release 1"))).toBe(false);

  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(isDisabled(sprintButton("Release 1"))).toBe(true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(retryButtons()).toHaveLength(0);
});

it("keeps a first-read-failed source error and its pending retry visible while retrying alongside a healthy server", async () => {
  vi.useFakeTimers();
  const localProject: SprintProjectRef = {
    environmentId: "env-local",
    projectId: "p-local",
    cwd: "/pc/repo",
    name: "Local repo",
  };
  const localSprint: HostSprint = {
    ...retainedSprint,
    id: "local-sprint",
    name: "Local sprint",
    projects: [localProject],
  };
  let attempt = 0;
  let retryDeferred: ReturnType<typeof Promise.withResolvers<unknown>> | null = null;
  mocks.request.mockImplementation(async () => {
    attempt++;
    if (attempt === 1) throw new Error("Host rejected request: First read failed");
    retryDeferred = Promise.withResolvers();
    return retryDeferred.promise;
  });

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SprintCatalog, {
          board: boardStub({ sprints: [localSprint] }),
          projects: [localProject, remoteProject],
          onSelect: vi.fn(),
          create: { onClick: vi.fn(), disabled: false, disabledReason: "" },
        }),
      ),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(container.textContent).toContain("Local sprint");
  expect(container.textContent).toContain("Mac: First read failed");
  expect(retryButtons()).toHaveLength(1);

  await act(async () => {
    retryButtons()[0]!.click();
    await vi.advanceTimersByTimeAsync(1);
  });
  // While the retry after a failed first read is pending, the error and its pending Retry stay visible.
  expect(container.textContent).toContain("Mac: First read failed");
  expect(retryButtons()).toHaveLength(1);
  expect(retryButtons()[0]?.getAttribute("aria-busy")).toBe("true");

  await act(async () => {
    retryDeferred!.resolve({ sprints: [retainedSprint] });
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(container.textContent).toContain("Release 1");
  expect(retryButtons()).toHaveLength(0);
});

it("shows the shared connection notice with a switch-server action when the remembered coordinator is unreachable (2-4)", async () => {
  const setCoordinator = vi.fn();
  mocks.request.mockResolvedValue({ sprints: [] });
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SprintCatalog, {
          board: boardStub({
            supported: false,
            coordinator: undefined,
            coordinatorEnvironmentId: "env-remote",
            machines: [local],
            setCoordinatorEnvironmentId: setCoordinator,
          }),
          projects: [],
          unavailableMachines: [
            {
              machineName: "MacBook Pro",
              environmentId: "env-remote",
              failure: new Error("Host rejected request [RPC_AUTHORIZATION]: device token revoked"),
            },
          ],
          onSelect: vi.fn(),
          create: { onClick: vi.fn(), disabled: true, disabledReason: "Unavailable" },
        }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(container.querySelector('[data-work-connection-notice="panel"]')).toBeTruthy(),
  );
  expect(container.textContent).toContain("MacBook Pro");
  expect(container.textContent).not.toContain("No sprints match these filters.");
  const usePcBtn = Array.from(container.querySelectorAll("button")).find(
    (entry) => entry.textContent?.trim() === "Use PC",
  )!;
  expect(usePcBtn).toBeTruthy();
  await act(async () => usePcBtn.click());
  expect(setCoordinator).toHaveBeenCalledWith("env-local");
});

it("surfaces a transient catalog timeout after grace expires when no central connection notice owns the header (2-4)", async () => {
  vi.useFakeTimers();
  let attempt = 0;
  mocks.request.mockImplementation(async () => {
    attempt++;
    if (attempt === 1) return { sprints: [retainedSprint] };
    throw new Error("[RPC_TIMEOUT] The Host did not answer.");
  });
  await renderCatalog(boardStub());
  await act(async () => vi.advanceTimersByTimeAsync(1));
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  // Immediately on timeout (within 3s grace): stays quiet.
  expect(container.querySelector('[data-work-connection-notice="inline"]')).toBeNull();
  // After 3s grace expires: shows the shared notice with Retry.
  await act(async () => vi.advanceTimersByTimeAsync(3_500));
  expect(container.querySelector('[data-work-connection-notice="inline"]')).toBeTruthy();
  expect(container.textContent).toContain("Mac");
  expect(retryButtons().length).toBeGreaterThan(0);
});

it("keeps this computer's empty sprints free of another machine's outage, and explains it once that server is chosen (2-5)", async () => {
  mocks.request.mockResolvedValue({ sprints: [] });
  const macUnavailable = {
    machineName: "MacBook Pro",
    environmentId: "env-remote",
    failure: new Error("SSH timed out"),
  };
  // PC healthy with 0 sprints + MacBook unavailable -> New sprint only; the toolbar chip has the outage.
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SprintCatalog, {
          board: boardStub({ machines: [local], sprints: [] }),
          projects: [],
          unavailableMachines: [macUnavailable],
          onSelect: vi.fn(),
          create: { onClick: vi.fn(), disabled: false, disabledReason: "" },
        }),
      ),
    ),
  );
  expect(container.querySelector('[data-work-start="sprint"]')).toBeTruthy();
  expect(container.querySelector("[data-work-connection-notice]")).toBeNull();
  expect(container.textContent).not.toContain("MacBook Pro");

  // Filtered to the unreachable server -> panel FailureState, never "No sprints match these filters."
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SprintCatalog, {
          board: boardStub({ machines: [local], sprints: [] }),
          projects: [],
          environmentId: "env-remote",
          unavailableMachines: [macUnavailable],
          onSelect: vi.fn(),
          create: { onClick: vi.fn(), disabled: false, disabledReason: "" },
        }),
      ),
    ),
  );
  expect(container.querySelector('[data-work-connection-notice="panel"]')).toBeTruthy();
  expect(container.textContent).not.toContain("No sprints match these filters.");
});
