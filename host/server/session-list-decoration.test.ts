import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { SessionSummarySchema } from "../../src/shared/model/host-contracts/session-reads";
import { createSessionListRuntime } from "./session-list";

const branch = vi.hoisted(() => ({ name: "main" }));
vi.mock("../git/git-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git-actions")>()),
  branchCache: { get: async () => branch.name },
}));

const hostSession = (
  id: string,
  project: { id: string; cwd: string },
  title: string,
  updatedAt: number,
): HostSession => ({
  projectId: project.id,
  revision: 1,
  status: "idle",
  updatedAt,
  session: {
    id,
    cwd: project.cwd,
    title,
    harness: "codex",
    model: "test",
    modelSettings: {},
    runtimeMode: "auto",
    blocks: [],
  },
});

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A decorated row is reused only while its project and branch inputs are unchanged. */
it("rebuilds a decorated session row when its branch or project name changes, and reuses it otherwise", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-decoration-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let project = await store.addProject("/decoration", "Decor");
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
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
  await store.save(hostSession("s1", project, "S", 1), {});
  const build = () => runtime.buildProjectSessionList(project, "t", new Map());

  const first = await build();
  expect(first.list[0].branch).toBe("main");
  // Same inputs: the row object is reused, not decorated again.
  expect((await build()).list[0]).toBe(first.list[0]);

  branch.name = "feature";
  const branched = await build();
  expect(branched.list[0]).not.toBe(first.list[0]);
  expect(branched.list[0].branch).toBe("feature");

  project = { ...project, name: "Renamed" };
  const renamed = await build();
  expect(renamed.list[0]).not.toBe(branched.list[0]);
  expect(renamed.list[0].repo).toBe("Renamed");
});

it("rebuilds a cached project list when a crew run gains a coordinator session", async () => {
  const store = new HostStore(":memory:");
  cleanups.push(() => store.close());
  const project = await store.addProject("/crew-decoration", "Crew");
  const runtime = await createSessionListRuntime(
    {
      engine: { store },
      desktop: { samePath: (a: string, b: string) => a === b, pathKey: (path: string) => path },
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    () => undefined,
  );
  await store.db.exec(
    "CREATE TABLE crew_runs_v2 (run_id TEXT, project_id TEXT, coordinator_session_id TEXT)",
  );
  await store.db.prepare("INSERT INTO crew_runs_v2 VALUES (?, ?, NULL)").run("run", project.id);
  await store.save(hostSession("s1", project, "Coordinator", 1), {});
  const before = await runtime.projectSessionList(project.id);
  expect(before.list[0]?.crewRunId).toBeUndefined();

  await store.db.prepare("UPDATE crew_runs_v2 SET coordinator_session_id=?").run("s1");

  const after = await runtime.projectSessionList(project.id);
  expect(after.list[0]?.crewRunId).toBe("run");
  expect(after.etag).not.toBe(before.etag);
});

/** A draft any paired device reports marks its row; the row drops the mark once it is sent. */
it("marks rows whose unsent draft another device reported", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-drafts-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject("/drafts", "Drafts");
  let reported = new Set(["s1"]);
  let version = 1;
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: {
        samePath: (a: string, b: string) => a === b,
        pathKey: (path: string) => path,
      },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
      accountPlatform: {
        drafts: { draftSessionIds: async () => reported, version: () => version },
      },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  await store.save(hostSession("s1", project, "Typed on the Mac", 2), {});
  await store.save(hostSession("s2", project, "Untouched", 1), {});
  const build = () => runtime.buildProjectSessionList(project, "t", new Map());
  const marked = await build();
  expect(marked.list.map((row) => [row.id, row.unsentDraft])).toEqual([
    ["s1", true],
    ["s2", undefined],
  ]);
  const first = await runtime.projectSessionList(project.id);
  const summaries = vi.spyOn(store, "summaries");
  reported = new Set(["s1", "elsewhere"]);
  version++;
  expect((await runtime.projectSessionList(project.id)).etag).toBe(first.etag);
  expect(summaries).not.toHaveBeenCalled();
  reported = new Set();
  version++;
  const [cleared, concurrent] = await Promise.all([
    runtime.projectSessionList(project.id),
    runtime.projectSessionList(project.id),
  ]);
  expect(summaries).toHaveBeenCalledOnce();
  expect(concurrent.etag).toBe(cleared.etag);
  expect(cleared.etag).not.toBe(first.etag);
  expect(cleared.list[0].unsentDraft).toBeUndefined();
  reported = new Set(["s2"]);
  version++;
  const added = await runtime.projectSessionList(project.id);
  expect(added.etag).not.toBe(cleared.etag);
  expect(added.list[1].unsentDraft).toBe(true);
  reported = new Set();
  version++;
  expect((await build()).list.map((row) => row.unsentDraft)).toEqual([undefined, undefined]);
});

/** The registered folders are read once per registry change, not once per list build. */
it("re-reads the registered folders only after a project is added", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-registry-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject("/registry", "Registry");
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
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
  const registry = vi.spyOn(store, "projects");
  const build = () => runtime.buildProjectSessionList(project, "t", new Map());

  await build();
  await build();
  expect(registry).toHaveBeenCalledTimes(1);

  await store.addProject("/registry-other", "Other");
  registry.mockClear();
  await build();
  await build();
  expect(registry).toHaveBeenCalledTimes(1);
});

/** Legacy spellings of one folder list together; paths are keyed once, not per comparison. */
it("lists a folder's legacy duplicate ids without re-normalizing every registered path", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-siblings-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject("/Same", "Same");
  // A legacy spelling of the same folder (the real normalizer resolves case and junctions).
  const legacy = await store.addProject("/legacy-spelling", "Legacy");
  await store.addProject("/other", "Other");
  const pathKey = vi.fn((path: string) =>
    path === "/legacy-spelling" ? "/same" : path.toLowerCase(),
  );
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: {
        samePath: (a: string, b: string) => pathKey(a) === pathKey(b),
        pathKey,
      },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  const summaries = vi.spyOn(store, "summaries");
  await runtime.buildProjectSessionList(project, "t", new Map());
  expect(summaries.mock.calls.map(([id]) => id).sort()).toEqual([legacy.id, project.id].sort());
  pathKey.mockClear();
  for (let round = 0; round < 5; round++)
    await runtime.buildProjectSessionList(project, "t", new Map());
  // One key per build for the asking project; the registered rows stay keyed.
  expect(pathKey.mock.calls.filter(([path]) => path === "/other")).toHaveLength(0);
});

/**
 * The newest linked pull request and holding watches come from the watch engine and key the
 * list. Rows carry only released fields, so installed clients that parse them strictly still do.
 */
it("stamps the linked pull request and wake sources, and rebuilds when they change", async () => {
  const store = new HostStore(":memory:");
  cleanups.push(() => store.close());
  const project = await store.addProject("/pull-requests", "Pulls");
  const linked = { repo: "acme/app", number: 9, url: "https://github.com/acme/app/pull/9" };
  let decorations = new Map();
  const runtime = await createSessionListRuntime(
    {
      engine: { store },
      desktop: { samePath: (a: string, b: string) => a === b, pathKey: (path: string) => path },
      tasks: { changeEtag: async () => "tasks" },
      pullRequestWatches: { sessionPullRequests: () => decorations },
    } as never,
    () => undefined,
  );
  await store.save(hostSession("s1", project, "Watcher", 1), {});
  const before = await runtime.projectSessionList(project.id);
  expect(before.list[0]?.linkedWorkItem).toBeUndefined();

  const source = { kind: "pull-request" as const, label: "acme/app#9", since: 5 };
  decorations = new Map([["s1", { wakeSources: [source], linked }]]);
  const after = await runtime.projectSessionList(project.id);
  expect(after.etag).not.toBe(before.etag);
  expect(after.list[0]).toMatchObject({
    wakeSources: [source],
    linkedWorkItem: { kind: "pr", ...linked },
  });
  expect(after.list[0]).not.toHaveProperty("pullRequests");
  expect(SessionSummarySchema.safeParse(after.list[0]).success).toBe(true);
});
