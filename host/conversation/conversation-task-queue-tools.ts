import type { HostTasks } from "../tasks/tasks";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";

const id = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z0-9_-]+$",
  description: "Task ID from tasks.list or tasks.get.",
};
const version = {
  type: "integer",
  minimum: 0,
  description:
    "Last updatedAt epoch timestamp from tasks.get or tasks.list; prevents stale concurrent updates.",
};
const revision = {
  type: "object",
  properties: { taskId: id, expectedUpdatedAt: version },
  required: ["taskId", "expectedUpdatedAt"],
  additionalProperties: false,
};
export const TASK_QUEUE_TOOLS = {
  "tasks.queue.pause": revision,
  "tasks.reorder": {
    type: "object",
    properties: {
      order: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        items: revision,
        description:
          "Ordered list of 1 to 100 To do or queued task revisions ({taskId, expectedUpdatedAt}).",
      },
    },
    required: ["order"],
    additionalProperties: false,
  },
};
export type TaskQueueTool = keyof typeof TASK_QUEUE_TOOLS;
export const isTaskQueueTool = (action: string): action is TaskQueueTool =>
  Object.hasOwn(TASK_QUEUE_TOOLS, action);
export const describeTaskQueueTool = (action: string): string | undefined => {
  if (action === "tasks.queue.pause")
    return "Return a never-started queued task to To do using its expectedUpdatedAt version from tasks.get or tasks.list. The calling task or reviewer cannot pause itself. Does not cancel active runs, delete tasks or discard work.";
  if (action === "tasks.reorder")
    return "Reorder up to 100 To do or queued tasks in this project using expectedUpdatedAt versions from tasks.get or tasks.list. The calling task or reviewer cannot reorder itself. Does not start, complete, merge or discard task work.";
  return undefined;
};

export class ConversationTaskQueueTools {
  constructor(private readonly tasks: Pick<HostTasks, "get" | "reorder" | "move">) {}
  async call(
    action: TaskQueueTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    const selected = action === "tasks.queue.pause" ? [input] : input.order;
    if (!Array.isArray(selected) || !selected.length || selected.length > 100)
      throw new Error("Provide 1 to 100 task revisions.");
    const seen = new Set<string>();
    const tasks = await Promise.all(
      selected.map(async (entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          throw new Error("Invalid task revision.");
        const { taskId, expectedUpdatedAt } = entry as Record<string, unknown>;
        if (typeof taskId !== "string" || seen.has(taskId))
          throw new Error("Provide unique task IDs.");
        seen.add(taskId);
        const task = await this.tasks.get(taskId);
        if (!task || task.projectId !== principal.projectId)
          throw new Error("Task is not in this project.");
        if (!Number.isSafeInteger(expectedUpdatedAt) || task.updatedAt !== expectedUpdatedAt)
          throw new Error("Task changed. Read it before changing it.");
        if (
          task.sessionId === principal.sessionId ||
          task.reviewer?.sessionId === principal.sessionId
        )
          throw new Error("An agent cannot change its own active task.");
        return task;
      }),
    );
    await check();
    if (action === "tasks.queue.pause") {
      if (tasks[0].status !== "queued" || tasks[0].sessionId || tasks[0].startedAt)
        throw new Error("Only a never-started queued task can be paused.");
      return await this.tasks.move(tasks[0].id, "todo", tasks[0]);
    }
    if (action === "tasks.reorder") {
      if (tasks.some((task) => task.status !== "todo" && task.status !== "queued"))
        throw new Error("Only To do and queued tasks can be reordered.");
      return await this.tasks.reorder(
        tasks.map((task) => task.id),
        Object.fromEntries(tasks.map((task) => [task.id, task.updatedAt])),
      );
    }
    throw new Error("Unknown task queue action");
  }
}
