import { describe, expect, it, vi } from "vitest";
import { ConversationEpicTools, type EpicWriteTool } from "./conversation-epic-tools";
import type { HostStore } from "../store";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import { parseHostEpic, type HostEpic } from "../../src/features/tasks/model/hostEpics";

const principal = {
  projectId: "project",
  sessionId: "caller",
  provider: "codex",
  kind: "session" as const,
};
function setup() {
  const session = {
    harness: "codex",
    providerAccountId: "account-work",
    model: "current-model",
    modelSettings: { effort: "medium" },
    runtimeMode: "supervised",
  };
  const store = {
    project: vi.fn(),
    session: vi.fn(() => ({ projectId: "project", session }) as ReturnType<HostStore["session"]>),
    sessionStateMetadata: vi.fn(() => undefined as ReturnType<HostStore["sessionStateMetadata"]>),
  };
  const rows: HostEpic[] = [];
  const taskRows: HostTask[] = [];
  const epics = {
    list: vi.fn(() => rows),
    create: vi.fn((raw: unknown) => {
      const input = parseHostEpic(raw);
      if (rows.some((epic) => epic.id === input.id)) throw new Error("This epic already exists.");
      const epic: HostEpic = {
        ...input,
        status: "planning",
        taskIds: [],
        createdAt: 1,
        updatedAt: 1,
      };
      rows.push(epic);
      return epic;
    }),
    replan: vi.fn((id: string) => rows.find((epic) => epic.id === id)!),
    cancel: vi.fn(async (id: string) => rows.find((epic) => epic.id === id)!),
    update: vi.fn((id: string, _raw: unknown, _expectedUpdatedAt: unknown) =>
      rows.find((epic) => epic.id === id)!,
    ),
    delete: vi.fn(async (_id: string, _withTasks = false) => {}),
  };
  const helper = new ConversationEpicTools(store, epics, { list: () => taskRows });
  const call = async (
    action: EpicWriteTool,
    input: Record<string, unknown>,
    authorized = () => true,
  ) => await helper.call(action, input, principal, authorized);
  const create = async () =>
    await call("epics.create", { epicId: "goal", title: "Deliver", prompt: "Implement safely" });
  return { session, store, rows, taskRows, epics, helper, call, create };
}

describe("conversation epic writes", () => {
  it("refuses direct execution, integration delivery and publication requested through conversation tools", async () => {
    const f = setup();
    for (const patch of [
      { autoMerge: true },
      { deliveryRequested: true },
      { push: "origin" },
      { createPr: true },
    ])
      await expect(
        f.call("epics.create", { epicId: "goal", title: "Deliver", prompt: "Implement", ...patch }),
      ).rejects.toThrow("owner UI");
    expect(f.epics.create).not.toHaveBeenCalled();
  });

  it.each([true, false])("preserves an explicit epic workspace choice (%s)", async (isolate) => {
    const f = setup();
    const epic = await f.call("epics.create", {
      epicId: "goal",
      title: "Deliver",
      prompt: "Implement",
      isolate,
    });
    expect((epic as HostEpic).isolate).toBe(isolate);
  });
  it("pins the caller account rather than using the unauthenticated host default", async () => {
    const f = setup();
    await f.create();
    expect(f.epics.create).toHaveBeenCalledWith(
      expect.objectContaining({ providerAccountId: "account-work" }),
    );
    f.rows[0].providerAccountId = "another-profile";
    await expect(
      f.call("epics.update", { epicId: "goal", expectedUpdatedAt: 1, maxRunMinutes: 10 }),
    ).rejects.toThrow("owner UI");
  });
  it("inherits desktop-only caller settings through the verified session resolver", async () => {
    const f = setup();
    const caller = await f.store.session("caller");
    f.store.session.mockImplementation(() => {
      throw new Error("Session not found on this machine");
    });
    const resolve = vi.fn(() => caller);
    const helper = new ConversationEpicTools(f.store, f.epics, { list: () => [] }, resolve);
    const epic = await helper.call(
      "epics.create",
      {
        epicId: "desktop-epic",
        title: "Desktop plan",
        prompt: "Implement safely",
      },
      principal,
      () => true,
    );
    expect(resolve).toHaveBeenCalledWith("caller");
    expect(epic).toMatchObject({
      harness: f.session.harness,
      model: f.session.model,
      modelSettings: f.session.modelSettings,
      runtimeMode: f.session.runtimeMode,
      projectIds: [principal.projectId],
      approvePlan: true,
      manualStart: true,
    });
    expect(f.epics.create).toHaveBeenCalledWith(expect.objectContaining({ autoMerge: false }));
    resolve.mockReturnValue({ ...caller, projectId: "foreign" });
    await expect(
      helper.call(
        "epics.create",
        {
          epicId: "foreign-epic",
          title: "Foreign",
          prompt: "Denied",
        },
        principal,
        () => true,
      ),
    ).rejects.toThrow("another project");
    await expect(
      helper.call(
        "epics.create",
        {
          epicId: "revoked-epic",
          title: "Revoked",
          prompt: "Denied",
        },
        principal,
        () => false,
      ),
    ).rejects.toThrow("revoked");
    expect(f.epics.create).toHaveBeenCalledTimes(1);
  });

  it("updates only bounded operational limits with matching execution identity and revision", async () => {
    const f = setup();
    await f.create();
    await f.call("epics.update", {
      epicId: "goal",
      expectedUpdatedAt: 1,
      maxRunningTasks: 3,
      continueUntilDone: true,
    });
    expect(f.epics.update).toHaveBeenCalledWith(
      "goal",
      { maxRunningTasks: 3, maxRunMinutes: 0, autoMerge: false, continueUntilDone: false },
      1,
    );
    for (const maxRunningTasks of [0, 9, 99, Number.MAX_SAFE_INTEGER]) {
      await f.call("epics.update", { epicId: "goal", expectedUpdatedAt: 1, maxRunningTasks });
      expect(f.epics.update).toHaveBeenLastCalledWith(
        "goal",
        { maxRunningTasks, maxRunMinutes: 0, autoMerge: false, continueUntilDone: false },
        1,
      );
    }
    f.epics.update.mockClear();
    for (const patch of [
      {},
      { maxRunningTasks: Number.MAX_SAFE_INTEGER + 1 },
      { maxRunningTasks: 1.5 },
      { maxRunningTasks: -1 },
      { maxRunMinutes: 10081 },
      { maxRunMinutes: 0.5 },
    ])
      await expect(
        f.call("epics.update", { epicId: "goal", expectedUpdatedAt: 1, ...patch }),
      ).rejects.toThrow();
    f.rows[0].runtimeMode = "auto" as HostEpic["runtimeMode"];
    await expect(
      f.call("epics.update", { epicId: "goal", expectedUpdatedAt: 1, maxRunMinutes: 10 }),
    ).rejects.toThrow("owner UI");
    expect(f.epics.update).not.toHaveBeenCalled();
  });

  it("deletes only inactive terminal epics or never-executed plans and always preserves tasks", async () => {
    const f = setup();
    await f.create();
    for (const status of ["done", "cancelled", "awaiting-approval", "blocked"] as const) {
      f.rows[0].status = status;
      expect(
        await f.call("epics.delete", { epicId: "goal", expectedUpdatedAt: 1, withTasks: true }),
      ).toMatchObject({ deleted: true, tasksPreserved: true });
      expect(f.epics.delete).toHaveBeenLastCalledWith("goal", false);
    }
    f.epics.delete.mockClear();
    for (const patch of [
      { status: "planning" },
      { status: "running" },
      { status: "blocked", taskIds: ["task"] },
      { status: "awaiting-approval", plannerRecoveryPending: true },
    ]) {
      f.rows[0] = {
        ...f.rows[0],
        taskIds: [],
        plannerRecoveryPending: false,
        ...patch,
      } as HostEpic;
      await expect(
        f.call("epics.delete", { epicId: "goal", expectedUpdatedAt: 1 }),
      ).rejects.toThrow("inactive");
    }
    f.rows[0] = {
      ...f.rows[0],
      status: "done",
      plannerRecoveryPending: false,
      plannerSessionId: "planner",
    };
    f.store.sessionStateMetadata.mockReturnValue({ status: "running" } as ReturnType<
      HostStore["sessionStateMetadata"]
    >);
    await expect(f.call("epics.delete", { epicId: "goal", expectedUpdatedAt: 1 })).rejects.toThrow(
      "inactive",
    );
    expect(f.epics.delete).not.toHaveBeenCalled();
  });
  it("inherits caller identity and fixes owner plan approval, manual start and inherited workspace policy", async () => {
    const f = setup();
    const result = await f.call("epics.create", {
      epicId: "goal",
      title: "Deliver",
      prompt: "Implement safely",
      projectIds: ["foreign"],
      runtimeMode: "auto",
      model: "other",
      approvePlan: false,
      manualStart: false,
    });
    expect(result).toMatchObject({
      id: "goal",
      projectIds: ["project"],
      leadProjectId: "project",
      harness: "codex",
      model: "current-model",
      modelSettings: { effort: "medium" },
      runtimeMode: "supervised",
      approvePlan: true,
      manualStart: true,
      verifyDefaults: { review: true },
    });
    expect(f.epics.create).toHaveBeenCalledWith(
      expect.objectContaining({ autoMerge: false, continueUntilDone: false }),
    );
    expect((result as HostEpic).autoMerge).not.toBe(true);
    expect((result as HostEpic).isolate).toBeUndefined();
    await expect(f.create()).rejects.toThrow("already exists");
    expect(f.rows).toHaveLength(1);
  });

  it("refuses revoked or foreign session authority before mutation", async () => {
    const f = setup();
    await expect(f.call("epics.create", {}, () => false)).rejects.toThrow("revoked");
    f.store.session.mockReturnValue({ projectId: "foreign", session: f.session } as ReturnType<
      HostStore["session"]
    >);
    await expect(f.create()).rejects.toThrow("another project");
    expect(f.epics.create).not.toHaveBeenCalled();
  });

  it("guards replan and cancellation with singleton scope and exact revision", async () => {
    const f = setup();
    await f.create();
    for (const action of [
      "epics.replan",
      "epics.cancel",
      "epics.update",
      "epics.delete",
    ] as const) {
      await expect(f.call(action, { epicId: "goal", expectedUpdatedAt: 0 })).rejects.toThrow(
        "changed",
      );
      await expect(f.call(action, { epicId: "goal", expectedUpdatedAt: "1" })).rejects.toThrow(
        "changed",
      );
      f.rows[0].projectIds = ["project", "foreign"];
      await expect(f.call(action, { epicId: "goal", expectedUpdatedAt: 1 })).rejects.toThrow(
        "wholly",
      );
      f.rows[0].projectIds = ["project"];
    }
    await f.call("epics.replan", {
      epicId: "goal",
      expectedUpdatedAt: 1,
      feedback: "Smaller tasks",
    });
    expect(f.epics.replan).toHaveBeenCalledWith("goal", "Smaller tasks");
    await f.call("epics.cancel", { epicId: "goal", expectedUpdatedAt: 1 });
    expect(f.epics.cancel).toHaveBeenCalledWith("goal");
  });

  it("prevents planners, workers and reviewers from changing their own epic", async () => {
    const f = setup();
    await f.create();
    for (const role of ["planner", "worker", "reviewer"] as const) {
      f.rows[0].plannerSessionId = role === "planner" ? "caller" : undefined;
      f.taskRows.splice(0, f.taskRows.length);
      if (role !== "planner")
        f.taskRows.push({
          id: "task",
          epicId: "goal",
          projectId: "project",
          ...(role === "worker" ? { sessionId: "caller" } : { reviewer: { sessionId: "caller" } }),
        } as HostTask);
      for (const action of [
        "epics.replan",
        "epics.cancel",
        "epics.update",
        "epics.delete",
      ] as const)
        await expect(f.call(action, { epicId: "goal", expectedUpdatedAt: 1 })).rejects.toThrow(
          "own epic",
        );
    }
    expect(f.epics.replan).not.toHaveBeenCalled();
    expect(f.epics.cancel).not.toHaveBeenCalled();
  });

  it("refuses replanning settings that could change identity or skip owner approval", async () => {
    const f = setup();
    await f.create();
    const original = { ...f.rows[0] };
    for (const patch of [
      { approvePlan: false },
      { manualStart: false },
      { autoMerge: true },
      { continueUntilDone: true },
      { runtimeMode: "auto" },
      { model: "foreign" },
      { modelSettings: { effort: "high" } },
    ]) {
      f.rows[0] = { ...original, ...patch } as HostEpic;
      await expect(
        f.call("epics.replan", { epicId: "goal", expectedUpdatedAt: 1 }),
      ).rejects.toThrow("owner UI");
    }
    expect(f.epics.replan).not.toHaveBeenCalled();
    await f.call("epics.cancel", { epicId: "goal", expectedUpdatedAt: 1 });
    expect(f.epics.cancel).toHaveBeenCalledWith("goal");
  });
});
