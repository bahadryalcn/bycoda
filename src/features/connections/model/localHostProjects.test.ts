// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { HostProject, RemoteMachine } from "./protocol";

const request = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock("./connections", () => ({ remoteRequest: request }));

const machine = { id: "m", environmentId: "e", kind: "local-sync" } as unknown as RemoteMachine;
const first: HostProject = { id: "first", cwd: "G:\\work\\App", name: "App" };
const second: HostProject = { id: "second", cwd: "G:/work/App", name: "App" };
const other: HostProject = { id: "other", cwd: "G:/work/Other", name: "Other" };

async function load() {
  vi.resetModules();
  request.mockReset();
  const state = await import("./localHostState");
  const host = await import("./localHost");
  state.setLocalHostMachine(machine);
  const refresh = async (projects: HostProject[]) => {
    request.mockImplementation(async (_machine: string, method: string) =>
      method === "projects.list" ? projects : [],
    );
    await host.refreshLocalHostSessions();
  };
  return { state, host, refresh };
}

beforeEach(() => request.mockReset());

it("keeps the Host's first row for a folder listed under two spellings, whatever the refresh count", async () => {
  const { state, refresh } = await load();
  for (let round = 0; round < 3; round++) await refresh([first, second, other]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("first");
  expect(state.localHostProject("G:\\work\\App")?.id).toBe("first");
  expect(state.localHostProject("G:/work/Other")?.id).toBe("other");
});

it("follows the order the Host lists, and matches Windows paths that differ only in case", async () => {
  const { state, refresh } = await load();
  const lower: HostProject = { id: "lower", cwd: "g:/WORK/app", name: "App" };
  await refresh([second, first, lower]);
  expect(state.localHostProject("G:\\work\\App")?.id).toBe("second");
  expect(state.localHostProject("g:/work/APP")?.id).toBe("second");
  await refresh([lower, first, second]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("lower");
});

it("replaces the entry when a project is renamed, removed or re-created", async () => {
  const { state, refresh } = await load();
  await refresh([first, second]);
  await refresh([{ ...first, name: "Renamed" }, second]);
  expect(state.localHostProject("G:/work/App")).toMatchObject({ id: "first", name: "Renamed" });
  await refresh([second]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("second");
  await refresh([]);
  expect(state.localHostProject("G:/work/App")).toBeUndefined();
  const recreated: HostProject = { id: "recreated", cwd: "G:/work/App", name: "App" };
  await refresh([recreated]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("recreated");
});

it("treats the answer of projects.open as the Host's own pick for that folder", async () => {
  const { state } = await load();
  state.setLocalHostProject(first);
  state.setLocalHostProject(second);
  expect(state.localHostProject("G:/work/App")?.id).toBe("second");
});

it("lists chats without a project, which the Host keeps out of its project list", async () => {
  const { state, host } = await load();
  const scope = "bycoda-projectless-sessions";
  let chats = [{ id: "chat", title: "Scratch", cwd: "/home/me/.bycoda-host/scratch/session-x" }];
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return [first];
    return method === "sessions.list" && params?.projectId === scope ? chats : [];
  });
  await host.refreshLocalHostSessions();
  // The private scratch folder is not the chat's project.
  expect(state.localHostSessionRow("chat")).toMatchObject({
    projectId: scope,
    cwd: "~",
    summary: { cwd: "~" },
  });
  expect(state.localHostProject("~")).toBeUndefined();
  chats = [];
  await host.refreshLocalHostSessions();
  expect(state.localHostSessionRow("chat")).toBeUndefined();
});

it("knows every listed row by id, so a session's own row still names its folder", async () => {
  const { state, refresh } = await load();
  await refresh([first, second, other]);
  expect(state.sameLocalHostFolder("first", "second")).toBe(true);
  expect(state.sameLocalHostFolder("second", "second")).toBe(true);
  expect(state.sameLocalHostFolder("second", "other")).toBe(false);
  expect(state.sameLocalHostFolder("second", "missing")).toBe(false);
});
