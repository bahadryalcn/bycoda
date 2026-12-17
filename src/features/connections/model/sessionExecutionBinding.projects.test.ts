// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { HostProject, HostSessionSummary, RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const machine = { id: "m", environmentId: "e", kind: "local-sync" } as unknown as RemoteMachine;
const first: HostProject = { id: "first", cwd: "G:\\work\\App", name: "App" };
const second: HostProject = { id: "second", cwd: "G:/work/App", name: "App" };

async function load() {
  vi.resetModules();
  const state = await import("./localHostState");
  const binding = await import("./sessionExecutionBinding");
  state.setLocalHostMachine(machine);
  state.replaceLocalHostProjects([first, second]);
  return { state, binding };
}

beforeEach(() => localStorage.clear());

it("binds an unsent conversation to the folder's first row, in either spelling", async () => {
  const { binding } = await load();
  for (const cwd of ["G:/work/App", "G:\\work\\App", "g:/WORK/app"]) {
    expect(binding.hostSessionBinding({ id: "new", cwd })).toMatchObject({
      projectId: "first",
      created: false,
    });
  }
});

it("tells a conversation on this computer from one on another, though both are Host-backed", async () => {
  const { binding } = await load();
  const runsHere = (session: object) => binding.sessionRunsHere({ id: "s", ...session } as never);
  expect(binding.hostSessionBinding({ id: "s", cwd: "G:/work/App" })).toBeDefined();
  expect(runsHere({ cwd: "G:/work/App" })).toBe(true);
  expect(runsHere({ cwd: "~" })).toBe(true);
  expect(runsHere({ cwd: "~", remoteExecutionEnvironmentId: "e" })).toBe(true);
  expect(runsHere({ cwd: "~", remoteExecutionEnvironmentId: "other" })).toBe(false);
  expect(runsHere({ cwd: "remote://other/work/App" })).toBe(false);
  const elsewhere = { machineId: "x", environmentId: "other", projectId: "p" };
  expect(runsHere({ cwd: "G:/work/App", hostBinding: elsewhere })).toBe(false);
});

it("keeps a session that lives under the second row on its own project", async () => {
  const { state, binding } = await load();
  state.setLocalHostProjectSessions(second, [{ id: "old" } as HostSessionSummary]);
  expect(binding.hostSessionBinding({ id: "old", cwd: "G:/work/App" })).toMatchObject({
    projectId: "second",
    created: true,
  });
});

it("keeps an acknowledged session on its recorded project until the Host lists it", async () => {
  const { binding } = await load();
  const shell = { id: "sent", cwd: "G:/work/App" } as never;
  const saved = binding.saveHostSessionBinding(shell, {
    kind: "local-host",
    machineId: "m",
    environmentId: "e",
    projectId: "second",
    sessionId: "sent",
    authorityGeneration: null,
    created: true,
  });
  expect(binding.hostSessionBinding(saved)).toMatchObject({ projectId: "second", created: true });
});

it("re-saving the same owner neither notifies subscribers nor copies the session", async () => {
  const { binding } = await load();
  const owner = {
    kind: "local-host" as const,
    machineId: "m",
    environmentId: "e",
    projectId: "second",
    sessionId: "sent",
    authorityGeneration: 2,
    created: true,
  };
  const listener = vi.fn();
  binding.subscribeHostSessionBindings(listener);
  const saved = binding.saveHostSessionBinding({ id: "sent", cwd: "G:/work/App" } as never, owner);
  expect(listener).toHaveBeenCalledTimes(1);
  const revision = binding.hostSessionBindingRevision();
  expect(binding.saveHostSessionBinding(saved, { ...owner })).toBe(saved);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(binding.hostSessionBindingRevision()).toBe(revision);
  binding.saveHostSessionBinding(saved, { ...owner, authorityGeneration: 3 });
  expect(listener).toHaveBeenCalledTimes(2);
});

it("keeps simultaneous views of one conversation stable and separates remote drafts", async () => {
  const { binding } = await load();
  const local = { id: "s", cwd: "~" } as const;
  const snapshot = binding.hostSessionBindingSnapshot(local);
  expect(snapshot).toBeDefined();
  binding.hostSessionBindingSnapshot({ ...local, hostBinding: snapshot });
  expect(binding.hostSessionBindingSnapshot(local)).toBe(snapshot);
  expect(
    binding.hostSessionBindingSnapshot({ ...local, remoteExecutionEnvironmentId: "other" }),
  ).toBeUndefined();
});
