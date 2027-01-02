// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../connections";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import { HOST_SPRINTS, type HostSprint } from "./hostSprints";
import { readSprintCatalogSource, sprintCatalogKey, useSprintCatalog } from "./useSprintCatalog";

const mocks = vi.hoisted(() => ({ request: vi.fn(), capabilities: vi.fn() }));
vi.mock("../../connections/public/connections", () => ({ remoteRequest: mocks.request }));
vi.mock("../../automations/public/hostMachines", () => ({
  machineCapabilities: mocks.capabilities,
}));

it("keeps equal sprint IDs separate across server owners", () => {
  expect(sprintCatalogKey({ environmentId: "pc" }, { id: "same" })).not.toBe(
    sprintCatalogKey({ environmentId: "mac" }, { id: "same" }),
  );
});

it("reports an unsupported server instead of presenting an empty sprint list as complete", async () => {
  mocks.capabilities.mockResolvedValueOnce([]);
  mocks.request.mockClear();
  const source = await readSprintCatalogSource({
    id: "old",
    environmentId: "old",
    name: "Old server",
  } as RemoteMachine);
  expect(source.error).toContain("Update this server");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("keeps a passing transport error quiet but unavailable, and shows a real failure's message", async () => {
  const machine = { id: "mac", environmentId: "mac", name: "Mac" } as RemoteMachine;
  mocks.capabilities.mockResolvedValue([HOST_SPRINTS]);
  mocks.request.mockRejectedValueOnce(new Error("[RPC_TIMEOUT] The Host did not answer."));
  const transient = await readSprintCatalogSource(machine);
  expect(transient).toMatchObject({ failed: true, error: null });
  mocks.request.mockRejectedValueOnce(new Error("Host rejected request: Sprint store is locked"));
  const rejected = await readSprintCatalogSource(machine);
  expect(rejected).toMatchObject({ failed: true, error: "Sprint store is locked" });
});

it("publishes servers independently, retains offline answers and discards changed routes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const local = {
    id: "local",
    environmentId: "pc",
    name: "PC",
    endpoint: "http://pc",
  } as RemoteMachine;
  const remote = {
    id: "remote",
    environmentId: "mac",
    name: "Mac",
    endpoint: "http://mac",
  } as RemoteMachine;
  mocks.capabilities.mockResolvedValue([HOST_SPRINTS]);
  let resolveRemote!: (value: unknown) => void;
  let offline = false;
  mocks.request.mockImplementation(async (id: string) => {
    if (id === "remote") {
      if (offline) throw new Error("Disconnected");
      return new Promise((resolve) => {
        resolveRemote = resolve;
      });
    }
    return { sprints: [{ id: "same", name: "Local sprint" }] };
  });
  let current!: ReturnType<typeof useSprintCatalog>;
  function Probe({ machines, owner }: { machines: RemoteMachine[]; owner?: string }) {
    const catalog = useSprintCatalog(machines, owner);
    useLayoutEffect(() => {
      current = catalog;
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (machines: RemoteMachine[], owner?: string) =>
    root.render(
      createElement(QueryClientProvider, { client }, createElement(Probe, { machines, owner })),
    );
  try {
    mocks.request.mockClear();
    await act(async () => render([local, remote], local.environmentId));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.request.mock.calls.map(([id]) => id)).toEqual(["remote"]);
    // If the planning board loses its answer the catalog can read that Host again.
    await act(async () => render([local, remote]));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources.map((source) => source.machine.name)).toEqual(["PC"]);
    await act(async () =>
      resolveRemote({ sprints: [{ id: "same", name: "Remote sprint" } as HostSprint] }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources).toHaveLength(2);
    offline = true;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(current.sources.find((source) => source.machine.id === "remote")).toMatchObject({
      sprints: [{ name: "Remote sprint" }],
      error: "Disconnected",
    });
    await act(async () => root.render(null));
    await act(async () => render([local, remote]));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources.find((source) => source.machine.id === "remote")?.sprints[0]?.name).toBe(
      "Remote sprint",
    );
    await act(async () => render([local, { ...remote, endpoint: "http://replacement" }]));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources.find((source) => source.machine.id === "remote")?.sprints).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("exposes coalesced immediate refetch and isFetching per route without waiting for a poll", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const remote = {
    id: "remote",
    environmentId: "mac",
    name: "Mac",
    endpoint: "http://mac",
  } as RemoteMachine;
  mocks.capabilities.mockResolvedValue([HOST_SPRINTS]);
  let attempt = 0;
  let retryDeferred: ReturnType<typeof Promise.withResolvers<unknown>> | null = null;
  mocks.request.mockImplementation(async () => {
    attempt++;
    if (attempt === 1) return { sprints: [{ id: "s1", name: "Sprint 1" }] };
    if (attempt === 2) throw new Error("Host rejected request: Sprint store is locked");
    retryDeferred = Promise.withResolvers();
    return retryDeferred.promise;
  });
  let current!: ReturnType<typeof useSprintCatalog>;
  function Probe() {
    const catalog = useSprintCatalog([remote]);
    useLayoutEffect(() => {
      current = catalog;
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    mocks.request.mockClear();
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client }, createElement(Probe))),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources[0]).toMatchObject({ failed: false, isFetching: false });

    // Trigger one poll failure so the row is retained with a visible rejection.
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(current.sources[0]).toMatchObject({
      failed: true,
      error: "Sprint store is locked",
      isFetching: false,
    });

    // Two immediate refetch calls coalesce into one in-flight read without advancing the poll timer.
    const callsBefore = mocks.request.mock.calls.length;
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    await act(async () => {
      first = current.sources[0]!.refetch!();
      second = current.sources[0]!.refetch!();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.request.mock.calls.length - callsBefore).toBe(1);
    expect(current.sources[0]!.isFetching).toBe(true);

    await act(async () => {
      retryDeferred!.resolve({ sprints: [{ id: "s1", name: "Sprint 1" }] });
      await Promise.all([first, second]);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(current.sources[0]).toMatchObject({
      failed: false,
      error: null,
      isFetching: false,
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("refetches immediately when notifyRemoteRecovered fires for a catalog server (2-7)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const remote = {
    id: "remote",
    environmentId: "mac",
    name: "Mac",
    endpoint: "http://mac",
  } as RemoteMachine;
  mocks.capabilities.mockResolvedValue([HOST_SPRINTS]);
  let online = false;
  mocks.request.mockImplementation(async () => {
    if (!online) throw new Error("[RPC_TIMEOUT] The Host did not answer.");
    return { sprints: [{ id: "s1", name: "Recovered sprint" }] };
  });
  let current!: ReturnType<typeof useSprintCatalog>;
  function Probe() {
    const catalog = useSprintCatalog([remote]);
    useLayoutEffect(() => {
      current = catalog;
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client }, createElement(Probe))),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(current.sources[0]?.failed).toBe(true);

    online = true;
    await act(async () => {
      notifyRemoteRecovered("mac");
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(current.sources[0]).toMatchObject({
      failed: false,
      sprints: [{ id: "s1", name: "Recovered sprint" }],
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
