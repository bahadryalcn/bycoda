import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostAutomations } from "../automations/automations";
import { ConversationDelegation } from "../delegation/service";
import { DesktopLive } from "../desktop/desktopLive";
import { HostEngine } from "../engine";
import { HostEpics } from "../epics/epics";
import { HostStewards } from "../stewards/stewards";
import { HostStore } from "../store";
import { HostTasks } from "../tasks/tasks";
import { consolidateDuplicateProjects } from "./consolidate-duplicate-projects";
import { CROSS_SUBAGENTS_KEY } from "../../src/shared/model/host-contracts/delegation";
import type { HostSession } from "../../src/features/connections/model/protocol";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-dup-projects-"));
  const store = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store };
}

function makeSession(
  id: string,
  projectId: string,
  cwd: string,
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
      cwd,
      blocks: [],
    },
  };
}

describe("Windows duplicate project canonicalization", () => {
  it("normalizes Windows separator, casing, trailing slash and extended prefix without creating duplicates", async () => {
    const { store } = createStore();
    const first = await store.addProject("G:\\wallet", "wallet");
    expect((await store.addProject("G:/wallet", "wallet")).id).toBe(first.id);
    expect((await store.addProject("g:/Wallet/", "wallet")).id).toBe(first.id);
    expect((await store.addProject("\\\\?\\G:\\wallet", "wallet")).id).toBe(first.id);
    expect(await store.projects()).toHaveLength(1);
  });

  it("resolves addProject and canonicalProject to the desktop-listed canonical id when legacy duplicates exist", async () => {
    const { store } = createStore();
    const slash = await store.addProject("G:/wallet", "wallet");
    await store.db
      .prepare("INSERT INTO projects VALUES (?, ?, ?)")
      .run("win-backslash", "G:\\wallet", "wallet");

    // Without a desktop projection, native Windows backslash spelling wins over forward slash.
    expect((await store.canonicalProject(slash.id)).id).toBe("win-backslash");
    expect((await store.addProject("g:/WALLET/", "wallet")).id).toBe("win-backslash");

    // With a live desktop directory, store canonical choice matches `projects.directory` exactly.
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
        projects: [{ cwd: "G:/wallet", name: "Wallet" }],
      },
    });
    store.preferredProjectCwd = (folderKey) => live.projectedCwd(folderKey);
    const listed = live.projectDirectory(await store.directoryProjects(), store.environmentId);
    const entry = listed.projects.find((p) => p.name === "Wallet")!;
    expect(entry.id).toBe(slash.id);
    expect(entry.aliasIds).toEqual(["win-backslash"]);
    expect((await store.canonicalProject("win-backslash")).id).toBe(entry.id);
    expect((await store.addProject("G:\\wallet", "wallet")).id).toBe(entry.id);
  });

  it("writes new sessions, subagents, tasks, epics, stewards and automations under the canonical projectId", async () => {
    const { dir, store } = createStore();
    const slash = await store.addProject("G:/wallet", "wallet");
    await store.db
      .prepare("INSERT INTO projects VALUES (?, ?, ?)")
      .run("win-backslash", "G:\\wallet", "wallet");
    const canonicalId = (await store.canonicalProject(slash.id)).id;
    expect(canonicalId).toBe("win-backslash");

    const engine = new HostEngine(store, {
      codex: { send: vi.fn(), cancel: vi.fn(), stop: vi.fn() } as never,
    });
    cleanups.push(async () => await engine.close());
    await engine.ready;

    // Creating a session with the folded alias stores it under the canonical id.
    const created = await engine.command({
      type: "create",
      commandId: "create-via-alias",
      projectId: slash.id,
      harness: "codex",
      model: "test",
      runtimeMode: "supervised",
    });
    expect((await store.session(created.sessionId!)).projectId).toBe(canonicalId);

    // Subagent spawned from a legacy session stored under the alias still gets the canonical id.
    const parent = makeSession("legacy-parent", slash.id, "G:/wallet");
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
    const delegated = (await delegation.call(
      "agents.delegate",
      {
        requestId: "del-1",
        title: "Check wallet",
        prompt: "Inspect files",
        provider: "codex",
        model: "codex:test",
      },
      { sessionId: "legacy-parent", projectId: canonicalId },
      async () => undefined,
    )) as { runId: string };
    const delegatedRecord = await delegation.store.find(delegated.runId);
    expect(delegatedRecord?.childSessionId).toBeTruthy();
    expect((await store.session(delegatedRecord!.childSessionId!)).projectId).toBe(canonicalId);

    // Tasks: saving with alias stores canonical; listing by either id finds legacy + canonical tasks.
    const tasks = new HostTasks(store, engine);
    cleanups.push(async () => await tasks.close());
    await tasks.ready;
    const savedTask = await tasks.save({
      id: "task-new",
      projectId: slash.id,
      title: "New task",
      prompt: "Do work",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
    });
    expect(savedTask.projectId).toBe(canonicalId);

    // Insert a legacy task directly under the alias id and verify list(canonicalId) includes it.
    await store.db
      .prepare("INSERT INTO tasks(id,value) VALUES(?,?)")
      .run("task-legacy", JSON.stringify({ ...savedTask, id: "task-legacy", projectId: slash.id }));
    await store.db.prepare("UPDATE metadata SET value='999' WHERE key='tasksRevision'").run();
    const listedForCanonical = await tasks.list(canonicalId);
    expect(listedForCanonical.map((t) => t.id).sort()).toEqual(["task-legacy", "task-new"]);

    // Epics: creating with alias remaps leadProjectId, projectIds, workspaces and verifyCommand.
    const epics = new HostEpics(store, engine, tasks);
    await epics.ready;
    const epic = await epics.admit({
      id: "epic-1",
      title: "Wallet epic",
      prompt: "Ship feature",
      leadProjectId: slash.id,
      projectIds: [slash.id, canonicalId],
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      workspaces: { [slash.id]: { checkoutCwd: "G:\\wallet" } },
      verifyDefaults: { verifyCommand: { [slash.id]: "pnpm test" } },
    });
    expect(epic.leadProjectId).toBe(canonicalId);
    expect(epic.projectIds).toEqual([canonicalId]);
    expect(epic.workspaces).toEqual({ [canonicalId]: { checkoutCwd: "G:\\wallet" } });
    expect(epic.verifyDefaults.verifyCommand).toEqual({ [canonicalId]: "pnpm test" });

    // Automations + Stewards: saving with alias stores canonical and prevents duplicate stewards.
    const automations = new HostAutomations(store, engine);
    cleanups.push(async () => await automations.close());
    await automations.ready;
    const automation = await automations.save({
      id: "auto-1",
      name: "Daily check",
      projectId: slash.id,
      prompt: "Check repo",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      scheduleKind: "daily",
      minute: 0,
      time: "09:00",
      dayOfWeek: 1,
      enabled: false,
    });
    expect(automation.projectId).toBe(canonicalId);

    const stewards = new HostStewards(store, engine, tasks);
    cleanups.push(async () => await stewards.close());
    await stewards.bindAutomations(automations);
    const steward = await stewards.save({
      id: "steward-1",
      projectId: slash.id,
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      scheduleKind: "daily",
      minute: 0,
      time: "09:00",
      dayOfWeek: 1,
      maxProposals: 3,
      maxOpen: 5,
      enabled: false,
    });
    expect(steward.projectId).toBe(canonicalId);
    await expect(
      stewards.save({
        id: "steward-2",
        projectId: canonicalId,
        harness: "codex",
        model: "codex:test",
        modelSettings: {},
        runtimeMode: "supervised",
        scheduleKind: "daily",
        minute: 0,
        time: "10:00",
        dayOfWeek: 1,
        maxProposals: 3,
        maxOpen: 5,
        enabled: false,
      }),
    ).rejects.toThrow("This project already has a steward.");
  });

  it("consolidates existing records from legacy duplicate projects without losing data or touching running sessions", async () => {
    const { store } = createStore();
    const slash = await store.addProject("G:/wallet", "wallet", true);
    await store.db
      .prepare("INSERT INTO projects VALUES (?, ?, ?)")
      .run("win-backslash", "G:\\wallet", "wallet");

    const engine = new HostEngine(store, {
      codex: { send: vi.fn(), cancel: vi.fn(), stop: vi.fn() } as never,
    });
    cleanups.push(async () => await engine.close());
    await engine.ready;
    const tasks = new HostTasks(store, engine);
    const epics = new HostEpics(store, engine, tasks);
    const automations = new HostAutomations(store, engine);
    const stewards = new HostStewards(store, engine, tasks);
    cleanups.push(async () => {
      await stewards.close();
      await automations.close();
      await tasks.close();
    });
    await Promise.all([tasks.ready, epics.ready, automations.ready, stewards.ready]);

    // Seed legacy records directly under the folded slash id.
    await store.save(makeSession("s-idle", slash.id, "G:/wallet", "idle"), {});
    await store.save(makeSession("s-running", slash.id, "G:/wallet", "running"), {});
    const now = 1_700_000_000_000;
    await store.db.prepare("INSERT INTO tasks(id,value) VALUES(?,?)").run(
      "t-1",
      JSON.stringify({
        id: "t-1",
        projectId: slash.id,
        title: "Legacy task",
        prompt: "Do work",
        status: "todo",
        harness: "codex",
        model: "codex:test",
        modelSettings: {},
        runtimeMode: "supervised",
        createdAt: now,
        updatedAt: now,
      }),
    );
    await store.db.prepare("INSERT INTO goals(id,value) VALUES(?,?)").run(
      "g-1",
      JSON.stringify({
        id: "g-1",
        leadProjectId: slash.id,
        projectIds: [slash.id, "win-backslash"],
        workspaces: { [slash.id]: { checkoutCwd: "G:/wallet" } },
        verifyDefaults: { verifyCommand: { [slash.id]: "pnpm test" } },
      }),
    );
    await store.db
      .prepare("INSERT INTO stewards(id,value) VALUES(?,?)")
      .run("st-1", JSON.stringify({ id: "st-1", projectId: slash.id }));
    await store.db
      .prepare("INSERT INTO automations(id,value) VALUES(?,?)")
      .run("au-1", JSON.stringify({ id: "au-1", projectId: slash.id }));
    await store.db
      .prepare(
        "INSERT INTO automation_events(automation_id,event_id,kind,project_id,run_id,data) VALUES(?,?,?,?,?,?)",
      )
      .run("au-1", "ev-1", "task.done", slash.id, "run-1", null);

    const firstPass = await consolidateDuplicateProjects(store);
    expect(firstPass).toEqual({
      groups: 1,
      sessions: 1,
      tasks: 1,
      epics: 1,
      stewards: 1,
      automations: 1,
      automationEvents: 1,
    });

    // Idle session moved; running session stayed untouched; legacy project row stayed valid.
    expect((await store.session("s-idle")).projectId).toBe("win-backslash");
    expect((await store.session("s-running")).projectId).toBe(slash.id);
    expect((await store.project(slash.id)).id).toBe(slash.id);

    // Every feature table now references the canonical id.
    const task = JSON.parse(
      String((await store.db.prepare("SELECT value FROM tasks WHERE id='t-1'").get())!.value),
    );
    expect(task.projectId).toBe("win-backslash");
    const goal = JSON.parse(
      String((await store.db.prepare("SELECT value FROM goals WHERE id='g-1'").get())!.value),
    );
    expect(goal.leadProjectId).toBe("win-backslash");
    expect(goal.projectIds).toEqual(["win-backslash"]);
    expect(goal.workspaces).toEqual({ "win-backslash": { checkoutCwd: "G:/wallet" } });
    expect(goal.verifyDefaults.verifyCommand).toEqual({ "win-backslash": "pnpm test" });
    const steward = JSON.parse(
      String((await store.db.prepare("SELECT value FROM stewards WHERE id='st-1'").get())!.value),
    );
    expect(steward.projectId).toBe("win-backslash");
    const automation = JSON.parse(
      String(
        (await store.db.prepare("SELECT value FROM automations WHERE id='au-1'").get())!.value,
      ),
    );
    expect(automation.projectId).toBe("win-backslash");
    const eventRow = await store.db
      .prepare("SELECT project_id FROM automation_events WHERE event_id='ev-1'")
      .get();
    expect(eventRow?.project_id).toBe("win-backslash");
    const opened = await store.db
      .prepare("SELECT project_id FROM opened_projects WHERE project_id='win-backslash'")
      .get();
    expect(opened?.project_id).toBe("win-backslash");

    // Re-running is idempotent and writes nothing more.
    const secondPass = await consolidateDuplicateProjects(store);
    expect(secondPass).toEqual({
      groups: 1,
      sessions: 0,
      tasks: 0,
      epics: 0,
      stewards: 0,
      automations: 0,
      automationEvents: 0,
    });
  });
});
