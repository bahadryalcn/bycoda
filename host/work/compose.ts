import { createHash } from "node:crypto";
import type { HostStore } from "../store";
import type { HostTasks } from "../tasks/tasks";
import { createWork, WorkRequestUsedError } from "../tasks/work-request";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type {
  WorkComposeResult,
  WorkDraft,
} from "../../src/shared/model/host-contracts/work-draft";
import { workDefaults } from "./defaults";
import { workDestination } from "../../src/shared/model/host-contracts/work-draft";

export { workDefaults } from "./defaults";

/** The existing owners `work.compose` routes to; it adds no creation logic of its own. */
export interface WorkComposePorts {
  store: HostStore;
  tasks: Pick<HostTasks, "ready" | "get" | "save">;
  epics: { create(raw: unknown): Promise<{ id: string }>; exists(id: string): Promise<boolean> };
  automations: {
    save(raw: unknown, sourceSessionId?: string): Promise<{ id: string }>;
    exists(id: string): Promise<boolean>;
  };
}

const TITLE_LIMIT = 80;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The owner's first line, shortened; the same rule for tasks, epics and repeats (B15). */
function titleOf(draft: WorkDraft): string {
  if (draft.title) return draft.title;
  const line = draft.request.split(/\r?\n/).find((text) => text.trim()) ?? draft.request;
  return truncateGraphemes(line.trim().replace(/\s+/g, " "), TITLE_LIMIT);
}

/** Refuses draft fields the chosen owner cannot keep, instead of dropping them. */
function refuse(fields: Record<string, unknown>, message: string) {
  const kept = Object.entries(fields).filter(([, value]) => value !== undefined && value !== false);
  if (kept.length) throw new Error(`${message} (${kept.map(([name]) => name).join(", ")}).`);
}

type Route = { create: () => Promise<unknown> };

function route(ports: WorkComposePorts, draft: WorkDraft, id: string): Route {
  const title = titleOf(draft);
  const agent = draft.executor.kind === "agent";
  const targets = draft.workspace?.targets;
  const reviewer = draft.review?.reviewer ?? undefined;
  const execution = {
    ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
    harness: draft.execution.harness,
    model: draft.execution.model,
    modelSettings: draft.execution.modelSettings ?? {},
    runtimeMode: draft.execution.runtimeMode,
    ...(draft.execution.providerAccountId
      ? { providerAccountId: draft.execution.providerAccountId }
      : {}),
    ...(draft.execution.modelChoice ? { modelChoice: draft.execution.modelChoice } : {}),
  };

  if (draft.when.kind === "repeat") {
    const repeat = draft.when;
    refuse(
      {
        verifyCommand: draft.review?.verifyCommand,
        reviewer,
        workspaceTargets: targets && Object.keys(targets).length ? targets : undefined,
        budget: draft.budget,
        plan: draft.plan,
        autoMerge: draft.autoMerge,
        continueUntilDone: draft.continueUntilDone,
      },
      "A repeat does not keep these settings yet; set them on the work it makes",
    );
    // Event and continuous repeats still carry the schedule fields the automation parser needs.
    const schedule = repeat.schedule ?? {
      scheduleKind: "daily" as const,
      minute: 0,
      time: "00:00",
      dayOfWeek: 0,
    };
    return {
      create: () =>
        ports.automations.save(
          {
            id,
            name: title,
            ...(!draft.title ? { autoTitles: { name: true } } : {}),
            prompt: draft.request,
            projectId: draft.projectIds[0] ?? "",
            ...execution,
            ...(agent ? {} : { executor: draft.executor }),
            ...(draft.helpers ? { helpers: draft.helpers } : {}),
            ...schedule,
            ...(repeat.trigger ? { trigger: repeat.trigger } : {}),
            ...(draft.maxRunMinutes ? { maxRunMinutes: draft.maxRunMinutes } : {}),
            // Absent on a plan: the automation parser applies K13 (one run a day).
            ...(repeat.limits?.maxRunsPerDay ? { maxRunsPerDay: repeat.limits.maxRunsPerDay } : {}),
            ...(repeat.limits?.missedRunGraceMinutes === undefined
              ? {}
              : { missedRunGraceMinutes: repeat.limits.missedRunGraceMinutes }),
            ...(draft.workspace?.isolate === undefined ? {} : { isolate: draft.workspace.isolate }),
            ...(draft.shape === "plan" ? { action: "plan" } : {}),
            ...(draft.review?.enabled === undefined ? {} : { review: draft.review.enabled }),
            enabled: true,
            expectedAbsent: true,
          },
          draft.origin.kind === "session" ? draft.origin.sessionId : undefined,
        ),
    };
  }

  const defaults = workDefaults({
    shape: draft.shape,
    when: draft.when.kind,
    executor: draft.executor,
    review: draft.review?.enabled,
  });

  if (draft.shape === "plan") {
    const lead = draft.projectIds[0]!;
    refuse({ reviewer }, "An epic's tasks use the default reviewer");
    if (draft.review?.verifyCommand && draft.projectIds.length > 1)
      throw new Error("A check command applies to one project; plan this in one project.");
    return {
      create: () =>
        ports.epics.create({
          id,
          title,
          prompt: draft.request,
          projectIds: draft.projectIds,
          leadProjectId: lead,
          ...execution,
          ...(agent ? {} : { executor: draft.executor }),
          ...(draft.helpers ? { helpers: draft.helpers } : {}),
          ...(draft.maxRunMinutes ? { maxRunMinutes: draft.maxRunMinutes } : {}),
          ...(draft.workspace?.isolate === undefined ? {} : { isolate: draft.workspace.isolate }),
          ...(targets ? { workspaces: targets } : {}),
          ...(draft.plan?.maxRunningTasks ? { maxRunningTasks: draft.plan.maxRunningTasks } : {}),
          ...(defaults.manualStart ? { manualStart: true } : {}),
          verifyDefaults: {
            review: defaults.review,
            ...(draft.review?.verifyCommand
              ? { verifyCommand: { [lead]: draft.review.verifyCommand } }
              : {}),
          },
          approvePlan: draft.plan?.approvePlan === true,
          ...(draft.autoMerge ? { autoMerge: true } : {}),
          ...(draft.continueUntilDone ? { continueUntilDone: true } : {}),
          ...(draft.plan?.finalReview ? { finalReview: true } : {}),
          ...(draft.budget ? { budget: draft.budget } : {}),
          origin: draft.origin,
          ...(draft.sprintIntent
            ? {
                sprintIntent: {
                  environmentId: draft.sprintIntent.environmentId,
                  sprintId: draft.sprintIntent.sprintId,
                },
              }
            : {}),
          expectedAbsent: true,
        }),
    };
  }

  const projectId = draft.projectIds[0]!;
  return {
    create: () =>
      createWork(
        { store: ports.store, tasks: ports.tasks },
        {
          id,
          projectId,
          request: draft.request,
          title,
          source: draft.origin,
          executor: draft.executor,
          ...(draft.helpers ? { helpers: draft.helpers } : {}),
          execution,
          options: {
            status: defaults.status,
            review: defaults.review,
            ...(draft.review?.verifyCommand ? { verifyCommand: draft.review.verifyCommand } : {}),
            ...(reviewer ? { reviewerConfig: reviewer } : {}),
            ...(draft.workspace?.isolate === undefined ? {} : { isolate: draft.workspace.isolate }),
            ...(targets?.[projectId] ? { workspace: targets[projectId] } : {}),
            ...(draft.maxRunMinutes ? { maxRunMinutes: draft.maxRunMinutes } : {}),
            ...(draft.budget ? { budget: draft.budget } : {}),
            ...(draft.preflightRequirements?.length
              ? { preflightRequirements: draft.preflightRequirements }
              : {}),
            ...(draft.workflow
              ? { workflowId: draft.workflow.id, workflowVersion: draft.workflow.version }
              : {}),
            ...(draft.autoMerge ? { autoMerge: true } : {}),
            ...(draft.continueUntilDone ? { continueUntilDone: true } : {}),
            ...(draft.sprintIntent ? { sprintIntent: draft.sprintIntent } : {}),
          },
        },
        { requestId: draft.requestId },
      ),
  };
}

/** The record id a request becomes, whatever its kind; stable across retries and restarts.
 * Synchronous for the Host's callers; the client's async Web Crypto `workRecordId` in
 * `work-draft.ts` computes the same id (pinned in compose.test.ts). */
export const workRecordId = (requestId: string) => `work-${digest(requestId).slice(0, 32)}`;

/** Which owner a draft goes to, known before review. */
export const workKind = (draft: Pick<WorkDraft, "shape" | "when">): WorkComposeResult["kind"] =>
  workDestination(draft.shape, draft.when.kind);

/**
 * The one creation call every surface uses: routes a parsed draft to `createWork`, the epics
 * service or the automations service. One receipt per `requestId`: the same draft again returns
 * the first result, a different draft under that id is refused. The record id derives from the
 * request, so a restart between the receipt and the creation retries into the same create-only id.
 * With `sameMessage`, the request id stands for one chat message. The task it made is the result
 * even when the chat's model settings have changed since. Different words or files are refused.
 */
export async function composeWork(
  ports: WorkComposePorts,
  draft: WorkDraft,
  options: { sameMessage?: boolean } = {},
): Promise<WorkComposeResult> {
  const key = digest(draft.requestId).slice(0, 40);
  const id = workRecordId(draft.requestId);
  const kind = workKind(draft);
  if (options.sameMessage && kind === "task") {
    const made = await ports.tasks.get(id);
    if (
      made &&
      made.projectId === draft.projectIds[0] &&
      made.request === draft.request &&
      digest(made.attachments ?? []) === digest(draft.attachments ?? []) &&
      made.origin?.kind === "session" &&
      draft.origin.kind === "session" &&
      made.origin.sessionId === draft.origin.sessionId
    )
      return { kind: "task", id };
  }
  const plan = route(ports, draft, id);
  const result: WorkComposeResult = {
    kind,
    id,
    ...(draft.sprintIntent ? { sprint: "pending" as const } : {}),
  };
  const fingerprint = digest(draft);
  const receipt = `work-compose:${key}`;
  let completed = false;
  await ports.store.transaction(async () => {
    const claimed = await ports.store.db
      .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)")
      .run(receipt, JSON.stringify({ fingerprint, result, state: "pending" }));
    if (Number(claimed.changes) === 1) return;
    const saved = (await ports.store.db
      .prepare("SELECT value FROM metadata WHERE key=?")
      .get(receipt)) as { value: string } | undefined;
    const parsed = saved
      ? (JSON.parse(String(saved.value)) as { fingerprint?: string; state?: string })
      : undefined;
    if (!parsed || parsed.fingerprint !== fingerprint) throw new WorkRequestUsedError("different");
    completed = parsed.state === "completed";
  });
  const markCompleted = () =>
    ports.store.db
      .prepare("UPDATE metadata SET value=? WHERE key=?")
      .run(JSON.stringify({ fingerprint, result, state: "completed" }), receipt);
  const exists = () =>
    kind === "task"
      ? ports.tasks.get(id).then(Boolean)
      : kind === "goal"
        ? ports.epics.exists(id)
        : ports.automations.exists(id);
  if (await exists()) {
    if (!completed) await markCompleted();
    return result;
  }
  if (completed) throw new WorkRequestUsedError("gone");
  try {
    // createWork replays its own receipt; epics and automations are create-only by id.
    await plan.create();
    await markCompleted();
  } catch (error) {
    // A concurrent delivery of the same request created it first.
    if (await exists()) {
      await markCompleted();
      return result;
    }
    // Preserve the receipt once the request ID was consumed so another shape cannot hijack it.
    if (error instanceof WorkRequestUsedError) throw error;
    const current = (await ports.store.db
      .prepare("SELECT value FROM metadata WHERE key=?")
      .get(receipt)) as { value: string } | undefined;
    if (current && (JSON.parse(String(current.value)) as { state?: string }).state === "completed")
      throw new WorkRequestUsedError("gone");
    // Nothing was made, so a corrected draft may reuse the request id.
    await ports.store.db.prepare("DELETE FROM metadata WHERE key=?").run(receipt);
    throw error;
  }
  return result;
}
