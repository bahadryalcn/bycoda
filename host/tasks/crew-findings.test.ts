import { describe, expect, it, vi } from "vitest";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import { buildTaskStop } from "../../src/shared/model/host-contracts/task-stop";
import type { TaskContext } from "./context";
import { block, repairOrBlock } from "./recovery";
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
});
