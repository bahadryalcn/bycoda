import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { HostNotes } from "../notes/host-notes";
import { HostAutomations } from "../automations/automations";
import { HostTasks } from "../tasks/service";
import { ProviderInboxBridge } from "../providers/provider-inbox";
import { ConversationWorkspaceTools } from "./conversation-workspace-tools";
import { validateSessionConversationTool, type ConversationTool } from "./conversation-tools";
import { sessionWorkReader } from "../work/session-items";
import { writerWorkspaces } from "../workspaces/writer-workspaces.test-support";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
import { managedRead, type ManagedRequest } from "./managed-integrations";
async function setup(managed = false) {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-workspace-tools-"));
  const store = new HostStore(join(directory, "host.db"));
  let finishRun = () => {};
  const engine = new HostEngine(store, {
    codex: {
      send: () =>
        new Promise<void>((resolve) => {
          finishRun = resolve;
        }),
      stop: async () => finishRun(),
      cancel: async () => finishRun(),
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const projectDirectory = managed ? join(directory, "repo") : directory;
  if (managed) {
    mkdirSync(projectDirectory);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: projectDirectory, windowsHide: true, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Workspace Tools Test");
    git("config", "user.email", "workspace-tools@example.test");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(projectDirectory, "source.txt"), "baseline\n");
    git("add", "source.txt");
    git("commit", "-qm", "baseline");
  }
  const project = await engine.openProject(projectDirectory);
  const other = await store.addProject(join(directory, "other"), "Other");
  const created = await engine.command({
    type: "create",
    commandId: crypto.randomUUID(),
    projectId: project.id,
    harness: "codex",
    model: "test-model",
    runtimeMode: "supervised",
  });
  const principal = {
    kind: "session" as const,
    projectId: project.id,
    sessionId: created.sessionId,
    provider: "codex",
  };
  const notes = new HostNotes(store, () => 1000);
  const workspaces = managed
    ? writerWorkspaces(directory, async (id) => (await store.project(id)).cwd)
    : undefined;
  await workspaces?.attachEngine(engine);
  const automations = new HostAutomations(store, engine, () => 1000, workspaces);
  const tasks = new HostTasks(store, engine, () => 1000);
  automations.bindTasks(tasks);
  const inbox = new ProviderInboxBridge(store.db);
  const approval = vi.fn(async (_operation: Record<string, unknown>) => ({ approved: true }));
  const attention = vi.fn(async (_projectId: string) => [{ id: "attention" }]);
  const service = new ConversationWorkspaceTools(
    store,
    notes,
    automations,
    inbox,
    attention,
    approval,
  );
  let authorized = true;
  const call = async (action: ConversationTool, input: Record<string, unknown> = {}) => {
    validateSessionConversationTool(action, input);
    return await service.call(
      action,
      input,
      principal,
      (await store.session(created.sessionId)).session,
      () => authorized,
    );
  };
  cleanup.push(async () => {
    await automations.close();
    await tasks.close();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    call,
    service,
    principal,
    created,
    project,
    other,
    notes,
    automations,
    tasks,
    inbox,
    store,
    engine,
    approval,
    attention,
    revoke: () => {
      authorized = false;
    },
  };
}
const automation = {
  automationId: "daily",
  name: "Daily review",
  prompt: "Inspect the project",
  scheduleKind: "daily",
  time: "09:30",
  enabled: false,
};
const item = { provider: "github", kind: "pr", number: 7, repo: "owner/project" };

describe("direct application workspace tools", () => {
  it("keeps the chat account only for the same provider", async () => {
    const s = await setup();
    const session = {
      ...(await s.store.session(s.created.sessionId)).session,
      providerAccountId: "personal",
    };
    const create = (input: Record<string, unknown>) =>
      s.service.call("automations.create", input, s.principal, session, () => true);
    expect(await create(automation)).toMatchObject({ providerAccountId: "personal" });
    expect(
      await create({
        ...automation,
        automationId: "different",
        harness: "antigravity",
        model: "gemini",
      }),
    ).not.toHaveProperty("providerAccountId", "personal");
  });
  it("links scheduled workflows to the creating session and only returns visible work", async () => {
    const s = await setup();
    const params = { projectId: s.project.id, sessionId: s.created.sessionId };
    const context = { authorized: async () => true };
    await s.store.db.exec(
      "CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,value TEXT NOT NULL)",
    );
    const read = sessionWorkReader(s.store, [s.tasks.ready, s.automations.ready], async () => ({
      projectIds: new Set([params.projectId]),
      folders: new Set<string>(),
    }));
    const input = {
      ...automation,
      scheduleKind: "event",
      event: "github.pull_request_opened",
      shape: "plan",
    };
    const saved = await s.call("automations.create", input);
    expect(saved).toMatchObject({ trigger: { kind: "event", event: input.event }, action: "plan" });
    expect(await read(params, context)).toEqual([
      expect.objectContaining({ id: "daily", kind: "automation", status: "paused" }),
    ]);
    expect(await read({ ...params, sessionId: "another" }, context)).toEqual([]);
    await expect(read({ ...params, projectId: s.other.id }, context)).rejects.toThrow();
    await expect(read(params, { authorized: async () => false })).rejects.toThrow();
    await expect(
      s.call("automations.create", { ...input, automationId: "invalid", event: undefined }),
    ).rejects.toThrow();
    await s.automations.delete("daily");
    expect(await read(params, context)).toEqual([]);
    const once = await s.call("automations.create", {
      ...automation,
      scheduleKind: "once",
      runAt: 60000,
    });
    expect(once).toMatchObject({ runAt: 60000 });
    await s.automations.delete("daily");
    const origin = { kind: "session", sessionId: params.sessionId };
    const plan = {
      id: "plan",
      title: "Plan",
      status: "planning",
      updatedAt: 3,
      leadProjectId: params.projectId,
      projectIds: [params.projectId],
      origin,
    };
    const goal = s.store.db.prepare("INSERT INTO goals(id,value) VALUES (?,?)");
    await goal.run(plan.id, JSON.stringify(plan));
    await goal.run(
      "private",
      JSON.stringify({ ...plan, id: "private", projectIds: [params.projectId, s.other.id] }),
    );
    const task = {
      id: "task",
      title: "Review",
      status: "todo",
      updatedAt: 2,
      projectId: params.projectId,
      origin,
      prompt: "private prompt",
    };
    const insert = s.store.db.prepare("INSERT INTO tasks(id,value) VALUES (?,?)");
    await insert.run(task.id, JSON.stringify(task));
    await insert.run("child", JSON.stringify({ ...task, id: "child", epicId: plan.id }));
    expect(await read(params, context)).toEqual([
      { kind: "goal", id: "plan", title: "Plan", status: "planning", updatedAt: 3 },
      { kind: "task", id: "task", title: "Review", status: "todo", updatedAt: 2 },
    ]);
  });
  it("creates, reads, edits and deletes project notes with atomic scope and stale edit protection", async () => {
    const s = await setup();
    const note: any = await s.call("notes.create", {
      id: "note",
      title: "Plan",
      body: "Markdown",
      tags: ["work"],
    });
    expect(note).toMatchObject({
      sourceCwd: s.project.cwd,
      sourceSessionId: s.principal.sessionId,
    });
    const updated: any = await s.call("notes.update", {
      id: "note",
      expectedUpdatedAt: note.updatedAt,
      body: "Changed",
    });
    expect(updated.title).toBe("Plan");
    expect(updated.tags).toEqual(["work"]);
    await expect(
      s.call("notes.update", { id: "note", expectedUpdatedAt: note.updatedAt, body: "Stale" }),
    ).rejects.toThrow("changed");
    const foreign = await s.notes.save(
      { id: "foreign", title: "Other", body: "private", tags: [], sourceCwd: s.other.cwd },
      0,
    );
    await expect(s.call("notes.read", { id: foreign.id })).rejects.toThrow("another project");
    await expect(s.notes.delete(foreign.id, foreign.updatedAt, s.project.cwd)).rejects.toThrow(
      "another project",
    );
    await expect(
      s.notes.save({ ...foreign, sourceCwd: s.project.cwd }, foreign.updatedAt, s.project.cwd),
    ).rejects.toThrow("another project");
    expect(((await s.call("notes.list")) as any).items.map((entry: any) => entry.id)).toEqual([
      "note",
    ]);
    await expect(s.call("notes.create", { id: "note", body: "duplicate" })).rejects.toThrow(
      "already exists",
    );
    await s.call("notes.delete", { id: "note", expectedUpdatedAt: updated.updatedAt });
    expect(await s.notes.get("note")).toBeNull();
  });
  it("manages automations using the session's permission mode, scheduler and version controls", async () => {
    const s = await setup();
    const saved: any = await s.call("automations.create", automation);
    const source = () =>
      s.store.db
        .prepare("SELECT session_id FROM automation_sessions WHERE automation_id=?")
        .get(saved.id);
    expect(await source()).toEqual({ session_id: s.created.sessionId });
    expect(saved).toMatchObject({
      projectId: s.project.id,
      runtimeMode: "supervised",
      model: "test-model",
      harness: "codex",
      enabled: false,
      time: "09:30",
    });
    const resumed: any = await s.call("automations.resume", {
      automationId: "daily",
      expectedUpdatedAt: saved.updatedAt,
    });
    expect(resumed.enabled).toBe(true);
    expect(resumed.updatedAt).toBeGreaterThan(saved.updatedAt);
    await expect(
      s.call("automations.pause", { automationId: "daily", expectedUpdatedAt: saved.updatedAt }),
    ).rejects.toThrow("changed");
    const paused: any = await s.call("automations.pause", {
      automationId: "daily",
      expectedUpdatedAt: resumed.updatedAt,
    });
    const changed: any = await s.call("automations.update", {
      automationId: "daily",
      expectedUpdatedAt: paused.updatedAt,
      prompt: "New instructions",
    });
    expect(changed.time).toBe("09:30");
    expect(changed.prompt).toBe("New instructions");
    await s.automations.save({ ...saved, id: "foreign", projectId: s.other.id });
    expect(await source()).toEqual({ session_id: s.created.sessionId });
    expect(
      await s.store.db
        .prepare("SELECT session_id FROM automation_sessions WHERE automation_id=?")
        .get("foreign"),
    ).toBeFalsy();
    await expect(s.call("automations.runNow", { automationId: "foreign" })).rejects.toThrow(
      "another project",
    );
    expect(((await s.call("automations.list")) as any).items.map((entry: any) => entry.id)).toEqual(
      ["daily"],
    );
    const start = vi.spyOn(s.automations, "runNow").mockReturnValue({
      id: "run",
      automationId: "daily",
      trigger: "manual",
      status: "running",
      createdAt: 1000,
      scheduledFor: 1000,
    });
    expect(((await s.call("automations.runNow", { automationId: "daily" })) as any).status).toBe(
      "running",
    );
    start.mockRestore();
    await s.call("automations.delete", {
      automationId: "daily",
      expectedUpdatedAt: changed.updatedAt,
    });
    await expect(s.call("automations.get", { automationId: "daily" })).rejects.toThrow("not found");
  });
  it("binds managed MCP reads to project receipts without dispatching cached misses", async () => {
    const s = await setup();
    const beat = async (replies: { id: string; result: unknown }[] = []) =>
      (await s.inbox.beat("native", "desktop", { version: 1, replies })).jobs;
    await beat();
    const request: ManagedRequest = (action, args, cachedOnly) =>
      s.service.call(action, args, s.principal, undefined, () => true, { cachedOnly });
    const read = (cachedOnly: boolean, requestId = "test") =>
      managedRead(request, "github", "list", {}, requestId, cachedOnly, true);
    await expect(read(true)).rejects.toThrow("expired or missing");
    expect(await beat()).toEqual([]);
    const pending = read(false);
    async function job() {
      let current;
      await vi.waitFor(async () => {
        current = (await beat())[0];
        expect(current).toBeDefined();
      });
      return current as unknown as { id: string; operation: unknown };
    }
    const status = await job();
    expect(status.operation).toMatchObject({ action: "providers", managed: true });
    await beat([{ id: status.id, result: [{ provider: "github", connected: true }] }]);
    const list = await job();
    expect(list.operation).toMatchObject({
      action: "list",
      projects: [{ path: s.project.cwd }],
      query: { providers: ["github"] },
    });
    await beat([
      {
        id: list.id,
        result: {
          items: [
            { ...item, title: "live", state: "open", url: "", updatedAt: "", extra: "private" },
          ],
        },
      },
    ]);
    const result = await pending;
    expect(result.structuredContent).toMatchObject({ items: [{ title: "live" }] });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(await read(true)).toEqual(result);
    await expect(
      managedRead(request, "github", "list", { state: "all" }, "test", true, true),
    ).rejects.toThrow("another operation");
    expect(await beat()).toEqual([]);
  });
  it("lists attention Inbox and scopes native provider discovery, details and durable receipts", async () => {
    const s = await setup();
    expect(((await s.call("inbox.list")) as any).items).toEqual([{ id: "attention" }]);
    expect(s.attention).toHaveBeenCalledWith(s.project.id, s.principal);
    await expect(s.call("inbox.providers.list", { requestId: "offline" })).rejects.toThrow(
      "Open the updated",
    );
    await s.inbox.beat("native", "desktop", { version: 1 });
    const queued: any = await s.call("inbox.providers.list", { requestId: "list", state: "open" });
    expect(queued.state).toBe("queued");
    const jobs = (await s.inbox.beat("native", "desktop", { version: 1 })).jobs;
    expect(jobs[0].operation).toMatchObject({
      action: "list",
      projects: [{ path: s.project.cwd }],
    });
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [
        { id: queued.id, result: { items: [{ ...item, projectPath: s.project.cwd }], errors: {} } },
      ],
    });
    expect(((await s.call("inbox.result", { requestId: "list" })) as any).state).toBe("completed");
    await expect(
      s.call("inbox.details", { requestId: "foreign", item: { ...item, number: 99 } }),
    ).rejects.toThrow("Discover");
    expect(((await s.call("inbox.details", { requestId: "details", item })) as any).state).toBe(
      "queued",
    );
    expect(s.approval).not.toHaveBeenCalled();
    await expect(s.call("inbox.result", { requestId: "other-session" })).rejects.toThrow(
      "not found",
    );
  });
  it("queues provider connections, filtered discovery and Jira board operations without host approval", async () => {
    const s = await setup();
    await s.inbox.beat("native", "desktop", { version: 1 });
    await s.call("inbox.providers.connections", { requestId: "connections" });
    await s.call("inbox.providers.list", {
      requestId: "jira-list",
      provider: "jira",
      githubKinds: ["pr"],
    });
    await s.call("inbox.jira.board", { requestId: "board", boardId: 7, scope: "backlog" });
    const snapshotId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    await s.call("inbox.jira.transition", {
      requestId: "transition",
      snapshotId,
      key: "ENG-12",
      transitionId: "31",
    });
    const jobs: any[] = [];
    let replies: { id: string; result: null }[] = [];
    for (let beat = 0; beat < 4 && jobs.length < 4; beat++) {
      const delivered = (await s.inbox.beat("native", "desktop", { version: 1, replies })).jobs;
      jobs.push(...delivered);
      replies = delivered.map((job: any) => ({ id: job.id, result: null }));
    }
    expect(jobs.map((job: any) => job.operation)).toEqual([
      { action: "providers" },
      {
        action: "list",
        projects: [{ path: s.project.cwd }],
        query: {
          assignedToMe: false,
          state: "open",
          search: "",
          githubKinds: ["pr"],
          providers: ["jira"],
        },
      },
      { action: "jira-board-read", cwd: s.project.cwd, boardId: 7, scope: "backlog" },
      {
        action: "jira-board-transition",
        cwd: s.project.cwd,
        snapshotId,
        key: "ENG-12",
        transitionId: "31",
      },
    ]);
    // Only the board change asks, and only for a Full access permit: an approval without one
    // leaves the desktop's native Jira prepare dialog as the owner approval.
    expect(s.approval).toHaveBeenCalledOnce();
    expect(s.approval.mock.calls[0]![0]).toMatchObject({ action: "jira-board-transition" });
    await expect(
      s.call("inbox.jira.move", { requestId: "rank", snapshotId, key: "ENG-12", target: "rank" }),
    ).rejects.toThrow("rank anchor");
  });

  it("attaches only a well-formed native permit to a Jira board change and keeps one receipt", async () => {
    const s = await setup();
    await s.inbox.beat("native", "desktop", { version: 1 });
    const snapshotId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const change = (requestId: string) =>
      s.call("inbox.jira.transition", { requestId, snapshotId, key: "ENG-12", transitionId: "31" });
    const permit = "11111111-2222-4333-8444-555555555555";
    const answers: unknown[] = [
      { approved: true, permit },
      { approved: false, permit },
      { approved: true, permit: "not-a-permit" },
      new Error("desktop unavailable"),
    ];
    s.approval.mockImplementation(async () => {
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer as { approved: boolean };
    });
    const first = await change("permitted");
    // A retry returns the first receipt without asking for another permit.
    expect(await change("permitted")).toEqual(first);
    expect(s.approval).toHaveBeenCalledOnce();
    for (const requestId of ["declined", "malformed", "failed"]) await change(requestId);
    const jobs: any[] = [];
    let replies: { id: string; result: null }[] = [];
    for (let beat = 0; beat < 6 && jobs.length < 4; beat++) {
      const delivered = (await s.inbox.beat("native", "desktop", { version: 1, replies })).jobs;
      jobs.push(...delivered);
      replies = delivered.map((job: any) => ({ id: job.id, result: null }));
    }
    expect(jobs.map((job: any) => job.operation.permit)).toEqual([
      permit,
      undefined,
      undefined,
      undefined,
    ]);
    await expect(
      s.call("inbox.jira.transition", {
        requestId: "forged",
        snapshotId,
        key: "ENG-12",
        transitionId: "31",
        permit,
      }),
    ).rejects.toThrow();
  });
  it("approves scoped Jira comment images and binds the receipt to the approved bytes", async () => {
    const s = await setup();
    const jiraItem = {
      provider: "jira",
      kind: "jira",
      number: 12,
      repo: "",
      id: "10012",
      identifier: "ENG-12",
    };
    await s.inbox.beat("native", "desktop", { version: 1 });
    const listed = (await s.call("inbox.providers.list", { requestId: "jira-images-list" })) as {
      id: string;
    };
    await s.inbox.beat("native", "desktop", { version: 1 });
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [
        { id: listed.id, result: { items: [{ ...jiraItem, projectPath: s.project.cwd }] } },
      ],
    });
    const input = {
      requestId: "jira-images",
      item: jiraItem,
      body: "Verified",
      imagePaths: ["screen.png"],
    };
    writeFileSync(join(s.project.cwd, "screen.png"), "fixture bytes");
    await expect(
      s.call("inbox.comment", { ...input, imagePaths: ["../screen.png"] }),
    ).rejects.toThrow("outside");
    expect(s.approval).not.toHaveBeenCalled();
    s.approval.mockResolvedValueOnce({ approved: false });
    await expect(s.call("inbox.comment", input)).rejects.toThrow("declined");
    expect((await s.inbox.beat("native", "desktop", { version: 1 })).jobs).toEqual([]);

    const permit = "0f8fad5b-d9cb-469f-a165-70867728950e";
    s.approval.mockResolvedValueOnce({ approved: true, permit } as {
      approved: boolean;
      permit: string;
    });
    const receipt = await s.call("inbox.comment", input);
    const approved = s.approval.mock.calls.at(-1)?.[0];
    expect(approved).toMatchObject({
      action: "jira-comment-images",
      body: "Verified",
      item: jiraItem,
      images: [{ path: "screen.png", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
    });
    expect(await s.call("inbox.comment", input)).toEqual(receipt);
    expect((await s.inbox.beat("native", "desktop", { version: 1 })).jobs[0].operation).toEqual({
      ...approved,
      permit,
    });
    writeFileSync(join(s.project.cwd, "screen.png"), "changed bytes");
    await expect(s.call("inbox.comment", input)).rejects.toThrow("another operation");
    expect(s.approval).toHaveBeenCalledTimes(2);
  });
  it("exposes run history and cancellation while preventing an automation from controlling itself", async () => {
    const s = await setup(true);
    await s.call("automations.create", automation);
    const pending = await s.automations.runNow("daily");
    // Automation runs are canonical Tasks; the run gets its session once the Task starts.
    await s.tasks.startTask(pending.taskId!);
    await s.tasks.tick();
    await s.automations.tick();
    const run = (await s.automations.runs("daily")).find((entry) => entry.id === pending.id)!;
    expect(((await s.call("automations.runs", { automationId: "daily" })) as any).items[0].id).toBe(
      run.id,
    );
    const ownPrincipal = { ...s.principal, sessionId: run.sessionId! };
    await expect(
      s.service.call(
        "automations.runNow",
        { automationId: "daily" },
        ownPrincipal,
        (await s.store.session(run.sessionId!)).session,
        () => true,
      ),
    ).rejects.toThrow("own automation");
    expect(
      await s.call("automations.stopRun", { automationId: "daily", runId: run.id }),
    ).toMatchObject({ requested: true, run: { id: run.id } });
    await expect(
      s.call("automations.stopRun", { automationId: "daily", runId: "foreign" }),
    ).rejects.toThrow("not running");
  });
  it("requires explicit review for managed comments and rejects a late approval after cancellation", async () => {
    const s = await setup();
    await s.inbox.beat("native", "desktop", { version: 1 });
    const listed = (await s.call("inbox.providers.list", { requestId: "list" })) as { id: string };
    await s.inbox.beat("native", "desktop", { version: 1 });
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [{ id: listed.id, result: { items: [{ ...item, projectPath: s.project.cwd }] } }],
    });
    const controller = new AbortController();
    s.approval.mockImplementationOnce(async () => {
      controller.abort();
      return { approved: true };
    });
    await expect(
      s.service.call(
        "inbox.comment",
        { requestId: "managed", item, body: "Review me" },
        s.principal,
        undefined,
        () => !controller.signal.aborted,
        { cachedOnly: false },
      ),
    ).rejects.toThrow("revoked");
    expect(s.approval).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Review me" }),
      s.project.cwd,
      s.principal,
      expect.any(Function),
      "explicit",
    );
    expect((await s.inbox.beat("native", "desktop", { version: 1 })).jobs).toEqual([]);
  });
  it("requires exact owner approval, refuses revoked authority and never replays approved provider writes", async () => {
    const s = await setup();
    await s.inbox.beat("native", "desktop", { version: 1 });
    const listed: any = await s.call("inbox.providers.list", { requestId: "list" });
    await s.inbox.beat("native", "desktop", { version: 1 });
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [{ id: listed.id, result: { items: [{ ...item, projectPath: s.project.cwd }] } }],
    });
    const input = { requestId: "send", item, body: "Exact comment" };
    s.approval.mockResolvedValueOnce({ approved: false });
    await expect(s.call("inbox.comment", input)).rejects.toThrow("declined");
    const first: any = await s.call("inbox.comment", input);
    expect(s.approval).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "comment", body: "Exact comment", cwd: s.project.cwd }),
      s.project.cwd,
      s.principal,
      expect.any(Function),
    );
    expect(await s.call("inbox.comment", input)).toEqual(first);
    expect(s.approval).toHaveBeenCalledTimes(2);
    await expect(s.call("inbox.comment", { ...input, body: "Different comment" })).rejects.toThrow(
      "another operation",
    );
    s.approval.mockImplementationOnce(async () => {
      s.revoke();
      return { approved: true };
    });
    await expect(
      s.call("inbox.prAction", {
        requestId: "merge",
        item,
        prAction: "merge",
        expectedHeadOid: "a".repeat(40),
      }),
    ).rejects.toThrow("revoked");
  });
  it.each(["merge", "squash", "rebase"])(
    "keeps the reviewed head immutable while %s approval is pending",
    async (prAction) => {
      const s = await setup();
      await s.inbox.beat("native", "desktop", { version: 1 });
      const listed: any = await s.call("inbox.providers.list", { requestId: "list-head" });
      await s.inbox.beat("native", "desktop", { version: 1 });
      await s.inbox.beat("native", "desktop", {
        version: 1,
        replies: [{ id: listed.id, result: { items: [{ ...item, projectPath: s.project.cwd }] } }],
      });
      let approve!: (value: { approved: boolean }) => void;
      s.approval.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            approve = resolve;
          }),
      );
      const input = { requestId: "merge-head", item, prAction, expectedHeadOid: "a".repeat(40) };
      const pending = s.call("inbox.prAction", input);
      await vi.waitFor(() => expect(s.approval).toHaveBeenCalled());
      expect(s.approval.mock.calls[0][0]).toMatchObject({
        expectedHeadOid: "a".repeat(40),
        prAction,
      });
      await expect(
        s.call("inbox.prAction", { ...input, expectedHeadOid: "b".repeat(40) }),
      ).rejects.toThrow("another pending operation");
      approve({ approved: true });
      await pending;
      const jobs = await s.inbox.beat("native", "desktop", { version: 1 });
      expect(JSON.stringify(jobs)).toContain("a".repeat(40));
      expect(JSON.stringify(jobs)).not.toContain("b".repeat(40));
    },
  );
  it("requires exact approval for inline reviews and deduplicates the entire batch", async () => {
    const s = await setup();
    await s.inbox.beat("native", "desktop", { version: 1 });
    const listed: any = await s.call("inbox.providers.list", { requestId: "list-review" });
    await s.inbox.beat("native", "desktop", { version: 1 });
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [{ id: listed.id, result: { items: [{ ...item, projectPath: s.project.cwd }] } }],
    });
    const context: any = await s.call("inbox.reviewContext", { requestId: "context", item });
    expect(s.approval).not.toHaveBeenCalled();
    expect((await s.inbox.beat("native", "desktop", { version: 1 })).jobs).toContainEqual(
      expect.objectContaining({
        id: context.id,
        operation: expect.objectContaining({ action: "review-context" }),
      }),
    );
    const input = {
      requestId: "review",
      item,
      commitId: "a".repeat(40),
      event: "REQUEST_CHANGES",
      body: "Şu noktaya bakalım.",
      comments: [{ path: "src/a.ts", line: 9, side: "RIGHT", body: "Yetki kontrolü eksik." }],
    };
    s.approval.mockResolvedValueOnce({ approved: false });
    await expect(s.call("inbox.review", input)).rejects.toThrow("declined");
    const first: any = await s.call("inbox.review", input);
    expect(s.approval).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "review",
        commitId: input.commitId,
        event: input.event,
        body: input.body,
        comments: input.comments,
      }),
      s.project.cwd,
      s.principal,
      expect.any(Function),
    );
    expect(await s.call("inbox.review", input)).toEqual(first);
    expect(s.approval).toHaveBeenCalledTimes(2);
    const dispatched = await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [
        { id: context.id, result: { commitId: input.commitId, patch: "diff", truncated: false } },
      ],
    });
    expect(dispatched.jobs).toContainEqual(
      expect.objectContaining({
        id: first.id,
        operation: expect.objectContaining({ action: "review", comments: input.comments }),
      }),
    );
    await s.inbox.beat("native", "desktop", {
      version: 1,
      replies: [{ id: first.id, error: "Response lost after submission" }],
    });
    expect(await s.call("inbox.review", input)).toMatchObject({ id: first.id, state: "uncertain" });
    expect((await s.inbox.beat("native", "desktop", { version: 1 })).jobs).toEqual([]);
    expect(s.approval).toHaveBeenCalledTimes(2);
    await expect(
      s.call("inbox.review", { ...input, comments: [{ ...input.comments[0], line: 10 }] }),
    ).rejects.toThrow("another operation");
    await expect(
      s.call("inbox.review", { ...input, requestId: "unknown", item: { ...item, number: 999 } }),
    ).rejects.toThrow("Discover");
    s.approval.mockImplementationOnce(async () => {
      s.revoke();
      return { approved: true };
    });
    await expect(s.call("inbox.review", { ...input, requestId: "revoked-review" })).rejects.toThrow(
      "revoked",
    );
  });
  it("rejects forged identities, consent flags, invalid booleans and automation permission escalation", () => {
    for (const [action, input] of [
      ["notes.create", { id: "n", body: "test", sourceCwd: "/foreign" }],
      ["automations.create", { ...automation, runtimeMode: "full-access" }],
      ["automations.update", { automationId: "a", expectedUpdatedAt: 1, enabled: "true" }],
      ["inbox.comment", { requestId: "r", item, body: "comment", confirm: "SEND_COMMENT" }],
      ["inbox.details", { requestId: "r", item: { ...item, projectPath: "/other" } }],
    ] as const)
      expect(() => validateSessionConversationTool(action, input)).toThrow();
  });
});
