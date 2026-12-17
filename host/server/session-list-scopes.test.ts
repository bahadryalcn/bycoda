import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { DesktopSessions } from "../desktop/desktopSessions";
import { resetProjectPathCache } from "../desktop/project-path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { createSessionListRuntime } from "./session-list";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(projects: number, desktop?: DesktopSessions) {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-list-scopes-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ids: string[] = [];
  for (let index = 0; index < projects; index++)
    ids.push((await store.addProject(`/scopes-${index}`, `P${index}`)).id);
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: desktop ?? {
        samePath: (x: string, y: string) => x === y,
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
  // Polls are sequential, so a depth counter tells top-level read admissions from nested ones.
  const counter = { writer: 0, reads: 0, depth: 0 };
  const writerScope = store.db.storeScope.bind(store.db) as typeof store.db.storeScope;
  vi.spyOn(store.db, "storeScope").mockImplementation(((work: () => unknown, options?: never) => {
    counter.writer++;
    return writerScope(work as never, options);
  }) as never);
  const readScope = store.db.readScope.bind(store.db) as typeof store.db.readScope;
  vi.spyOn(store.db, "readScope").mockImplementation(((work: () => unknown, signal?: never) => {
    if (counter.depth === 0) counter.reads++;
    counter.depth++;
    return readScope(async () => {
      try {
        return await work();
      } finally {
        counter.depth--;
      }
    }, signal);
  }) as never);
  return { store, runtime, ids, counter };
}

it("shares one cold registry read across parallel polls and resolves folders asynchronously", async () => {
  const { store, runtime, ids } = await setup(100, new DesktopSessions());
  resetProjectPathCache();
  const projects = vi.spyOn(store, "projects");
  const sync = vi.spyOn(realpathSync, "native");
  await Promise.all(ids.map((id) => runtime.projectSessionList(id)));
  expect({
    reads: projects.mock.calls.length,
    syncLookups: sync.mock.calls.filter(([path]) => String(path).includes("scopes-")).length,
  }).toEqual({ reads: 1, syncLookups: 0 });
});

it("retries a failed registry read on the next poll", async () => {
  const { store, runtime, ids } = await setup(2);
  const projects = vi.spyOn(store, "projects").mockRejectedValueOnce(new Error("read interrupted"));
  await expect(runtime.projectSessionList(ids[0]!)).rejects.toThrow("read interrupted");
  await expect(runtime.projectSessionList(ids[1]!)).resolves.toBeDefined();
  expect(projects).toHaveBeenCalledTimes(2);
});

it("keeps a registry read within its existing database lease", async () => {
  const { store, runtime, ids } = await setup(2);
  const projects = vi.spyOn(store, "projects");
  await store.db.readScope(() => runtime.projectSessionList(ids[0]!));
  expect(projects).toHaveBeenCalledTimes(1);
  await runtime.projectSessionList(ids[1]!);
  expect(projects).toHaveBeenCalledTimes(2);
});

it("does not let a stale registry read displace a newer version", async () => {
  const { store, runtime, ids } = await setup(2);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = store.projects.bind(store);
  const projects = vi.spyOn(store, "projects").mockImplementationOnce(async () => {
    const rows = await read();
    entered.resolve();
    await release.promise;
    return rows;
  });
  const stale = expect(runtime.projectSessionList(ids[0]!)).rejects.toThrow(/Project changed/);
  await entered.promise;
  try {
    await store.db.prepare("UPDATE projects SET name=? WHERE id=?").run("New name", ids[0]!);
    await runtime.projectSessionList(ids[1]!);
  } finally {
    release.resolve();
  }
  await stale;
  await runtime.projectSessionList(ids[0]!);
  expect(projects).toHaveBeenCalledTimes(2);
});

it("serves a warm round of 100 projects without database reads", async () => {
  const { store, runtime, ids, counter } = await setup(100);
  for (const id of ids) await runtime.projectSessionList(id);
  const projects = vi.spyOn(store, "projects");
  counter.reads = counter.writer = 0;
  for (const id of ids) await runtime.projectSessionList(id);
  expect(counter.reads).toBe(0);
  expect(counter.writer).toBe(0);
  expect(projects).not.toHaveBeenCalled();
});

it("rebuilds a project's list on read connections without entering the writer queue", async () => {
  const { store, runtime, ids, counter } = await setup(2);
  await runtime.projectSessionList(ids[1]!); // loads the registry rows
  const summaries = vi.spyOn(store, "summaries");
  counter.reads = counter.writer = 0;
  await runtime.projectSessionList(ids[0]!);
  expect(counter.reads).toBeGreaterThan(0);
  expect(counter.writer).toBe(0);
  expect(summaries).toHaveBeenCalled();
});

it("reloads the registry rows when the folder changed before a poll", async () => {
  const { store, runtime, ids } = await setup(1);
  await runtime.projectSessionList(ids[0]!);
  await store.db.prepare("UPDATE projects SET cwd=? WHERE id=?").run("/scopes-moved", ids[0]!);
  await expect(runtime.projectSessionList(ids[0]!)).resolves.toBeDefined();
});

it("reloads the registry rows when a project was renamed before a poll", async () => {
  const { store, runtime, ids } = await setup(1);
  await runtime.projectSessionList(ids[0]!);
  await store.db.prepare("UPDATE projects SET name=? WHERE id=?").run("Renamed", ids[0]!);
  await expect(runtime.projectSessionList(ids[0]!)).resolves.toBeDefined();
});

it("rejects a list built across a project identity change", async () => {
  const { store, runtime, ids } = await setup(1);
  const id = ids[0]!;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const summaries = store.summaries.bind(store);
  vi.spyOn(store, "summaries").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return summaries(...args);
  });
  const listing = expect(runtime.projectSessionList(id)).rejects.toThrow(/Project changed/);
  await entered.promise;
  try {
    await store.db.prepare("UPDATE projects SET name=? WHERE id=?").run("Renamed during poll", id);
  } finally {
    release.resolve();
  }
  await listing;
  await expect(runtime.projectSessionList(id)).resolves.toBeDefined();
});
