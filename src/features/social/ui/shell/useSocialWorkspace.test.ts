// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostProject, RemoteMachine } from "../../../connections/model/protocol";
import { useSocialWorkspace, type SocialWorkspace } from "./useSocialWorkspace";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  sectionSnapshot: vi.fn(),
  socialRequest: vi.fn(),
  poll: undefined as undefined | (() => unknown),
}));

vi.mock("../../../../shared/lib/foregroundPolling", () => ({
  startForegroundPolling: (refresh: () => unknown) => {
    mocks.poll = refresh;
    return { stop: vi.fn() };
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../../connections/model/connections", () => ({ remoteRequest: mocks.remoteRequest }));
vi.mock("../../model/socialClient", () => ({
  socialClient: (machineId: string) => ({
    machineId,
    sectionSnapshot: (input: unknown) => mocks.sectionSnapshot(machineId, input),
    request: mocks.socialRequest,
  }),
}));
// This computer is identified by its id here; the real check reads the local endpoint.
vi.mock("../../../connections/model/localSync", () => ({
  isLocalSyncMachine: (machine: { id: string; localHost?: boolean }) =>
    machine.id === "local" || machine.localHost === true,
}));

const SAVED_HOST_KEY = "bycoda.social.host";
const machine = (id: string) =>
  ({ id, name: id, endpoint: "", environmentId: `${id}-env` }) as unknown as RemoteMachine;

let element: HTMLDivElement, root: Root;
let latest: SocialWorkspace;
let machines: RemoteMachine[];
let projectsByHost: Record<string, HostProject[]>;

function Probe({ cwd }: { cwd: string }) {
  const workspace = useSocialWorkspace(cwd);
  useEffect(() => {
    latest = workspace;
  });
  return null;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(cwd = "/work/brand") {
  await act(async () => {
    root.render(createElement(Probe, { cwd }));
  });
  await flush();
}

function snapshotOf(patch: Record<string, unknown> = {}) {
  return { snapshot: { hostOnline: true, aiStopped: false, ...patch } };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  machines = [machine("m1"), machine("m2")];
  projectsByHost = {};
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "remote_machines") return machines;
    if (command === "social_authority_status") return {};
    return undefined;
  });
  mocks.remoteRequest
    .mockReset()
    .mockImplementation(async (id: string, method: string) =>
      method === "projects.list" ? (projectsByHost[id] ?? []) : undefined,
    );
  mocks.sectionSnapshot.mockReset().mockImplementation(async () => snapshotOf());
  mocks.socialRequest.mockReset().mockResolvedValue({});
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

it("connects this computer, lists the Hosts and reads the first Host's scheduler state", async () => {
  await mount();
  expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
    "local_host_connect",
    "remote_machines",
    "social_authority_status",
  ]);
  expect(latest.machines.map((item) => item.id)).toEqual(["m1", "m2"]);
  expect(latest.machineId).toBe("m1");
  expect(latest.client).not.toBeNull();
  expect(latest.loaded).toBe(true);
  expect(latest.shell).toEqual({ hostOnline: true, unreachable: false, aiStopped: false });
  expect(latest.problem).toBe("");
  expect(mocks.sectionSnapshot).toHaveBeenCalledWith("m1", { section: "accounts", limit: 1 });
});

it("asks for a sign-in only while no account works, and names the account when it is one", async () => {
  const account = (id: string, patch: Record<string, unknown> = {}) => ({
    id,
    name: `Account ${id}`,
    platform: "x",
    platformId: `x-${id}`,
    connected: false,
    ...patch,
  });
  const setupWith = async (...accounts: unknown[]) => {
    mocks.sectionSnapshot.mockImplementation(async () => snapshotOf({ accounts }));
    await act(async () => {
      await mocks.poll?.();
    });
    return latest.setup;
  };
  await mount();
  expect(await setupWith()).toEqual({ hasAccount: false, aiModelChosen: false });
  // Signed in before, so this is a reconnection of that account.
  expect(await setupWith(account("a"))).toMatchObject({
    hasAccount: false,
    signIn: { again: true, account: { id: "a", name: "Account a" } },
  });
  // Expired access still says connected.
  expect(await setupWith(account("a", { connected: true, expiresAt: 1 }))).toMatchObject({
    signIn: { again: true, account: { id: "a" } },
  });
  // Added but never signed in.
  expect(await setupWith(account("a", { platformId: "" }))).toMatchObject({
    signIn: { again: false, account: { id: "a" } },
  });
  // Several: the owner chooses.
  expect((await setupWith(account("a"), account("b")))?.signIn).toEqual({ again: true });
  // While one account works, no reconnection is offered, whatever the others need.
  expect(await setupWith(account("a"), account("b", { connected: true }))).toEqual({
    hasAccount: true,
    aiModelChosen: false,
  });
});

it("follows an AI stop or resume made elsewhere on the next foreground refresh", async () => {
  await mount();
  expect(latest.shell.aiStopped).toBe(false);
  mocks.sectionSnapshot.mockImplementation(async () => snapshotOf({ aiStopped: true }));
  await act(async () => {
    await mocks.poll?.();
  });
  expect(latest.shell.aiStopped).toBe(true);
  mocks.sectionSnapshot.mockImplementation(async () => snapshotOf({ aiStopped: false }));
  await act(async () => {
    await mocks.poll?.();
  });
  expect(latest.shell.aiStopped).toBe(false);
});

it("keeps a local AI stop when a refresh that started before it answers afterwards", async () => {
  await mount();
  let answer!: (value: unknown) => void;
  mocks.sectionSnapshot.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  let pending: unknown;
  act(() => {
    pending = mocks.poll?.();
  });
  act(() => latest.setAiStopped(true));
  expect(latest.shell.aiStopped).toBe(true);
  // The outdated answer is not used; the Host is asked again and that answer is trusted.
  const outdated = answer;
  mocks.sectionSnapshot.mockClear();
  await act(async () => outdated(snapshotOf({ aiStopped: false })));
  expect(latest.shell.aiStopped).toBe(true);
  expect(mocks.sectionSnapshot).toHaveBeenCalledTimes(1);
  await act(async () => {
    answer(snapshotOf({ aiStopped: false }));
    await pending;
  });
  expect(latest.shell.aiStopped).toBe(false);
});

it("shows a computer's own stop even when a switch of the computer before it finishes meanwhile", async () => {
  mocks.sectionSnapshot.mockImplementation(async () =>
    snapshotOf({ sendingEnabled: true, stopped: false }),
  );
  await mount();
  let finish!: (value: unknown) => void;
  mocks.socialRequest.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  let write!: Promise<void>;
  act(() => {
    write = latest.setSending(false);
  });
  let answer!: (value: unknown) => void;
  mocks.sectionSnapshot.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await act(async () => latest.selectHost("m2"));
  await act(async () => {
    finish({ stopped: true });
    await write;
  });
  expect(latest.checking).toBe(true);
  await act(async () =>
    answer(snapshotOf({ aiStopped: true, sendingEnabled: true, stopped: true })),
  );
  expect(latest.checking).toBe(false);
  expect(latest.shell).toMatchObject({ aiStopped: true, sendingOn: false });
  expect(latest.shellFor("m1").sendingOn).toBe(false);
});

it("keeps checking while the first answer is outdated, until the Host has answered again", async () => {
  let answer!: (value: unknown) => void;
  mocks.sectionSnapshot.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await mount();
  act(() => latest.setAiStopped(true));
  await act(async () => answer(snapshotOf({ aiStopped: false })));
  expect(latest.checking).toBe(true);
  await act(async () => answer(snapshotOf({ aiStopped: true, sendingEnabled: true })));
  expect(latest.checking).toBe(false);
  expect(latest.shell).toMatchObject({ aiStopped: true, sendingOn: true });
});

it("shows what the Host reports after a stop, and fails when it did not stop", async () => {
  mocks.sectionSnapshot.mockImplementation(async () =>
    snapshotOf({ sendingEnabled: true, stopped: false }),
  );
  await mount();
  mocks.socialRequest.mockResolvedValue({ stopped: false });
  await act(async () => {
    await expect(latest.setSending(false)).rejects.toThrow();
  });
  expect(latest.shell.sendingOn).toBe(true);
});

it("shows no connection error while Hosts are still being discovered", async () => {
  let release!: (list: RemoteMachine[]) => void;
  mocks.invoke.mockImplementation((command: string) =>
    command === "remote_machines"
      ? new Promise<RemoteMachine[]>((resolve) => {
          release = resolve;
        })
      : Promise.resolve({}),
  );
  await mount();
  expect(latest.problem).toBe("");
  expect(latest.loaded).toBe(false);
  await act(async () => release(machines));
  await flush();
  expect(latest.problem).toBe("");
  expect(latest.machineId).toBe("m1");
});

it("prefers the authority Host over the saved Host and this computer", async () => {
  machines = [machine("local"), machine("m1"), machine("m2")];
  localStorage.setItem(SAVED_HOST_KEY, "m1");
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "remote_machines") return machines;
    if (command === "social_authority_status") return { authorityMachineId: "m2" };
    return undefined;
  });
  await mount();
  expect(latest.machineId).toBe("m2");
});

it("keeps working when the authority status or the local connect fails", async () => {
  machines = [machine("local"), machine("m1")];
  localStorage.setItem(SAVED_HOST_KEY, "m1");
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "remote_machines") return machines;
    throw new Error(`${command} failed`);
  });
  mocks.invoke.mockImplementationOnce(async () => {
    throw new Error("local_host_connect failed");
  });
  await mount();
  expect(latest.machineId).toBe("m1");
  expect(latest.problem).toBe("");
});

it("falls back to this computer when the saved Host no longer exists", async () => {
  machines = [machine("m1"), machine("local")];
  localStorage.setItem(SAVED_HOST_KEY, "gone");
  await mount();
  expect(latest.machineId).toBe("local");
});

it("explains that no Host is connected and exposes no client", async () => {
  machines = [];
  await mount();
  expect(latest.machineId).toBe("");
  expect(latest.client).toBeNull();
  expect(latest.problem).toContain("Connect a computer running bycoda for Social Media.");
  expect(mocks.sectionSnapshot).not.toHaveBeenCalled();
});

it("reports a discovery failure and recovers after an explicit retry", async () => {
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "remote_machines") throw new Error("offline");
    return undefined;
  });
  await mount();
  expect(latest.problem).toBe("Could not connect to bycoda.");
  expect(latest.client).toBeNull();
  mocks.invoke.mockImplementation(async (command: string) =>
    command === "remote_machines" ? machines : {},
  );
  await act(async () => latest.retry());
  await flush();
  expect(latest.problem).toBe("");
  expect(latest.machineId).toBe("m1");
  expect(latest.loaded).toBe(true);
});

it("marks the Host unreachable and offline when its snapshot cannot be read, then clears it on retry", async () => {
  mocks.sectionSnapshot.mockRejectedValueOnce(new Error("offline"));
  await mount();
  expect(latest.loaded).toBe(true);
  expect(latest.shell).toEqual({ hostOnline: false, unreachable: true, aiStopped: false });
  await act(async () => latest.retry());
  await flush();
  expect(latest.shell).toEqual({ hostOnline: true, unreachable: false, aiStopped: false });
});

it("reads the Host's AI stop and offline scheduler as reported", async () => {
  mocks.sectionSnapshot.mockResolvedValue(snapshotOf({ hostOnline: false, aiStopped: true }));
  await mount();
  expect(latest.shell).toEqual({ hostOnline: false, unreachable: false, aiStopped: true });
});

it("offers recovery instead of waiting when the Host returns no snapshot", async () => {
  mocks.sectionSnapshot.mockResolvedValue({ snapshot: null });
  await mount();
  expect(latest.loaded).toBe(true);
  expect(latest.shell).toMatchObject({ hostOnline: false, unreachable: true });
});

it("starts with all projects whatever folder opened it, and remembers a chosen project", async () => {
  machines = [{ ...machine("m1"), localHost: true }, machine("m2")];
  projectsByHost.m1 = [
    { id: "p1", name: "Brand", cwd: "/work/brand" },
    { id: "p2", name: "Other", cwd: "/work/other" },
  ];
  await mount("/work/brand");
  expect(latest.projectId).toBeUndefined();
  await act(async () => latest.selectWorkspace({ machineId: "m1", projectId: "p2" }));
  expect(latest.projectId).toBe("p2");
  // The next start, from another folder, keeps the filter the owner left.
  await act(async () => root.unmount());
  root = createRoot(element);
  await mount("/work/brand");
  expect(latest.projectId).toBe("p2");
  await act(async () => latest.selectWorkspace({ machineId: "m1" }));
  expect(latest.projectId).toBeUndefined();
});

it("drops a remembered project the Host no longer lists instead of showing empty lists", async () => {
  localStorage.setItem("bycoda.social.projects", JSON.stringify({ m1: "gone" }));
  projectsByHost.m1 = [{ id: "p1", name: "Brand", cwd: "/work/brand" }];
  await mount();
  expect(latest.projectId).toBeUndefined();
});

it("turns sending on by allowing it before it lifts the stop, and off with one call", async () => {
  mocks.sectionSnapshot.mockImplementation(async () =>
    snapshotOf({ sendingEnabled: false, stopped: true }),
  );
  mocks.socialRequest.mockImplementation(async (action: string, input: { stopped?: boolean }) =>
    action === "execution.stop" ? { stopped: input.stopped } : { sendingEnabled: true },
  );
  await mount();
  expect(latest.shell.sendingOn).toBe(false);
  await act(async () => latest.setSending(true));
  expect(mocks.socialRequest.mock.calls).toEqual([
    ["execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" }],
    ["execution.stop", { stopped: false }],
  ]);
  expect(latest.shell.sendingOn).toBe(true);
  mocks.socialRequest.mockClear();
  await act(async () => latest.setSending(false));
  expect(mocks.socialRequest.mock.calls).toEqual([["execution.stop", { stopped: true }]]);
  expect(latest.shell.sendingOn).toBe(false);
});

it("keeps showing sending as off when the Host refuses to turn it on", async () => {
  mocks.sectionSnapshot.mockImplementation(async () =>
    snapshotOf({ sendingEnabled: false, stopped: false }),
  );
  await mount();
  mocks.socialRequest.mockRejectedValue(new Error("refused"));
  await act(async () => {
    await expect(latest.setSending(true)).rejects.toThrow("refused");
  });
  expect(latest.shell.sendingOn).toBe(false);
});

it("keeps every Host's choices and scheduler facts apart and remembers the chosen Host", async () => {
  machines = [{ ...machine("m1"), localHost: true }, machine("m2")];
  projectsByHost.m1 = [{ id: "p1", name: "Brand", cwd: "/work/brand" }];
  projectsByHost.m2 = [{ id: "p-other", name: "Other", cwd: "/work/other" }];
  mocks.sectionSnapshot.mockImplementation(async (id: string) =>
    snapshotOf({ aiStopped: id === "m2" }),
  );
  await mount();
  expect(latest.shellFor("m1").aiStopped).toBe(false);
  await act(async () => latest.selectWorkspace({ machineId: "m1", projectId: "p1" }));
  await act(async () => latest.selectWorkspace({ machineId: "m2", projectId: "p-other" }));
  await flush();
  expect(latest.machineId).toBe("m2");
  expect(localStorage.getItem(SAVED_HOST_KEY)).toBe("m2");
  expect(latest.shell.aiStopped).toBe(true);
  expect(latest.shellFor("m1").aiStopped).toBe(false);
  expect(latest.projectFor("m2")).toBe("p-other");
  expect(latest.projectFor("m1")).toBe("p1");
  await act(async () => latest.selectHost("m2"));
  expect(latest.projectId).toBe("p-other");
  await act(async () => latest.selectHost("m1"));
  await flush();
  expect(latest.projectId).toBe("p1");
  await act(async () => latest.selectWorkspace({ machineId: "m1" }));
  await flush();
  expect(latest.machineId).toBe("m1");
  expect(latest.projectId).toBeUndefined();
  expect(latest.projectFor("m2")).toBe("p-other");
});

it("opens a remote working folder on the computer that holds it", async () => {
  machines = [{ ...machine("m1"), localHost: true }, machine("m2")];
  projectsByHost.m1 = [{ id: "local-copy", name: "Local copy", cwd: "/work/brand" }];
  projectsByHost.m2 = [{ id: "remote-brand", name: "Brand", cwd: "/work/brand" }];
  await mount("remote://m2-env/work/brand");
  expect(latest.machineId).toBe("m2");
  expect(latest.projectId).toBeUndefined();
  await act(async () => latest.selectWorkspace({ machineId: "m1" }));
  await flush();
  expect(latest.machineId).toBe("m1");
  expect(latest.projectId).toBeUndefined();
});

it("changes only the selected Host when the owner stops or resumes AI", async () => {
  await mount();
  await act(async () => latest.setAiStopped(true));
  expect(latest.shellFor("m1").aiStopped).toBe(true);
  expect(latest.shellFor("m2").aiStopped).toBe(false);
  await act(async () => latest.setAiStopped(false));
  expect(latest.shell.aiStopped).toBe(false);
});

it("drops a snapshot that arrives for a Host the owner has already left", async () => {
  let late!: (value: ReturnType<typeof snapshotOf>) => void;
  mocks.sectionSnapshot.mockImplementation((id: string) =>
    id === "m1"
      ? new Promise((resolve) => {
          late = resolve;
        })
      : Promise.resolve(snapshotOf()),
  );
  await mount();
  await act(async () => latest.selectWorkspace({ machineId: "m2" }));
  await flush();
  await act(async () => late(snapshotOf({ aiStopped: true })));
  await flush();
  expect(latest.shellFor("m1").aiStopped).toBe(false);
  expect(latest.shellFor("m2").aiStopped).toBe(false);
  expect(latest.machineId).toBe("m2");
});

it("still works when the project list cannot be read", async () => {
  mocks.remoteRequest.mockRejectedValue(new Error("offline"));
  await mount();
  expect(latest.projects).toEqual([]);
  expect(latest.projectId).toBeUndefined();
  expect(latest.loaded).toBe(true);
});
