import { mapAsync } from "../async-collections";
import { writeAttachmentChunk } from "../attachments/attachments";
import type { WorkSubmission } from "../../src/shared/model/host-contracts/work";
import { buildTaskStop } from "../../src/shared/model/host-contracts/task-stop";
import { createGitRepository } from "../git/git-repository.test-support";
import { writerWorkspaces } from "../workspaces/writer-workspaces.test-support";
import type { TaskWorkspaceServices } from "../tasks/task-workspace-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
// Real Git worktrees, commits and managed turn history; legacy per-file checkpoints are stubbed.
if (process.platform === "win32") vi.setConfig({ testTimeout: 120000 });
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostEpics } from "./epics";
import { hostModelRoutingService } from "../model-routing/runtime";
import { HostStore } from "../store";
import { HostTasks } from "../tasks/tasks";
import { WorkStorage } from "../work/storage";
import { AssistantTurnPolicyDeferredError } from "../assistant/core/assistant-turn-policy";
import * as assistantTurnPolicy from "../assistant/core/assistant-turn-policy";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const MINUTE = 60000;
/** Keep the real Engine receipt check, but let an owner decision land after it. */
function pauseDeferredTurnProof() {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const original = assistantTurnPolicy.deferredAssistantTurn;
  const spy = vi
    .spyOn(assistantTurnPolicy, "deferredAssistantTurn")
    .mockImplementation(async (...args) => {
      const proven = await original(...args);
      if (proven) {
        entered.resolve();
        await released.promise;
      }
      return proven;
    });
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    restore: () => spy.mockRestore(),
  };
}
it("holds a provably unstarted planner until policy permits a fresh complete planning prompt", async () => {
  const f = await setup();
  let allowed = true;
  f.tasks.assistantEpicAdmission = async () => allowed;
  f.engine.beforeProviderTurn = async () => {
    allowed = false;
    throw new AssistantTurnPolicyDeferredError();
  };
  const created = await f.epics.create(f.input());
  expect(created.plannerSessionId).toBeTruthy();
  await f.engine.waitForRun(created.plannerSessionId!, created.plannerRunId);
  expect(f.turns).toHaveLength(0);
  await f.tasks.tick();
  expect((await f.epic()).status).toBe("planning");
  expect((await f.epic()).plannerSessionId).toBeUndefined();
  const count = (await f.store.sessions()).length;
  await f.tasks.tick();
  expect((await f.store.sessions()).length).toBe(count);
  allowed = true;
  f.engine.beforeProviderTurn = undefined;
  await f.tasks.tick();
  await vi.waitFor(() => expect(f.turns).toHaveLength(1), { timeout: 30000 });
  expect(f.turns[0].input.text).toContain(f.input().prompt);
  expect((await f.epic()).plannerSessionId).not.toBe(created.plannerSessionId);
});
it("keeps owner cancellation after the exact deferred planner proof instead of requeueing planning", async () => {
  const f = await setup();
  let allowed = true;
  f.tasks.assistantEpicAdmission = async () => allowed;
  f.engine.beforeProviderTurn = async () => {
    allowed = false;
    throw new AssistantTurnPolicyDeferredError();
  };
  const created = await f.epics.create(f.input());
  await f.engine.waitForRun(created.plannerSessionId!, created.plannerRunId);
  expect(f.turns).toHaveLength(0);
  const proof = pauseDeferredTurnProof();
  const settling = f.tasks.tick();
  try {
    await proof.entered;
    const cancelled = await f.epics.cancel(created.id);
    allowed = true;
    f.engine.beforeProviderTurn = undefined;
    proof.release();
    await settling;
    expect(
      (await f.store.db.prepare("SELECT value FROM goals WHERE id=?").get(created.id))?.value,
    ).toBe(JSON.stringify(cancelled));
    const count = (await f.store.sessions()).length;
    await f.tasks.tick();
    expect(
      (await f.store.db.prepare("SELECT value FROM goals WHERE id=?").get(created.id))?.value,
    ).toBe(JSON.stringify(cancelled));
    expect((await f.store.sessions()).length).toBe(count);
    expect(f.turns).toHaveLength(0);
  } finally {
    proof.release();
    proof.restore();
    await settling;
  }
});
it("retires an epic's undispatched planner and final-review Work when the owner cancels it", async () => {
  const f = await setup();
  const created = await f.epics.create(f.input());
  const storage = new WorkStorage(f.store, Date.now);
  const waiting = async (kind: WorkSubmission["source"]["kind"], occurrence: string) => {
    const record = await storage.submit({
      source: { kind, id: created.id, occurrence },
      projectId: created.leadProjectId,
      payload: {},
    });
    return storage.save({
      ...record,
      state: "waiting",
      wait: { code: "capacity", message: "Shared Work capacity is full." },
    });
  };
  const planner = await waiting("goal.planner", "abandoned-planner");
  const review = await waiting("goal.finalReview", "abandoned-review");
  await f.epics.cancel(created.id);
  expect((await storage.get(planner.id)).outcome).toEqual({ status: "cancelled" });
  expect((await storage.get(review.id)).outcome).toEqual({ status: "cancelled" });
  const pending = (await storage.listPending()).map((work) => work.id);
  expect(pending).not.toContain(planner.id);
  expect(pending).not.toContain(review.id);
});
it("runs final-result snapshots four at a time without serializing independent reads", async () => {
  const f = await setup();
  const ids = Array.from({ length: 6 }, (_, index) => `result-${index}`);
  const started: string[] = [];
  let active = 0;
  let maximum = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(f.tasks, "resultFingerprint").mockImplementation(async (task) => {
    started.push(task.id);
    maximum = Math.max(maximum, ++active);
    try {
      if (started.length <= 4) await held;
      return `fingerprint-${task.id}`;
    } finally {
      active--;
    }
  });
  const epics = f.epics as unknown as {
    finalWorkspaceFingerprint(
      epic: { taskIds: string[] },
      tasks: ReadonlyMap<string, HostTask>,
    ): Promise<string | undefined>;
  };
  const pending = epics.finalWorkspaceFingerprint(
    { taskIds: ids },
    new Map(ids.map((id) => [id, { id } as HostTask])),
  );
  try {
    await vi.waitFor(() => expect(started).toEqual(ids.slice(0, 4)));
    expect(maximum).toBe(4);
  } finally {
    release();
  }
  expect(await pending).toBeTruthy();
  expect(started).toEqual(ids);
  expect(maximum).toBe(4);
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
type PlanTask = {
  key: string;
  project: string;
  title?: string;
  prompt?: string;
  dependsOn?: string[];
};
/** A planner reply ending in the plan. */
const planReply = (tasks: PlanTask[]) =>
  [
    "I read the projects. Here is the plan.",
    "",
    "```json",
    JSON.stringify({
      tasks: tasks.map((task) => ({
        title: `Do ${task.key}`,
        prompt: `Instructions for ${task.key}`,
        dependsOn: [],
        ...task,
      })),
    }),
    "```",
  ].join("\n");
async function setup() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-epics-test-")));
  const store = new HostStore(join(directory, "host.db"));
  const addProject = async (name: string) => {
    const cwd = join(directory, name);
    // These epics request isolated tasks, which require a real Git root.
    createGitRepository(cwd);
    return await store.addProject(cwd, name);
  };
  const addRepo = addProject;
  const turns: Array<{
    input: SendTurnInput;
    runId?: string;
    finish: () => void;
    fail: (error: Error) => void;
  }> = [];
  const providerAdmissions = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const providerAdmission = (sessionId: string, runId: string) => {
    const key = JSON.stringify([sessionId, runId]);
    let admitted = providerAdmissions.get(key);
    if (!admitted) {
      admitted = Promise.withResolvers<void>();
      providerAdmissions.set(key, admitted);
    }
    return admitted;
  };
  const provider: HostProvider = {
    send: vi.fn(async (input) => {
      const runId = (await store.session(input.sessionId)).runId;
      return new Promise<void>((resolve, reject) => {
        turns.push({ input, runId, finish: resolve, fail: reject });
        if (!runId) throw new Error("Fixture provider started without a run identity");
        providerAdmission(input.sessionId, runId).resolve();
      });
    }),
    cancel: vi.fn(async (sessionId) => {
      turns.findLast((turn) => turn.input.sessionId === sessionId)?.finish();
    }),
    stop: vi.fn(async (sessionId) => {
      turns.findLast((turn) => turn.input.sessionId === sessionId)?.finish();
    }),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { claude: provider });
  // Legacy per-file checkpoints are independent of this fixture. Managed runs
  // below attach real retained turn-history capture through writerWorkspaces.
  vi.spyOn(engine.checkpoints, "begin").mockResolvedValue(undefined);
  vi.spyOn(engine.checkpoints, "finish").mockResolvedValue();
  const clock = { now: new Date("2026-10-05T08:00:00").getTime() };
  const workspaces = writerWorkspaces(directory, async (id) => (await store.project(id)).cwd);
  await workspaces.attachEngine(engine);
  const delivery = { review: vi.fn(), merge: vi.fn() };
  const tasks = new HostTasks(store, engine, () => clock.now, undefined, {
    ...workspaces,
    delivery,
  } as unknown as TaskWorkspaceServices);
  // Lifecycle tests isolate delegation; repair-policy tests cover advisor execution.
  tasks.repairDelegation = {
    call: vi.fn(async () => ({
      runId: "fixture-advisor",
      status: "succeeded",
      result: "Inspect the finding and correct its cause.",
    })),
  };
  delivery.review.mockImplementation(async ({ workspaceId }: { workspaceId: string }) => ({
    token: workspaceId,
    workspaceId,
    expectedRevision: workspaces.rows.get(workspaceId)!.revision,
  }));
  delivery.merge.mockImplementation(async ({ workspaceId }: { workspaceId: string }) => {
    const row = workspaces.rows.get(workspaceId)!;
    const task = (await tasks.get(row.owner.id))!;
    const target = task.deliveryCwd ?? (await store.project(row.projectId)).cwd;
    const sourceHead = git(row.path, "rev-parse", "HEAD");
    const previousTargetHead = git(target, "rev-parse", "HEAD");
    git(target, "merge", "--no-ff", "--no-edit", sourceHead);
    const targetHead = git(target, "rev-parse", "HEAD");
    workspaces.rows.set(row.id, {
      ...row,
      state: "merged",
      revision: row.revision + 1,
      deliveredCommit: targetHead,
    });
    return {
      operationId: `delivery:${row.id}`,
      workspaceId,
      sourceHead,
      previousTargetHead,
      targetHead,
      workspaceRevision: row.revision + 1,
    };
  });
  const approve = async (id: string) => {
    const plan = await tasks.reviewDelivery(id);
    return tasks.mergeDelivery(
      id,
      {
        workspaceId: plan.workspaceId,
        expectedRevision: plan.expectedRevision,
        planToken: plan.token,
        idempotencyKey: `approve:${id}`,
      },
      { ownerId: "test-owner", authorizationId: "test-transport-proof" },
    );
  };
  const epics = new HostEpics(store, engine, tasks, () => clock.now);
  await epics.ready;
  const providersStarted = async () => {
    for (const value of (await store.sessions()).filter((entry) => entry.status === "running")) {
      if (!value.runId) throw new Error("Accepted fixture session has no run identity");
      await Promise.race([
        providerAdmission(value.session.id, value.runId).promise,
        engine.waitForRun(value.session.id, value.runId).then(async () => {
          if (
            turns.some(
              (turn) => turn.input.sessionId === value.session.id && turn.runId === value.runId,
            )
          )
            return;
          const latest = await store.session(value.session.id);
          throw new Error(
            `Accepted fixture run ended before provider.send: ${latest.session.blocks.at(-1)?.text ?? latest.status}`,
          );
        }),
      ]);
    }
  };
  const tick = tasks.tick.bind(tasks);
  vi.spyOn(tasks, "tick").mockImplementation(async () => {
    await tick();
    // Checkpoint capture completes before the provider receives the new turn.
    await providersStarted();
  });
  cleanups.push(async () => {
    for (const turn of turns) turn.finish();
    await tasks.idle();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const lead = await addProject("lead");
  const input = (overrides: Record<string, unknown> = {}) => ({
    id: "goal",
    title: "Launch the beta",
    prompt: "Ship the beta across the app and the API",
    projectIds: [lead.id],
    leadProjectId: lead.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    isolate: true,
    // The reviewer has tests of its own.
    verifyDefaults: { review: false },
    ...overrides,
  });
  const epic = async (id = "goal") => (await epics.list()).find((entry) => entry.id === id)!;
  const task = async (id: string) => (await tasks.list()).find((entry) => entry.id === id)!;
  /** The epic's tasks by plan key. */
  const planned = async (id = "goal") => {
    const current = await epic(id);
    return Object.fromEntries(
      await mapAsync(current.plan!.tasks, async (entry, index) => [
        entry.key,
        await task(current.taskIds[index]),
      ]),
    );
  };
  const turnOf = (sessionId: string) =>
    turns.findLast((turn) => turn.input.sessionId === sessionId)!;
  const settled = (sessionId: string) =>
    vi.waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
      timeout: 30000,
    });
  /** A minute later: settles what finished and starts what can start. */
  const advance = async () => {
    clock.now += MINUTE;
    await tasks.tick();
    await tasks.idle();
    // Verification may have started a reviewer after tick() returned.
    await providersStarted();
  };
  /** Ends a session's turn cleanly, optionally with a reply, and settles it. */
  const finish = async (sessionId: string, reply?: string) => {
    const turn = turnOf(sessionId);
    if (reply !== undefined) {
      turn.input.onEvent({ type: "message.delta", text: reply });
      turn.input.onEvent({ type: "message.completed" });
    }
    const worker = (await tasks.list()).find(
      (task) => task.sessionId === sessionId && task.branch && task.worktreeCwd,
    );
    if (worker) {
      const changed = git(worker.worktreeCwd!, "status", "--porcelain")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(3).replace(/^"|"$/g, ""));
      if (changed.length) {
        git(worker.worktreeCwd!, "add", "--", ...changed);
        git(worker.worktreeCwd!, "commit", "-q", "-m", "Complete fixture worker scope");
      }
    }
    turn.finish();
    await settled(sessionId);
    await advance();
  };
  /** Creates an epic and waits for its planner's turn. */
  const create = async (overrides: Record<string, unknown> = {}) => {
    const expected = turns.length + 1;
    const created = await epics.create(input(overrides));
    // Real Git checkpoint capture precedes the provider call for repository epics.
    await vi.waitFor(() => expect(turns).toHaveLength(expected), { timeout: 30000 });
    return created;
  };
  /** Creates an epic whose planner replies with `reply`. */
  const plan = async (reply: string, overrides: Record<string, unknown> = {}) => {
    const created = await create(overrides);
    await finish(created.plannerSessionId!, reply);
    return await epic(created.id);
  };
  return {
    store,
    engine,
    provider,
    providersStarted,
    turns,
    clock,
    tasks,
    epics,
    lead,
    input,
    epic,
    task,
    planned,
    turnOf,
    settled,
    advance,
    finish,
    create,
    plan,
    addProject,
    addRepo,
    approve,
  };
}
describe("integrated final epic acceptance", () => {
  async function ready(overrides: Record<string, unknown> = {}, deferStart = false) {
    const env = await setup();
    await env.tasks.save({
      id: "delivered",
      title: "Delivered implementation",
      prompt: "Build the requested result",
      projectId: env.lead.id,
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 0,
      isolate: false,
      status: "todo",
      review: false,
    });
    await env.tasks.move("delivered", "done");
    await env.store.db.prepare("INSERT INTO goals VALUES (?, ?)").run(
      "goal",
      JSON.stringify({
        ...(await env.input()),
        finalReview: true,
        status: "running",
        taskIds: ["delivered"],
        approvePlan: false,
        createdAt: env.clock.now,
        updatedAt: env.clock.now,
        ...overrides,
      }),
    );
    if (!deferStart) await env.advance();
    return env;
  }
  const report = (second = "verified") =>
    "```json\n" +
    JSON.stringify({
      schema: "bycoda.acceptance.v1",
      criteria: [
        { criterionIndex: 0, verdict: "verified", evidence: ["file.txt:1 and original objective"] },
        {
          criterionIndex: 1,
          verdict: second,
          evidence: second === "verified" ? ["Integration check output"] : [],
          note: "Integrated flow checked",
        },
      ],
    }) +
    "\n```\nVERDICT: PASS";
  it("keeps a provably unstarted final reviewer pending without consuming an acceptance attempt", async () => {
    const f = await ready({}, true);
    let allowed = true;
    f.tasks.assistantEpicAdmission = async () => allowed;
    f.engine.beforeProviderTurn = async () => {
      allowed = false;
      throw new AssistantTurnPolicyDeferredError();
    };
    await f.tasks.tick();
    await vi.waitFor(async () => expect((await f.epic()).finalAcceptance?.sessionId).toBeTruthy(), {
      timeout: 30000,
    });
    const before = (await f.epic()).finalAcceptance!;
    await f.engine.waitForRun(before.sessionId!, before.runId);
    expect(f.turns).toHaveLength(0);
    await f.tasks.tick();
    expect((await f.epic()).status).toBe("running");
    expect((await f.epic()).finalAcceptance?.status).toBe("pending");
    const count = (await f.store.sessions()).length;
    await f.tasks.tick();
    expect((await f.store.sessions()).length).toBe(count);
    allowed = true;
    f.engine.beforeProviderTurn = undefined;
    await f.tasks.tick();
    await vi.waitFor(() => expect(f.turns).toHaveLength(1), { timeout: 30000 });
    expect((await f.epic()).finalAcceptance?.sessionId).not.toBe(before.sessionId);
    expect(f.turns[0].input.text).toContain("Ship the beta across the app and the API");
  });
  it("keeps owner cancellation after the exact deferred final-review proof instead of scheduling another review", async () => {
    const f = await ready({}, true);
    let allowed = true;
    f.tasks.assistantEpicAdmission = async () => allowed;
    f.engine.beforeProviderTurn = async () => {
      allowed = false;
      throw new AssistantTurnPolicyDeferredError();
    };
    await f.tasks.tick();
    const final = (await f.epic()).finalAcceptance!;
    expect(final.sessionId).toBeTruthy();
    await f.engine.waitForRun(final.sessionId!, final.runId);
    expect(f.turns).toHaveLength(0);
    const proof = pauseDeferredTurnProof();
    const settling = f.tasks.tick();
    try {
      await proof.entered;
      const cancelled = await f.epics.cancel("goal");
      allowed = true;
      f.engine.beforeProviderTurn = undefined;
      proof.release();
      await settling;
      expect(
        (await f.store.db.prepare("SELECT value FROM goals WHERE id=?").get("goal"))?.value,
      ).toBe(JSON.stringify(cancelled));
      const count = (await f.store.sessions()).length;
      await f.tasks.tick();
      expect(
        (await f.store.db.prepare("SELECT value FROM goals WHERE id=?").get("goal"))?.value,
      ).toBe(JSON.stringify(cancelled));
      expect((await f.store.sessions()).length).toBe(count);
      expect(f.turns).toHaveLength(0);
    } finally {
      proof.release();
      proof.restore();
      await settling;
    }
  });
  it.each(["start", "resume"])(
    "stops a final review whose %s lands while the epic is cancelled",
    async (phase) => {
      const f = await ready({}, phase === "start");
      if (phase === "resume") {
        const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
        f.turnOf(sessionId).finish();
        await f.settled(sessionId);
        const value = await f.store.session(sessionId);
        const text =
          "Host restarted. This turn was interrupted; inspect its work before continuing.";
        await f.store.save(
          {
            ...value,
            revision: value.revision + 1,
            status: "interrupted",
            session: {
              ...value.session,
              blocks: [...value.session.blocks, { id: "host-stop", role: "system", text }],
            },
          },
          { type: "interrupted" },
        );
      }
      const command = f.engine.command.bind(f.engine);
      let accepted: { sessionId: string; runId?: string } | undefined;
      vi.spyOn(f.engine, "command").mockImplementation(async (raw) => {
        const result = await command(raw);
        if (!accepted && (raw as { type?: string }).type === "send") {
          accepted = result;
          await f.epics.cancel("goal");
        }
        return result;
      });
      f.clock.now += MINUTE;
      await f.tasks.tick();
      await vi.waitFor(() => expect(accepted?.runId).toBeTruthy(), { timeout: 30000 });
      await vi.waitFor(
        async () => expect((await f.store.session(accepted!.sessionId)).status).not.toBe("running"),
        { timeout: 30000 },
      );
      expect((await f.epic()).status).toBe("cancelled");
    },
  );
  it("holds done children until independent original-objective and integration proof passes", async () => {
    const f = await ready();
    const before = await f.epic();
    expect(before.status).toBe("running");
    expect(before.finalAcceptance?.status).toBe("running");
    const reviewer = (await f.store.session(before.finalAcceptance!.sessionId!)).session;
    expect(before.finalAcceptance?.executionWorkspace).toEqual({
      cwd: reviewer.cwd,
      workspaceId: reviewer.workspaceId,
    });
    expect(reviewer.cwd).not.toBe(f.lead.cwd);
    expect(f.turns).toHaveLength(1);
    expect(f.turns[0].input.text).toContain("Ship the beta across the app and the API");
    expect(f.turns[0].input.text).toContain("do not edit files");
    await f.finish(before.finalAcceptance!.sessionId!, report());
    expect(await f.epic()).toMatchObject({
      status: "done",
      finalAcceptance: {
        status: "passed",
        acceptance: {
          criteria: [{ verdict: "verified" }, { verdict: "verified" }],
        },
      },
    });
  });
  it.each([
    "recorded cwd",
    "recorded workspace",
    "registry id",
    "registry owner",
    "registry path",
    "registry project",
    "registry environment",
  ])("rejects final reviewer execution drift in %s", async (field) => {
    const f = await ready();
    const epic = await f.epic();
    const execution = epic.finalAcceptance!.executionWorkspace!;
    if (field.startsWith("recorded")) {
      await f.store.db.prepare("UPDATE goals SET value=? WHERE id=?").run(
        JSON.stringify({
          ...epic,
          finalAcceptance: {
            ...epic.finalAcceptance,
            executionWorkspace: {
              ...execution,
              ...(field === "recorded cwd"
                ? { cwd: f.lead.cwd }
                : { workspaceId: "another-workspace" }),
            },
          },
        }),
        epic.id,
      );
    } else {
      const workspace = (await f.store.managedWorkspace(execution.workspaceId!))!;
      // Inject a corrupted registry payload directly: the public registry already
      // rejects changes to these immutable fields; recovery must also fail closed.
      await f.store.db.prepare("UPDATE managed_workspaces SET payload=? WHERE id=?").run(
        JSON.stringify({
          ...workspace,
          revision: workspace.revision + 1,
          ...(field === "registry id"
            ? { id: "another-workspace" }
            : field === "registry owner"
              ? { owner: { kind: "session" as const, id: "another-session" } }
              : field === "registry path"
                ? { path: f.lead.cwd }
                : field === "registry project"
                  ? { projectId: "another-project" }
                  : { environmentId: "another-environment" }),
        }),
        workspace.id,
      );
    }
    await f.advance();
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).error).toContain("no longer owns");
    expect(f.provider.cancel).not.toHaveBeenCalled();
  });
  it("does not accept a bare PASS or unresolved integrated proof", async () => {
    const f = await ready();
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, "VERDICT: PASS");
    expect(await f.epic()).toMatchObject({
      status: "blocked",
      finalAcceptance: { status: "failed" },
    });
    const failed = await f.epic();
    await f.epics.recheckFinalReview("goal", failed.updatedAt);
    await f.advance();
    expect((await f.epic()).finalAcceptanceHistory).toHaveLength(1);
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, report("unresolved"));
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).finalAcceptance?.acceptance?.criteria[1].verdict).toBe("unresolved");
  });
  it("retains final reviewer failure and never automatically restarts implementation", async () => {
    const f = await ready();
    await f.finish(
      (await f.epic()).finalAcceptance!.sessionId!,
      report().replace("VERDICT: PASS", "VERDICT: FAIL - API and app disagree."),
    );
    expect(await f.epic()).toMatchObject({ status: "blocked", error: "API and app disagree." });
    await f.advance();
    expect(f.turns).toHaveLength(1);
    expect((await f.task("delivered")).status).toBe("done");
  });
  it("rejects stale child result identities and preserves owner cancellation", async () => {
    const f = await ready();
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    const child = await f.task("delivered");
    await f.store.db
      .prepare("UPDATE tasks SET value=json_set(value, '$.updatedAt', ?) WHERE id=?")
      .run(child.updatedAt + 1, child.id);
    await f.advance();
    expect(await f.epic()).toMatchObject({
      status: "blocked",
      finalAcceptance: { status: "failed" },
    });
    expect((await f.epic()).error).toContain("changed during final review");
    expect(vi.mocked(f.provider.cancel).mock.calls.some((call) => call[0] === sessionId)).toBe(
      true,
    );
    const current = await f.epic();
    await f.epics.recheckFinalReview("goal", current.updatedAt);
    await f.advance();
    await f.epics.cancel("goal");
    await f.advance();
    expect((await f.epic()).status).toBe("cancelled");
    const turnCount = f.turns.length;
    await f.advance();
    expect(f.turns).toHaveLength(turnCount);
  });
  it("repairs malformed final evidence only in its retained read-only review", async () => {
    const f = await ready({ continueUntilDone: true });
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    await f.finish(sessionId, "VERDICT: PASS");
    expect((await f.epic()).finalAcceptance?.sessionId).toBe(sessionId);
    expect((await f.epic()).finalAcceptance?.formatRepairAttempts).toBe(1);
    expect(f.turns).toHaveLength(2);
    await f.finish(sessionId, report());
    expect((await f.epic()).status).toBe("done");
  });
  it("resumes a deferred final format repair without counting it again", async () => {
    const f = await ready({ continueUntilDone: true });
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    const allowed = vi.spyOn(f.tasks, "epicExecutionAllowed").mockResolvedValue(false);
    await f.finish(sessionId, "VERDICT: PASS");
    await f.advance();
    await f.advance();
    expect(await f.epic()).toMatchObject({
      status: "running",
      finalAcceptance: { formatRepairAttempts: 1, formatRepairPending: true },
    });
    expect(f.turns).toHaveLength(1);
    allowed.mockRestore();
    await f.advance();
    expect(f.turns).toHaveLength(2);
    expect((await f.epic()).finalAcceptance?.formatRepairPending).toBeUndefined();
    await f.finish(sessionId, report());
    expect((await f.epic()).status).toBe("done");
  });
  it("waits for daily capacity and leaves legacy completion unchanged", async () => {
    const f = await ready({ finalReview: undefined });
    expect((await f.epic()).status).toBe("done");
    expect(f.turns).toHaveLength(0);
    await f.store.db
      .prepare(
        "UPDATE goals SET value=json_set(value, '$.status', 'running', '$.finalReview', json('true')) WHERE id='goal'",
      )
      .run();
    await f.tasks.limits.save({ dailyAgentMinutes: 1 });
    await f.tasks.limits.record(f.clock.now - 2 * MINUTE, f.clock.now);
    await f.advance();
    expect(await f.epic()).toMatchObject({
      status: "running",
      finalAcceptance: { status: "pending" },
    });
    expect(f.turns).toHaveLength(0);
    await f.tasks.limits.save({ dailyAgentMinutes: 0 });
    await f.advance();
    expect((await f.epic()).finalAcceptance?.status).toBe("running");
  });
  it("recovers a trusted host interruption in the same final review", async () => {
    const f = await ready();
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    (await f.turnOf(sessionId)).finish();
    await f.settled(sessionId);
    const session = await f.store.session(sessionId);
    await f.store.save(
      {
        ...session,
        revision: session.revision + 1,
        status: "interrupted",
        session: {
          ...session.session,
          blocks: [
            ...session.session.blocks,
            {
              id: "host-stop",
              role: "system",
              text: "Host restarted. This turn was interrupted; inspect its work before continuing.",
            },
          ],
        },
      },
      { type: "interrupted" },
    );
    await f.advance();
    expect((await f.epic()).finalAcceptance?.sessionId).toBe(sessionId);
    expect(f.turns).toHaveLength(2);
    await f.finish(sessionId, report());
    expect((await f.epic()).status).toBe("done");
  });
  it("counts planner and format recovery against the shared epic run budget", async () => {
    const f = await setup();
    const created = await f.create({ continueUntilDone: true, budget: { maxAttempts: 1 } });
    await f.finish(created.plannerSessionId!, "This is not a plan.");
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).budgetStop).toContain("agent-run budget");
    expect((await f.epic()).budgetUsage?.attempts).toBe(1);
    expect(f.turns).toHaveLength(1);
  });
  it("holds final format recovery at its epic budget and permits an owner-funded recheck", async () => {
    const f = await ready({ continueUntilDone: true, budget: { maxAttempts: 1 } });
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, "VERDICT: PASS");
    expect((await f.epic()).budgetStop).toContain("agent-run budget");
    expect(f.turns).toHaveLength(1);
    let current = await f.epic();
    await f.epics.update(
      "goal",
      {
        autoMerge: false,
        continueUntilDone: true,
        maxRunningTasks: 0,
        maxRunMinutes: 0,
        budget: { maxAttempts: 2 },
      },
      current.updatedAt,
    );
    current = await f.epic();
    await f.epics.recheckFinalReview("goal", current.updatedAt);
    await f.advance();
    // Settings and recheck can share an already-started scheduler pass; the next
    // pass refreshes its child index before the retained review can launch.
    if ((await f.epic()).finalAcceptance?.status === "pending") await f.advance();
    expect(await f.epic()).toMatchObject({
      status: "running",
      finalAcceptance: { status: "running" },
    });
    await f.providersStarted();
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, report());
    expect((await f.epic()).status).toBe("done");
    expect((await f.epic()).budgetUsage?.attempts).toBe(2);
  });
  it("stops an active final reviewer when total agent time is exhausted", async () => {
    const f = await ready({ budget: { maxAgentMinutes: 0.5 } }, true);
    // Both Engine admission and budget samples must observe the same clocks.
    // Advancing only scheduler wall time intentionally counts as unknown time.
    const wall = vi.spyOn(Date, "now").mockImplementation(() => f.clock.now);
    const monotonic = vi.spyOn(performance, "now").mockImplementation(() => f.clock.now);
    try {
      await f.advance();
      const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
      await f.advance();
      expect(await f.epic()).toMatchObject({
        status: "blocked",
        finalAcceptance: { status: "failed" },
      });
      expect((await f.epic()).budgetStop).toContain("agent-time budget");
      expect(vi.mocked(f.provider.cancel).mock.calls.some((call) => call[0] === sessionId)).toBe(
        true,
      );
      expect((await f.task("delivered")).status).toBe("done");
    } finally {
      wall.mockRestore();
      monotonic.mockRestore();
    }
  });
  it("rejects changed delivered files even when task metadata did not change", async () => {
    const f = await ready();
    expect((await f.epic()).finalAcceptance?.workspaceFingerprint).toEqual(expect.any(String));
    writeFileSync(join(f.lead.cwd, "file.txt"), "Changed during final review\n");
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, report());
    expect(await f.epic()).toMatchObject({
      status: "blocked",
      finalAcceptance: { status: "failed" },
    });
    expect((await f.epic()).error).toContain("working copies changed");
  });
  it("treats failed final output reads as unknown instead of accepting unchanged evidence", async () => {
    const f = await ready();
    const snapshot = vi
      .spyOn(f.tasks, "resultFingerprint")
      .mockRejectedValue(new Error("Output unavailable"));
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, report());
    snapshot.mockRestore();
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).error).toContain("working copies changed");
  });
  it("never consumes or cancels a later owner turn as final acceptance evidence", async () => {
    const f = await ready();
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    (await f.turnOf(sessionId)).finish();
    await f.settled(sessionId);
    await f.engine.command({
      type: "send",
      commandId: "owner-follow-up",
      sessionId,
      text: "Owner follow-up in this conversation",
    });
    await f.providersStarted();
    const ownerRunId = (await f.store.session(sessionId)).runId;
    await f.advance();
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).error).toContain("no longer owns");
    expect(await f.store.session(sessionId)).toMatchObject({
      status: "running",
      runId: ownerRunId,
    });
    expect(f.provider.cancel).not.toHaveBeenCalled();
  });
  it("reserves a machine worker slot until final review settles", async () => {
    const f = await ready();
    await f.tasks.limits.save({ maxRunningTasks: 1 });
    await f.tasks.save({
      id: "other",
      title: "Unrelated work",
      prompt: "Perform unrelated work",
      projectId: f.lead.id,
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 0,
      isolate: false,
      review: false,
    });
    await f.advance();
    expect((await f.task("other")).status).toBe("queued");
    await f.finish((await f.epic()).finalAcceptance!.sessionId!, report());
    expect((await f.epic()).status).toBe("done");
    expect((await f.task("other")).status).toBe("running");
  });
  it("reattaches the durable final launch receipt without starting a duplicate review", async () => {
    const f = await ready();
    const before = await f.epic();
    const retained = before.finalAcceptance!;
    await f.store.db.prepare("UPDATE goals SET value=? WHERE id=?").run(
      JSON.stringify({
        ...before,
        finalAcceptance: {
          ...retained,
          status: "pending",
          sessionId: undefined,
          runId: undefined,
          executionWorkspace: undefined,
        },
      }),
      "goal",
    );
    await f.advance();
    expect((await f.epic()).finalAcceptance).toMatchObject({
      status: "running",
      sessionId: retained.sessionId,
      runId: retained.runId,
    });
    expect(f.turns).toHaveLength(1);
    expect((await f.epic()).budgetUsage?.attempts).toBe(1);
    await f.finish(retained.sessionId!, report());
    expect((await f.epic()).status).toBe("done");
  });
  it("contains failed pending receipt workspace recovery within the affected epic", async () => {
    const f = await ready();
    const before = await f.epic();
    const workspaceId = before.finalAcceptance!.executionWorkspace!.workspaceId!;
    const workspace = (await f.store.managedWorkspace(workspaceId))!;
    await f.store.db
      .prepare("UPDATE managed_workspaces SET payload=? WHERE id=?")
      .run(
        JSON.stringify({ ...workspace, owner: { kind: "session", id: "another-session" } }),
        workspaceId,
      );
    await f.store.db.prepare("UPDATE goals SET value=? WHERE id=?").run(
      JSON.stringify({
        ...before,
        finalAcceptance: {
          ...before.finalAcceptance,
          status: "pending",
          sessionId: undefined,
          runId: undefined,
          executionWorkspace: undefined,
        },
      }),
      before.id,
    );
    await expect(f.advance()).resolves.toBeUndefined();
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).error).toContain("no longer owns");
    const other = await f.create({ id: "unrelated-epic" });
    expect(other.status).toBe("planning");
    expect(f.turns).toHaveLength(2);
  });
  it("does not turn missing historical planner accounting into a fresh budget", async () => {
    const f = await setup();
    await f.epics.ready;
    await f.store.db.prepare("INSERT INTO goals VALUES (?, ?)").run(
      "goal",
      JSON.stringify({
        ...(await f.input()),
        status: "blocked",
        taskIds: [],
        plannerSessionId: "missing-history",
        plannerRunId: "missing-run",
        plannerStartedAt: f.clock.now - MINUTE,
        budget: { maxAttempts: 3 },
        approvePlan: false,
        createdAt: f.clock.now - MINUTE,
        updatedAt: f.clock.now,
      }),
    );
    const reopened = new HostEpics(f.store, f.engine, f.tasks, () => f.clock.now);
    await reopened.ready;
    expect((await f.tasks.budgets.read({ epicId: "goal" })).tokensComplete).toBe(false);
    await reopened.replan("goal");
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).budgetStop).toMatch(/historical/i);
    expect(f.turns).toHaveLength(0);
  });
  it("does not accept a result after owner cancellation during its final snapshot", async () => {
    const f = await ready();
    const original = f.tasks.resultFingerprint.bind(f.tasks);
    let entered = false;
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const snapshot = vi.spyOn(f.tasks, "resultFingerprint").mockImplementation(async (task) => {
      entered = true;
      await paused;
      return await original(task);
    });
    const finishing = f.finish((await f.epic()).finalAcceptance!.sessionId!, report());
    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 30000 });
    await f.epics.cancel("goal");
    release();
    await finishing;
    snapshot.mockRestore();
    expect((await f.epic()).status).toBe("cancelled");
    expect((await f.epic()).finalAcceptance?.status).not.toBe("passed");
  });
  it("does not consume an owner PASS that arrives during the final reviewer snapshot", async () => {
    const f = await ready();
    const sessionId = (await f.epic()).finalAcceptance!.sessionId!;
    const original = f.tasks.resultFingerprint.bind(f.tasks);
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const snapshot = vi.spyOn(f.tasks, "resultFingerprint").mockImplementation(async (task) => {
      entered.resolve();
      await released.promise;
      return original(task);
    });
    const finishing = f.finish(
      sessionId,
      report().replace("VERDICT: PASS", "VERDICT: FAIL - Reviewer found missing proof."),
    );
    await entered.promise;
    await f.engine.command({
      type: "send",
      commandId: "owner-after-final-snapshot",
      sessionId,
      text: "Separate owner turn",
    });
    await f.providersStarted();
    const ownerTurn = f.turnOf(sessionId);
    ownerTurn.input.onEvent({ type: "message.delta", text: report() });
    ownerTurn.input.onEvent({ type: "message.completed" });
    ownerTurn.finish();
    await f.settled(sessionId);
    released.resolve();
    await finishing;
    snapshot.mockRestore();
    expect((await f.epic()).status).toBe("blocked");
    expect((await f.epic()).error).toContain("no longer owns");
    expect(f.provider.cancel).not.toHaveBeenCalled();
  });
});
describe("editing epic settings", () => {
  it("uses saved planner execution for actual planning/repair while canonical child workers keep original account/model/permissions", async () => {
    const f = await setup();
    const plannerExecution = {
      harness: "claude",
      model: "claude:planner-saved",
      modelSettings: { effort: "low" },
      providerAccountId: "planner-account",
    };
    const created = await f.create({
      isolate: false,
      continueUntilDone: true,
      model: "claude:worker-saved",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
      providerAccountId: "worker-account",
      plannerExecution,
    });
    const planner = (await f.store.session(created.plannerSessionId!)).session;
    expect(planner).toMatchObject({
      model: "claude:planner-saved",
      modelSettings: { effort: "low" },
      providerAccountId: "planner-account",
      runtimeMode: "supervised",
    });
    expect(f.turns[0].input).toMatchObject({
      model: "claude:planner-saved",
      providerAccountId: "planner-account",
    });
    await f.finish(created.plannerSessionId!, "Missing plan format");
    expect((await f.epic()).plannerSessionId).toBe(created.plannerSessionId);
    expect((await f.store.session(created.plannerSessionId!)).session.model).toBe(
      "claude:planner-saved",
    );
    await f.finish(created.plannerSessionId!, planReply([{ key: "worker", project: f.lead.cwd }]));
    const child = (await f.tasks.list())[0];
    expect(child).toMatchObject({
      harness: "claude",
      model: "claude:worker-saved",
      providerAccountId: "worker-account",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
    });
    expect((await f.store.session(child.sessionId!)).session).toMatchObject({
      model: "claude:worker-saved",
      providerAccountId: "worker-account",
      runtimeMode: "supervised",
    });
    expect((await f.epic()).plannerExecution).toEqual(plannerExecution);
  });
  it("keeps the chosen account through planning and scheduled worker creation", async () => {
    const f = await setup();
    const created = await f.create({ providerAccountId: "account-work", isolate: false });
    expect(f.turns[0].input.providerAccountId).toBe("account-work");
    expect((await f.store.session(created.plannerSessionId!)).session.providerAccountId).toBe(
      "account-work",
    );
    await f.finish(created.plannerSessionId!, planReply([{ key: "build", project: f.lead.cwd }]));
    const task = (await f.tasks.list())[0];
    expect(task.providerAccountId).toBe("account-work");
    expect((await f.turnOf(task.sessionId!)).input.providerAccountId).toBe("account-work");
  });
  it("lists epics and budget snapshots without reconciling tasks or transcripts", async () => {
    const { store, tasks, epics, input, lead } = await setup();
    await tasks.save({ ...input(), id: "waiting", projectId: lead.id, status: "todo" });
    await store.db.prepare("INSERT INTO goals VALUES (?, ?)").run(
      "goal",
      JSON.stringify({
        ...input(),
        status: "running",
        taskIds: ["waiting"],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await store.db.prepare("INSERT INTO goals VALUES (?, ?)").run(
      "older-work",
      JSON.stringify({
        ...input({ id: "older-work" }),
        status: "done",
        taskIds: [],
        createdAt: 2,
        updatedAt: 2,
      }),
    );
    await tasks.budgets.markUnknownHistory({ epicId: "older-work" });
    const prepare = vi.spyOn(store.db, "prepare");
    await tasks.delete("waiting");
    prepare.mockClear();
    expect(await epics.list()).toMatchObject([
      { status: "running", budgetUsage: { attempts: 0, tokensComplete: true } },
      { status: "done", budgetUsage: { attempts: 0, tokensComplete: false } },
    ]);
    const statements = prepare.mock.calls.map(([sql]) => sql);
    expect(statements.some((sql) => /\b(?:UPDATE|INSERT|DELETE|FROM tasks)\b/i.test(sql))).toBe(
      false,
    );
    expect(statements.filter((sql) => sql.includes("task_run_budget_ledger"))).toHaveLength(1);
    await epics.tick();
    expect((await epics.list())[0].status).toBe("blocked");
    prepare.mockRestore();
  });
  async function seeded() {
    const env = await setup();
    vi.mocked(env.tasks.tick).mockResolvedValue();
    const original = {
      ...(await env.input()),
      approvePlan: false,
      status: "running",
      taskIds: ["waiting", "reviewed", "active", "stopped", "finished"],
      createdAt: 1,
      updatedAt: 2,
    };
    await env.store.db
      .prepare("INSERT INTO goals VALUES (?, ?)")
      .run("goal", JSON.stringify(original));
    for (const [id, status] of [
      ["waiting", "queued"],
      ["reviewed", "review"],
      ["active", "running"],
      ["stopped", "blocked"],
      ["finished", "done"],
    ]) {
      const saved = await env.tasks.save({
        ...(await env.input()),
        id,
        projectId: env.lead.id,
        epicId: "goal",
        isolate: true,
        review: true,
        maxRunMinutes: 10,
        status: "todo",
      });
      await env.store.db.prepare("UPDATE tasks SET value=? WHERE id=?").run(
        JSON.stringify({
          ...saved,
          status,
          dependsOn: ["reviewed"],
          stop:
            status === "blocked"
              ? buildTaskStop(
                  { code: "owner_stopped", message: "Stopped by you.", nextAction: "restart" },
                  1,
                )
              : undefined,
          verification: { review: { verdict: "pass", sessionId: "review-session", note: "" } },
        }),
        id,
      );
    }
    return { ...env, original };
  }
  const settings = {
    autoMerge: true,
    continueUntilDone: true,
    maxRunningTasks: 2,
    maxRunMinutes: 30,
  };
  it("applies settings to unfinished tasks while retaining review, dependencies and owner stops", async () => {
    const { epics, tasks, original } = await seeded();
    const before = await tasks.list();
    const saved = await epics.update("goal", settings, original.updatedAt);
    expect(saved).toMatchObject({
      ...settings,
      autoMerge: undefined,
      deliveryApprovalRequired: true,
      status: "running",
      taskIds: original.taskIds,
    });
    for (const id of ["waiting", "reviewed", "active", "stopped"]) {
      const task = (await tasks.get(id))!;
      const old = before.find((entry) => entry.id === id)!;
      expect(task).toMatchObject({
        continueUntilDone: true,
        status: old.status,
        dependsOn: old.dependsOn,
        verification: old.verification,
        runtimeMode: old.runtimeMode,
        model: old.model,
        review: true,
      });
      expect(task.autoMerge).not.toBe(true);
      expect(task.maxRunMinutes).toBe(id === "active" ? 10 : 30);
    }
    expect((await tasks.get("stopped"))?.stop?.nextAction).toBe("restart");
    expect(await tasks.get("finished")).toEqual(before.find((task) => task.id === "finished"));
    const disabled = await epics.update(
      "goal",
      { ...settings, autoMerge: false, continueUntilDone: false, maxRunningTasks: 0 },
      saved.updatedAt,
    );
    expect(disabled.autoMerge).toBeUndefined();
    expect(disabled.maxRunningTasks).toBeUndefined();
    expect((await tasks.get("reviewed"))?.autoMerge).toBeUndefined();
  });
  it("rejects stale or invalid updates without partially changing tasks", async () => {
    const { epics, tasks } = await seeded();
    const before = await tasks.list();
    await expect((async () => await epics.update("goal", settings, 1))()).rejects.toThrow(
      "This epic changed",
    );
    await expect(
      (async () =>
        await epics.update(
          "goal",
          { ...settings, maxRunningTasks: Number.MAX_SAFE_INTEGER + 1 },
          2,
        ))(),
    ).rejects.toThrow("Invalid epic concurrency");
    await expect(
      (async () => await epics.update("goal", { ...settings, runtimeMode: "full-access" }, 2))(),
    ).rejects.toThrow("Invalid epic settings");
    expect(await tasks.list()).toEqual(before);
  });
  it("retains epic edits racing settings admission even when the timestamp is unchanged", async () => {
    const { epics, tasks, store, original } = await seeded();
    const before = await tasks.list();
    const transaction = tasks.transaction.bind(tasks);
    vi.spyOn(tasks, "transaction").mockImplementationOnce(async (operation) => {
      await store.db
        .prepare("UPDATE goals SET value=? WHERE id=?")
        .run(JSON.stringify({ ...original, title: "Concurrent owner title" }), "goal");
      return transaction(operation);
    });
    await expect(epics.update("goal", settings, original.updatedAt)).rejects.toThrow(
      "This epic changed",
    );
    expect(await tasks.list()).toEqual(before);
    const row = await store.db.prepare("SELECT value FROM goals WHERE id=?").get("goal");
    expect(JSON.parse(String(row?.value)).title).toBe("Concurrent owner title");
  });
  it("preserves individual task settings when the corresponding epic setting is unchanged", async () => {
    const { epics, tasks } = await seeded();
    await epics.update("goal", { ...settings, continueUntilDone: false, maxRunMinutes: 0 }, 2);
    expect((await tasks.get("waiting"))?.maxRunMinutes).toBe(10);
    expect((await tasks.get("stopped"))?.stop?.nextAction).toBe("restart");
    expect((await tasks.get("waiting"))?.continueUntilDone).toBeUndefined();
    expect((await tasks.get("waiting"))?.autoMerge).not.toBe(true);
  });
  it("rolls back all task updates if one write fails", async () => {
    const { epics, tasks, store } = await seeded();
    const before = await tasks.list();
    await store.db.exec(
      "CREATE TRIGGER reject_goal_task BEFORE UPDATE ON tasks WHEN NEW.id = 'reviewed' BEGIN SELECT RAISE(ABORT, 'write rejected'); END",
    );
    await expect((async () => await epics.update("goal", settings, 2))()).rejects.toThrow(
      "write rejected",
    );
    expect(await tasks.list()).toEqual(before);
    expect((await epics.list())[0].autoMerge).toBeUndefined();
  });
  it("rejects automatic merge for a shared checkout and edits to finished epics", async () => {
    const { epics, store, original } = await seeded();
    const replace = async (patch: Record<string, unknown>) =>
      await store.db
        .prepare("UPDATE goals SET value=? WHERE id='goal'")
        .run(JSON.stringify({ ...original, ...patch }));
    await replace({ isolate: false });
    await expect((async () => await epics.update("goal", settings, 2))()).rejects.toThrow(
      "Automatic merge requires isolated tasks",
    );
    for (const status of ["done", "cancelled"]) {
      await replace({ status });
      await expect((async () => await epics.update("goal", settings, 2))()).rejects.toThrow(
        "Only an active epic",
      );
    }
  });
  it("keeps reviewed work and its dependency separate from a persistent merge preference", async () => {
    const { addRepo, plan, finish, planned, epics, epic, tasks } = await setup();
    const repo = await addRepo("edit-delivery");
    await plan(
      planReply([
        { key: "one", project: repo.cwd },
        { key: "two", project: repo.cwd, dependsOn: ["one"] },
      ]),
      { projectIds: [repo.id], leadProjectId: repo.id },
    );
    const first = (await planned()).one;
    writeFileSync(join(first.worktreeCwd!, "result.txt"), "reviewed result\n");
    await finish(first.sessionId!);
    expect((await planned()).one.status).toBe("review");
    expect((await planned()).two.status).toBe("queued");
    await epics.update("goal", { ...settings, maxRunMinutes: 0 }, (await epic()).updatedAt);
    await tasks.idle();
    expect((await planned()).one).toMatchObject({
      status: "review",
      deliveryApprovalRequired: true,
    });
    expect((await planned()).one.merged).not.toBe(true);
    expect((await planned()).two.status).toBe("queued");
    expect(existsSync(join(repo.cwd, "result.txt"))).toBe(false);
  });
});
describe("epic workspace and scheduling choices", () => {
  it("plans in the selected checkout and leaves manually started tasks in todo", async () => {
    const { addRepo, plan, tasks, turns } = await setup();
    const repo = await addRepo("workspace");
    const checkout = join(repo.cwd, "..", "integration");
    git(repo.cwd, "worktree", "add", "-q", "-b", "epic/settings", checkout, "HEAD");
    const epic = await plan(
      planReply([
        { key: "first", project: repo.cwd },
        { key: "next", project: repo.cwd, dependsOn: ["first"] },
      ]),
      {
        projectIds: [repo.id],
        leadProjectId: repo.id,
        manualStart: true,
        maxRunningTasks: 1,
        workspaces: { [repo.id]: { checkoutCwd: checkout, baseBranch: "epic/settings" } },
      },
    );
    expect(epic).toMatchObject({ status: "running", manualStart: true, maxRunningTasks: 1 });
    expect(turns[0].input.cwd).toBe(checkout);
    expect(turns[0].input.text).toContain(
      `Read workspace from the selected working copy at ${checkout}`,
    );
    expect(await tasks.list()).toHaveLength(2);
    expect((await tasks.list()).every((task) => task.status === "todo")).toBe(true);
    expect((await tasks.list())[0].workspace).toMatchObject({ checkoutCwd: checkout });
    await tasks.startTask(epic.taskIds[1]);
    expect((await tasks.get(epic.taskIds[1]))?.status).toBe("queued");
    await tasks.startTask(epic.taskIds[0]);
    await tasks.tick();
    expect((await tasks.get(epic.taskIds[0]))?.status).toBe("running");
  }, 60000);
  it("caps one epic without consuming another epic's available capacity", async () => {
    const { lead, addProject, plan, tasks, input } = await setup();
    const api = await addProject("api");
    const epic = await plan(
      planReply([
        { key: "app", project: lead.cwd },
        { key: "api", project: api.cwd },
      ]),
      {
        projectIds: [lead.id, api.id],
        maxRunningTasks: 1,
      },
    );
    expect(
      (await tasks.list()).filter((task) => task.epicId === epic.id && task.status === "running"),
    ).toHaveLength(1);
    const independent = await addProject("independent");
    const spec = input();
    await tasks.save({
      id: "independent",
      title: "Other work",
      prompt: "Independent task",
      projectId: independent.id,
      harness: spec.harness,
      model: spec.model,
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 0,
      review: false,
    });
    await tasks.tick();
    expect((await tasks.get("independent"))?.status).toBe("running");
    expect(
      (await tasks.list()).filter((task) => task.epicId === epic.id && task.status === "queued"),
    ).toHaveLength(1);
  });
});
describe("epic planning", () => {
  it.each([
    { count: 3, multipleProjects: false, expected: "running" },
    { count: 4, multipleProjects: false, expected: "awaiting-approval" },
    { count: 1, multipleProjects: true, expected: "awaiting-approval" },
  ])(
    "applies saved large-plan approval before creating tasks: $count tasks, multiple=$multipleProjects",
    async ({ count, multipleProjects, expected }) => {
      const f = await setup();
      const second = multipleProjects ? await f.addProject("second") : undefined;
      const result = await f.plan(
        planReply(
          Array.from({ length: count }, (_, index) => ({
            key: `part-${index}`,
            project: f.lead.cwd,
          })),
        ),
        {
          approvePlan: true,
          planApprovalPolicy: "large",
          ...(second ? { projectIds: [f.lead.id, second.id] } : {}),
        },
      );
      expect(result).toMatchObject({ status: expected, planApprovalPolicy: "large" });
      expect(await f.tasks.list()).toHaveLength(expected === "running" ? count : 0);
    },
  );
  it("rolls back every queued task when plan approval cannot save the complete batch", async () => {
    const { epics, lead, plan, tasks, epic } = await setup();
    await plan(
      planReply([
        { key: "one", project: lead.cwd },
        { key: "two", project: lead.cwd, dependsOn: ["one"] },
      ]),
      { approvePlan: true },
    );
    const save = tasks.save.bind(tasks);
    let count = 0;
    const spy = vi.spyOn(tasks, "save").mockImplementation(async (input) => {
      if (++count === 2) throw new Error("Task persistence unavailable");
      return await save(input);
    });
    try {
      await expect((async () => await epics.approve("goal"))()).rejects.toThrow(
        "Task persistence unavailable",
      );
      expect(await tasks.list()).toEqual([]);
      expect(await epic()).toMatchObject({ status: "awaiting-approval", taskIds: [] });
    } finally {
      spy.mockRestore();
    }
  });
  it("plans in the lead project and creates the plan's tasks", async () => {
    const { epics, lead, addProject, create, finish, epic, planned, store, turns, turnOf } =
      await setup();
    const api = await addProject("api");
    const created = await create({
      projectIds: [lead.id, api.id],
      verifyDefaults: {
        review: false,
        verifyCommand: { [api.id]: "npm test" },
      },
    });
    expect(created).toMatchObject({ status: "planning", taskIds: [] });
    expect(await epics.list()).toEqual([expect.objectContaining({ id: "goal" })]);
    const planner = (await store.session(created.plannerSessionId!)).session;
    expect(planner).toMatchObject({
      title: "Plan: Launch the beta",
    });
    expect(planner.workspaceId).toBeTruthy();
    expect(planner.cwd).not.toBe(lead.cwd);
    expect(planner.worktreeCwd).toBe(planner.cwd);
    expect(planner.branch).toMatch(/^bycoda\/s\//);
    expect(git(planner.cwd, "rev-parse", "HEAD")).toBe(git(lead.cwd, "rev-parse", "HEAD"));
    expect(turns[0].input.cwd).toBe(planner.cwd);
    const prompt = turns[0].input.text;
    expect(prompt).toContain("Job: Launch the beta");
    expect(prompt).toContain("Ship the beta across the app and the API");
    expect(prompt).toContain(`- lead: ${lead.cwd}`);
    expect(prompt).toContain(`- api: ${api.cwd}`);
    expect(prompt).toContain("Only read");
    expect(prompt).toContain('"tasks":[{"key":"short-id"');
    await finish(
      created.plannerSessionId!,
      planReply([
        { key: "api", project: api.cwd },
        { key: "app", project: lead.cwd, dependsOn: ["api"] },
      ]),
    );
    expect(await epic()).toMatchObject({ status: "running" });
    expect((await epic()).taskIds).toHaveLength(2);
    expect((await epic()).plan!.tasks.map((entry) => entry.projectId)).toEqual([api.id, lead.id]);
    const { api: first, app: second } = await planned();
    expect(first).toMatchObject({
      title: "Do api",
      prompt: "Instructions for api",
      projectId: api.id,
      epicId: "goal",
      harness: "claude",
      model: "claude:test",
      runtimeMode: "auto",
      isolate: true,
      review: false,
      verifyCommand: "npm test",
      status: "running",
    });
    expect(first.dependsOn).toBeUndefined();
    expect(second).toMatchObject({
      projectId: lead.id,
      dependsOn: [first.id],
      status: "queued",
    });
    expect(second.verifyCommand).toBeUndefined();
    const workerPrompt = turnOf(first.sessionId!).input.text;
    expect(
      JSON.parse(workerPrompt.slice(workerPrompt.indexOf("{"))).task.instructions.objective,
    ).toBe("Instructions for api");
  });
  it("lets a plan's tasks inherit the Host run limit when the epic's limit is zero", async () => {
    const { lead, plan, planned } = await setup();
    await plan(planReply([{ key: "one", project: lead.cwd }]), { maxRunMinutes: 0 });
    expect((await planned()).one).toMatchObject({ inheritMaxRunMinutes: true });
  });
  it("waits for the owner to approve the plan when asked to", async () => {
    const { epics, lead, plan, epic, tasks, turns, advance } = await setup();
    const waiting = await plan(planReply([{ key: "one", project: lead.cwd }]), {
      approvePlan: true,
    });
    expect(waiting.status).toBe("awaiting-approval");
    expect(waiting.plan!.tasks).toMatchObject([{ key: "one", title: "Do one" }]);
    expect(await tasks.list()).toEqual([]);
    await advance();
    expect((await epic()).status).toBe("awaiting-approval");
    const approved = await epics.approve("goal");
    expect(approved.status).toBe("running");
    expect(approved.taskIds).toHaveLength(1);
    await tasks.tick();
    expect(turns).toHaveLength(2);
    await tasks.idle();
    expect((await tasks.list())[0].status).toBe("running");
    await expect((async () => await epics.approve("goal"))()).rejects.toThrow(
      "Only a plan waiting for approval can be approved.",
    );
  });
  it("rejects an approval or replan made from an older read of the plan", async () => {
    const { epics, lead, plan, epic, tasks } = await setup();
    const waiting = await plan(planReply([{ key: "one", project: lead.cwd }]), {
      approvePlan: true,
    });
    const stale = waiting.updatedAt - 1;
    await expect(epics.approve("goal", stale)).rejects.toThrow("This epic changed.");
    await expect(epics.replan("goal", "Again", undefined, stale)).rejects.toThrow(
      "This epic changed.",
    );
    expect(await epic()).toMatchObject({ status: "awaiting-approval", taskIds: [] });
    expect(await tasks.list()).toEqual([]);
    expect((await epics.approve("goal", waiting.updatedAt)).status).toBe("running");
  });
  it.each(["settings", "replacement", "duplicate"])(
    "checks the approval snapshot after a concurrent %s",
    async (change) => {
      const f = await setup();
      const waiting = await f.plan(planReply([{ key: "one", project: f.lead.cwd }]), {
        approvePlan: true,
        manualStart: true,
        isolate: false,
      });
      const hooked = f.epics as unknown as { start(...args: unknown[]): Promise<unknown> };
      const start = hooked.start.bind(f.epics);
      vi.spyOn(hooked, "start").mockImplementationOnce(async (...args) => {
        if (change === "settings") {
          await f.epics.update(
            "goal",
            { autoMerge: false, continueUntilDone: true, maxRunningTasks: 1, maxRunMinutes: 17 },
            waiting.updatedAt,
          );
        } else if (change === "replacement") {
          const planning = await f.epics.replan("goal", "change it", undefined, waiting.updatedAt);
          await f.providersStarted();
          await f.finish(
            planning.plannerSessionId!,
            planReply([{ key: "replacement", project: f.lead.cwd }]),
          );
        } else await f.epics.approve("goal", waiting.updatedAt);
        return start(...args);
      });
      const result = f.epics.approve("goal", waiting.updatedAt);
      if (change === "duplicate") {
        await expect(result).resolves.toMatchObject({ status: "running" });
        expect(await f.tasks.list()).toHaveLength(1);
      } else {
        await expect(result).rejects.toThrow("This epic changed.");
        const latest = await f.epic();
        expect(latest.status).toBe("awaiting-approval");
        if (change === "settings") expect(latest.maxRunMinutes).toBe(17);
        else expect(latest.plan!.tasks[0].key).toBe("replacement");
        expect(await f.tasks.list()).toEqual([]);
      }
      expect((await f.epic()).updatedAt).toBeGreaterThan(waiting.updatedAt);
    },
  );
  it.each([false, true])(
    "keeps an epic deleted during planner settlement (cancel first: %s)",
    async (cancel) => {
      const f = await setup();
      const created = await f.create({ isolate: false, approvePlan: true });
      const hooked = f.epics as unknown as {
        write(next: { status: string }, ...args: unknown[]): Promise<unknown>;
      };
      const write = hooked.write.bind(f.epics);
      let deleted = false;
      vi.spyOn(hooked, "write").mockImplementation(async (next, ...args) => {
        if (!deleted && next.status === "awaiting-approval") {
          if (cancel) await f.epics.cancel("goal");
          await f.epics.delete("goal");
          deleted = true;
        }
        return write(next, ...args);
      });
      await f.finish(created.plannerSessionId!, planReply([{ key: "one", project: f.lead.cwd }]));
      await f.advance();
      expect(deleted).toBe(true);
      expect(await f.epic()).toBeUndefined();
      expect(await f.tasks.list()).toEqual([]);
    },
  );
  it.each([0, 13])(
    "keeps an edited epic limit on first launch with Host default %i",
    async (defaultMaxRunMinutes) => {
      const f = await setup();
      const routing = hostModelRoutingService(f.store);
      vi.spyOn(routing, "get").mockResolvedValue({
        ...(await routing.get()),
        defaultMaxRunMinutes,
      });
      const created = await f.plan(
        planReply([
          { key: "one", project: f.lead.cwd },
          { key: "two", project: f.lead.cwd, dependsOn: ["one"] },
        ]),
        { isolate: false, manualStart: true },
      );
      const [one, two] = created.taskIds;
      await f.tasks.startTask(two);
      const settings = {
        autoMerge: false,
        continueUntilDone: true,
        maxRunningTasks: 1,
        maxRunMinutes: 17,
      };
      await f.epics.update("goal", settings, (await f.epic()).updatedAt);
      await f.tasks.startTask(one);
      await f.advance();
      expect(await f.task(one)).toMatchObject({ status: "running", maxRunMinutes: 17 });
      expect(await f.task(two)).toMatchObject({ status: "queued", maxRunMinutes: 17 });
      await f.epics.update("goal", { ...settings, maxRunMinutes: 0 }, (await f.epic()).updatedAt);
      expect((await f.task(one)).maxRunMinutes).toBe(17);
      await f.finish((await f.task(one)).sessionId!);
      await f.advance();
      expect(await f.task(two)).toMatchObject({ status: "running", maxRunMinutes: 0 });
      expect((await f.task(two)).inheritMaxRunMinutes).toBeFalsy();
      await f.finish((await f.task(two)).sessionId!);
    },
  );
  it("loads an existing plan without a limit marker and keeps an explicit zero across reopening", async () => {
    const f = await setup();
    const waiting = await f.plan(planReply([{ key: "one", project: f.lead.cwd }]), {
      approvePlan: true,
      manualStart: true,
      maxRunMinutes: 17,
      isolate: false,
    });
    expect(await f.epics.read("goal")).not.toHaveProperty("runLimitExplicit");
    const saved = await f.epics.update(
      "goal",
      { autoMerge: false, continueUntilDone: true, maxRunningTasks: 1, maxRunMinutes: 0 },
      waiting.updatedAt,
    );
    const reopened = new HostEpics(f.store, f.engine, f.tasks, () => f.clock.now);
    const started = await reopened.approve("goal", saved.updatedAt);
    expect((await f.task(started.taskIds[0])).inheritMaxRunMinutes).toBeFalsy();
  });
  it("requires a replacement plan for deleted final review children", async () => {
    const f = await setup();
    const created = await f.plan(
      planReply([
        { key: "one", project: f.lead.cwd },
        { key: "two", project: f.lead.cwd },
      ]),
      { isolate: false, manualStart: true, finalReview: true },
    );
    await f.tasks.delete(created.taskIds[0]);
    await f.tasks.move(created.taskIds[1], "done");
    await f.advance();
    await f.advance();
    const blocked = await f.epic();
    expect(blocked).toMatchObject({
      status: "blocked",
      finalAcceptance: { status: "failed", missingTask: true },
    });
    expect(blocked.error).toContain("new epic");
    await expect(f.epics.recheckFinalReview("goal", blocked.updatedAt)).rejects.toThrow("new epic");
  });
  it("retries automatic planning against settings saved while the planner settled", async () => {
    const f = await setup();
    const created = await f.create({ isolate: false, manualStart: true });
    const hooked = f.epics as unknown as { start(...args: unknown[]): Promise<unknown> };
    const start = hooked.start.bind(f.epics);
    vi.spyOn(hooked, "start").mockImplementationOnce(async (...args) => {
      await f.epics.update(
        "goal",
        { autoMerge: false, continueUntilDone: true, maxRunningTasks: 2, maxRunMinutes: 0 },
        created.updatedAt,
      );
      return start(...args);
    });
    await f.finish(created.plannerSessionId!, planReply([{ key: "one", project: f.lead.cwd }]));
    await f.advance();
    expect(await f.epic()).toMatchObject({ status: "running", maxRunningTasks: 2 });
    expect(await f.tasks.list()).toMatchObject([{ continueUntilDone: true }]);
  });
  /** Lets an owner cancellation land after the caller read the epic and before `start` runs. */
  const cancelBeforeStart = (epics: HostEpics) => {
    const hooked = epics as unknown as { start(epic: unknown, now: number): Promise<unknown> };
    const start = hooked.start.bind(epics);
    return vi.spyOn(hooked, "start").mockImplementationOnce(async (epic, now) => {
      await epics.cancel("goal");
      return await start(epic, now);
    });
  };
  it("keeps a cancellation that lands after approval read the plan but before its tasks", async () => {
    const { epics, lead, plan, epic, tasks } = await setup();
    await plan(planReply([{ key: "one", project: lead.cwd }]), { approvePlan: true });
    const hook = cancelBeforeStart(epics);
    await epics.approve("goal");
    expect(hook).toHaveBeenCalledTimes(1);
    expect(await epic()).toMatchObject({ status: "cancelled", taskIds: [] });
    expect(await tasks.list()).toEqual([]);
  });
  it("keeps a cancellation that lands while the finished planner starts the plan", async () => {
    const { epics, lead, create, finish, epic, tasks } = await setup();
    const created = await create();
    const hook = cancelBeforeStart(epics);
    await finish(created.plannerSessionId!, planReply([{ key: "one", project: lead.cwd }]));
    expect(hook).toHaveBeenCalledTimes(1);
    expect(await epic()).toMatchObject({ status: "cancelled", taskIds: [] });
    expect(await tasks.list()).toEqual([]);
  });
  it.each([
    ["no plan at all", () => "I could not decide.", "has no ```json block"],
    ["invalid JSON", () => "```json\n{tasks: []}\n```", "The plan is not valid JSON"],
    ["no tasks", () => '```json\n{"tasks":[]}\n```', "The plan has no tasks."],
    [
      "a project not in the epic",
      () => planReply([{ key: "one", project: "/somewhere/else" }]),
      "Task “one” is for “/somewhere/else”, which is not one of this epic’s projects.",
    ],
    [
      "a dependency cycle",
      (cwd: string) =>
        planReply([
          { key: "a", project: cwd, dependsOn: ["b"] },
          { key: "b", project: cwd, dependsOn: ["a"] },
        ]),
      "The plan’s dependencies form a cycle: a → b → a.",
    ],
  ])("blocks an epic whose planner gave %s", async (_, reply, error) => {
    const { lead, plan, tasks } = await setup();
    const blocked = await plan(reply(lead.cwd));
    expect(blocked.status).toBe("blocked");
    expect(blocked.planError).toContain(error);
    expect(blocked.taskIds).toEqual([]);
    expect(await tasks.list()).toEqual([]);
  });
  it("reads a plan the planner wrote in plan mode or before its last message", async () => {
    const { lead, create, turnOf, settled, advance, epic } = await setup();
    const created = await create();
    const turn = turnOf(created.plannerSessionId!);
    turn.input.onEvent({
      type: "plan",
      text: planReply([{ key: "one", project: lead.cwd }]),
    });
    turn.input.onEvent({ type: "message.delta", text: "The plan is ready." });
    turn.input.onEvent({ type: "message.completed" });
    turn.finish();
    await settled(created.plannerSessionId!);
    await advance();
    expect(await epic()).toMatchObject({ status: "running" });
    expect((await epic()).plan!.tasks).toMatchObject([{ key: "one" }]);
    const split = await create({ id: "split" });
    const second = turnOf(split.plannerSessionId!);
    second.input.onEvent({
      type: "message.delta",
      text: planReply([{ key: "two", project: lead.cwd }]),
    });
    second.input.onEvent({ type: "message.completed" });
    second.input.onEvent({ type: "message.delta", text: "Done." });
    second.input.onEvent({ type: "message.completed" });
    second.finish();
    await settled(split.plannerSessionId!);
    await advance();
    expect((await epic("split")).plan!.tasks).toMatchObject([{ key: "two" }]);
  });
  it("blocks an epic whose planner run failed", async () => {
    const { create, turnOf, settled, advance, epic } = await setup();
    const created = await create();
    turnOf(created.plannerSessionId!).fail(new Error("Not signed in"));
    await settled(created.plannerSessionId!);
    await advance();
    expect(await epic()).toMatchObject({
      status: "blocked",
      planError: "The planner failed: Not signed in",
    });
  });
  it("repairs invalid plans in the existing conversation and inherits continuous execution", async () => {
    const { create, epic, finish, turns, lead, tasks } = await setup();
    const created = await create({ continueUntilDone: true });
    await finish(created.plannerSessionId!, "The plan is ready, without JSON.");
    expect(await epic()).toMatchObject({
      status: "planning",
      plannerSessionId: created.plannerSessionId,
      plannerRepairAttempts: 1,
    });
    expect(turns.at(-1)!.input.text).toContain("has no ```json block");
    expect(await tasks.list()).toEqual([]);
    await finish(created.plannerSessionId!, planReply([{ key: "one", project: lead.cwd }]));
    expect((await epic()).status).toBe("running");
    expect((await tasks.list())[0]).toMatchObject({ continueUntilDone: true, status: "running" });
  });
  it("bounds planner format repairs and resets their budget when the owner replans", async () => {
    const { create, epic, finish, turns, epics } = await setup();
    const created = await create({ continueUntilDone: true });
    for (let attempt = 1; attempt <= 2; attempt++) {
      await finish(created.plannerSessionId!, "No JSON plan.");
      expect(await epic()).toMatchObject({ status: "planning", plannerRepairAttempts: attempt });
    }
    await finish(created.plannerSessionId!, "Still no JSON plan.");
    expect((await epic()).status).toBe("blocked");
    expect(turns).toHaveLength(3);
    const replanned = await epics.replan("goal", "Use one concrete task.");
    expect(replanned.plannerRepairAttempts).toBeUndefined();
    expect(replanned.plannerRecoveryPending).toBeUndefined();
  });
  it("resumes only a trusted planner interruption and waits for available daily time", async () => {
    const { create, epic, turns, turnOf, settled, store, tasks, advance, clock } = await setup();
    const created = await create({ continueUntilDone: true });
    const sessionId = created.plannerSessionId!;
    turnOf(sessionId).finish();
    await settled(sessionId);
    const session = await store.session(sessionId);
    await store.save(
      {
        ...session,
        revision: session.revision + 1,
        status: "interrupted",
        session: {
          ...session.session,
          blocks: [
            ...session.session.blocks,
            {
              id: "host-stop",
              role: "system",
              text: "Host restarted. This turn was interrupted; inspect its work before continuing.",
            },
          ],
        },
      },
      { type: "interrupted" },
    );
    await tasks.limits.save({ dailyAgentMinutes: 1 });
    await tasks.limits.record(clock.now - 2 * MINUTE, clock.now);
    await advance();
    expect(await epic()).toMatchObject({
      status: "planning",
      plannerRecoveryPending: true,
      plannerSessionId: sessionId,
    });
    expect(turns).toHaveLength(1);
    await tasks.limits.save({ dailyAgentMinutes: 0 });
    await advance();
    expect(await epic()).toMatchObject({ status: "planning", plannerSessionId: sessionId });
    expect((await epic()).plannerRecoveryPending).toBeUndefined();
    expect((await epic()).plannerRepairAttempts).toBe(0);
    expect(turns).toHaveLength(2);
    expect(turns.at(-1)!.input.text).toContain("existing read-only planning conversation");
  });
  it("never revives an owner stop or an untrusted interrupted planner", async () => {
    const { create, epic, turnOf, settled, store, advance, turns, engine } = await setup();
    const stopped = await create({ continueUntilDone: true });
    await engine.command({
      type: "cancel",
      commandId: "stop-planner",
      sessionId: stopped.plannerSessionId!,
      runId: stopped.plannerRunId,
    });
    await settled(stopped.plannerSessionId!);
    await advance();
    expect(await epic()).toMatchObject({ status: "blocked", planError: "Stopped by you." });
    const broken = await create({ id: "broken", continueUntilDone: true });
    turnOf(broken.plannerSessionId!).finish();
    await settled(broken.plannerSessionId!);
    const session = await store.session(broken.plannerSessionId!);
    await store.save(
      {
        ...session,
        revision: session.revision + 1,
        status: "interrupted",
        session: {
          ...session.session,
          blocks: [
            ...session.session.blocks,
            { id: "write-failure", role: "system", text: "Session persistence failed." },
          ],
        },
      },
      { type: "interrupted" },
    );
    await advance();
    expect((await epic("broken")).status).toBe("blocked");
    expect(turns).toHaveLength(2);
  });
  it("plans again with the owner's feedback", async () => {
    const { epics, lead, plan, epic, turns, finish, providersStarted } = await setup();
    const blocked = await plan("No plan, sorry.");
    expect(blocked.status).toBe("blocked");
    const again = await epics.replan("goal", "  Split the work by folder.  ");
    expect(again).toMatchObject({
      status: "planning",
      feedback: "Split the work by folder.",
    });
    expect(again.planError).toBeUndefined();
    expect(again.plannerSessionId).not.toBe(blocked.plannerSessionId);
    // Replanning captures another real checkpoint before provider.send. Wait
    // for that run's provider readiness, as create() and task ticks already do.
    await providersStarted();
    expect(turns).toHaveLength(2);
    expect(turns[1].input.text).toContain(
      "The owner's feedback on an earlier plan:\nSplit the work by folder.",
    );
    await finish(again.plannerSessionId!, planReply([{ key: "one", project: lead.cwd }]));
    expect((await epic()).status).toBe("running");
    await expect((async () => await epics.replan("goal"))()).rejects.toThrow(
      "Only an epic whose plan was not started can be planned again.",
    );
  });
  it("rejects a reviewed replan when configuration changes before planning admission", async () => {
    const { epics, plan, epic, store, turns } = await setup();
    const reviewed = await plan("No plan, sorry.");
    const before = turns.length;
    const transaction = store.transaction.bind(store);
    vi.spyOn(store, "transaction").mockImplementationOnce(async (operation) => {
      const current = await epic("goal");
      await store.db
        .prepare("UPDATE goals SET value=? WHERE id=?")
        .run(JSON.stringify({ ...current, prompt: "Concurrent owner instructions" }), "goal");
      return transaction(operation);
    });
    await expect(epics.replan("goal", "Retry planning", reviewed)).rejects.toThrow(
      "planning admission",
    );
    expect(turns).toHaveLength(before);
    expect(await epic("goal")).toMatchObject({
      status: "blocked",
      prompt: "Concurrent owner instructions",
    });
  });
  it("admits only one concurrent epic creation for the same ID", async () => {
    const { epics, input, turns, providersStarted } = await setup();
    const results = await Promise.allSettled([
      epics.create(input({ expectedAbsent: true, prompt: "First owner request" })),
      epics.create(input({ expectedAbsent: true, prompt: "Second owner request" })),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected && rejected.reason).toMatchObject({ message: "This epic already exists." });
    await providersStarted();
    expect(turns).toHaveLength(1);
  });
  it("starts a reviewed replan and preserves its admission through provider dispatch", async () => {
    const { epics, plan, turns, providersStarted } = await setup();
    const reviewed = await plan("No plan, sorry.");
    const again = await epics.replan("goal", "Retry planning", reviewed);
    await providersStarted();
    expect(again.status).toBe("planning");
    expect(turns).toHaveLength(2);
    expect(turns[1].input.text).toContain("Retry planning");
  });
  it("retains cancellation during reviewed replan preparation without provider dispatch", async () => {
    const { epics, plan, epic, engine, turns } = await setup();
    const reviewed = await plan("No plan, sorry.");
    const before = turns.length;
    const updateSession = engine.updateSession.bind(engine);
    vi.spyOn(engine, "updateSession").mockImplementationOnce(async (...args) => {
      const result = await updateSession(...args);
      await epics.cancel("goal");
      return result;
    });
    await expect(epics.replan("goal", "Retry planning", reviewed)).rejects.toThrow(
      "planning admission",
    );
    expect(turns).toHaveLength(before);
    expect((await epic("goal")).status).toBe("cancelled");
  });
  it.each([false, true])(
    "retires only the accepted planner when epic cancellation races final persistence (receipt fails: %s)",
    async (receiptFails) => {
      const { epics, plan, epic, engine, store } = await setup();
      const reviewed = await plan("No plan, sorry.");
      if (receiptFails) {
        const query = store.db.query.bind(store.db);
        vi.spyOn(store.db, "query").mockImplementation(async (...args) => {
          if (args[0] === "run" && String(args[2][0]).startsWith("goal-planner-retirement:"))
            throw new Error("Injected receipt storage failure");
          return query(...args);
        });
      }
      const command = engine.command.bind(engine);
      let accepted: { sessionId: string; runId?: string } | undefined;
      const observed = vi.spyOn(engine, "command").mockImplementation(async (raw) => {
        const result = await command(raw);
        if (!accepted && (raw as { type?: string }).type === "send") {
          accepted = result;
          await epics.cancel("goal");
        }
        return result;
      });
      await expect(epics.replan("goal", "Retry planning", reviewed)).rejects.toThrow(
        receiptFails ? "not persisted" : "retirement receipt",
      );
      expect(accepted?.runId).toBeTruthy();
      expect(observed).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "cancel",
          sessionId: accepted!.sessionId,
          runId: accepted!.runId,
        }),
      );
      expect((await epic("goal")).status).toBe("cancelled");
      const row = await store.db
        .prepare("SELECT value FROM metadata WHERE key=?")
        .get(`goal-planner-retirement:goal:${accepted!.runId}`);
      if (receiptFails) expect(row).toBeUndefined();
      else {
        expect(JSON.parse(String(row?.value)).cleanupError).toBeUndefined();
        expect(JSON.parse(String(row?.value))).toMatchObject({
          state: expect.stringMatching(/^(cancellation-requested|retired)$/),
          sessionId: accepted!.sessionId,
          runId: accepted!.runId,
        });
      }
    },
  );
  it("rejects an epic for a project this machine does not have", async () => {
    const { epics, input, lead } = await setup();
    await expect(
      (async () => await epics.create(input({ projectIds: [lead.id, "missing"] })))(),
    ).rejects.toThrow("Project is not registered on this machine");
    await expect(
      (async () => await epics.create(input({ leadProjectId: "other" })))(),
    ).rejects.toThrow("The lead project must be one of the epic’s projects.");
    expect(await epics.list()).toEqual([]);
  });
});
describe("epic tasks", () => {
  it(
    "starts a dependent task once its dependency is merged, from the merged HEAD",
    async () => {
      const { epics, lead, addRepo, plan, planned, tasks, turns, turnOf, finish, approve } =
        await setup();
      const repo = await addRepo("repo");
      await plan(
        planReply([
          { key: "a", project: repo.cwd },
          { key: "b", project: repo.cwd, dependsOn: ["a"] },
        ]),
        { projectIds: [lead.id, repo.id] },
      );
      let { a, b } = await planned();
      expect(a.status).toBe("running");
      expect(b.status).toBe("queued");
      expect(turns).toHaveLength(2);
      writeFileSync(join(turnOf(a.sessionId!).input.cwd, "from-a.txt"), "A\n");
      await finish(a.sessionId!);
      ({ a, b } = await planned());
      expect(a.status).toBe("review");
      // Still waiting: review is not done.
      expect(b.status).toBe("queued");
      await expect(tasks.move(a.id, "done")).rejects.toThrow(
        "Task completion does not authorize delivery",
      );
      expect((await planned()).b.status).toBe("queued");
      await approve(a.id);
      await tasks.tick();
      await vi.waitFor(() => expect(turns).toHaveLength(3));
      ({ b } = await planned());
      expect(b.status).toBe("running");
      expect(b.baseCommit).toBe(git(repo.cwd, "rev-parse", "HEAD"));
      expect(existsSync(join(b.worktreeCwd!, "from-a.txt"))).toBe(true);
      expect((await epics.list())[0].status).toBe("running");
    },
    // Real Git setup, two worktrees and owner-approved delivery can exceed 5s on CI.
    60000,
  );
  it("keeps dependents queued behind a blocked task and blocks the epic", async () => {
    const { lead, addProject, plan, planned, tasks, turnOf, settled, advance, epic, turns } =
      await setup();
    const api = await addProject("api");
    await plan(
      planReply([
        { key: "a", project: api.cwd },
        { key: "b", project: lead.cwd, dependsOn: ["a"] },
        { key: "c", project: lead.cwd, dependsOn: ["b"] },
      ]),
      { projectIds: [lead.id, api.id] },
    );
    let { a, b, c } = await planned();
    turnOf(a.sessionId!).fail(new Error("Not signed in"));
    await settled(a.sessionId!);
    await advance();
    ({ a, b, c } = await planned());
    expect(a.status).toBe("blocked");
    expect(b.status).toBe("queued");
    expect(c.status).toBe("queued");
    expect(await epic()).toMatchObject({
      status: "blocked",
      error: "1 of 3 tasks blocked: Do a",
    });
    // Retrying the blocked task takes the epic up again.
    await tasks.move(a.id, "queued");
    await tasks.tick();
    expect((await epic()).status).toBe("running");
    expect((await epic()).error).toBeUndefined();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect((await planned()).a.status).toBe("running");
  });
  it.each([false, true])(
    "recovers legacy review failures only for active epics (cancelled: %s)",
    async (cancelled) => {
      const { lead, plan, planned, finish, store, epics, epic, tasks } = await setup();
      await plan(
        planReply([
          { key: "a", project: lead.cwd },
          { key: "b", project: lead.cwd, dependsOn: ["a"] },
        ]),
        { verifyDefaults: { review: true } },
      );
      await finish((await planned()).a.sessionId!);
      const reviewing = (await planned()).a;
      // Simulate a persisted failure from a host predating automatic correction.
      // Current hosts still block an explicit recheck (reviewOnly) on FAIL.
      await store.db
        .prepare("UPDATE tasks SET value=? WHERE id=?")
        .run(
          JSON.stringify({ ...reviewing, epicId: undefined, source: undefined, reviewOnly: true }),
          reviewing.id,
        );
      await finish(reviewing.reviewer!.sessionId!, "VERDICT: FAIL - Friday is missing.");
      const failed = (await tasks.get(reviewing.id))!;
      const legacy = {
        ...failed,
        epicId: "goal",
        reviewOnly: undefined,
        stop: buildTaskStop(
          {
            code: "run_failed",
            phase: "review",
            message: failed.error ?? "Review failed.",
            nextAction: "takeover",
          },
          1,
        ),
      };
      if (cancelled) await epics.cancel("goal");
      await store.db
        .prepare("UPDATE tasks SET value=? WHERE id=?")
        .run(JSON.stringify(legacy), legacy.id);
      await tasks.tick();
      // Takeover starts after epic reconciliation, so the next tick observes it.
      if (!cancelled) await tasks.tick();
      expect((await epic()).status).toBe(cancelled ? "cancelled" : "running");
      const recovered = (await planned()).a;
      expect(
        recovered.status,
        JSON.stringify({ error: recovered.error, stop: recovered.stop }),
      ).toBe(cancelled ? "blocked" : "running");
      if (!cancelled) expect((await planned()).a.blockedTakeover).toBeDefined();
      expect((await planned()).b.status).toBe(cancelled ? "blocked" : "queued");
    },
  );
  it("is done once every task is done", async () => {
    const { lead, addProject, plan, planned, finish, epic, advance, approve } = await setup();
    const api = await addProject("api");
    await plan(
      planReply([
        { key: "a", project: api.cwd },
        { key: "b", project: lead.cwd },
      ]),
      { projectIds: [lead.id, api.id] },
    );
    let { a, b } = await planned();
    await finish(a.sessionId!);
    await finish(b.sessionId!);
    ({ a, b } = await planned());
    expect([a.status, b.status]).toEqual(["review", "review"]);
    await approve(a.id);
    await advance();
    expect((await epic()).status).toBe("running");
    await approve(b.id);
    await advance();
    expect((await epic()).status).toBe("done");
  });
  it("runs tasks of different projects at once, within the machine's cap", async () => {
    const { lead, addProject, plan, planned, turns } = await setup();
    const one = await addProject("one");
    const two = await addProject("two");
    await plan(
      planReply([
        { key: "a", project: lead.cwd },
        { key: "b", project: one.cwd },
        { key: "c", project: two.cwd },
      ]),
      { projectIds: [lead.id, one.id, two.id] },
    );
    const statuses = Object.values(await planned()).map((entry) => entry.status);
    expect(statuses.filter((status) => status === "running")).toHaveLength(2);
    expect(statuses.filter((status) => status === "queued")).toHaveLength(1);
    // The planner, and two tasks.
    expect(turns).toHaveLength(3);
  });
  it("cancels an epic: stops its running tasks and blocks its queued ones", async () => {
    const { epics, lead, addRepo, plan, planned, provider, epic, advance } = await setup();
    const repo = await addRepo("repo");
    await plan(
      planReply([
        { key: "a", project: repo.cwd },
        { key: "b", project: repo.cwd, dependsOn: ["a"] },
      ]),
      { projectIds: [lead.id, repo.id] },
    );
    const before = (await planned()).a;
    const cancelled = await epics.cancel("goal");
    expect(cancelled.status).toBe("cancelled");
    expect(provider.cancel).toHaveBeenCalledTimes(1);
    await advance();
    const { a, b } = await planned();
    expect(a).toMatchObject({ status: "blocked", error: "Stopped by you." });
    expect(b).toMatchObject({ status: "blocked", error: "Epic cancelled" });
    expect((await epic()).status).toBe("cancelled");
    // The branch stays.
    expect(git(repo.cwd, "branch", "--list", before.branch!)).toContain(before.branch);
    await expect(epics.cancel("goal")).rejects.toThrow("This epic is already cancelled.");
  });
  it("records an epic task that could not be stopped and stops it on a second cancel", async () => {
    const { epics, lead, plan, planned, tasks } = await setup();
    await plan(
      planReply([
        { key: "a", project: lead.cwd },
        { key: "b", project: lead.cwd, dependsOn: ["a"] },
      ]),
    );
    const { a } = await planned();
    expect(a.status).toBe("running");
    const cancelTask = tasks.cancel.bind(tasks);
    const spy = vi.spyOn(tasks, "cancel").mockImplementation(async (id, ...rest) => {
      if (id === a.id) throw new Error("Injected stop failure");
      return await cancelTask(id, ...rest);
    });
    const cancelled = await epics.cancel("goal");
    expect(cancelled).toMatchObject({ status: "cancelled", unstoppedTaskIds: [a.id] });
    expect((await tasks.get(a.id))?.status).toBe("running");
    spy.mockRestore();
    const retried = await epics.cancel("goal");
    expect(retried.status).toBe("cancelled");
    expect(retried.unstoppedTaskIds).toBeUndefined();
    expect((await tasks.get(a.id))?.status).toBe("blocked");
    await expect(epics.cancel("goal")).rejects.toThrow("This epic is already cancelled.");
  });
  it("does not report an epic task whose stop threw after it already stopped", async () => {
    const { epics, lead, plan, planned, tasks } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]));
    const { a } = await planned();
    const cancelTask = tasks.cancel.bind(tasks);
    vi.spyOn(tasks, "cancel").mockImplementation(async (id, ...rest) => {
      await cancelTask(id, ...rest);
      throw new Error("Injected late failure");
    });
    const cancelled = await epics.cancel("goal");
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.unstoppedTaskIds).toBeUndefined();
    expect((await tasks.get(a.id))?.status).toBe("blocked");
  });
  it("cancels an epic while it is planning", async () => {
    const { epics, create, provider, settled, advance, epic } = await setup();
    const created = await create();
    await epics.cancel("goal");
    expect(provider.cancel).toHaveBeenCalledTimes(1);
    await settled(created.plannerSessionId!);
    await advance();
    expect((await epic()).status).toBe("cancelled");
  });
  it("cancels an epic's registered verification job through the normal task Stop path", async () => {
    const { epics, tasks, lead, plan, planned, turnOf, settled, turns } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]), {
      verifyDefaults: {
        review: false,
        verifyCommand: { [lead.id]: 'node -e "setTimeout(() => {}, 1000)"' },
      },
    });
    const running = (await planned()).a;
    turnOf(running.sessionId!).finish();
    await settled(running.sessionId!);
    await tasks.tick();
    expect((await tasks.get(running.id))?.status).toBe("verifying");
    const cancelled = await epics.cancel("goal");
    expect(cancelled.status).toBe("cancelled");
    // The verification job stops through the task Stop path, which may land after cancel returns.
    // Under CI load the Stop can take longer than the default one-second wait.
    await vi.waitFor(
      async () =>
        expect(await tasks.get(running.id)).toMatchObject({
          status: "blocked",
          error: "Stopped by you.",
        }),
      { timeout: 10_000 },
    );
    await tasks.idle();
    expect((await tasks.get(running.id))?.status).toBe("blocked");
    expect(turns).toHaveLength(2);
  });
  it("keeps a Stop that lands while the verification saves its branch finalization", async () => {
    const { epics, tasks, lead, plan, planned, turnOf, settled, store } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]));
    const running = (await planned()).a;
    const internals = tasks as unknown as {
      requireFinalized(task: unknown, cwd: string): Promise<void>;
      find(id: string): Promise<unknown>;
    };
    const finalize = internals.requireFinalized.bind(tasks);
    const find = internals.find.bind(tasks);
    let stop: Promise<unknown> | undefined;
    vi.spyOn(internals, "requireFinalized").mockImplementation(async (task, cwd) => {
      vi.spyOn(internals, "find").mockImplementation(async (id) => {
        const row = await find(id);
        if (!stop) {
          // The Stop starts between the finalization's read of the task and its write.
          stop = store.db.outsideScope(() => epics.cancel("goal"));
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        return row;
      });
      try {
        await finalize(task, cwd);
      } finally {
        // Otherwise a busy machine finishes the verification before the Stop reaches the task.
        await stop;
      }
    });
    turnOf(running.sessionId!).finish();
    await settled(running.sessionId!);
    await tasks.tick();
    await vi.waitFor(() => expect(stop).toBeDefined(), { timeout: 10_000 });
    await stop;
    await tasks.idle();
    expect(await tasks.get(running.id)).toMatchObject({
      status: "blocked",
      error: "Stopped by you.",
    });
  });
  it("keeps a Stop that lands after the verification last read its task", async () => {
    const { epics, tasks, lead, plan, planned, turnOf, settled } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]), { verifyDefaults: { review: false } });
    const running = (await planned()).a;
    const internals = tasks as unknown as { enterReview(task: unknown): Promise<unknown> };
    const enterReview = internals.enterReview.bind(tasks);
    const entering = vi.spyOn(internals, "enterReview").mockImplementation(async (task) => {
      await epics.cancel("goal");
      return await enterReview(task);
    });
    turnOf(running.sessionId!).finish();
    await settled(running.sessionId!);
    await tasks.tick();
    await vi.waitFor(() => expect(entering).toHaveBeenCalled(), { timeout: 10_000 });
    await tasks.idle();
    expect(await tasks.get(running.id)).toMatchObject({
      status: "blocked",
      error: "Stopped by you.",
    });
  });
  it("deletes an epic with nothing running, leaving its tasks unless told", async () => {
    const { epics, lead, plan, planned, tasks } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]), {
      approvePlan: false,
    });
    await expect(epics.delete("goal")).rejects.toThrow(
      "Stop this epic’s running tasks before deleting it.",
    );
    await tasks.move((await planned()).a.id, "blocked");
    await epics.delete("goal");
    expect(await epics.list()).toEqual([]);
    // The kept task no longer points at the deleted epic, so the board shows it as its own row.
    expect((await tasks.list()).map((entry) => entry.epicId)).toEqual([undefined]);
    // Deleting tasks with unmerged isolated work is protected. Exercise the
    // allowed direct-checkout case here; branch protection has its own checks.
    await plan(planReply([{ key: "b", project: lead.cwd }]), { id: "other", isolate: false });
    const other = (await planned("other")).b;
    await tasks.move(other.id, "blocked");
    await epics.delete("other", true);
    expect((await tasks.list()).map((entry) => entry.id)).not.toContain(other.id);
  });
  it("closes the Assistant job of a deleted assistant epic so it cannot be orphaned", async () => {
    const { epics, lead, plan, planned, tasks, store } = await setup();
    await plan(planReply([{ key: "a", project: lead.cwd }]), {
      id: "assistant-j1",
      approvePlan: false,
    });
    await tasks.move((await planned("assistant-j1")).a.id, "blocked");
    // The job table belongs to the Assistant service; this fixture writes its row directly.
    await store.db.exec(`CREATE TABLE IF NOT EXISTS assistant_jobs (
      id TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, deleted_at INTEGER, request_key TEXT UNIQUE)`);
    const job = { id: "j1", version: 3, updatedAt: 1, status: "running", epicId: "assistant-j1" };
    await store.db
      .prepare("INSERT INTO assistant_jobs(id,value,version,updated_at) VALUES(?,?,?,?)")
      .run("j1", JSON.stringify(job), 3, 1);
    await epics.delete("assistant-j1");
    const row = (await store.db.prepare("SELECT value,version FROM assistant_jobs").get())!;
    expect(row.version).toBe(4);
    expect(JSON.parse(row.value)).toMatchObject({
      status: "cancelled",
      summary: "Epic deleted by owner.",
      version: 4,
    });
  });
});
describe("an epic saved with other work", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const started = (f: Fixture, count = 1) =>
    vi.waitFor(() => expect(f.turns).toHaveLength(count), { timeout: 30000 });
  /** Cancels the epic right after the engine accepts its next turn, before the epic saves it. */
  const cancelAfterNextSend = (f: Fixture) => {
    const command = f.engine.command.bind(f.engine);
    let accepted: { sessionId: string; runId?: string } | undefined;
    vi.spyOn(f.engine, "command").mockImplementation(async (raw) => {
      const result = await command(raw);
      if (!accepted && (raw as { type?: string }).type === "send") {
        accepted = result;
        await f.epics.cancel("goal");
      }
      return result;
    });
    return async () => {
      await vi.waitFor(() => expect(accepted?.runId).toBeTruthy(), { timeout: 30000 });
      await vi.waitFor(
        async () => expect((await f.store.session(accepted!.sessionId)).status).not.toBe("running"),
        { timeout: 30000 },
      );
      await f.tasks.tick();
      expect(await f.epic()).toMatchObject({ status: "cancelled", taskIds: [] });
    };
  };
  const interrupt = async (f: Fixture, sessionId: string) => {
    f.turnOf(sessionId).finish();
    await f.settled(sessionId);
    const value = await f.store.session(sessionId);
    const text = "Host restarted. This turn was interrupted; inspect its work before continuing.";
    await f.store.save(
      {
        ...value,
        revision: value.revision + 1,
        status: "interrupted",
        session: {
          ...value.session,
          blocks: [...value.session.blocks, { id: "host-stop", role: "system", text }],
        },
      },
      { type: "interrupted" },
    );
  };

  it("is saved only with that work, and plans once after the commit", async () => {
    const f = await setup();
    await expect(
      f.store.transaction(async () => {
        await f.epics.admit(f.input());
        throw new Error("The receipt was not saved");
      }),
    ).rejects.toThrow("The receipt was not saved");
    await f.tasks.tick();
    expect(await f.epic()).toBeUndefined();

    await f.store.transaction(async () => {
      expect(await f.epics.admit(f.input())).toMatchObject({ status: "planning", taskIds: [] });
      expect(await f.store.sessions()).toEqual([]);
    });
    await started(f);
    await f.tasks.tick();
    expect(f.turns).toHaveLength(1);
    expect(await f.store.sessions()).toHaveLength(1);
    await expect(f.epics.admit(f.input())).rejects.toThrow("This epic already exists.");
  });
  it("plans after a restart when the Host stopped right after the commit", async () => {
    const f = await setup();
    const wake = vi.mocked(f.tasks.tick).mockResolvedValueOnce(undefined);
    await f.epics.admit(f.input());
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
    expect(f.turns).toHaveLength(0);
    await f.tasks.tick();
    await started(f);
  });
  it("does not take the admission of the request that created it", async () => {
    const f = await setup();
    let open = true;
    const check = async () => {
      if (!open) throw new Error("That request is over");
    };
    await f.engine.withCommandAdmission({ check }, async () => {
      await f.epics.admit(f.input());
      open = false;
    });
    await started(f);
    expect((await f.epic()).status).toBe("planning");
  });
  it("starts no planner when it is cancelled first, or while the planner is prepared", async () => {
    const f = await setup();
    vi.mocked(f.tasks.tick).mockResolvedValueOnce(undefined);
    await f.epics.admit(f.input());
    await f.epics.cancel("goal");
    await f.tasks.tick();
    expect(await f.store.sessions()).toEqual([]);

    const updateSession = f.engine.updateSession.bind(f.engine);
    const prepared = vi.spyOn(f.engine, "updateSession").mockImplementationOnce(async (...args) => {
      const result = await updateSession(...args);
      await f.epics.cancel("second");
      return result;
    });
    await f.epics.admit(f.input({ id: "second" }));
    await vi.waitFor(() => expect(prepared).toHaveBeenCalled(), { timeout: 30000 });
    await f.tasks.tick();
    expect(await f.epic("second")).toMatchObject({ status: "cancelled" });
    expect(f.turns).toHaveLength(0);
  });
  it("stops a planner that started while it was cancelled", async () => {
    const f = await setup();
    const stopped = cancelAfterNextSend(f);
    await f.epics.admit(f.input());
    await stopped();
  });
  it("stops a resumed planner that started while it was cancelled", async () => {
    const f = await setup();
    const created = await f.create();
    await interrupt(f, created.plannerSessionId!);
    const stopped = cancelAfterNextSend(f);
    f.clock.now += MINUTE;
    await f.tasks.tick();
    await stopped();
  });
});
describe("epic merging and work limits", () => {
  it("delivers the same uploaded image to the planner, workers and acceptance reviewer", async () => {
    const f = await setup();
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const bytes = Buffer.from(data, "base64");
    const image = {
      id: "71043398-eb4f-4486-96d0-13b9de4dcda2",
      name: "target.png",
      kind: "image",
      mimeType: "image/png",
      size: bytes.length,
    };
    await writeAttachmentChunk(f.store, { id: image.id, offset: 0, size: image.size, data });
    // Single-task plans skip the final review.
    await f.plan(
      planReply([
        { key: "one", project: f.lead.cwd },
        { key: "two", project: f.lead.cwd, dependsOn: ["one"] },
      ]),
      { attachments: [image], isolate: false, finalReview: true },
    );
    for (const key of ["one", "two"]) {
      const task = (await f.planned())[key];
      expect(task.attachments).toEqual([image]);
      await f.finish(task.sessionId!, "Completed");
      await f.advance();
    }
    expect(await f.epic()).toMatchObject({ finalAcceptance: { status: "running" } });
    expect(f.turns).toHaveLength(4);
    for (const { input } of f.turns) {
      expect(input.attachments).toMatchObject([image]);
      expect(readFileSync(input.attachments![0].path!)).toEqual(bytes);
    }
  });
  it("defaults newly planned epic tasks to the current checkout", async () => {
    const f = await setup();
    await f.plan(planReply([{ key: "one", project: f.lead.cwd }]), { isolate: undefined });
    const task = (await f.planned()).one;
    expect(task).toMatchObject({ isolate: false, status: "running" });
    expect(task.workspaceId).toBeUndefined();
    expect(task.branch).toBeUndefined();
  });
  it("runs direct epic tasks concurrently, preserves dirty work and releases dependencies", async () => {
    const { plan, planned, addRepo, finish, epic, advance } = await setup();
    const repo = await addRepo("direct");
    const head = git(repo.cwd, "rev-parse", "HEAD");
    writeFileSync(join(repo.cwd, "file.txt"), "owner changes\n");
    await plan(
      planReply([
        { key: "one", project: repo.cwd },
        { key: "two", project: repo.cwd },
        { key: "final", project: repo.cwd, dependsOn: ["one", "two"] },
      ]),
      {
        projectIds: [repo.id],
        leadProjectId: repo.id,
        isolate: false,
        autoMerge: true,
        maxRunningTasks: 4,
        workspaces: { [repo.id]: { checkoutCwd: repo.cwd, baseBranch: "main" } },
      },
    );
    expect((await planned()).one).toMatchObject({ isolate: false, status: "running" });
    expect((await planned()).one.branch).toBeUndefined();
    expect((await planned()).one.autoMerge).toBeUndefined();
    expect((await planned()).two.status).toBe("running");
    writeFileSync(join(repo.cwd, "result.txt"), "first task\n");
    await finish((await planned()).one.sessionId!);
    await advance();
    expect((await planned()).one.status).toBe("done");
    expect((await planned()).two.status).toBe("running");
    expect((await planned()).final.status).toBe("queued");
    await finish((await planned()).two.sessionId!);
    await advance();
    expect((await planned()).final.status).toBe("running");
    await finish((await planned()).final.sessionId!);
    await advance();
    expect((await epic()).status).toBe("done");
    expect(git(repo.cwd, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(join(repo.cwd, "file.txt"), "utf8")).toBe("owner changes\n");
    expect(readFileSync(join(repo.cwd, "result.txt"), "utf8")).toBe("first task\n");
  });
  it("suspends the epic automatic merge preference for planned tasks", async () => {
    const { plan, planned, lead } = await setup();
    await plan(planReply([{ key: "one", project: lead.cwd }]), {
      autoMerge: true,
    });
    expect((await planned()).one.autoMerge).not.toBe(true);
  });
  it("leaves autoMerge off by default", async () => {
    const { plan, planned, lead } = await setup();
    await plan(planReply([{ key: "one", project: lead.cwd }]));
    expect((await planned()).one.autoMerge).toBeUndefined();
  });
  it("counts the planner toward the day", async () => {
    const { plan, tasks, lead } = await setup();
    await plan(planReply([{ key: "one", project: lead.cwd }]));
    expect(await tasks.limits.usedMinutes()).toBeGreaterThan(0);
  });
  it("waits to plan while the day is used up, then plans tomorrow", async () => {
    const { epics, epic, tasks, turns, clock, input } = await setup();
    await tasks.limits.save({ dailyAgentMinutes: 1 });
    await tasks.limits.record(clock.now - 2 * MINUTE, clock.now);
    const created = await epics.create(input());
    expect(created).toMatchObject({ status: "planning" });
    expect(created.plannerSessionId).toBeUndefined();
    clock.now += MINUTE;
    await tasks.tick();
    expect(turns).toHaveLength(0);
    expect(await epic()).toMatchObject({ status: "planning" });
    clock.now += 24 * 60 * MINUTE;
    await tasks.tick();
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect((await epic()).plannerSessionId).toBeDefined();
  });
});
