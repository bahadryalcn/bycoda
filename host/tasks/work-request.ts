import { createHash } from "node:crypto";
import type { HostStore } from "../store";
import type { HostTasks } from "./tasks";
import { workDefaults } from "../work/defaults";
import type { HostTask, HostTaskInput, WorkOrigin } from "../../src/features/tasks/model/hostTasks";
import type {
  WorkExecutor,
  WorkHelpers,
} from "../../src/shared/model/host-contracts/work-executor";
import { WORK_REQUEST_USED } from "../../src/shared/model/host-contracts/work-draft";

/** The request id was used before, and this request created nothing. */
export class WorkRequestUsedError extends Error {
  constructor(reason: keyof typeof WORK_REQUEST_USED) {
    super(WORK_REQUEST_USED[reason]);
    this.name = "WorkRequestUsedError";
  }
}

/**
 * The model fields a surface supplies. `modelChoice` omitted means Use settings (`default`): the
 * Host resolves the model from Settings > Models when the task starts, by the task's source.
 * A surface that wants one exact model sends `{ kind: "fixed" }` with that target; the target
 * fields are otherwise only the fallback for a Host with nothing configured.
 */
export type WorkExecution = Pick<HostTaskInput, "harness" | "model" | "modelSettings"> &
  Pick<HostTaskInput, "runtimeMode" | "providerAccountId" | "modelChoice" | "attachments">;

export type WorkOptions = Pick<
  HostTaskInput,
  | "dependsOn"
  | "verifyCommand"
  | "isolate"
  | "workspace"
  | "reviewerConfig"
  | "budget"
  | "preflightRequirements"
  | "workflowId"
  | "workflowVersion"
> &
  Partial<Pick<HostTaskInput, "maxRunMinutes" | "source" | "stewardId" | "automationId">> & {
    /** Where the task starts. Defaults to the board's to-do column. */
    status?: "todo" | "queued";
    /** Defaults to on, except for work a crew runs, which the crew reviews itself. */
    review?: boolean;
    deliveryApprovalRequired?: boolean;
    /** Kept only when the owner asked on their own form (board or mobile), as `tasks.save` does. */
    continueUntilDone?: boolean;
    /** A suspended preference: delivery still needs a fresh SHA-bound owner approval. */
    autoMerge?: boolean;
    sprintIntent?: HostTaskInput["sprintIntent"];
  };

/** The surfaces where the owner fills in the form themselves. */
const OWNER_FORMS: ReadonlySet<WorkOrigin["kind"]> = new Set(["board", "mobile"]);

export type WorkRequest = {
  id: string;
  projectId: string;
  /** The owner's words, unchanged. */
  request: string;
  /** A short summary or reference the owner did not type; appended after the request. */
  context?: string;
  title: string;
  source: WorkOrigin;
  /** Who runs it. Defaults to one agent. */
  executor?: WorkExecutor;
  /** Subagents and advisor. Defaults to Settings > Models. */
  helpers?: WorkHelpers;
  execution: WorkExecution;
  options?: WorkOptions;
};

/** The same stable request id delivered twice yields one task. */
export type WorkReceipt = { requestId: string };

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** What a request becomes: the owner's words, then any context, never rewritten. */
export function workPrompt(request: string, context?: string): string {
  const note = context?.trim();
  return note ? `${request}\n\nContext:\n${note}` : request;
}

/**
 * The one place a task is created from a request, whichever surface asked.
 * Callers check their own permission and approval first. Defaults come from `workDefaults`:
 * the task is reviewed, never merges or continues unattended unless the owner's own form asked,
 * and its run length is inherited from the Host.
 */
export async function createWork(
  deps: { store: HostStore; tasks: Pick<HostTasks, "ready" | "get" | "save"> },
  work: WorkRequest,
  receipt: WorkReceipt,
): Promise<HostTask> {
  const { options = {} } = work;
  const executor = work.executor ?? { kind: "agent" as const };
  const defaults = workDefaults({
    shape: "task",
    when: options.status === "queued" ? "now" : "later",
    executor,
    review: options.review,
  });
  const task = {
    ...work.execution,
    modelChoice: work.execution.modelChoice ?? { kind: "default" as const },
    ...(executor.kind === "agent" ? {} : { executor }),
    ...(work.helpers && work.helpers.mode !== "settings" ? { helpers: work.helpers } : {}),
    ...(options.dependsOn ? { dependsOn: options.dependsOn } : {}),
    ...(options.verifyCommand === undefined ? {} : { verifyCommand: options.verifyCommand }),
    ...(options.isolate === undefined ? {} : { isolate: options.isolate }),
    ...(options.workspace ? { workspace: options.workspace } : {}),
    ...(options.reviewerConfig ? { reviewerConfig: options.reviewerConfig } : {}),
    ...(options.budget ? { budget: options.budget } : {}),
    ...(options.preflightRequirements?.length
      ? { preflightRequirements: options.preflightRequirements }
      : {}),
    ...(options.workflowId
      ? { workflowId: options.workflowId, workflowVersion: options.workflowVersion }
      : {}),
    ...(options.sprintIntent ? { sprintIntent: options.sprintIntent } : {}),
    ...(options.source ? { source: options.source } : {}),
    ...(options.stewardId ? { stewardId: options.stewardId } : {}),
    ...(options.automationId ? { automationId: options.automationId } : {}),
    ...(work.source.automationRunId ? { automationRunId: work.source.automationRunId } : {}),
    ...(options.deliveryApprovalRequired ? { deliveryApprovalRequired: true } : {}),
    id: work.id,
    projectId: work.projectId,
    title: work.title,
    prompt: workPrompt(work.request, work.context),
    request: work.request,
    origin: work.source,
    // shortcut: 0 inherits the Host's run length; budgets are owned by the runtime budget code.
    maxRunMinutes: options.maxRunMinutes ?? 0,
    review: defaults.review,
    // An agent or automation never asks for delivery or open-ended retries; the owner's form may.
    autoMerge: options.autoMerge === true && OWNER_FORMS.has(work.source.kind),
    continueUntilDone: options.continueUntilDone === true && OWNER_FORMS.has(work.source.kind),
    status: defaults.status,
  };
  const key = `work-request:${digest([work.projectId, receipt.requestId]).slice(0, 48)}`;
  const fingerprint = digest(task);
  // Opening the transaction first would hold the database while the task service starts up.
  await deps.tasks.ready;
  return deps.store.transaction(async () => {
    // The receipt is claimed before any effect; a replay finds it and creates nothing.
    const claimed = await deps.store.db
      .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)")
      .run(key, JSON.stringify({ fingerprint, taskId: work.id }));
    if (Number(claimed.changes) !== 1) {
      const saved = (await deps.store.db
        .prepare("SELECT value FROM metadata WHERE key=?")
        .get(key)) as { value: string } | undefined;
      const existing = await deps.tasks.get(work.id);
      if (
        !saved ||
        (JSON.parse(String(saved.value)) as { fingerprint?: string }).fingerprint !== fingerprint ||
        !existing ||
        existing.projectId !== work.projectId
      )
        throw new WorkRequestUsedError("gone");
      return existing;
    }
    return deps.tasks.save({ ...task, expectedAbsent: true });
  });
}
