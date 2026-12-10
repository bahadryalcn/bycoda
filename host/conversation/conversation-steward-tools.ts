import type { HostStore } from "../store";
import type { HostStewards } from "../stewards/stewards";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import type { Session } from "../../src/features/sessions/model/session";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import type { HostAutomationRun } from "../../src/features/automations/model/hostAutomations";
import type { HostTasks } from "../tasks/tasks";

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const PROTECTED_IDENTITY_FIELDS = new Set([
  "projectId",
  "sessionId",
  "session",
  "environmentId",
  "hostId",
  "machineId",
  "principal",
  "caller",
  "token",
  "authorization",
  "endpoint",
  "cwd",
  "worktreeCwd",
]);
const text = { type: "string", minLength: 1, maxLength: 300 };
const schedule = {
  scheduleKind: {
    enum: ["hourly", "daily", "weekdays", "weekly"],
    description: "Cadence for scheduled steward runs.",
  },
  minute: {
    type: "integer",
    minimum: 0,
    maximum: 59,
    description: "Minute of the hour (0..59) for hourly schedules.",
  },
  time: {
    type: "string",
    minLength: 5,
    maxLength: 5,
    description: "24-hour local time in HH:mm format.",
  },
  dayOfWeek: {
    type: "integer",
    minimum: 0,
    maximum: 6,
    description: "Day of week (0 = Sunday .. 6 = Saturday) for weekly schedules.",
  },
  focus: {
    type: "string",
    maxLength: 4000,
    description: "Optional guidance describing what areas the steward should inspect.",
  },
  maxProposals: {
    type: "integer",
    minimum: 1,
    maximum: 10,
    description: "Maximum proposals created per run (1..10).",
  },
  maxOpen: {
    type: "integer",
    minimum: 1,
    maximum: 30,
    description: "Maximum open steward proposals allowed at once (1..30).",
  },
};
const target = {
  stewardId: { ...text, description: "Steward ID from stewards.list or stewards.get." },
  expectedUpdatedAt: {
    type: "integer",
    minimum: 0,
    description:
      "Last updatedAt epoch timestamp from stewards.get; prevents overwriting concurrent changes.",
  },
};
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const STEWARD_CONVERSATION_TOOLS = {
  "stewards.delete": object(target, ["stewardId", "expectedUpdatedAt"]),
  "stewards.decline": object(
    {
      ...target,
      taskId: { ...text, description: "Proposed task ID created by this steward." },
      expectedTaskUpdatedAt: {
        type: "integer",
        minimum: 0,
        description:
          "Last updatedAt epoch timestamp of the proposed task from tasks.get; prevents stale declines.",
      },
    },
    ["stewardId", "expectedUpdatedAt", "taskId", "expectedTaskUpdatedAt"],
  ),
  "stewards.create": object({ stewardId: text, ...schedule, enabled: { type: "boolean" } }, [
    "stewardId",
    "scheduleKind",
  ]),
  "stewards.update": object({ ...target, ...schedule }, ["stewardId", "expectedUpdatedAt"]),
  "stewards.pause": object(target, ["stewardId", "expectedUpdatedAt"]),
  "stewards.resume": object(target, ["stewardId", "expectedUpdatedAt"]),
  "stewards.runNow": object(target, ["stewardId", "expectedUpdatedAt"]),
  "stewards.stopRun": object(target, ["stewardId", "expectedUpdatedAt"]),
} as const;
export type StewardConversationTool = keyof typeof STEWARD_CONVERSATION_TOOLS;
export const isStewardConversationTool = (action: string): action is StewardConversationTool =>
  Object.hasOwn(STEWARD_CONVERSATION_TOOLS, action);
export function describeStewardConversationTool(action: string): string | undefined {
  if (action === "stewards.create")
    return "Create a scheduled steward in this project with a unique stewardId, scheduleKind and optional focus or proposal limits. Inherits this session's provider, model and permission mode; never auto-starts or auto-merges proposed tasks.";
  if (action === "stewards.update")
    return "Update schedule, focus or proposal limits (maxProposals, maxOpen) on an existing project steward. Requires expectedUpdatedAt from stewards.get; a steward agent cannot modify its own steward or broader execution settings.";
  if (action === "stewards.pause")
    return "Pause a project steward so future scheduled runs do not launch while keeping any active run running. Requires expectedUpdatedAt from stewards.get; a steward agent cannot pause its own steward.";
  if (action === "stewards.resume")
    return "Resume a paused project steward so scheduled runs launch again using its saved schedule. Requires expectedUpdatedAt from stewards.get; stewards with broader owner-only execution settings cannot be resumed by an agent.";
  if (action === "stewards.runNow")
    return "Trigger an immediate run of a project steward outside its regular schedule. Requires expectedUpdatedAt from stewards.get; poll stewards.get for settlement. Stewards with broader owner-only settings cannot be run by an agent.";
  if (action === "stewards.stopRun")
    return "Request cancellation of a project steward's currently active run. Requires expectedUpdatedAt from stewards.get; poll stewards.get to confirm settlement before deleting the steward.";
  if (action === "stewards.delete")
    return "Delete a project steward once any active run has settled while preserving its existing task proposals. Requires expectedUpdatedAt from stewards.get; stop an active run first and verify settlement via stewards.get.";
  if (action === "stewards.decline")
    return "Decline and remove one unstarted to-do proposal task created by this project's steward and remember its title to avoid repeating it. Requires both steward expectedUpdatedAt and task expectedTaskUpdatedAt; never discards branches or active work.";
  return undefined;
}
const runReceipt = (run: HostAutomationRun) => ({
  runId: run.id,
  sessionId: run.sessionId,
  startedAt: run.startedAt,
});

/** Reuses the host scheduler; no generic settings writes or review evidence edits. */
export class ConversationStewardTools {
  constructor(
    private readonly store: Pick<HostStore, "project" | "transaction">,
    private readonly stewards: Pick<
      HostStewards,
      "list" | "save" | "runNow" | "stopRun" | "delete" | "decline"
    >,
    private readonly tasks?: Pick<HostTasks, "get">,
  ) {}

  async call(
    action: StewardConversationTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    session: Session,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<unknown> {
    if (!(await authorized())) throw new Error("Session authority revoked.");
    if (!isStewardConversationTool(action))
      throw new Error("Unsupported steward conversation tool.");
    const schema = STEWARD_CONVERSATION_TOOLS[action];
    const allowed = Object.keys(schema.properties);
    const unexpected = Object.keys(input).filter((key) => !Object.hasOwn(schema.properties, key));
    if (unexpected.length) {
      const safeNames = unexpected.filter((key) => SAFE_FIELD_NAME.test(key));
      const named = safeNames.length
        ? ` Unexpected: ${safeNames.slice(0, 5).join(", ")}${safeNames.length > 5 ? ", ..." : ""}.`
        : "";
      const identityNote = unexpected.some((key) => PROTECTED_IDENTITY_FIELDS.has(key))
        ? " Identity is assigned by the host."
        : "";
      throw new Error(
        `Unknown or protected steward field.${named}${identityNote} Allowed fields: ${allowed.join(", ")}.`,
      );
    }
    await this.store.project(principal.projectId);
    const id = String(input.stewardId);
    const current = async () => {
      const existing = (await this.stewards.list()).find((entry) => entry.id === id);
      if (!existing || existing.projectId !== principal.projectId)
        throw new Error("Steward not found in this project scope.");
      if (existing.updatedAt !== input.expectedUpdatedAt)
        throw new Error("Steward changed. Read it before updating.");
      if (existing.lastSessionId === principal.sessionId)
        throw new Error("A steward agent cannot manage its own steward.");
      return existing;
    };
    if (action === "stewards.create")
      return await this.store.transaction(async () => {
        if ((await this.stewards.list()).some((entry) => entry.id === id))
          throw new Error("Steward ID already exists. Read it before retrying creation.");
        const saved = await this.stewards.save({
          ...input,
          id,
          projectId: principal.projectId,
          harness: session.harness,
          providerAccountId: session.providerAccountId,
          model: session.model,
          modelSettings: session.modelSettings,
          runtimeMode: session.runtimeMode,
          autoStart: false,
          autoMerge: false,
          minute: input.minute ?? 0,
          time: input.time ?? "09:00",
          dayOfWeek: input.dayOfWeek ?? 1,
        });
        return {
          stewardId: saved.id,
          enabled: saved.enabled,
          updatedAt: saved.updatedAt,
          nextRunAt: saved.nextRunAt,
        };
      });
    const existing = await current();
    if (action === "stewards.delete") {
      if (existing.lastRunStatus === "running")
        throw new Error("Stop the steward run and wait for settlement before deleting it.");
      await this.stewards.delete(id);
      return { stewardId: id, deleted: true };
    }
    if (action === "stewards.decline") {
      const task = await this.tasks?.get(String(input.taskId));
      if (
        !task ||
        task.projectId !== principal.projectId ||
        task.stewardId !== id ||
        task.source !== "steward" ||
        task.status !== "todo"
      )
        throw new Error("Proposal is not an unstarted suggestion of this project's steward.");
      if (task.updatedAt !== input.expectedTaskUpdatedAt)
        throw new Error("Proposal changed; read it before declining.");
      if (
        task.sessionId === principal.sessionId ||
        task.reviewer?.sessionId === principal.sessionId ||
        task.branch ||
        task.startedAt
      )
        throw new Error("Cannot decline active work or your own task.");
      await this.stewards.decline(task.id);
      return { stewardId: id, taskId: task.id, declined: true };
    }
    if (
      action !== "stewards.pause" &&
      action !== "stewards.stopRun" &&
      (existing.autoMerge || existing.autoStart || existing.runtimeMode !== session.runtimeMode)
    )
      throw new Error("This steward's execution settings require owner management.");
    if (action === "stewards.runNow") {
      const result = await this.stewards.runNow(id);
      if (!(await authorized()))
        throw new Error("Session authority revoked. Read steward state before retrying.");
      return {
        requested: true,
        stewardId: id,
        lastRunStatus: result.lastRunStatus,
        ...(result.lastRunError
          ? { lastRunError: scrubRuntimeLogText(result.lastRunError, 2000) }
          : {}),
      };
    }
    if (action === "stewards.stopRun") {
      const result = await this.stewards.stopRun(id);
      return { requested: result.requested, run: runReceipt(result.run) };
    }
    return await this.store.transaction(async () => {
      const latest = await current();
      if (action === "stewards.pause" || action === "stewards.resume") {
        const saved = await this.stewards.save({
          ...latest,
          enabled: action === "stewards.resume",
          expectedConfiguration: latest,
        });
        return {
          stewardId: saved.id,
          enabled: saved.enabled,
          updatedAt: saved.updatedAt,
          nextRunAt: saved.nextRunAt,
        };
      }
      const { stewardId: _id, expectedUpdatedAt: _version, ...patch } = input;
      if (!Object.keys(patch).length)
        throw new Error(
          "Supply steward fields to update. Allowed fields: scheduleKind, minute, time, dayOfWeek, focus, maxProposals, maxOpen.",
        );
      const saved = await this.stewards.save({
        ...latest,
        ...patch,
        id,
        projectId: principal.projectId,
        expectedConfiguration: latest,
      });
      return {
        stewardId: saved.id,
        enabled: saved.enabled,
        updatedAt: saved.updatedAt,
        nextRunAt: saved.nextRunAt,
      };
    });
  }
}
