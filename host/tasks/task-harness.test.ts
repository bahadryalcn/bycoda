import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { HostTasks } from "./service";
import { finishedRunElapsed } from "../execution/run-duration";
import { taskPreflightResourceKey } from "../../src/features/tasks/model/taskPreflight";
import * as time from "../../src/shared/lib/time/timestamps";
import * as shell from "../execution/shell";
import type { TaskContext } from "./context";
if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.restoreAllMocks();
  }
});
async function setup() {
  const fixture = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-harness-")));
  const directory = join(fixture, "workspace");
  mkdirSync(directory);
  const clock = { now: new Date("2026-10-24T12:00:00").getTime() };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  vi.spyOn(time, "monotonicNow").mockImplementation(() => clock.now);
  const store = new HostStore(join(fixture, "host.db"));
  const project = await store.addProject(directory, "Harness fixture");
  const turns: Array<{
    input: SendTurnInput;
    finish: () => void;
    fail: (error: Error) => void;
  }> = [];
  const provider: HostProvider = {
    send: vi.fn(
      (input) =>
        new Promise<void>((finish, fail) => {
          turns.push({ input, finish, fail });
        }),
    ),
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
  const tasks = new HostTasks(store, engine, () => clock.now);
  const input = (overrides: Record<string, unknown> = {}) => ({
    id: "harness-task",
    title: "Prepare the checked report",
    prompt: "Prepare the requested report",
    projectId: project.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    isolate: false,
    review: false,
    ...overrides,
  });
  const task = async () => (await tasks.get("harness-task"))!;
  const tick = async () => {
    await tasks.tick();
    await tasks.idle();
  };
  const start = async (overrides: Record<string, unknown> = {}) => {
    await tasks.save(input(overrides));
    clock.now += 1;
    await tick();
    if ((await task()).status === "running")
      await vi.waitFor(() => expect(turns).toHaveLength(1), { timeout: 10000 });
    return await task();
  };
  const finish = async (reply = "Prepared the report") => {
    const turn = turns.at(-1)!;
    const runId = (await store.session(turn.input.sessionId)).runId!;
    turn.input.onEvent({ type: "message.delta", text: reply });
    turn.input.onEvent({ type: "message.completed" });
    turn.finish();
    await vi.waitFor(
      async () => expect((await store.session(turn.input.sessionId)).status).toBe("idle"),
      {
        timeout: 10000,
      },
    );
    await vi.waitFor(async () => {
      expect(await finishedRunElapsed(store, turn.input.sessionId, runId)).not.toBeNull();
    });
    clock.now += 1;
    await tick();
  };
  cleanups.push(async () => {
    for (const turn of turns) turn.finish();
    await engine.close();
    await tasks.idle();
    await store.close();
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    directory,
    store,
    project,
    clock,
    turns,
    provider,
    engine,
    tasks,
    input,
    task,
    tick,
    start,
    finish,
  };
}
it("continues an accepted task after its originating project permit closes", async () => {
  const s = await setup();
  await s.tasks.save(s.input({ status: "todo" }));
  const gate = Promise.withResolvers<void>();
  const tick = s.tasks.tick.bind(s.tasks);
  const delayed = vi.spyOn(s.tasks, "tick").mockImplementationOnce(async () => {
    await gate.promise;
    return tick();
  });
  let permit = true;
  const accepted = await s.store.db.withAuthorization(
    async () => permit,
    () => s.tasks.startTask("harness-task"),
  );
  expect(accepted.status).toBe("queued");
  expect(s.turns).toHaveLength(0);
  permit = false;
  gate.resolve();
  await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
  const current = await s.task();
  expect(current.status).toBe("running");
  expect(current.runId).toBeTruthy();
  expect(current.model).toBe("claude:test");
  delayed.mockRestore();
});
it("does not schedule a task when its enclosing acceptance transaction rolls back", async () => {
  const s = await setup();
  await s.tasks.save(s.input({ status: "todo" }));
  const tick = vi.spyOn(s.tasks, "tick");
  await expect(
    s.store.transaction(async () => {
      await s.tasks.startTask("harness-task");
      throw new Error("rollback fixture");
    }),
  ).rejects.toThrow("rollback fixture");
  expect(tick).not.toHaveBeenCalled();
  expect((await s.task()).status).toBe("todo");
  expect(s.turns).toHaveLength(0);
  tick.mockRestore();
});
it("schedules an accepted retry after its originating project permit closes", async () => {
  const s = await setup();
  await s.tasks.save(s.input({ status: "todo" }));
  await s.store.db
    .prepare(
      "UPDATE tasks SET value=json_set(value,'$.status','blocked','$.error','fixture failure') WHERE id=?",
    )
    .run("harness-task");
  const reviewed = await s.task();
  let permit = true;
  const accepted = await s.store.db.withAuthorization(
    async () => permit,
    () => s.tasks.move("harness-task", "queued", reviewed),
  );
  expect(accepted.status).toBe("queued");
  permit = false;
  await s.tick();
  await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
  const current = await s.task();
  expect(current.status).toBe("running");
  expect(current.runId).toBeTruthy();
  expect(current.model).toBe("claude:test");
});
it("schedules a newly accepted queued task after its originating project permit closes", async () => {
  const s = await setup();
  let permit = true;
  const accepted = await s.store.db.withAuthorization(
    async () => permit,
    () => s.tasks.save(s.input({ status: "queued" })),
  );
  expect(accepted.status).toBe("queued");
  permit = false;
  await s.tick();
  await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
  const current = await s.task();
  expect(current.status).toBe("running");
  expect(current.runId).toBeTruthy();
  expect(current.model).toBe("claude:test");
});
it.each([true, false])("keeps Stop during worker accounting with review=%s", async (review) => {
  const s = await setup();
  const worker = await s.start({ review, verifyCommand: "echo ok" });
  const check = vi.spyOn(shell, "runHostShell");
  const record = s.tasks.limits.recordRun.bind(s.tasks.limits);
  vi.spyOn(s.tasks.limits, "recordRun").mockImplementationOnce(async (...args) => {
    const result = await record(...args);
    await s.tasks.move(worker.id, "blocked");
    return result;
  });
  await s.finish();
  expect(await s.task()).toMatchObject({ status: "blocked", stop: { code: "owner_stopped" } });
  expect(check).not.toHaveBeenCalled();
  expect(s.turns).toHaveLength(1);
});

it.each([true, false])(
  "keeps reviewer sign-in failures out of defect repair with advisor=%s",
  async (advisor) => {
    const s = await setup();
    const consult = vi.fn(async () => ({
      runId: "advisor",
      status: "succeeded",
      result: "Check evidence.",
    }));
    if (advisor) s.tasks.repairDelegation = { call: consult };
    const worker = await s.start({ review: true });
    await s.finish();
    await vi.waitFor(() => expect(s.turns).toHaveLength(2), { timeout: 10000 });
    const reviewer = s.turns[1];
    reviewer.fail(new Error("Not signed in"));
    await vi.waitFor(
      async () => expect((await s.store.session(reviewer.input.sessionId)).status).toBe("idle"),
      { timeout: 10000 },
    );
    await s.tick();
    await s.tick();
    const task = await s.task();
    expect(task).toMatchObject({
      status: "blocked",
      sessionId: worker.sessionId,
      reviewer: { sessionId: reviewer.input.sessionId },
      stop: { code: "permission_required", phase: "review" },
      error: "Not signed in",
    });
    expect(task.repairAttempts).toBeUndefined();
    expect(task.verification?.review).toBeUndefined();
    expect(consult).not.toHaveBeenCalled();
    expect(s.turns).toHaveLength(2);
  },
);

const acceptancePrompt = JSON.stringify({
  schema: "bycoda.task.v1",
  objective: "Verify report",
  deliverables: ["report.txt"],
  acceptance: ["Report is complete"],
  constraints: [],
  verification: [],
});

it("refuses to dispatch acceptance review without a snapshot", async () => {
  const s = await setup();
  vi.spyOn(s.tasks as unknown as TaskContext, "acceptanceFingerprint").mockResolvedValue(undefined);
  await s.start({ review: true, prompt: acceptancePrompt });
  await s.finish();
  expect(await s.task()).toMatchObject({
    status: "blocked",
    stop: { code: "preparation_failed", phase: "review" },
  });
  expect(s.turns).toHaveLength(1);
});

it("requests a new reviewer after a missing final snapshot, even when the same contents return", async () => {
  const s = await setup();
  vi.spyOn(s.tasks as unknown as TaskContext, "acceptanceFingerprint")
    .mockResolvedValueOnce("contents")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue("contents");
  await s.start({ review: true, prompt: acceptancePrompt });
  await s.finish();
  await vi.waitFor(() => expect(s.turns).toHaveLength(2), { timeout: 10000 });
  const first = (await s.task()).reviewer!.sessionId;
  const pass =
    '```json\n{"schema":"bycoda.acceptance.v1","criteria":[{"criterionIndex":0,"verdict":"verified","evidence":["report.txt:1"]}]}\n```\nVERDICT: PASS';
  await s.finish(pass);
  await s.tick();
  const pending = await s.task();
  expect(pending.status).toBe("verifying");
  expect(pending.reviewer?.sessionId).toBeTruthy();
  expect(pending.reviewer?.sessionId).not.toBe(first);
  await vi.waitFor(() => expect(s.turns).toHaveLength(3), { timeout: 10000 });
  await s.finish(pass);
  expect(await s.task()).toMatchObject({
    status: "done",
    verification: { acceptance: { workspaceFingerprint: "contents" } },
  });
});

describe("task harness preparation and aggregate budgets", () => {
  it("blocks a missing required source before any provider send", async () => {
    const s = await setup();
    await s.start({ preflightRequirements: [{ kind: "source", id: "missing-brief.md" }] });
    expect(await s.task()).toMatchObject({ status: "blocked", preflight: { state: "blocked" } });
    expect((await s.task()).error).toContain("missing-brief.md");
    expect(s.provider.send).not.toHaveBeenCalled();
  });
  it("starts with a readable local source and records the actual host observation", async () => {
    const s = await setup();
    writeFileSync(join(s.directory, "brief.md"), "Source text");
    const requirement = { kind: "source" as const, id: "brief.md" };
    await s.start({ preflightRequirements: [requirement] });
    expect((await s.task()).status).toBe("running");
    expect(
      (await s.task()).preflight?.items.find(
        (item) => item.key === taskPreflightResourceKey(requirement),
      ),
    ).toMatchObject({ state: "ready" });
    expect(s.provider.send).toHaveBeenCalledTimes(1);
  });
  it("requires checked tool access while optional unknown resources only warn", async () => {
    const blocked = await setup();
    await blocked.start({ preflightRequirements: [{ kind: "tool", id: "unverified-browser" }] });
    expect((await blocked.task()).status).toBe("blocked");
    expect(blocked.provider.send).not.toHaveBeenCalled();
    const optional = await setup();
    await optional.start({
      preflightRequirements: [{ kind: "tool", id: "unverified-browser", required: false }],
    });
    expect((await optional.task()).status).toBe("running");
    expect((await optional.task()).preflight?.items.at(-1)).toMatchObject({
      state: "unknown",
      required: false,
    });
    expect(optional.provider.send).toHaveBeenCalledTimes(1);
  });
  it("counts the worker toward the family attempt cap before starting its reviewer", async () => {
    const s = await setup();
    await s.start({ review: true, budget: { maxAttempts: 1 } });
    await s.finish();
    expect((await s.task()).status).toBe("blocked");
    expect((await s.task()).stop?.code).toBe("budget_exhausted");
    expect(s.turns).toHaveLength(1);
    expect((await s.tasks.budgets.read({ taskId: (await s.task()).id })).attempts).toBe(1);
  });
  it("stops a running worker at the cumulative minute cap and preserves its files", async () => {
    const s = await setup();
    await s.start({ budget: { maxAgentMinutes: 1 } });
    writeFileSync(join(s.directory, "retained-result.md"), "Keep this work");
    s.clock.now += 30_000;
    await s.tick();
    expect((await s.task()).status).toBe("running");
    s.clock.now += 30_001;
    await s.tick();
    expect((await s.task()).status).toBe("blocked");
    expect((await s.task()).stop?.code).toBe("budget_exhausted");
    expect(s.provider.cancel).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(s.directory, "retained-result.md"), "utf8")).toBe("Keep this work");
    expect((await s.task()).sessionId).toBeTruthy();
  });
  it("keeps consumed runs after a host-task board restart and an explicit retry", async () => {
    const s = await setup();
    await s.start({ review: true, budget: { maxAttempts: 1 } });
    await s.finish();
    const restarted = new HostTasks(s.store, s.engine, () => s.clock.now);
    await restarted.ready;
    expect((await restarted.budgets.read({ taskId: (await s.task()).id })).attempts).toBe(1);
    await restarted.move((await s.task()).id, "queued");
    await restarted.tick();
    await restarted.idle();
    expect((await restarted.get((await s.task()).id))?.status).toBe("blocked");
    expect(s.turns).toHaveLength(1);
  });
  it("records owner outcome measurements without changing completion and rejects stale writes", async () => {
    const s = await setup();
    await s.start();
    await s.finish();
    const result = await s.task();
    expect(result.status).toBe("done");
    const measured = await s.tasks.recordEvaluation(
      result.id,
      { accepted: false, reviewMinutes: 12, corrections: 3 },
      result.updatedAt,
    );
    expect(measured).toMatchObject({
      status: "done",
      evaluation: { accepted: false, reviewMinutes: 12, corrections: 3, recordedAt: s.clock.now },
    });
    await expect(
      (async () =>
        await s.tasks.recordEvaluation(
          result.id,
          { accepted: true, reviewMinutes: 0, corrections: 0 },
          result.updatedAt,
        ))(),
    ).rejects.toThrow("changed");
    await expect(
      (async () =>
        await s.tasks.recordEvaluation(
          result.id,
          { accepted: true, reviewMinutes: -1, corrections: 0 },
          measured.updatedAt,
        ))(),
    ).rejects.toThrow("valid review time");
  });
  it("clears accepted outcome measurements before rerunning the same task", async () => {
    const s = await setup();
    await s.start();
    await s.finish();
    s.clock.now += 1;
    await s.tasks.recordEvaluation(
      (await s.task()).id,
      { accepted: true, reviewMinutes: 2, corrections: 0 },
      (await s.task()).updatedAt,
    );
    expect((await s.task()).evaluation?.accepted).toBe(true);
    await s.tasks.move((await s.task()).id, "queued");
    expect((await s.task()).evaluation).toBeUndefined();
  });
  it("retains the independent reviewer session for inspection after a running budget stop", async () => {
    const s = await setup();
    await s.start({ review: true, budget: { maxAgentMinutes: 1 } });
    await s.finish();
    expect((await s.task()).error).toBeFalsy();
    await vi.waitFor(() => expect(s.turns).toHaveLength(2), { timeout: 10000 });
    const reviewerId = (await s.task()).reviewer!.sessionId!;
    s.clock.now += 61000;
    await s.tick();
    expect(await s.task()).toMatchObject({
      status: "blocked",
      reviewer: { sessionId: reviewerId },
      stop: { code: "budget_exhausted" },
    });
    expect(s.provider.cancel).toHaveBeenCalledWith(reviewerId, expect.anything());
    expect((await s.store.session(reviewerId)).session.id).toBe(reviewerId);
  });
  it("retains unknown historical consumption instead of granting a fresh total budget", async () => {
    const s = await setup();
    const old = await s.tasks.save(await s.input({ status: "todo" }));
    await s.store.db.prepare("UPDATE tasks SET value=? WHERE id=?").run(
      JSON.stringify({
        ...old,
        status: "blocked",
        startedAt: s.clock.now - 1000,
        sessionId: "deleted-old-session",
        error: "Legacy failure",
      }),
      old.id,
    );
    const upgraded = new HostTasks(s.store, s.engine, () => s.clock.now);
    await upgraded.ready;
    expect((await upgraded.budgets.read({ taskId: old.id })).tokensComplete).toBe(false);
    expect(
      (await upgraded.budgets.evaluate({ taskId: old.id }, { maxAttempts: 20 }, { starting: true }))
        .blocked,
    ).toBe(true);
  });
});
