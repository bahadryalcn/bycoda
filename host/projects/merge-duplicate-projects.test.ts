import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { CROSS_SUBAGENTS_KEY } from "../../src/shared/model/host-contracts/delegation";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HostAutomations } from "../automations/automations";
import { conversationVisibleProjects } from "../conversation/conversation-visible-projects";
import { ConversationDelegation } from "../delegation/service";
import { DesktopLive } from "../desktop/desktopLive";
import { deduplicateProjects } from "../domains/projects/work-visibility";
import { HostEngine } from "../engine";
import { HostEpics } from "../epics/epics";
import { HostStewards } from "../stewards/stewards";
import { HostStore } from "../store";
import { HostTasks } from "../tasks/tasks";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SLASH = "11111111-1111-4111-8111-111111111111";
const NATIVE = "22222222-2222-4222-8222-222222222222";

function directory() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-merge-projects-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function open(dir: string) {
  const store = new HostStore(join(dir, "host.db"));
  cleanups.push(() => store.close());
  return store;
}

/** A database from before the merge: one folder registered under two spellings. */
async function legacyStore(dir = directory()) {
  const store = open(dir);
  await store.ready;
  for (const [id, cwd] of [
    [SLASH, "G:/wallet"],
    [NATIVE, "G:\\wallet"],
  ])
    await store.db.prepare("INSERT INTO projects VALUES (?, ?, ?)").run(id, cwd, "wallet");
  return { dir, store };
}

function makeSession(
  id: string,
  projectId: string,
  status: HostSession["status"] = "idle",
): HostSession {
  const now = 1_700_000_000_000;
  return {
    projectId,
    revision: 1,
    status,
    createdAt: now,
    updatedAt: now,
    session: {
      id,
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: id,
      cwd: "G:/wallet",
      blocks: [],
    },
  };
}

const value = async (store: HostStore, sql: string, ...args: string[]) =>
  Object.values((await store.db.prepare(sql).get(...args)) ?? {})[0];
const json = async (store: HostStore, sql: string, ...args: string[]) =>
  JSON.parse(String(await value(store, sql, ...args)));

function startEngine(store: HostStore) {
  const engine = new HostEngine(store, {
    codex: { send: vi.fn(), cancel: vi.fn(), stop: vi.fn() } as never,
  });
  cleanups.push(() => engine.close());
  return engine;
}

describe("one project per folder", () => {
  it("opens one project for every Windows spelling and refuses a second row", async () => {
    const store = open(directory());
    const first = await store.addProject("G:\\wallet", "wallet");
    await store.startupStates();
    for (const spelling of ["G:/wallet", "g:/Wallet/", "\\\\?\\G:\\wallet", "//?/G:/wallet"]) {
      expect((await store.addProject(spelling, "wallet")).id).toBe(first.id);
      await expect(
        store.db.prepare("INSERT INTO projects VALUES (?, ?, ?)").run("second", spelling, "wallet"),
      ).rejects.toThrow("UNIQUE constraint failed");
    }
    // Case matters everywhere else. Asked of the index itself: on Windows `addProject` also
    // compares the real paths there, which ignore case.
    await store.addProject("/srv/app", "app");
    await store.db.prepare("INSERT INTO projects VALUES (?, ?, ?)").run("App", "/srv/App", "App");
  });

  it("keeps the project with the most conversations, whatever a desktop reports", async () => {
    const { store } = await legacyStore();
    await store.save(makeSession("s-1", SLASH), {});
    await store.startupStates();
    const live = new DesktopLive(() => 1_000);
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectoryRevision: "1",
      projectDirectory: {
        version: 1,
        groups: [],
        excludedPaths: [],
        excludedGroupIds: [],
        projects: [{ cwd: "G:\\wallet", name: "Wallet" }],
      },
    });
    const { projects } = live.projectDirectory(await store.directoryProjects(), "host");
    // Phones and caches recognise the old id through the directory.
    expect(projects).toMatchObject([{ id: SLASH, aliasIds: [NATIVE], cwd: "G:/wallet" }]);
    expect((await store.addProject("G:\\wallet", "wallet")).id).toBe(SLASH);
  });

  it("moves every record in one step, keeps old ids working and records what moved", async () => {
    const { dir, store } = await legacyStore();
    await store.save(makeSession("s-1", NATIVE), {});
    await store.save(makeSession("s-2", NATIVE), {});
    await store.save(makeSession("s-idle", SLASH), {});
    await store.save(makeSession("s-running", SLASH, "running"), {});
    await store.save(makeSession("s-3", NATIVE), {});
    await store.db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE task_history (task_id TEXT, project_id TEXT, deleted INTEGER);
      CREATE TRIGGER task_history_transfer BEFORE UPDATE ON tasks BEGIN
        INSERT INTO task_history VALUES (OLD.id, 'left', 1); END;
      CREATE TABLE goals (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE assistant_threads (id TEXT PRIMARY KEY, value TEXT NOT NULL,
        request_key TEXT UNIQUE);`);
    const insert = (sql: string, ...args: string[]) => store.db.prepare(sql).run(...args);
    await insert("INSERT INTO tasks VALUES ('t-1',?)", JSON.stringify({ projectId: SLASH }));
    await insert("INSERT INTO task_history VALUES ('t-1',?,0)", SLASH);
    await insert(
      "INSERT INTO goals VALUES ('g-1',?)",
      JSON.stringify({
        leadProjectId: SLASH,
        projectIds: [SLASH, NATIVE],
        workspaces: { [SLASH]: { checkoutCwd: "G:/wallet" } },
        proof: { projectId: SLASH, cwd: "G:/wallet" },
        projectCapacities: { [JSON.stringify(["host", SLASH])]: 3 },
        // Text and what a tool was asked are the owner's words, whatever they contain.
        prompt: SLASH,
        call: { arguments: { projectId: SLASH } },
      }),
    );
    await insert("INSERT INTO notes VALUES ('n-1',?)", `project:${SLASH}`);
    await insert(
      "INSERT INTO assistant_threads VALUES ('thread',?,?)",
      JSON.stringify({ projectId: SLASH }),
      `job-planning:project:${SLASH}`,
    );
    const revision = (await store.session("s-running")).revision;

    const states = await store.startupStates();

    expect(new Set(states.map((state) => state.projectId))).toEqual(new Set([NATIVE]));
    expect(await store.projects()).toHaveLength(1);
    // A running conversation moves too: nothing executes yet, and its text and revision stay.
    expect(await store.session("s-running")).toMatchObject({
      projectId: NATIVE,
      status: "running",
      revision,
    });
    expect((await store.summaries(SLASH)).map((row) => row.id).sort()).toEqual(
      (await store.summaries(NATIVE)).map((row) => row.id).sort(),
    );
    expect(await store.project(SLASH)).toEqual(await store.project(NATIVE));
    expect(await store.sameProject(SLASH, NATIVE)).toBe(true);
    const words = {
      text: SLASH,
      commandId: `project:${SLASH}`,
      notes: [SLASH, NATIVE],
      arguments: { projectId: SLASH },
    };
    expect(
      store.currentProjectIds({ projectId: SLASH, projectIds: [SLASH, NATIVE], ...words }),
    ).toEqual({ projectId: NATIVE, projectIds: [NATIVE], ...words });
    expect(await json(store, "SELECT value FROM tasks")).toEqual({ projectId: NATIVE });
    expect(await json(store, "SELECT value FROM goals")).toEqual({
      leadProjectId: NATIVE,
      projectIds: [NATIVE],
      workspaces: { [NATIVE]: { checkoutCwd: "G:/wallet" } },
      proof: { projectId: NATIVE, cwd: "G:\\wallet" },
      projectCapacities: { [JSON.stringify(["host", NATIVE])]: 3 },
      prompt: SLASH,
      call: { arguments: { projectId: SLASH } },
    });
    // Moving a task is not a transfer the owner made, and written text is not rewritten.
    expect(await store.db.prepare("SELECT * FROM task_history").all()).toEqual([
      { task_id: "t-1", project_id: NATIVE, deleted: 0 },
    ]);
    expect(await value(store, "SELECT body FROM notes")).toBe(`project:${SLASH}`);
    expect(await value(store, "SELECT request_key FROM assistant_threads")).toBe(
      `job-planning:project:${NATIVE}`,
    );
    expect(
      await value(store, "SELECT COUNT(*) FROM sqlite_master WHERE name='session_state_update'"),
    ).toBe(1);

    expect(await store.db.prepare("SELECT * FROM project_merges").get()).toMatchObject({
      alias_id: SLASH,
      project_id: NATIVE,
      cwd: "G:/wallet",
      name: "wallet",
    });
    const records = await store.db.prepare("SELECT * FROM project_merge_records ORDER BY id").all();
    expect(records.filter((row) => row.table_name === "sessions")).toMatchObject([
      { alias_id: SLASH, row_key: '{"id":"s-idle"}', column_name: "project_id" },
      { alias_id: SLASH, row_key: '{"id":"s-idle"}', column_name: "snapshot", kind: "field" },
      { alias_id: SLASH, row_key: '{"id":"s-idle"}', column_name: "summary", kind: "field" },
      { alias_id: SLASH, row_key: '{"id":"s-running"}', column_name: "project_id" },
      { alias_id: SLASH, row_key: '{"id":"s-running"}', column_name: "snapshot", kind: "field" },
      { alias_id: SLASH, row_key: '{"id":"s-running"}', column_name: "summary", kind: "field" },
    ]);
    // Two entries became one here, which only the complete old text can undo.
    const goal = records.find((row) => row.table_name === "goals")!;
    expect(goal).toMatchObject({ alias_id: SLASH, kind: "moved" });
    expect(JSON.parse(String(goal.before)).projectIds).toEqual([SLASH, NATIVE]);

    // The next start finds nothing to do and still knows the old id.
    await store.close();
    const next = open(dir);
    await next.startupStates();
    expect((await next.project(SLASH)).id).toBe(NATIVE);
    expect(await value(next, "SELECT COUNT(*) FROM project_merge_records")).toBe(records.length);
  });

  it("records which of several projects each record came from", async () => {
    const { store } = await legacyStore();
    const THIRD = "33333333-3333-4333-8333-333333333333";
    await store.db.prepare("INSERT INTO projects VALUES (?, 'g:/wallet/', 'wallet')").run(THIRD);
    for (const id of ["a", "b"]) await store.save(makeSession(id, NATIVE), {});
    await store.save(makeSession("from-slash", SLASH), {});
    await store.save(makeSession("from-third", THIRD), {});
    await store.db.exec("CREATE TABLE goals (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const goal = JSON.stringify({ projectIds: [SLASH, THIRD] });
    await store.db.prepare("INSERT INTO goals VALUES ('g',?)").run(goal);
    await store.db.prepare("INSERT INTO opened_projects VALUES (?)").run(THIRD);
    for (const [id, at] of [
      [SLASH, 5],
      [NATIVE, 9],
    ] as const)
      await store.db
        .prepare("INSERT INTO host_settings VALUES (?,?)")
        .run(
          `sessionLayout:${id}`,
          JSON.stringify({ revision: at, layout: { folders: [], order: {} }, baseReceived: true }),
        );

    await store.startupStates();

    const records = async (table: string) =>
      (
        await store.db
          .prepare(
            "SELECT alias_id,old_key,row_key,kind,before FROM project_merge_records WHERE table_name=? ORDER BY id",
          )
          .all(table)
      ).map((row) => ({ ...row }));
    const sessions = await records("sessions");
    expect(sessions.filter((row) => row.kind === "moved")).toMatchObject([
      { alias_id: SLASH, old_key: '{"id":"from-slash"}' },
      { alias_id: THIRD, old_key: '{"id":"from-third"}' },
    ]);
    expect(await records("goals")).toMatchObject([{ alias_id: null, before: goal }]);
    expect(await records("opened_projects")).toMatchObject([
      {
        alias_id: THIRD,
        old_key: JSON.stringify({ project_id: THIRD }),
        row_key: JSON.stringify({ project_id: NATIVE }),
      },
    ]);
    const both = await records("host_settings");
    expect(both).toMatchObject([
      { alias_id: SLASH, kind: "moved" },
      { alias_id: SLASH, kind: "removed" },
    ]);
    expect(JSON.parse(String(both[0]!.before)).revision).toBe(9);
    expect(JSON.parse(JSON.parse(String(both[1]!.before)).value).revision).toBe(5);
  });

  it("treats a junction as its folder, and only a readable one", async () => {
    const dir = directory();
    const root = realpathSync.native(dir);
    const real = join(root, "real");
    mkdirSync(real);
    symlinkSync(real, join(root, "link"), "junction");
    const store = open(dir);
    await store.ready;
    for (const [id, cwd] of [
      ["link", join(root, "link")],
      ["real", real],
      ["gone", join(root, "gone")],
    ] as const)
      await store.db.prepare("INSERT INTO projects VALUES (?,?,'x')").run(id, cwd);
    await store.save(makeSession("s", "real"), {});

    await store.startupStates();

    expect((await store.projects()).map((project) => project.id).sort()).toEqual(["gone", "real"]);
    // A desktop that still reports the link reaches the same project, once.
    const live = new DesktopLive(() => 1_000);
    const beat = (excludedPaths: string[]) =>
      live.beat({
        clientId: "desktop",
        sessions: [],
        projectDirectoryRevision: String(excludedPaths.length),
        projectDirectory: {
          version: 1,
          groups: [],
          excludedPaths,
          excludedGroupIds: [],
          projects: [
            { cwd: join(root, "link"), name: "Link" },
            { cwd: `\\\\?\\${real}`, name: "Real" },
          ].slice(0, process.platform === "win32" ? 2 : 1),
        },
      });
    beat([]);
    const { projects } = live.projectDirectory(await store.directoryProjects(), "host");
    expect(projects).toMatchObject([{ id: "real", registered: true, aliasIds: ["link"] }]);
    expect(projects[0]).not.toHaveProperty("aliasCwds");
    // Hidden under either name, it is hidden.
    beat([join(root, "link")]);
    expect(live.projectDirectory(await store.directoryProjects(), "host").projects).toEqual([]);

    // Agents and voice only see which folders the desktop shows; the other name counts there too.
    store.foldersProtected = (folders) => live.protects(folders);
    const tools = conversationVisibleProjects(
      store,
      {
        call: async () => ({
          coverage: "visible-desktop-projects",
          environmentId: store.environmentId,
          items: [{ cwd: real, name: "Real" }],
          total: 1,
          nextOffset: null,
        }),
      },
      { kind: "session", sessionId: "other", projectId: "gone", provider: "codex" },
      real,
      async () => true,
    );
    const disclose = () =>
      store.withProjectIdentityRead([{ projectId: "real", cwd: real }], async (valid) => valid());
    expect((await tools.list(0, 10)).items).toEqual([]);
    await expect(tools.require("real")).rejects.toThrow("not reachable");
    await expect(disclose()).rejects.toThrow("project identity changed");
    beat([]);
    expect((await tools.list(0, 10)).items).toMatchObject([{ projectId: "real" }]);
    expect(await tools.require("real")).toMatchObject({ id: "real" });
    expect(await disclose()).toBe(true);
  });

  it("merges by spelling only what is certainly one folder", async () => {
    const { dir, store } = await legacyStore();
    const add = (id: string, cwd: string) =>
      store.db.prepare("INSERT INTO projects VALUES (?,?,'x')").run(id, cwd);
    await add("name", "/srv/repo\\sub");
    await add("nested", "/srv/repo/sub");
    // No drive to ask, and a case-sensitive folder can hold both.
    await add("upper", "G:/Shop");
    await add("lower", "g:\\shop");

    await store.startupStates();

    const ids = async (host: HostStore) => (await host.projects()).map(({ id }) => id).sort();
    const kept = [NATIVE, "lower", "name", "nested", "upper"].sort();
    expect(await ids(store)).toEqual(kept);
    expect(deduplicateProjects(await store.projects()).map(({ id }) => id)).toEqual(
      expect.arrayContaining(["name", "nested"]),
    );
    // The rows that stay apart do not open the folder for a third one.
    await expect(add("third", "G:\\SHOP")).rejects.toThrow("UNIQUE constraint failed");
    await expect(add("third", "/srv/repo\\sub/")).rejects.toThrow("UNIQUE constraint failed");
    await store.close();

    const next = open(dir);
    const failed = vi.spyOn(console, "error");
    cleanups.push(() => failed.mockRestore());
    await next.startupStates();
    expect(failed).not.toHaveBeenCalled();
    expect(await ids(next)).toEqual(kept);
  });

  it("asks the file system about folders that differ in case only", async ({ skip }) => {
    const dir = realpathSync.native(directory());
    if (process.platform === "win32")
      try {
        execFileSync("fsutil", ["file", "setCaseSensitiveInfo", dir, "enable"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        skip("this Windows cannot make a folder case-sensitive");
      }
    // Outside Windows only a path that reads as UNC ignores case.
    const path = (name: string) =>
      process.platform === "win32" ? join(dir, name) : `/${dir}/${name}`;
    mkdirSync(path("Shop"));
    if (existsSync(path("shop"))) skip("this file system ignores case");
    mkdirSync(path("shop"));
    const store = open(dir);
    await store.ready;
    for (const name of ["Shop", "shop"])
      await store.db.prepare("INSERT INTO projects VALUES (?,?,'x')").run(name, path(name));
    await store.startupStates();
    expect((await store.projects()).map(({ id }) => id).sort()).toEqual(["Shop", "shop"]);
  });

  it("keeps both layouts when one cannot hold them", async () => {
    const { store } = await legacyStore();
    const layout = (prefix: string) =>
      JSON.stringify({
        revision: 1,
        layout: {
          folders: Array.from({ length: 2_600 }, (_, i) => ({
            id: `${prefix}${i}`,
            name: `${prefix}${i}`,
            sessionIds: [],
          })),
          order: {},
        },
        baseReceived: true,
      });
    const stored = { [SLASH]: layout("s"), [NATIVE]: layout("n") };
    for (const [id, text] of Object.entries(stored))
      await store.db
        .prepare("INSERT INTO host_settings VALUES (?,?)")
        .run(`sessionLayout:${id}`, text);

    await store.startupStates();

    for (const [id, text] of Object.entries(stored))
      expect(
        await value(store, "SELECT value FROM host_settings WHERE key=?", `sessionLayout:${id}`),
      ).toBe(text);
  });

  it("recognises requests that were signed with a merged project's id", async () => {
    const { store } = await legacyStore();
    await store.save(makeSession("pinned", SLASH), {});
    await store.save(makeSession("s-2", NATIVE), {});
    await store.save(makeSession("s-3", NATIVE), {});
    const revision = (await store.session("pinned")).revision;
    const first = await store.pinApply("pinned", SLASH, "pin-1", true, revision);
    const request = (projectId: string) => ({ projectId, environmentId: "host", kind: "x" });
    await store.saveWorkspaceReceipt("prepare", "key-1", request(SLASH), { operationId: "op" });

    await store.startupStates();

    const current = store.currentProjectId(SLASH);
    expect(current).toBe(NATIVE);
    expect(await store.pinApply("pinned", current, "pin-1", true, revision)).toEqual(first);
    await expect(store.pinApply("pinned", current, "pin-1", false, revision)).rejects.toThrow(
      "reused with different request",
    );
    expect(await store.workspaceReceipt("prepare", "key-1", request(current))).toEqual({
      operationId: "op",
    });
    await expect(
      store.workspaceReceipt("prepare", "key-1", { ...request(current), kind: "y" }),
    ).rejects.toThrow("already used with a different request");
    const command = (projectId: string) => `command:${projectId}`;
    const create = (projectId: string) => ({ type: "create", commandId: "create-1", projectId });
    const sign = (value: unknown) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const created = { accepted: true, commandId: "create-1", sessionId: "pinned", revision };
    await store.recordReceipt(sign(create(SLASH)), created as never);
    const repeated = create(current);
    expect(await store.receipt("create-1", sign(repeated), repeated)).toEqual(created);
    const changed = { ...repeated, title: "Other" };
    await expect(store.receipt("create-1", sign(changed), changed)).rejects.toThrow(
      "different payload",
    );
    await store.recordReceipt("signature", {
      accepted: true,
      commandId: command(SLASH),
      sessionId: "pinned",
      revision,
    } as never);
    expect(await store.acceptedProjectId(current, command)).toBe(SLASH);
    expect(await store.acceptedProjectId(current, (id) => `other:${id}`)).toBe(NATIVE);
  });

  it("loses nothing when both projects hold a unique record", async () => {
    const { store } = await legacyStore();
    await store.db.exec(`CREATE TABLE stewards (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE pull_request_settings (scope TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE automation_github_cursors (project_id TEXT NOT NULL, source TEXT NOT NULL,
        started_at INTEGER NOT NULL, read_at INTEGER NOT NULL, PRIMARY KEY(project_id,source));`);
    const layout = (id: string, sessionId: string) =>
      JSON.stringify({
        revision: 4,
        layout: { folders: [{ id, name: id, sessionIds: [sessionId] }], order: {} },
        baseReceived: true,
      });
    for (const [id, name, at] of [
      [SLASH, "old", 10],
      [NATIVE, "new", 20],
    ] as const) {
      await store.db.prepare("INSERT INTO opened_projects VALUES (?)").run(id);
      await store.db
        .prepare("INSERT INTO stewards VALUES (?,?)")
        .run(name, JSON.stringify({ projectId: id }));
      await store.db.prepare("INSERT INTO pull_request_settings VALUES (?,?)").run(id, name);
      await store.db
        .prepare("INSERT INTO automation_github_cursors VALUES (?,'issues',?,?)")
        .run(id, at, at);
      await store.db
        .prepare("INSERT INTO host_settings VALUES (?,?)")
        .run(`sessionLayout:${id}`, layout(name, `s-${name}`));
    }

    await store.startupStates();

    const stewards = await store.db.prepare("SELECT value FROM stewards ORDER BY id").all();
    expect(stewards.map((row) => JSON.parse(String(row.value)).projectId)).toEqual([
      NATIVE,
      NATIVE,
    ]);
    // The surviving project's own choice stays in force; the other one is kept beside it.
    expect(
      await store.db.prepare("SELECT * FROM pull_request_settings ORDER BY value").all(),
    ).toEqual([
      { scope: NATIVE, value: "new" },
      { scope: SLASH, value: "old" },
    ]);
    // The earlier position, so no event is skipped.
    expect(await store.db.prepare("SELECT * FROM automation_github_cursors").all()).toEqual([
      { project_id: NATIVE, source: "issues", started_at: 10, read_at: 10 },
    ]);
    const merged = await json(
      store,
      "SELECT value FROM host_settings WHERE key=?",
      `sessionLayout:${NATIVE}`,
    );
    expect(merged.layout.folders.map((folder: { id: string }) => folder.id)).toEqual([
      "new",
      "old",
    ]);
    const kinds = async (kind: string) =>
      (
        await store.db
          .prepare(
            "SELECT DISTINCT table_name FROM project_merge_records WHERE kind=? ORDER BY table_name",
          )
          .all(kind)
      ).map((row) => row.table_name);
    expect(await kinds("kept")).toEqual(["pull_request_settings"]);
    expect(await kinds("removed")).toEqual([
      "automation_github_cursors",
      "host_settings",
      "opened_projects",
      "projects",
    ]);
    expect(await value(store, "SELECT opened FROM project_merges")).toBe(1);
  });

  it("changes nothing when it cannot finish, and completes at the next start", async () => {
    const { dir, store } = await legacyStore();
    await store.save(makeSession("s-1", SLASH), {});
    await store.save(makeSession("s-2", NATIVE), {});
    await store.db.exec(
      "CREATE TRIGGER stop_merge BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT,'stopped'); END",
    );
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanups.push(() => reported.mockRestore());

    const states = await store.startupStates();

    expect(reported).toHaveBeenCalledOnce();
    expect(states.map((state) => state.projectId).sort()).toEqual([SLASH, NATIVE]);
    expect(await value(store, "SELECT COUNT(*) FROM project_merges")).toBe(0);
    expect(await value(store, "SELECT COUNT(*) FROM project_merge_records")).toBe(0);
    // Both rows still answer as one project until the merge succeeds.
    expect(await store.sameProject(SLASH, NATIVE)).toBe(true);
    await store.db.exec("DROP TRIGGER stop_merge");
    await store.close();

    const next = open(dir);
    expect(new Set((await next.startupStates()).map((state) => state.projectId)).size).toBe(1);
    expect(await next.projects()).toHaveLength(1);
  });

  it("points secrets and agent messages at the surviving project, also after a missed start", async () => {
    const { dir, store } = await legacyStore();
    const files = {
      secrets: join(dir, "secrets", "state.json"),
      delegation: join(dir, "delegation", "messages.json"),
    };
    for (const folder of Object.keys(files)) mkdirSync(join(dir, folder));
    const state = (projectId: string) => ({
      version: 1,
      secrets: [{ secretRef: "sec_1", projectId, purpose: SLASH }],
      requests: [{ sessionId: "s", requestId: "r", projectId }],
    });
    writeFileSync(files.secrets, JSON.stringify(state(SLASH)));
    writeFileSync(files.delegation, JSON.stringify([{ id: "m", projectId: SLASH, text: SLASH }]));
    await store.startupStates();
    await store.close();

    const next = open(dir);
    await next.startupStates();
    await next.rehomeProjectFiles();
    expect(JSON.parse(readFileSync(files.secrets, "utf8"))).toEqual(state(NATIVE));
    expect(JSON.parse(readFileSync(files.delegation, "utf8"))).toEqual([
      { id: "m", projectId: NATIVE, text: SLASH },
    ]);
    // A crash between the record and the file repeats the file, not the record.
    writeFileSync(files.secrets, JSON.stringify(state(SLASH)));
    await next.rehomeProjectFiles();
    const records = await next.db
      .prepare(
        "SELECT alias_id,row_key FROM project_merge_records WHERE table_name IN ('secrets/state.json','delegation/messages.json')",
      )
      .all();
    expect(records.map((row) => ({ ...row }))).toEqual([
      { alias_id: SLASH, row_key: '{"secretRef":"sec_1"}' },
      { alias_id: SLASH, row_key: '{"sessionId":"s","requestId":"r"}' },
      { alias_id: SLASH, row_key: '{"id":"m"}' },
    ]);
  });

  it("has the records of a state file on disk before it writes the file", async () => {
    const { dir, store } = await legacyStore();
    const file = join(dir, "delegation", "messages.json");
    const before = JSON.stringify([{ id: "m", projectId: SLASH }]);
    mkdirSync(join(dir, "delegation"));
    writeFileSync(file, before);
    await store.startupStates();
    const seen: unknown[] = [];
    const scope = store.db.durableScope.bind(store.db);
    vi.spyOn(store.db, "durableScope").mockImplementation((work) =>
      scope(async () => {
        const result = await work();
        seen.push({
          // 2 is FULL: this commit is synced, so the records survive a power loss.
          synchronous: await value(store, "PRAGMA synchronous"),
          records: await value(
            store,
            "SELECT COUNT(*) FROM project_merge_records WHERE table_name='delegation/messages.json'",
          ),
          file: readFileSync(file, "utf8"),
        });
        return result;
      }),
    );
    await store.rehomeProjectFiles();
    expect(seen).toEqual([{ synchronous: 2, records: 1, file: before }]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([{ id: "m", projectId: NATIVE }]);
  });

  it("writes sessions, subagents, tasks, epics, automations and stewards named by an old id to the surviving project", async () => {
    const { dir, store } = await legacyStore();
    const engine = startEngine(store);
    await engine.ready;
    const created = await engine.command({
      type: "create",
      commandId: "create-via-old-id",
      projectId: SLASH,
      harness: "codex",
      model: "test",
      runtimeMode: "supervised",
    });
    expect((await store.session(created.sessionId!)).projectId).toBe(NATIVE);

    // A parent and its child share one project, so the child's permission bound finds the parent.
    const parent = makeSession("parent", SLASH);
    parent.session.modelSettings = {
      [CROSS_SUBAGENTS_KEY]: JSON.stringify([{ harness: "codex", model: "codex:test" }]),
    };
    await store.save(parent, {});
    const delegation = new ConversationDelegation({
      engine: engine as never,
      directory: dir,
      featureSession: (id) => store.session(id),
      models: async () =>
        ({
          models: {
            codex: [
              {
                id: "codex:test",
                nativeId: "test",
                harness: "codex",
                name: "Test",
                contextWindow: 1,
              },
            ],
          },
          errors: {},
        }) as never,
      providers: ["codex"],
      authStatus: async () => "signedIn",
    });
    const { runId } = (await delegation.call(
      "agents.delegate",
      {
        requestId: "del-1",
        title: "Check wallet",
        prompt: "Inspect files",
        provider: "codex",
        model: "codex:test",
      },
      { sessionId: "parent", projectId: NATIVE },
      async () => undefined,
    )) as { runId: string };
    const run = await delegation.store.find(runId);
    expect((await store.session(run!.childSessionId!)).projectId).toBe(
      (await store.session("parent")).projectId,
    );

    const execution = {
      projectId: SLASH,
      harness: "codex" as const,
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised" as const,
    };
    const schedule = { scheduleKind: "daily" as const, minute: 0, time: "09:00", dayOfWeek: 1 };
    const tasks = new HostTasks(store, engine);
    cleanups.push(() => tasks.close());
    await tasks.ready;
    const task = await tasks.save({ ...execution, id: "t", title: "Task", prompt: "Work" });
    expect(task.projectId).toBe(NATIVE);
    expect((await tasks.list(SLASH)).map((entry) => entry.id)).toEqual(["t"]);

    const epics = new HostEpics(store, engine, tasks);
    await epics.ready;
    const { projectId: _project, ...epicExecution } = execution;
    const epic = await epics.admit({
      ...epicExecution,
      id: "e",
      title: "Epic",
      prompt: "Ship",
      leadProjectId: SLASH,
      projectIds: [SLASH, NATIVE],
      workspaces: {},
      verifyDefaults: { verifyCommand: { [SLASH]: "pnpm test" } },
    });
    expect(epic.projectIds).toEqual([NATIVE]);
    expect(epic.verifyDefaults.verifyCommand).toEqual({ [NATIVE]: "pnpm test" });

    const automations = new HostAutomations(store, engine);
    cleanups.push(() => automations.close());
    await automations.ready;
    const automation = await automations.save({
      ...execution,
      ...schedule,
      id: "a",
      name: "Daily check",
      prompt: "Check",
      enabled: false,
    });
    expect(automation.projectId).toBe(NATIVE);

    const stewards = new HostStewards(store, engine, tasks);
    cleanups.push(() => stewards.close());
    await stewards.bindAutomations(automations);
    const steward = { ...execution, ...schedule, maxProposals: 3, maxOpen: 5, enabled: false };
    expect((await stewards.save({ ...steward, id: "s" })).projectId).toBe(NATIVE);
    await expect(stewards.save({ ...steward, id: "s2", projectId: NATIVE })).rejects.toThrow(
      "This project already has a steward.",
    );
  });
});
