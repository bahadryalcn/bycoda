import type { HostStore } from "../store";
import { THREAD_WORK_EXECUTION_SCHEMA } from "./conversation-thread-work-tools";
import type { HostEpics } from "../epics/epics";
import type { HostTasks } from "../tasks/tasks";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import {
  assertConversationWorkspaceIntent,
  TASK_CONFIGURATION_FIELDS,
} from "./conversation-task-tools";

const id = { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9_-]+$" };
const expected = { type: "integer", minimum: 0 };
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const EPIC_WRITE_TOOLS = {
  "epics.create": object(
    {
      execution: THREAD_WORK_EXECUTION_SCHEMA,
      epicId: id,
      crewDefinitionId: id,
      isolate: TASK_CONFIGURATION_FIELDS.isolate,
      title: { type: "string", minLength: 1, maxLength: 200 },
      prompt: { type: "string", minLength: 1, maxLength: 12000 },
    },
    ["epicId", "title", "prompt"],
  ),
  "epics.replan": object(
    {
      epicId: id,
      expectedUpdatedAt: expected,
      feedback: { type: "string", maxLength: 8000 },
    },
    ["epicId", "expectedUpdatedAt"],
  ),
  "epics.cancel": object({ epicId: id, expectedUpdatedAt: expected }, [
    "epicId",
    "expectedUpdatedAt",
  ]),
  "epics.update": object(
    {
      epicId: id,
      expectedUpdatedAt: expected,
      maxRunningTasks: { type: "integer", minimum: 0 },
      maxRunMinutes: { type: "integer", minimum: 0, maximum: 10080 },
    },
    ["epicId", "expectedUpdatedAt"],
  ),
  "epics.delete": object({ epicId: id, expectedUpdatedAt: expected }, [
    "epicId",
    "expectedUpdatedAt",
  ]),
};
export type EpicWriteTool = keyof typeof EPIC_WRITE_TOOLS;
export const isEpicWriteTool = (action: string): action is EpicWriteTool =>
  Object.hasOwn(EPIC_WRITE_TOOLS, action);
export const describeEpicWriteTool = (action: string): string | undefined =>
  isEpicWriteTool(action)
    ? "epics.* manage bycoda Epics: a planned parent split into board tasks that the owner approves. Call epics.create only when the owner explicitly asks for an Epic, planned board tasks or /epic. The word goal or /goal means the provider-native goal, never this tool; if /goal appears anywhere but the start of the message, create no task, Epic or plan, do the work in this session and tell the owner native /goal only works as the first word. Create an Epic plan in this project using the calling conversation's provider, model and runtime permissions; the owner must approve its plan and start its tasks. Writers follow project workspace policy and use the current checkout by default; no automatic integration, push, PR or continuous execution. Mutations require singleton-project scope and expectedUpdatedAt; an epic's planner, workers and reviewers cannot change their own epic. Replan starts a new planner; update changes only concurrency/run limits on an epic whose safe execution identity matches the caller. Cancel stops its planner/tasks while retaining branches. Delete removes only a terminal epic or a never-executed awaiting/blocked plan, with no active planner; tasks, branches and artifacts stay. Creation rejects reused epic IDs: read epics.get before retrying. This never approves, merges or discards work."
    : undefined;

export class ConversationEpicTools {
  constructor(
    private readonly store: Pick<HostStore, "project" | "session" | "sessionStateMetadata">,
    private readonly epics: Pick<
      HostEpics,
      "list" | "create" | "replan" | "cancel" | "update" | "delete"
    >,
    private readonly tasks: Pick<HostTasks, "list">,
    // Desktop conversations need not have an adopted row in the host store.
    private readonly session: HostStore["session"] = async (id) => await store.session(id),
  ) {}

  async call(
    action: EpicWriteTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    assertConversationWorkspaceIntent(input);
    await this.store.project(principal.projectId);
    const caller = await this.session(principal.sessionId);
    if (caller.projectId !== principal.projectId)
      throw new Error("Session belongs to another project.");
    if (action === "epics.create") {
      await check();
      return await this.epics.create({
        id: input.epicId,
        title: input.title,
        prompt: input.prompt,
        origin: { kind: "session", sessionId: principal.sessionId },
        projectIds: [principal.projectId],
        leadProjectId: principal.projectId,
        ...(typeof input.crewDefinitionId === "string"
          ? { executor: { kind: "crew" as const, crewDefinitionId: input.crewDefinitionId } }
          : {}),
        harness: caller.session.harness,
        providerAccountId: caller.session.providerAccountId,
        model: caller.session.model,
        modelSettings: { ...caller.session.modelSettings },
        runtimeMode: caller.session.runtimeMode,
        maxRunMinutes: 0,
        ...(typeof input.isolate === "boolean" ? { isolate: input.isolate } : {}),
        autoMerge: false,
        continueUntilDone: false,
        approvePlan: true,
        finalReview: true,
        manualStart: true,
        verifyDefaults: { review: true },
      });
    }
    const epic = (await this.epics.list()).find(
      (entry) =>
        entry.id === input.epicId &&
        entry.projectIds.length === 1 &&
        entry.projectIds[0] === principal.projectId,
    );
    if (!epic) throw new Error("Epic is not wholly in this project.");
    if (
      !Number.isSafeInteger(input.expectedUpdatedAt) ||
      epic.updatedAt !== input.expectedUpdatedAt
    )
      throw new Error("Epic changed. Read it before changing it.");
    if (
      epic.plannerSessionId === principal.sessionId ||
      (await this.tasks.list(principal.projectId)).some(
        (task) =>
          task.projectId === principal.projectId &&
          (task.epicId === epic.id || epic.taskIds.includes(task.id)) &&
          (task.sessionId === principal.sessionId ||
            task.reviewer?.sessionId === principal.sessionId),
      )
    )
      throw new Error("An agent cannot change its own epic.");
    await check();
    if (action === "epics.replan" || action === "epics.update") {
      const settings = caller.session.modelSettings ?? {};
      const epicSettings = epic.modelSettings ?? {};
      if (
        epic.autoMerge ||
        !epic.approvePlan ||
        !epic.manualStart ||
        epic.continueUntilDone ||
        epic.harness !== caller.session.harness ||
        (epic.providerAccountId ?? "default") !== (caller.session.providerAccountId ?? "default") ||
        epic.model !== caller.session.model ||
        epic.runtimeMode !== caller.session.runtimeMode ||
        Object.keys(settings).length !== Object.keys(epicSettings).length ||
        Object.entries(settings).some(([key, value]) => epicSettings[key] !== value)
      )
        throw new Error(
          "Change this epic through the owner UI; its execution settings differ from safe conversation planning.",
        );
      if (action === "epics.update") {
        if (input.maxRunningTasks === undefined && input.maxRunMinutes === undefined)
          throw new Error("Supply an epic concurrency or run limit.");
        const maxRunningTasks = input.maxRunningTasks ?? epic.maxRunningTasks ?? 0;
        const maxRunMinutes = input.maxRunMinutes ?? epic.maxRunMinutes;
        if (
          !Number.isSafeInteger(maxRunningTasks) ||
          Number(maxRunningTasks) < 0 ||
          !Number.isSafeInteger(maxRunMinutes) ||
          Number(maxRunMinutes) < 0 ||
          Number(maxRunMinutes) > 10080
        )
          throw new Error("Provide bounded epic limits.");
        return await this.epics.update(
          epic.id,
          { maxRunningTasks, maxRunMinutes, autoMerge: false, continueUntilDone: false },
          epic.updatedAt,
        );
      }
      return await this.epics.replan(epic.id, input.feedback);
    }
    if (action === "epics.cancel") return await this.epics.cancel(epic.id);
    if (action === "epics.delete") {
      const terminal = epic.status === "done" || epic.status === "cancelled";
      const neverExecuted =
        (epic.status === "awaiting-approval" || epic.status === "blocked") &&
        !epic.taskIds.length &&
        !(await this.tasks.list(principal.projectId)).some((task) => task.epicId === epic.id);
      const planner = epic.plannerSessionId
        ? await this.store.sessionStateMetadata(epic.plannerSessionId)
        : undefined;
      if (
        (!terminal && !neverExecuted) ||
        planner?.status === "running" ||
        epic.plannerRecoveryPending
      )
        throw new Error(
          "Only an inactive terminal epic or never-executed plan can be deleted; cancel it first.",
        );
      await check();
      await this.epics.delete(epic.id, false);
      return { deleted: true, epicId: epic.id, tasksPreserved: true };
    }
    throw new Error("Unknown epic action");
  }
}
