import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HarnessCommandService } from "../harness-command/harness-command-service";
import { branchCache } from "../git/git-actions";
import { sessionsInWorktree } from "../git/worktree-sessions";
import { SessionImport } from "../session-import/session-import";
import { HostStore } from "../store";
import { readUsageTurns } from "../usage/turns-read";
import { handleHarnessCommandRpc } from "./rpc-harness-command";
import { SessionFeed } from "./session-feed";

const stores: HostStore[] = [];
const folders: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) await store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder(name = "records") {
  const path = mkdtempSync(join(tmpdir(), `bycoda-${name}-`));
  folders.push(path);
  return path;
}
function memoryStore() {
  const store = new HostStore(":memory:");
  stores.push(store);
  return store;
}
type Block = Record<string, unknown>;
const hostSession = (
  id: string,
  projectId: string,
  cwd: string,
  blocks: Block[] = [{ id: "u1", role: "user", text: "hi" }],
  updatedAt = 100,
): HostSession =>
  ({
    session: {
      id,
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: `Title ${id}`,
      cwd,
      blocks,
    },
    projectId,
    revision: 1,
    status: "idle",
    updatedAt,
  }) as unknown as HostSession;

describe("sessions.deletedIds", () => {
  it("answers only the ids this Host knows as deleted, and keeps them deleted", async () => {
    const store = memoryStore();
    const cwd = folder();
    const project = await store.addProject(cwd, "p");
    await store.save(hostSession("gone", project.id, cwd), { type: "test" });
    await store.save(hostSession("kept", project.id, cwd), { type: "test" });
    expect(await store.deletedSessionIds([])).toEqual([]);
    expect(await store.deletedSessionIds(["gone", "kept"])).toEqual([]);
    await store.deleteSession("gone");
    expect(await store.deletedSessionIds(["gone", "kept", "never-existed"])).toEqual(["gone"]);
  });
});

describe("projects.rebase", () => {
  it("moves the project and the sessions that live in its folder, keeping the project id", async () => {
    const store = memoryStore();
    const from = join(folder(), "old");
    const to = join(folder(), "new");
    mkdirSync(from);
    mkdirSync(to);
    const project = await store.addProject(from, "p");
    await store.save(hostSession("s1", project.id, from), { type: "test" });
    await store.rebaseProject(from, to);
    const projects = await store.projects();
    expect(projects.map((item) => [item.id, item.cwd])).toEqual([[project.id, to]]);
    expect((await store.session("s1")).session.cwd).toBe(to);
  });

  it("moves the sessions into a project that already owns the new folder", async () => {
    const store = memoryStore();
    const from = join(folder(), "old");
    const to = join(folder(), "new");
    mkdirSync(from);
    mkdirSync(to);
    const source = await store.addProject(from, "old");
    const target = await store.addProject(to, "new");
    await store.save(hostSession("s1", source.id, from), { type: "test" });
    await store.rebaseProject(from, to);
    const moved = await store.session("s1");
    expect(moved.projectId).toBe(target.id);
    expect(moved.session.cwd).toBe(to);
  });

  it("does nothing for an unknown folder or the same folder", async () => {
    const store = memoryStore();
    const cwd = folder();
    const project = await store.addProject(cwd, "p");
    await store.rebaseProject(join(cwd, "other"), join(cwd, "elsewhere"));
    await store.rebaseProject(cwd, cwd);
    expect((await store.projects()).map((item) => item.cwd)).toEqual([project.cwd]);
  });
});

describe("usage.turns.read", () => {
  it("lets an unrelated writer advance while the transcript read is pending", async () => {
    const cwd = folder("usage-reader");
    const store = new HostStore(join(cwd, "host.db"));
    stores.push(store);
    const project = await store.addProject(cwd, "p");
    await store.save(
      hostSession("usage", project.id, cwd, [{ id: "u1", role: "user", startedAt: 1000 }], 1500),
      { type: "test" },
    );
    const reached = Promise.withResolvers<boolean>();
    const resume = Promise.withResolvers<void>();
    const prepare = store.db.prepare.bind(store.db);
    vi.spyOn(store.db, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (sql.startsWith("WITH base AS MATERIALIZED")) {
        const all = statement.all.bind(statement);
        vi.spyOn(statement, "all").mockImplementation(async (...parameters) => {
          reached.resolve(store.db.ownsScope);
          await resume.promise;
          return all(...parameters);
        });
      }
      return statement;
    });
    const report = readUsageTurns(store, { sinceMs: 0, untilMs: 2000 });
    void report.catch(reached.reject);
    try {
      expect(await reached.promise).toBe(false);
      await store.db.scope(() => store.db.exec("CREATE TABLE audit_write (id INTEGER)"));
    } finally {
      resume.resolve();
      await report;
    }
    expect((await report).turns[0]?.sessionId).toBe("usage");
  });

  it("reads finished user turns inside the window, newest first, without drafts", async () => {
    const store = memoryStore();
    const cwd = folder();
    const project = await store.addProject(cwd, "p");
    await store.save(
      hostSession(
        "s1",
        project.id,
        cwd,
        [
          {
            id: "u1",
            role: "user",
            text: "a",
            startedAt: 1_000,
            durationMs: 500,
            turnMetrics: { inputTokens: 7, outputTokens: 3 },
          },
          { id: "a1", role: "assistant", text: "b" },
          {
            id: "u2",
            role: "user",
            text: "c",
            startedAt: 5_000,
            durationMs: 100,
            turnModel: { harness: "claude", id: "opus" },
          },
          { id: "u3", role: "user", text: "d", startedAt: 6_000, draft: true },
          { id: "u4", role: "user", text: "e", startedAt: 900_000 },
        ],
        10_000,
      ),
      { type: "test" },
    );
    const all = await readUsageTurns(store, { sinceMs: 0, untilMs: 100_000 }, 0);
    expect(all.truncated).toBe(false);
    expect(all.turns.map((turn) => turn.startedAt)).toEqual([5_000, 1_000]);
    expect(all.turns[1]).toMatchObject({
      sessionId: "s1",
      project: cwd,
      provider: "codex",
      model: "codex:test",
      durationMs: 500,
      inputTokens: 7,
      outputTokens: 3,
      cacheReadTokens: null,
    });
    expect(all.turns[0]).toMatchObject({ provider: "claude", model: "opus" });
    // A turn counts while it overlaps the window.
    const overlap = await readUsageTurns(store, { sinceMs: 1_400, untilMs: 2_000 }, 0);
    expect(overlap.turns.map((turn) => turn.startedAt)).toEqual([1_000]);
    expect(
      (await readUsageTurns(store, { sessionId: "other", untilMs: 100_000 }, 0)).turns,
    ).toEqual([]);
    await expect(readUsageTurns(store, { sinceMs: 5, untilMs: 5 }, 0)).rejects.toThrow(
      "Invalid usage interval",
    );
  });
});

describe("sessions.feed", () => {
  it("answers unchanged for the known revision and rows again after a session changes", async () => {
    vi.spyOn(branchCache, "get").mockResolvedValue("main");
    const store = memoryStore();
    const cwd = folder();
    const project = await store.addProject(cwd, "repo");
    await store.save(hostSession("s1", project.id, cwd, undefined, 100), { type: "test" });
    const feed = new SessionFeed(store);
    const first = await feed.read();
    expect(first.unchanged).toBeUndefined();
    expect(first.rows).toHaveLength(1);
    expect(first.rows?.[0]).toMatchObject({
      id: "s1",
      projectId: project.id,
      repo: "repo",
      cwd,
      branch: "main",
    });
    expect(await feed.read(first.revision)).toEqual({ revision: first.revision, unchanged: true });
    await store.save(hostSession("s2", project.id, cwd, undefined, 200), { type: "test" });
    const next = await feed.read(first.revision);
    expect(next.revision).not.toBe(first.revision);
    expect(next.rows?.map((row) => row.id)).toEqual(["s2", "s1"]);
  });

  it("publishes completed work and a provider return in the feed", async () => {
    vi.spyOn(branchCache, "get").mockResolvedValue("main");
    const store = memoryStore();
    const cwd = folder();
    const project = await store.addProject(cwd, "repo");
    const blocks = ["codex", "claude", "codex"].map((harness, index) => ({
      id: `u${index}`,
      role: "user",
      text: "hi",
      durationMs: 1000,
      turnModel: { harness, id: "model" },
    }));
    await store.save(hostSession("handoff", project.id, cwd, blocks), { type: "test" });
    const feed = new SessionFeed(store);
    expect((await feed.read()).rows?.[0]).toMatchObject({
      workedMs: 3000,
      providerHistory: { activeHarness: "codex", stages: ["codex", "claude", "codex"] },
    });
  });
});

describe("sessions.import", () => {
  const imported = (id: string, cwd: string, providerSessionId = "prov-1") => ({
    session: {
      id,
      harness: "codex",
      cwd,
      providerSessionId,
      blocks: [{ id: "u1", role: "user", text: "from history" }],
    } as never,
    createdAt: 10,
    updatedAt: 20,
  });

  it("files a conversation once, whatever the id or the repeat", async () => {
    const store = memoryStore();
    const cwd = folder();
    const bound: string[][] = [];
    const sessionImport = new SessionImport(store, async (ids) => void bound.push(ids));
    const first = await sessionImport.import(imported("imp-codex-prov-1", cwd));
    expect(first).toMatchObject({ id: "imp-codex-prov-1" });
    expect(bound).toEqual([["imp-codex-prov-1"]]);
    // The same id, and the same provider conversation under another id, add nothing.
    expect(await sessionImport.import(imported("imp-codex-prov-1", cwd))).toBeNull();
    expect(await sessionImport.import(imported("imp-other", cwd))).toBeNull();
    expect((await store.sessions()).map((value) => value.session.id)).toEqual(["imp-codex-prov-1"]);
    expect(await sessionImport.keys()).toEqual(
      expect.arrayContaining(["imp-codex-prov-1", "codex:prov-1"]),
    );
    // Racing copies of one conversation produce one stored conversation.
    const [a, b] = await Promise.all([
      sessionImport.import(imported("imp-race-a", cwd, "prov-2")),
      sessionImport.import(imported("imp-race-b", cwd, "prov-2")),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it("never brings back a deleted import and refuses unusable input", async () => {
    const store = memoryStore();
    const cwd = folder();
    const sessionImport = new SessionImport(store, async () => undefined);
    await sessionImport.import(imported("imp-gone", cwd));
    await store.deleteSession("imp-gone");
    expect(await sessionImport.import(imported("imp-gone", cwd))).toBeNull();
    expect(await sessionImport.keys()).toContain("imp-gone");
    await expect(sessionImport.import(imported("not-an-import-id", cwd))).rejects.toThrow(
      "Invalid session id",
    );
    await expect(sessionImport.import(imported("imp-relative", "relative/dir"))).rejects.toThrow(
      "no local folder",
    );
    const empty = imported("imp-empty", cwd);
    (empty.session as { blocks: unknown[] }).blocks = [];
    await expect(sessionImport.import(empty)).rejects.toThrow("no messages");
    const notesOnly = imported("imp-notes", cwd, "prov-notes");
    (notesOnly.session as { blocks: unknown[] }).blocks = [{ id: "n", role: "system", text: "x" }];
    await expect(sessionImport.import(notesOnly)).rejects.toThrow("no messages");
  });

  it("stores a tail truncated inside a turn, whose prompt was not kept", async () => {
    const store = memoryStore();
    const sessionImport = new SessionImport(store, async () => undefined);
    const tail = imported("imp-tail", folder(), "prov-tail");
    (tail.session as { blocks: unknown[] }).blocks = [
      { id: "n", role: "system", text: "The retained history starts inside a turn." },
      { id: "a", role: "assistant", text: "Done." },
    ];
    expect(await sessionImport.import(tail)).toMatchObject({ id: "imp-tail" });
  });
});

describe("harness.command allowlist", () => {
  const request = (params: unknown) =>
    ({
      input: { method: "harness.command" },
      params,
      domainContext: { authorized: async () => true },
      result: undefined as unknown,
    }) as never;

  it("refuses a command or argument outside the allowlist before running anything", async () => {
    const execute = vi.fn(async () => "ran");
    const dependencies = { harnessCommands: { execute } } as never;
    for (const params of [
      { command: "shell.exec", args: { command: "calc" } },
      { command: "binary.resolve", args: { provider: "not-a-provider" } },
      { command: "binary.resolve", args: { provider: "codex", extra: "argv" } },
      { command: "binary.paths.read", args: { unexpected: true } },
      {},
    ])
      await expect(handleHarnessCommandRpc(dependencies, request(params))).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    const accepted = request({ command: "binary.paths.read", args: {} });
    await handleHarnessCommandRpc(dependencies, accepted);
    expect(execute).toHaveBeenCalledOnce();
    expect((accepted as { result: unknown }).result).toBe("ran");
  });

  it("claims the launch update check once per Host run", async () => {
    const directory = folder("harness");
    const service = new HarnessCommandService({
      backend: { invoke: async () => undefined as never },
      directory,
      activeBinaries: () => ({}) as never,
    });
    const claim = { command: "update.claimLaunchCheck" as const, args: {} };
    expect(await service.execute(claim as never)).toBe(true);
    expect(await service.execute(claim as never)).toBe(false);
  });
});

describe("worktrees.sessions", () => {
  it("lists the conversations that work inside the worktree and what runs there", async () => {
    const store = memoryStore();
    const root = folder("worktree");
    const target = join(root, "wt");
    const elsewhere = join(root, "main");
    mkdirSync(target);
    mkdirSync(elsewhere);
    const project = await store.addProject(elsewhere, "main");
    await store.save(hostSession("inside", project.id, target), { type: "test" });
    const detached = hostSession("detached", project.id, target);
    await store.save(
      { ...detached, session: { ...detached.session, worktreeRemoved: true } } as never,
      { type: "test" },
    );
    await store.save(hostSession("outside", project.id, elsewhere), { type: "test" });
    const runningTerminals = vi.fn(() => [] as unknown[]);
    const dependencies = {
      engine: { store, hasActiveRun: (id: string) => id === "inside" },
      terminals: { runningInWorkspace: runningTerminals },
    } as never;
    const result = await sessionsInWorktree(dependencies, target);
    expect(result.sessionIds).toEqual(["inside"]);
    expect(result.sessions).toEqual([
      expect.objectContaining({ sessionId: "inside", projectId: project.id, running: true }),
    ]);
    expect(result.hasAgents).toBe(true);
    expect(result.hasTerminals).toBe(false);
    expect(runningTerminals).toHaveBeenCalledWith(target);
  });
});
