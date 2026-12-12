import { z } from "zod";
import { SafeCounterSchema } from "./schemas";
import { HostAutomationSchema } from "./automations";

export const SESSION_WORK_CAPABILITY = "work.session.v1";
export const SessionWorkParamsSchema = z.strictObject({
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
});
/** A small projection for a chat, without prompts, configuration or transcripts. */
export const SessionWorkItemSchema = z.strictObject({
  kind: z.enum(["task", "goal", "automation"]),
  id: z.string(),
  title: z.string(),
  status: z.string(),
  updatedAt: SafeCounterSchema,
  enabled: z.boolean().optional(),
  runId: z.string().optional(),
  nextRunAt: SafeCounterSchema.optional(),
});
export const SessionWorkResultSchema = z.array(SessionWorkItemSchema);
export type SessionWorkItem = z.infer<typeof SessionWorkItemSchema>;

export type SessionWorkAction =
  | "start"
  | "stop"
  | "pause"
  | "resume"
  | "runNow"
  | "stopRun"
  | "retry";

/** The schedule and its current occurrence have independent controls. */
export function sessionWorkActions(item: SessionWorkItem): SessionWorkAction[] {
  if (item.kind === "automation")
    return [item.runId ? "stopRun" : "runNow", item.enabled ? "pause" : "resume"];
  if (item.kind !== "task") return [];
  if (item.status === "todo" || item.status === "queued") return ["start"];
  if (item.status === "blocked") return ["retry"];
  if (item.status === "running" || item.status === "verifying") return ["stop"];
  return [];
}

/** Empty chats only recheck at turn boundaries, unless the owner is still waiting for a tool. */
export function sessionWorkRefresh(items: readonly SessionWorkItem[] | undefined, busy: boolean) {
  if (
    busy ||
    items?.some(
      (row) =>
        row.runId || ["queued", "running", "verifying", "planning", "pending"].includes(row.status),
    )
  )
    return 5000;
  return items?.length ? 30000 : false;
}

/** Calls only existing owner operations, with one write per click and no automatic retry. */
export async function controlSessionWork(
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  { projectId, sessionId }: { projectId: string; sessionId: string },
  item: SessionWorkItem,
  action: SessionWorkAction,
) {
  if (!sessionWorkActions(item).includes(action)) throw new Error("Invalid work action.");
  const { id } = item;
  // A queued task may have finished, or a schedule may have been replaced since the last poll.
  if (item.kind === "task" || action === "runNow") {
    const fresh = SessionWorkResultSchema.parse(
      await request("work.forSession", { projectId, sessionId }),
    ).find((row) => row.id === id && row.kind === item.kind);
    if (
      !fresh ||
      fresh.updatedAt !== item.updatedAt ||
      fresh.status !== item.status ||
      !sessionWorkActions(fresh).includes(action)
    )
      throw new Error("Work changed. Refresh and try again.");
  }
  switch (action) {
    case "start":
    case "retry":
      return request("tasks.start", { taskId: id });
    case "stop":
      return request("tasks.move", { taskId: id, to: "blocked" });
    case "runNow":
      return request("automations.runNow", { automationId: id });
    case "stopRun":
      return request("automations.stopRun", { automationId: id, runId: item.runId });
    case "pause":
    case "resume": {
      const rows = await request("automations.list", {});
      const current = HostAutomationSchema.safeParse(
        Array.isArray(rows) ? rows.find((row) => row?.id === id) : undefined,
      );
      if (
        !current.success ||
        current.data.projectId !== projectId ||
        current.data.updatedAt !== item.updatedAt ||
        current.data.enabled !== item.enabled
      )
        throw new Error(
          "Configuration changed in another client. Reopen it before saving; your changes have not been saved.",
        );
      return request("automations.save", {
        automation: {
          ...current.data,
          enabled: action === "resume",
          expectedConfiguration: current.data,
        },
      });
    }
  }
}
