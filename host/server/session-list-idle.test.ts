import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { createSessionListRuntime } from "./session-list";

const hashes = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createHash: (...args: Parameters<typeof actual.createHash>) => {
      hashes.count++;
      return actual.createHash(...args);
    },
  };
});
// The post-save usage mirror hashes separately and can finish during the idle poll.
vi.mock("../usage/ledger-turn-sync", () => ({ syncSessionUsageToLedger: async () => {} }));
vi.mock("../git/git-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git-actions")>()),
  branchCache: { get: async () => "main" },
}));

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const session = (id: string, cwd: string, projectId: string, title: string): HostSession => ({
  projectId,
  revision: 1,
  status: "idle",
  updatedAt: 1,
  session: {
    id,
    cwd,
    title,
    harness: "codex",
    model: "test",
    modelSettings: {},
    runtimeMode: "auto",
    blocks: [],
  },
});

/** Change polls repeat these reads while nothing moves, so they must not hash again. */
it("hashes a source key and an unchanged project list once, and again after a change", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-idle-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject("/idle", "Idle");
  let runtime!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: { samePath: (a: string, b: string) => a === b, pathKey: (path: string) => path },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    (value) => {
      runtime = value;
    },
  );
  await store.save(session("s1", project.cwd, project.id, "One"), {});

  const key = await runtime.sessionSourceKey("s1");
  const first = await runtime.projectSessionList(project.id);
  // The first list read learns its folders; the next one is the steady cache key.
  const steady = await runtime.projectSessionList(project.id);
  hashes.count = 0;
  expect(await runtime.sessionSourceKey("s1")).toBe(key);
  const again = await runtime.projectSessionList(project.id);
  expect(hashes.count).toBe(0);
  expect(again.etag).toBe(steady.etag);
  expect(again.list).toEqual(first.list);
  expect(again.list).not.toBe(steady.list);

  await store.save(session("s2", project.cwd, project.id, "Two"), {});
  const changed = await runtime.projectSessionList(project.id);
  expect(hashes.count).toBeGreaterThan(0);
  expect(changed.etag).not.toBe(again.etag);
  expect(changed.list.map((row) => row.id).sort()).toEqual(["s1", "s2"]);
  expect(await runtime.sessionSourceKey("s1")).toBe(key);

  const child = session("child", project.cwd, project.id, "Child");
  child.session.modelSettings.delegationParent = JSON.stringify({
    parentSessionId: "s1",
    runId: "run",
    kind: "advisor",
    model: "m",
    startedAt: 1,
  });
  await store.save(child, {});
  const children = () => runtime.projectSessionList(project.id, "s1");
  const initial = await children();
  expect(initial.list.map((row) => row.id)).toEqual(["child"]);
  await store.save(session("s3", project.cwd, project.id, "Unrelated"), {});
  expect((await children()).etag).toBe(initial.etag);
  await store.save({ ...child, revision: 2, session: { ...child.session, title: "Updated" } }, {});
  expect((await children()).etag).not.toBe(initial.etag);
});
