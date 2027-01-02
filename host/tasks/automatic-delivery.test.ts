import { describe, expect, it, vi } from "vitest";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import type { TaskContext } from "./context";
import { finishDeliveryReceipt, recoverMerge, retarget } from "./delivery";
import { cancel } from "./task-actions";
import { write as writeTask } from "./storage";

const gitHook = vi.hoisted(() => ({
  handler: undefined as ((cwd: string, args: string[]) => Promise<string>) | undefined,
}));
vi.mock("./git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git")>();
  return {
    ...actual,
    git: (cwd: string, args: string[], timeout?: number) =>
      gitHook.handler ? gitHook.handler(cwd, args) : actual.git(cwd, args, timeout),
  };
});

function canonicalContext(
  automaticDelivery?: NonNullable<TaskContext["managed"]>["automaticDelivery"],
) {
  let stored: HostTask | undefined;
  const context = {
    ready: Promise.resolve(),
    invalidatedAssistantGenerations: new Map(),
    automaticDeliveryControllers: new Map(),
    delivering: new Set(),
    pausedEpics: new Set(),
    projectListCache: new Map(),
    registeredBudgetRuns: new Map(),
    budgets: { read: async () => undefined },
    epicExecutionAllowed: async () => true,
    now: () => 2,
    get: async () => stored,
    find: async () => stored,
    taskValue: async () => JSON.stringify(stored),
    transaction: async <T>(work: () => Promise<T>) => await work(),
    unchangedTask: vi.fn(async (_id: string, expected: string) =>
      JSON.stringify(stored) === expected ? stored : undefined,
    ),
    store: {
      db: {
        checkAuthorization: async () => undefined,
        scope: async (work: () => Promise<HostTask>) => work(),
        prepare: () => ({
          get: async (_id: string, value: string) => {
            const next = JSON.parse(value) as HostTask;
            stored = next;
            return { revision: next.updatedAt };
          },
        }),
      },
      afterCommit: (work: () => void) => work(),
    },
    managed: {
      automaticDelivery,
      registry: { get: async () => ({ id: "workspace", revision: 2, directoryState: "removed" }) },
      delivery: {
        review: async () => ({
          action: "merge",
          workspaceId: "workspace",
          expectedRevision: 2,
          token: "plan",
          blockers: [],
        }),
        merge: vi.fn(async () => {
          throw new Error("Native callback reached Git delivery");
        }),
      },
    },
  } as unknown as TaskContext;
  context.write = (task) => writeTask(context, task);
  return context;
}

function passingAutomaticReview(): HostTask {
  return {
    id: "task",
    projectId: "project",
    status: "review",
    autoMerge: true,
    workspaceId: "workspace",
    updatedAt: 1,
    verification: { review: { verdict: "pass", note: "PASS" } },
  } as HostTask;
}

describe("automatic task delivery fallback", () => {
  it("preserves Native eligibility through canonical review persistence and reaches its callback", async () => {
    const automaticDelivery = vi.fn(async (_task, _plan, execute) => {
      await execute({ ownerId: "owner", authorizationId: "authorization" });
    });
    const context = canonicalContext(automaticDelivery);
    const task = await context.write(passingAutomaticReview());
    expect(task.deliveryApprovalRequired).not.toBe(true);
    expect(task.autoMerge).toBe(true);
    await recoverMerge(context, task, 1);
    expect(automaticDelivery).toHaveBeenCalledOnce();
    expect(context.unchangedTask).toHaveBeenCalledTimes(2);
    expect(context.managed!.delivery.merge).toHaveBeenCalledOnce();
    // Native failure must persist a manual fallback instead of replaying on a later write.
    const fallback = (await context.get(task.id))!;
    expect(fallback.deliveryApprovalRequired).toBe(true);
    expect((await context.write(fallback)).deliveryApprovalRequired).toBe(true);
  });

  it("retains manual fallback on canonical writes without a Native delivery port", async () => {
    const context = canonicalContext();
    const task = await context.write(passingAutomaticReview());
    expect(task.autoMerge).toBe(true);
    expect(task.deliveryApprovalRequired).toBe(true);
    expect(task.deliveryState).toBe("awaitingOwner");
  });

  it("aborts before Stop waits for task readiness", async () => {
    const controller = new AbortController();
    let ready!: () => void;
    const pending = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const context = {
      ready: pending,
      automaticDeliveryControllers: new Map([["task", controller]]),
      find: async () => undefined,
      jobs: new Map(),
    } as unknown as TaskContext;
    const stopping = cancel(context, "task", "Stopped");
    expect(controller.signal.aborted).toBe(true);
    ready();
    await stopping;
  });

  it("retains the preference and requires manual approval when Native is unavailable", async () => {
    const task = {
      id: "task",
      status: "review",
      autoMerge: true,
      deliveryRequested: true,
    } as HostTask;
    const write = vi.fn(async (value: HostTask) => value);
    await recoverMerge({ write, get: async () => task } as unknown as TaskContext, task, 1);
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        autoMerge: true,
        deliveryRequested: undefined,
        deliveryApprovalRequired: true,
        deliveryState: "awaitingOwner",
      }),
    );
  });

  it("retains the workspace receipt without marking a stopped task done during completion", async () => {
    const controller = new AbortController();
    const task = { id: "task", projectId: "project", status: "review" } as HostTask;
    const write = vi.fn(async (value: HostTask) => value);
    const context = {
      automaticDeliveryControllers: new Map([[task.id, controller]]),
      pausedEpics: new Set(),
      now: () => 1,
      write,
      store: {
        project: async () => {
          controller.abort();
          return { cwd: "target" };
        },
      },
    } as unknown as TaskContext;
    await expect(
      finishDeliveryReceipt(
        context,
        task,
        {
          operationId: "operation",
          workspaceId: "workspace",
          sourceHead: "source",
          previousTargetHead: "before",
          targetHead: "after",
          workspaceRevision: 2,
        },
        "plan",
      ),
    ).rejects.toThrow("Task stopped during delivery; the workspace receipt is retained.");
    expect(write).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalledWith(expect.objectContaining({ status: "done" }));
  });

  it("never requests Native delivery for failed review or open findings", async () => {
    const automaticDelivery = vi.fn();
    const write = vi.fn(async (value: HostTask) => value);
    const task = {
      id: "task",
      status: "review",
      autoMerge: true,
      workspaceId: "workspace",
      verification: { review: { verdict: "fail", note: "Defect" } },
    } as HostTask;
    const context = {
      write,
      get: async () => task,
      managed: { automaticDelivery },
    } as unknown as TaskContext;
    await recoverMerge(context, task, 1);
    expect(automaticDelivery).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ deliveryApprovalRequired: true }));
  });

  it("refuses a Native callback after the exact task generation is stopped", async () => {
    let current = {
      id: "task",
      projectId: "project",
      status: "review",
      autoMerge: true,
      workspaceId: "workspace",
      updatedAt: 1,
      verification: { review: { verdict: "pass", note: "PASS" } },
    } as HostTask;
    let callback: ((owner: never) => Promise<HostTask>) | undefined;
    const plan = {
      action: "merge",
      workspaceId: "workspace",
      expectedRevision: 2,
      token: "plan",
      blockers: [],
      sourceHead: "source",
      targetHead: "target",
    };
    const context = {
      get: async () => current,
      write: async (value: HostTask) => {
        current = value;
        return value;
      },
      now: () => 2,
      taskValue: async () => JSON.stringify(current),
      transaction: async <T>(work: () => Promise<T>) => await work(),
      unchangedTask: async (_id: string, expected: string) =>
        JSON.stringify(current) === expected ? current : undefined,
      managed: {
        registry: {
          get: async () => ({ id: "workspace", revision: 2, directoryState: "removed" }),
        },
        delivery: { review: async () => plan },
        automaticDelivery: async (_task: HostTask, _plan: unknown, execute: typeof callback) => {
          callback = execute;
        },
      },
      pausedEpics: new Set(),
      automaticDeliveryControllers: new Map(),
    } as unknown as TaskContext;
    await recoverMerge(context, current, 1);
    expect(callback).toBeDefined();
    current = { ...current, status: "blocked", updatedAt: 3 };
    const execute = callback as unknown as (owner: never) => Promise<HostTask>;
    await expect(execute(undefined as never)).rejects.toThrow(
      "Task changed after automatic delivery review",
    );
  });

  it("clears a retained delivery request on pause before a tick", async () => {
    const automaticDelivery = vi.fn();
    const context = canonicalContext(automaticDelivery);
    const seeded = await context.write({
      ...passingAutomaticReview(),
      branch: "mc/pending",
      baseBranch: "main",
      autoMerge: false,
      deliveryRequested: true,
    });
    expect(seeded.deliveryRequested).toBe(true);
    const paused = await retarget(context, seeded.id, undefined, false);
    expect(paused.autoMerge).toBe(false);
    expect(paused.deliveryRequested).toBeUndefined();
    await recoverMerge(context, paused, 2);
    expect(automaticDelivery).not.toHaveBeenCalled();
    expect(context.managed!.delivery.merge).not.toHaveBeenCalled();
  });

  it("skips automatic handoff when paused while delivery review is pending", async () => {
    const automaticDelivery = vi.fn();
    const context = canonicalContext(automaticDelivery);
    let resolveReview!: (plan: unknown) => void;
    context.managed!.delivery.review = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveReview = resolve;
        }),
    ) as NonNullable<TaskContext["managed"]>["delivery"]["review"];
    const seeded = await context.write({
      ...passingAutomaticReview(),
      branch: "mc/pending",
      baseBranch: "main",
      autoMerge: false,
      deliveryRequested: true,
    });
    const recovering = recoverMerge(context, seeded, 2);
    await Promise.resolve();
    const paused = await retarget(context, seeded.id, undefined, false);
    expect(paused.deliveryRequested).toBeUndefined();
    resolveReview({
      action: "merge",
      workspaceId: "workspace",
      expectedRevision: 2,
      token: "plan",
      blockers: [],
    });
    await recovering;
    expect(automaticDelivery).not.toHaveBeenCalled();
    expect(context.managed!.delivery.merge).not.toHaveBeenCalled();
    const latest = (await context.get(seeded.id))!;
    expect(latest.autoMerge).toBe(false);
    expect(latest.deliveryRequested).toBeUndefined();
    expect(latest.deliveryApprovalRequired).toBeUndefined();
    expect(latest.mergeError).toBeUndefined();
  });

  it("skips automatic handoff when paused while conflictChildAdmitted Git checks run", async () => {
    const automaticDelivery = vi.fn();
    const context = canonicalContext(automaticDelivery);
    const parent: HostTask = {
      id: "parent",
      projectId: "project",
      status: "review",
      autoMerge: true,
      createdAt: 1,
      workInvocationId: "inv-1",
      worktreeCwd: "/parent-wt",
      conflictRecovery: {
        childId: "task",
        sourceHead: "src-head",
        targetHead: "tgt-head",
        targetDirectory: "/target",
        targetBranch: "main",
      },
      updatedAt: 1,
    } as HostTask;
    context.find = async (id: string) => (id === "parent" ? parent : await context.get(id));
    const seeded = await context.write({
      ...passingAutomaticReview(),
      branch: "mc/conflict",
      baseBranch: "main",
      autoMerge: true,
      conflictParent: {
        id: "parent",
        createdAt: 1,
        workInvocationId: "inv-1",
        sourceHead: "src-head",
        targetHead: "tgt-head",
        targetDirectory: "/target",
        targetBranch: "main",
      },
    });

    const gitEntered = Promise.withResolvers<void>();
    const releaseGit = Promise.withResolvers<void>();
    gitHook.handler = async (cwd: string, args: string[]) => {
      if (cwd === "/parent-wt" && args[0] === "rev-parse") {
        gitEntered.resolve();
        await releaseGit.promise;
        return "src-head";
      }
      if (cwd === "/target" && args[0] === "rev-parse") return "tgt-head";
      if (cwd === "/target" && args[0] === "symbolic-ref") return "main";
      throw new Error(`Unexpected git call: ${cwd} ${args.join(" ")}`);
    };
    try {
      const recovering = recoverMerge(context, seeded, 2);
      await gitEntered.promise;
      // Pause arrives while conflictChildAdmitted is awaiting Git.
      const paused = await retarget(context, seeded.id, undefined, false);
      expect(paused.autoMerge).toBe(false);
      releaseGit.resolve();
      await recovering;

      expect(automaticDelivery).not.toHaveBeenCalled();
      expect(context.managed!.delivery.merge).not.toHaveBeenCalled();
      const latest = (await context.get(seeded.id))!;
      expect(latest.autoMerge).toBe(false);
      expect(latest.deliveryRequested).toBeUndefined();
      expect(latest.deliveryApprovalRequired).toBeUndefined();
      expect(latest.mergeError).toBeUndefined();
    } finally {
      gitHook.handler = undefined;
    }
  });
});
