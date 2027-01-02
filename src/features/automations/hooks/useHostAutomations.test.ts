// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import type { RemoteMachine } from "../../connections/model/protocol";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import type { Automation } from "../model/automations";
import type { MachineResult } from "../model/machineResults";
import { useHostAutomations } from "./useHostAutomations";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

const client = vi.hoisted(() => ({
  list: vi.fn(),
  capabilities: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("../model/hostAutomationClient", () => ({
  hostProjectFor: vi.fn(),
  listHostAutomationResults: client.list,
}));

vi.mock("../model/machineSnapshot", () => ({
  machineCapabilities: client.capabilities,
  invalidateMachineSnapshot: client.invalidate,
}));

type Hook = ReturnType<typeof useHostAutomations>;
let latest: Hook;
function Probe({ enabled }: { enabled: boolean }) {
  const probed = useHostAutomations(enabled);
  // Publish the committed value to the test after render, not during it.
  useLayoutEffect(() => {
    latest = probed;
  });
  return null;
}
const Harness = withQueryClient(Probe);

let container: HTMLDivElement;
let root: Root;

const machine = (id: string): RemoteMachine =>
  ({
    id,
    name: `Host ${id}`,
    endpoint: `https://${id}.test`,
    environmentId: `env-${id}`,
  }) as RemoteMachine;

const automation = (id: string, machineId = "a"): Automation =>
  ({
    id,
    name: `Automation ${id}`,
    host: { machineId, machineName: `Host ${machineId}`, projectId: "project" },
  }) as Automation;

const ok = (machineId: string, data: Automation[]): MachineResult<Automation> => ({
  machineId,
  machineName: `Host ${machineId}`,
  status: "ok",
  data,
  stale: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const ids = () => latest.automations.map((entry) => entry.id).sort();
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  }
};

/** Queues one poll for machine `a` whose answer the test releases later. */
function pendingPoll() {
  const poll = deferred<MachineResult<Automation>[]>();
  client.list.mockImplementationOnce(() => poll.promise);
  return poll;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  tauri.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "remote_machines") return [machine("a")];
    return [];
  });
  client.capabilities.mockReset().mockResolvedValue(["automations"]);
  client.invalidate.mockReset();
  client.list.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mountWith(first: MachineResult<Automation>[]) {
  client.list.mockImplementation(async (capable: RemoteMachine[], down: RemoteMachine[] = []) => {
    const target = capable[0] ?? down[0];
    const match = first.find((entry) => entry.machineId === target?.id);
    return match ? [match] : [ok(target?.id ?? "a", [])];
  });
  await act(async () => root.render(createElement(Harness, { enabled: true })));
  await settle();
  expect(latest.loaded).toBe(true);
}

it("forces a capability probe only for an explicit recovery refresh", async () => {
  await mountWith([]);
  expect(client.capabilities).toHaveBeenLastCalledWith(machine("a"), false);
  client.list.mockResolvedValue([ok("a", [])]);
  await act(async () => latest.refresh(true));
  await settle();
  expect(client.capabilities).toHaveBeenLastCalledWith(machine("a"), true);
  await act(async () => latest.refresh());
  await settle();
  expect(client.capabilities).toHaveBeenLastCalledWith(machine("a"), false);
});

/** Starts a refresh that stays in flight until the returned poll is resolved. */
async function startInFlightRefresh() {
  const poll = pendingPoll();
  let refreshed!: Promise<void>;
  await act(async () => {
    refreshed = latest.refresh();
  });
  return {
    resolve: async (results: MachineResult<Automation>[]) => {
      await act(async () => {
        poll.resolve(results);
        await refreshed;
      });
      await settle();
    },
  };
}

describe("useHostAutomations per-machine queries & confirmed-mutation ledger", () => {
  it("derives machines, unreachable names, outdated hosts, real errors and automations per machine", async () => {
    tauri.invoke.mockResolvedValue([machine("a"), machine("b"), machine("old")]);
    client.capabilities.mockImplementation(async (entry: RemoteMachine) => {
      if (entry.id === "b") throw new Error("Pairing refused by host");
      if (entry.id === "old") return ["tasks"];
      return ["automations"];
    });
    await mountWith([
      ok("a", [automation("one")]),
      {
        machineId: "b",
        machineName: "Host b",
        status: "error",
        data: [automation("last-known", "b")],
        stale: true,
        error: "The machine is not reachable.",
      },
    ]);
    expect(latest.machines.map((entry) => entry.id)).toEqual(["a"]);
    expect(latest.unreachable).toEqual(["Host b"]);
    expect(latest.outdated).toEqual(["Host old"]);
    expect(latest.unreachableDetail).toContain("Host b");
    expect(latest.unreachableDetail).toContain("Pairing refused");
    expect(latest.machineIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ machineId: "b", hasCachedData: true }),
        expect.objectContaining({ machineId: "old", outdated: true }),
      ]),
    );
    expect(ids()).toEqual(["last-known", "one"]);
  });

  it("publishes fast hosts immediately without waiting on a hanging peer (2-8)", async () => {
    const hanging = deferred<string[]>();
    tauri.invoke.mockResolvedValue([machine("fast"), machine("slow")]);
    client.capabilities.mockImplementation((entry: RemoteMachine) =>
      entry.id === "slow" ? hanging.promise : Promise.resolve(["automations"]),
    );
    client.list.mockResolvedValue([ok("fast", [automation("fast-job", "fast")])]);

    await act(async () => root.render(createElement(Harness, { enabled: true })));
    await settle();

    expect(latest.loaded).toBe(true);
    expect(latest.machines.map((entry) => entry.id)).toEqual(["fast"]);
    expect(ids()).toEqual(["fast-job"]);
    expect(latest.fetching).toBe(true);

    hanging.resolve(["automations"]);
    await settle();
  });

  it("refreshes immediately when notifyRemoteRecovered fires for a machine (2-7)", async () => {
    let down = true;
    tauri.invoke.mockResolvedValue([machine("a")]);
    client.capabilities.mockImplementation(async () => {
      if (down) throw new Error("Pairing refused");
      return ["automations"];
    });
    client.list.mockImplementation(async (capable: RemoteMachine[]) =>
      capable.length
        ? [ok("a", [automation("recovered-job")])]
        : [
            {
              machineId: "a",
              machineName: "Host a",
              status: "error",
              data: [],
              stale: false,
            },
          ],
    );
    await act(async () => root.render(createElement(Harness, { enabled: true })));
    await settle();
    expect(latest.unreachable).toEqual(["Host a"]);

    down = false;
    await act(async () => {
      notifyRemoteRecovered("env-a");
    });
    await settle();
    expect(latest.unreachable).toEqual([]);
    expect(ids()).toEqual(["recovered-job"]);
  });

  it("is not loaded and shows nothing while disabled", async () => {
    await act(async () => root.render(createElement(Harness, { enabled: false })));
    await settle();
    expect(latest.loaded).toBe(false);
    expect(latest.automations).toEqual([]);
    expect(client.list).not.toHaveBeenCalled();
    expect(latest.error).toBeNull();
    expect(latest.fetching).toBe(false);
  });

  it("retains an initial inventory error as unavailable rather than a loaded empty collection", async () => {
    tauri.invoke.mockRejectedValueOnce(new Error("Original Host unavailable"));
    await act(async () => root.render(createElement(Harness, { enabled: true })));
    await settle();
    expect(latest.loaded).toBe(false);
    expect(latest.error?.message).toBe("Original Host unavailable");
    expect(latest.fetching).toBe(false);
    expect(client.list).not.toHaveBeenCalled();
  });

  it("keeps a save confirmed while an older poll was in flight, then releases it", async () => {
    await mountWith([ok("a", [automation("old")])]);
    const inFlight = await startInFlightRefresh();
    await act(async () => latest.confirmSaved(automation("x")));
    // Shown at once, without waiting for the poll.
    expect(ids()).toEqual(["old", "x"]);

    // The poll began before the confirmation and does not know x.
    await inFlight.resolve([ok("a", [automation("old")])]);
    expect(ids()).toEqual(["old", "x"]);

    // A poll that began after the confirmation is authoritative: x was deleted elsewhere.
    client.list.mockResolvedValueOnce([ok("a", [automation("old")])]);
    await act(async () => latest.refresh());
    await settle();
    expect(ids()).toEqual(["old"]);

    // The ledger entry was dropped, so a later poll does not re-add x.
    client.list.mockResolvedValueOnce([ok("a", [automation("old")])]);
    await act(async () => latest.refresh());
    await settle();
    expect(ids()).toEqual(["old"]);
  });

  it("replaces the stale copy of a saved automation instead of duplicating it", async () => {
    const before = { ...automation("x"), name: "Before" };
    await mountWith([ok("a", [before])]);
    const inFlight = await startInFlightRefresh();
    await act(async () => latest.confirmSaved({ ...before, name: "After" }));
    expect(latest.automations.map((entry) => entry.name)).toEqual(["After"]);
    await inFlight.resolve([ok("a", [before])]);
    expect(latest.automations.map((entry) => entry.name)).toEqual(["After"]);
  });

  it("does not resurrect a confirmed delete from an older poll", async () => {
    const gone = automation("x");
    await mountWith([ok("a", [automation("keep"), gone])]);
    const inFlight = await startInFlightRefresh();
    await act(async () => latest.confirmDeleted(gone));
    expect(ids()).toEqual(["keep"]);

    // The older poll still lists the deleted automation.
    await inFlight.resolve([ok("a", [automation("keep"), gone])]);
    expect(ids()).toEqual(["keep"]);

    // Once a poll that began after the delete was read, the host is the truth again.
    client.list.mockResolvedValueOnce([ok("a", [automation("keep"), gone])]);
    await act(async () => latest.refresh());
    await settle();
    expect(ids()).toEqual(["keep", "x"]);
  });

  it("keys the ledger by machine so same-id automations on other machines are untouched", async () => {
    tauri.invoke.mockResolvedValue([machine("a"), machine("b")]);
    const onA = automation("same", "a");
    const onB = automation("same", "b");
    await mountWith([ok("a", [onA]), ok("b", [onB])]);
    const pollA = deferred<MachineResult<Automation>[]>();
    const pollB = deferred<MachineResult<Automation>[]>();
    client.list.mockImplementation(async (capable: RemoteMachine[]) =>
      capable[0]?.id === "a" ? pollA.promise : pollB.promise,
    );
    let refreshed!: Promise<void>;
    await act(async () => {
      refreshed = latest.refresh();
    });
    await act(async () => latest.confirmDeleted(onA));
    expect(latest.automations.map((entry) => entry.host?.machineId)).toEqual(["b"]);
    await act(async () => {
      pollA.resolve([ok("a", [onA])]);
      pollB.resolve([ok("b", [onB])]);
      await refreshed;
    });
    await settle();
    expect(latest.automations.map((entry) => entry.host?.machineId)).toEqual(["b"]);
  });

  it("applies a confirmation made before the first read to that read", async () => {
    const first = deferred<MachineResult<Automation>[]>();
    client.list.mockImplementationOnce(() => first.promise);
    await act(async () => root.render(createElement(Harness, { enabled: true })));
    await settle();
    expect(latest.loaded).toBe(false);
    await act(async () => latest.confirmSaved(automation("early")));
    expect(latest.automations).toEqual([]);
    await act(async () => {
      first.resolve([ok("a", [automation("old")])]);
    });
    await settle();
    expect(ids()).toEqual(["early", "old"]);
  });
});
