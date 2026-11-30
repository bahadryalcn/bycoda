// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions";
import type { HostSession, HostSessionSummary, RemoteMachine } from "./protocol";
import type { HostSessionBinding } from "./sessionExecutionBinding";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const machine = {
  id: "m",
  environmentId: "e",
  localHost: true,
  endpoint: "http://127.0.0.1:1",
} as unknown as RemoteMachine;

const link = JSON.stringify({
  parentSessionId: "parent",
  runId: "run",
  kind: "subagent",
  model: "m",
  startedAt: 1,
});
const child = (projectId: string) =>
  ({
    projectId,
    revision: 1,
    status: "idle",
    updatedAt: 1,
    session: {
      id: "child",
      cwd: "G:/work/App",
      title: "c",
      blocks: [],
      modelSettings: { delegationParent: link },
    },
  }) as unknown as HostSession;

const bound = (projectId: string, created = true): Session =>
  ({
    id: "parent",
    cwd: "G:/work/App",
    hostBinding: {
      kind: "local-host",
      machineId: "m",
      environmentId: "e",
      projectId,
      sessionId: "parent",
      authorityGeneration: null,
      created,
    } satisfies HostSessionBinding,
  }) as Session;

async function load(folderRow = "first") {
  vi.resetModules();
  const state = await import("./localHostState");
  const discovery = await import("./delegatedRunDiscovery");
  state.replaceLocalHostProjects([
    { id: "first", cwd: "G:\\work\\App", name: "App" },
    { id: "second", cwd: "G:/work/App", name: "App" },
    { id: "other", cwd: "G:/work/Other", name: "Other" },
  ]);
  const calls = { host: 0, list: [] as string[], read: 0 };
  const port = (children: HostSession[]) => ({
    host: async () => {
      calls.host++;
      return { machine, projectId: folderRow };
    },
    list: async (_machine: string, projectId: string) => {
      calls.list.push(projectId);
      return children.map((host) => ({ id: host.session.id }) as HostSessionSummary);
    },
    read: async (_machine: string, id: string) => {
      calls.read++;
      return children.find((host) => host.session.id === id)!;
    },
  });
  return { discovery, calls, port };
}

beforeEach(() => localStorage.clear());

it("finds the children of a session under the folder's second row, searching its own project", async () => {
  const { discovery, calls, port } = await load("first");
  const found = await discovery.discoverDelegatedRuns(
    bound("second"),
    port([child("second")]),
    new Map(),
    () => true,
  );
  expect(found.map((session) => session.id)).toHaveLength(1);
  // The parent, then the subagent's own children: both under the session's project.
  expect(calls.list).toEqual(["second", "second"]);
});

it("still rejects a recorded project of another folder, machine or environment", async () => {
  const { discovery, port } = await load("first");
  const run = (parent: Session, over?: Partial<RemoteMachine>) =>
    discovery.discoverDelegatedRuns(
      parent,
      {
        ...port([]),
        host: async () => ({ machine: { ...machine, ...over }, projectId: "first" }),
      },
      new Map(),
      () => true,
    );
  const message = "Host changed";
  await expect(run(bound("other"))).rejects.toThrow(message);
  await expect(run(bound("missing"))).rejects.toThrow(message);
  await expect(run(bound("first"), { environmentId: "e2" })).rejects.toThrow(message);
  await expect(run(bound("first"), { id: "m2" })).rejects.toThrow(message);
  // Only this computer's Host joins rows by folder; another machine needs the same project id.
  await expect(
    run(bound("second"), { localHost: false, endpoint: "https://remote.example" }),
  ).rejects.toThrow(message);
});

it("asks nothing about a conversation the Host has not created yet", async () => {
  const { discovery, calls, port } = await load("first");
  const found = await discovery.discoverDelegatedRuns(
    bound("first", false),
    port([child("first")]),
    new Map(),
    () => true,
  );
  expect(found).toEqual([]);
  expect(calls).toEqual({ host: 0, list: [], read: 0 });
});
