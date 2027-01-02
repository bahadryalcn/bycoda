import { afterEach, expect, it, vi } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { createSessionListRuntime } from "./session-list";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A machine with over a hundred projects, read in turn by a polling phone. */
it("serves a second pass over many projects from cache without rereading the registry (#1300)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-list-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ids: string[] = [];
  let draftVersion = 0;
  for (let index = 0; index < 60; index++)
    ids.push((await store.addProject(`/capacity-${index}`, `P${index}`)).id);
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      accountPlatform: {
        drafts: {
          version: () => draftVersion,
          draftSessionIds: async () => new Set(["elsewhere"]),
        },
      },
      desktop: {
        samePath: (a: string, b: string) => a === b,
        pathKey: (path: string) => path,
      },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  for (const id of ids) await runtime.projectSessionList(id);
  const projects = vi.spyOn(store, "projects");
  const summaries = vi.spyOn(store, "summaries");
  const project = vi.spyOn(store, "project");
  for (const id of ids) await runtime.projectSessionList(id);
  // Warm pass: the registered rows serve the project. Its identity is read again only after
  // the registry version moves, so an unchanged registry costs no store read at all.
  expect(summaries).not.toHaveBeenCalled();
  expect(projects).not.toHaveBeenCalled();
  expect(project).not.toHaveBeenCalled();
  draftVersion++;
  for (const id of ids) await runtime.projectSessionList(id);
  expect(summaries).not.toHaveBeenCalled();
}, 60_000);

/** A phone polling many sessions must not take the SQLite write lock per unchanged session. */
it("reads an unchanged session source epoch without opening a write transaction", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-epoch-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject(directory, "Epoch");
  await store.save(
    {
      projectId: project.id,
      revision: 1,
      status: "idle",
      updatedAt: 1,
      session: {
        id: "s1",
        cwd: directory,
        title: "Epoch",
        harness: "codex",
        model: "test",
        modelSettings: {},
        runtimeMode: "auto",
        blocks: [],
      },
    },
    {},
  );
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: {
        listSnapshotAsync: async () => ({ sessions: [], fingerprint: "fixed" }),
        samePath: (a: string, b: string) => a === b,
        pathKey: (path: string) => path,
      },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  const transaction = vi.spyOn(store, "transaction");
  const first = await runtime.sessionSourceEpoch("s1");
  expect(transaction).toHaveBeenCalledTimes(1);
  const readScope = store.db.readScope.bind(store.db);
  let admitted = 0;
  // Follows the calls of this test only: the store also reads in the background.
  const call = new AsyncLocalStorage<{ nested: boolean }>();
  const read = vi.spyOn(store.db, "readScope").mockImplementation((work, signal) => {
    const own = call.getStore();
    if (own && !own.nested) admitted++;
    return readScope(async () => (own ? call.run({ nested: true }, work) : work()), signal);
  });
  for (let i = 0; i < 2; i++)
    expect(await call.run({ nested: false }, () => runtime.sessionSourceEpoch("s1"))).toBe(first);
  read.mockRestore();
  expect(admitted).toBe(2);
  expect(transaction).toHaveBeenCalledTimes(1);
  runtime.invalidateSessionSource("s1");
  const changed = await runtime.sessionSourceEpoch("s1");
  expect(changed).not.toBe(first);
  expect(transaction).toHaveBeenCalledTimes(2);
});
