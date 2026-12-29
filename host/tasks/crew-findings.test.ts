import { describe, expect, it, vi } from "vitest";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import { buildTaskStop } from "../../src/shared/model/host-contracts/task-stop";
import type { TaskContext } from "./context";
import { budgetBlock } from "./epic-budget";
import { block, repairOrBlock } from "./recovery";
import { work } from "./scheduler";
import { settleCrew } from "./verification";
import { MAX_REPAIR_ATTEMPTS } from "./constants";

function deferredState() {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let resolve!: (value: { status: string; error?: string }) => void;
  let reject!: (error: Error) => void;
  const state = () => {
    entered();
    return new Promise<{ status: string; error?: string }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
  };
  return {
    state,
    started,
    resolve: (value: { status: string; error?: string }) => resolve(value),
    reject: (error: Error) => reject(error),
  };
}

function crewSettleContext(initial: HostTask, overrides: Partial<TaskContext> = {}) {
  let stored: HostTask | undefined = initial;
  const write = vi.fn(async (value: HostTask) => {
    stored = value;
    return value;
  });
  const verify = vi.fn();
  const context = {
    jobs: new Map(),
    now: () => 10,
    find: async () => stored,
    taskValue: async () => (stored ? JSON.stringify(stored) : undefined),
    unchangedTask: async (_id: string, expected: string | undefined) =>
      expected !== undefined && stored && JSON.stringify(stored) === expected ? stored : undefined,
    transaction: async <T>(work: () => Promise<T>) => await work(),
    budgetReason: async () => undefined,
    write,
    verify,
    block: (task: HostTask, reason: Parameters<typeof block>[2], now: number) =>
      block(context, task, reason, now),
    ...overrides,
  } as unknown as TaskContext;
  return {
    context,
    write,
    verify,
    get stored() {
      return stored;
    },
    set stored(value: HostTask | undefined) {
      stored = value;
    },
  };
}

describe("crew task findings", () => {
  it("finishes an exhausted failed crew review through the findings path", async () => {
    const task = {
      crewRunId: "crew",
      sessionId: "worker",
      repairAttempts: MAX_REPAIR_ATTEMPTS,
      verification: { review: { verdict: "fail", note: "Defect remains" } },
    } as HostTask;
    const completeWithFindings = vi.fn().mockResolvedValue(task);
    const blockSpy = vi.fn();
    await repairOrBlock(
      { completeWithFindings, block: blockSpy } as unknown as TaskContext,
      task,
      "Review failed: Defect remains",
      10,
    );
    expect(completeWithFindings).toHaveBeenCalledWith(
      task,
      "Review failed: Defect remains",
      10,
      "limit",
    );
    expect(blockSpy).not.toHaveBeenCalled();
  });

  it("verifies a finished crew instead of marking it done", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const harness = crewSettleContext(task, {
      crewRunner: {
        state: async () => ({ status: "finished" }),
      } as unknown as TaskContext["crewRunner"],
    });
    await settleCrew(harness.context, task, 10);
    expect(harness.verify).toHaveBeenCalledWith(
      expect.objectContaining({ status: "verifying", crewRunId: "crew" }),
    );
  });

  it("blocks an unchanged running crew task when state lookup fails", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const harness = crewSettleContext(task, {
      crewRunner: {
        state: async () => {
          throw new Error("Coordinator crashed");
        },
      } as unknown as TaskContext["crewRunner"],
    });
    await settleCrew(harness.context, task, 10);
    expect(harness.stored).toMatchObject({
      status: "blocked",
      error: "Coordinator crashed",
      stop: expect.objectContaining({ code: "run_failed", phase: "crew" }),
    });
  });

  it("does not overwrite a concurrent owner stop when deferred crew state fails", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const deferred = deferredState();
    const harness = crewSettleContext(task, {
      crewRunner: { state: deferred.state } as unknown as TaskContext["crewRunner"],
    });
    const settling = settleCrew(harness.context, task, 10);
    await deferred.started;
    harness.stored = {
      ...task,
      status: "blocked",
      error: "Stopped by owner",
      stop: buildTaskStop(
        { code: "owner_stopped", phase: "worker", message: "Stopped by owner" },
        5,
      ),
      updatedAt: 5,
    };
    deferred.reject(new Error("Crew run not found"));
    await settling;
    expect(harness.stored).toMatchObject({
      status: "blocked",
      error: "Stopped by owner",
      stop: expect.objectContaining({ code: "owner_stopped" }),
    });
    expect(harness.write).not.toHaveBeenCalled();
  });

  it("does not block a replacement execution when an earlier state read fails", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const deferred = deferredState();
    const harness = crewSettleContext(task, {
      crewRunner: { state: deferred.state } as unknown as TaskContext["crewRunner"],
    });
    const settling = settleCrew(harness.context, task, 10);
    await deferred.started;
    harness.stored = { ...task, crewExecutionId: "exec-2", updatedAt: 5 };
    deferred.reject(new Error("Previous run gone"));
    await settling;
    expect(harness.stored).toMatchObject({ status: "running", crewExecutionId: "exec-2" });
    expect(harness.write).not.toHaveBeenCalled();
  });

  it("does not resurrect a stopped and deleted task when deferred crew state fails", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const deferred = deferredState();
    const harness = crewSettleContext(task, {
      crewRunner: { state: deferred.state } as unknown as TaskContext["crewRunner"],
    });
    const settling = settleCrew(harness.context, task, 10);
    await deferred.started;
    harness.stored = undefined;
    deferred.reject(new Error("Run deleted"));
    await settling;
    expect(harness.stored).toBeUndefined();
    expect(harness.write).not.toHaveBeenCalled();
  });

  it("ignores a late finished state after a same-execution edit", async () => {
    const task = {
      id: "task",
      title: "Original",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const deferred = deferredState();
    const harness = crewSettleContext(task, {
      crewRunner: { state: deferred.state } as unknown as TaskContext["crewRunner"],
    });
    const settling = settleCrew(harness.context, task, 10);
    await deferred.started;
    harness.stored = { ...task, title: "Edited", updatedAt: 5 };
    deferred.resolve({ status: "finished" });
    await settling;
    expect(harness.stored).toMatchObject({ status: "running", title: "Edited" });
    expect(harness.verify).not.toHaveBeenCalled();
    expect(harness.write).not.toHaveBeenCalled();
  });

  it("does not block the old running row when verify setup rejects after transition", async () => {
    const task = {
      id: "task",
      crewRunId: "crew",
      crewExecutionId: "exec-1",
      status: "running",
      updatedAt: 1,
    } as HostTask;
    const harness = crewSettleContext(task, {
      crewRunner: {
        state: async () => ({ status: "finished" }),
      } as unknown as TaskContext["crewRunner"],
    });
    harness.verify.mockRejectedValueOnce(new Error("Authorization expired"));
    await expect(settleCrew(harness.context, task, 10)).rejects.toThrow("Authorization expired");
    expect(harness.stored).toMatchObject({ status: "verifying" });
    expect(harness.write).toHaveBeenCalledOnce();
  });

  it("preserves an owner Stop that finishes while scheduler budget stop waits on crewRunner.stop", async () => {
    const task = {
      id: "task",
      projectId: "project",
      status: "running",
      executor: { kind: "crew", crewDefinitionId: "crew" },
      crewExecutionId: "exec-1",
      createdAt: 1,
      updatedAt: 1,
    } as HostTask;
    const stopStarted = Promise.withResolvers<void>();
    const releaseStop = Promise.withResolvers<void>();
    const harness = crewSettleContext(task, {
      ready: Promise.resolve(),
      closing: false,
      ticking: false,
      tickRequested: false,
      passScope: {
        runInAsyncScope: <T>(fn: () => T) => fn(),
      } as unknown as TaskContext["passScope"],
      jobs: new Map(),
      jobControllers: new Map(),
      delivering: new Set(),
      pausedEpics: new Set(),
      schedulerTasks: new Map(),
      budgetParent: async () => undefined,
      budgetReason: async () => "Budget limit reached",
      budgets: {
        read: async () => ({ runningRuns: 1 }),
      } as unknown as TaskContext["budgets"],
      limits: {
        settings: async () => ({ maxRunningTasks: 1 }),
      } as unknown as TaskContext["limits"],
      crewRunner: {
        stop: vi.fn(async () => {
          stopStarted.resolve();
          await releaseStop.promise;
        }),
      } as unknown as TaskContext["crewRunner"],
      engine: {
        cancel: vi.fn(async () => undefined),
        stop: vi.fn(async () => undefined),
      } as unknown as TaskContext["engine"],
      store: {
        db: {
          prepare: () => ({ all: async () => [], get: async () => undefined }),
          scope: async <T>(work: () => Promise<T>) => await work(),
          readScope: async <T>(work: () => Promise<T>) => await work(),
          outsideScope: <T>(work: () => T) => work(),
        },
        session: async () => {
          throw new Error("Session not found on this machine");
        },
      } as unknown as TaskContext["store"],
      schedulerSnapshot: async (_deps, persisted) => {
        const current = harness.stored;
        if (!current) return new Map();
        persisted?.set(current.id, JSON.stringify(current));
        return new Map([[current.id, current]]);
      },
      budgetBlock: (target: HostTask, reason: string, now: number, expected?: string) =>
        budgetBlock(harness.context, target, reason, now, expected),
    });

    const ticking = work(harness.context);
    await stopStarted.promise;
    // Owner Stop completes while crewRunner.stop is still awaiting.
    harness.stored = {
      ...task,
      status: "blocked",
      error: "Stopped by owner",
      stop: buildTaskStop(
        { code: "owner_stopped", phase: "worker", message: "Stopped by owner" },
        5,
      ),
      updatedAt: 5,
    };
    releaseStop.resolve();
    await ticking;

    expect(harness.stored).toMatchObject({
      status: "blocked",
      error: "Stopped by owner",
      stop: expect.objectContaining({ code: "owner_stopped" }),
    });
    expect(harness.write).not.toHaveBeenCalled();
  });
});
