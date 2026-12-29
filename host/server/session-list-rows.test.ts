import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { SessionLifecycleStore, type SessionLifecycleRecord } from "../sessions/lifecycle-store";
import { RemoteChanges } from "../workspaces/remoteChanges";
import { createSessionListRuntime } from "./session-list";

vi.mock("../usage/ledger-turn-sync", () => ({ syncSessionUsageToLedger: async () => {} }));
vi.mock("../git/git-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git-actions")>()),
  branchCache: { get: async () => "main" },
}));

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const project = { id: "", cwd: "/rows" };
const session = (id: string, change: Partial<HostSession> = {}): HostSession => ({
  projectId: project.id,
  revision: 1,
  status: "idle",
  updatedAt: 1,
  session: {
    id,
    cwd: project.cwd,
    title: id,
    harness: "codex",
    model: "test",
    modelSettings: {},
    runtimeMode: "auto",
    blocks: [],
  },
  ...change,
});
const settle = (current: SessionLifecycleRecord) => ({
  next: { ...current, state: "settled" as const, settledAt: 1 },
  result: undefined,
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-rows-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  project.id = (await store.addProject(project.cwd, "Rows")).id;
  const lifecycleStore = new SessionLifecycleStore(directory);
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: { samePath: (a: string, b: string) => a === b, pathKey: (path: string) => path },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
      accountPlatform: { lifecycleStore },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  const read = async (rows: "active" | "settled") => {
    const { list, etag } = await runtime.projectSessionRows(project.id, rows);
    return { ids: list.map((row) => row.id).sort(), etag };
  };
  return { store, lifecycleStore, runtime, read };
}

it("lists no subagent, and says on the idle parent's row that one still runs", async () => {
  const { store, runtime } = await setup();
  const link = { parentSessionId: "parent", runId: "r", kind: "subagent", model: "codex:gpt-6" };
  const child = (change: Partial<HostSession>) => {
    const base = session("child", change);
    const delegationParent = JSON.stringify({ ...link, startedAt: 7 });
    return { ...base, session: { ...base.session, modelSettings: { delegationParent } } };
  };
  const rows = async () =>
    (await runtime.projectSessionRows(project.id, "active")).list.map((row) => [
      row.id,
      row.waiting,
    ]);
  await store.save(session("parent"), {});
  await store.save(child({}), {});
  await store.save(child({ revision: 2, status: "running", runId: "r" }), {});
  // Finished notifications rely on this: a client never sees the subagent itself.
  expect(await rows()).toEqual([["parent", { kind: "delegated", count: 1, since: 7 }]]);
  await store.save(child({ revision: 3 }), {});
  expect(await rows()).toEqual([["parent", undefined]]);
});

it("splits the list and keeps the settled etag while active sessions move", async () => {
  const { store, lifecycleStore, read } = await setup();
  for (const id of ["open", "old", "busy"]) await store.save(session(id), {});
  await store.save(session("busy", { revision: 2, status: "running", runId: "r" }), {});
  await lifecycleStore.updateMany(["old", "busy"], settle);

  expect((await read("active")).ids).toEqual(["busy", "open"]);
  const settled = await read("settled");
  expect(settled.ids).toEqual(["old"]);

  const active = await read("active");
  const open = session("open", { revision: 2, updatedAt: 5 });
  await store.save({ ...open, session: { ...open.session, title: "Renamed" } }, {});
  expect((await read("active")).etag).not.toBe(active.etag);
  expect((await read("settled")).etag).toBe(settled.etag);
});

it("moves a row between the halves when only its lifecycle changes", async () => {
  const { store, lifecycleStore, read } = await setup();
  for (const id of ["a", "b"]) await store.save(session(id), {});
  expect((await read("active")).ids).toEqual(["a", "b"]);
  const changed = vi.fn();
  lifecycleStore.onSettledChange = changed;

  await lifecycleStore.update("a", settle);
  expect((await read("active")).ids).toEqual(["b"]);
  expect((await read("settled")).ids).toEqual(["a"]);
  await lifecycleStore.update("a", settle);
  expect(changed).toHaveBeenCalledTimes(1);

  await lifecycleStore.update("a", () => ({ result: undefined }));
  expect((await read("active")).ids).toEqual(["a", "b"]);
  expect((await read("settled")).ids).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
});

it("answers change polls for either half with its own baseline", async () => {
  const { store, lifecycleStore, runtime } = await setup();
  for (const id of ["a", "b", "c"]) await store.save(session(id), {});
  await lifecycleStore.update("a", settle);
  const changes = new RemoteChanges();
  const poll = (rows: "active" | "settled", known?: string) =>
    changes.read(
      {
        instanceId: changes.instanceId,
        sessions: [],
        projects: [{ projectId: project.id, known }],
        rows,
      },
      () => undefined,
      runtime.projectChangeSnapshot,
    );
  const active = (await poll("active")).projects[0]!;
  const settled = (await poll("settled")).projects[0]!;
  expect(settled.sessions!.map((row) => row.id)).toEqual(["a"]);

  await lifecycleStore.update("b", settle);
  const activeDelta = (await poll("active", active.etag)).projects[0]!;
  expect(activeDelta).toMatchObject({ base: active.etag, upserts: [], removed: ["b"] });
  const settledDelta = (await poll("settled", settled.etag)).projects[0]!;
  expect(settledDelta.upserts!.map((row) => row.id)).toEqual(["b"]);
  expect((await poll("settled", settledDelta.etag)).projects).toEqual([]);
});
