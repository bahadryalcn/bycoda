import { readModelRouting } from "../../model-routing/storage";
import { readAssistantProfile } from "../profile-defaults";
import { AssistantRepository } from "../repository";
import type { ModelRoutingTarget } from "../../../src/shared/model/host-contracts/model-routing";
import { createHash } from "node:crypto";
import type { HostStore } from "../../store";
import type { HostAutomations } from "../../automations/automations";
import {
  parseHostAutomation,
  type HostAutomation,
} from "../../../src/features/automations/model/hostAutomations";
import type { AssistantQuickAutomationJob } from "../../../src/shared/model/host-contracts/assistant";
import { AUTOMATION_ONCE_MAX_AHEAD_MS } from "../../../src/shared/model/host-contracts/automations";
import { normalizeAssistantQuickAutomationAction } from "../../../src/shared/model/assistantQuickAutomation";
import type { ModelPoolSource } from "../../conversation/conversation-model-pool-guard";
import type { QuickAutomationRoutingFields } from "../../../src/shared/model/host-contracts/assistant-quick-automation";
import { composeWork, workRecordId, type WorkComposePorts } from "../../work/compose";
import {
  parseWorkDraft,
  type WorkDraft,
} from "../../../src/shared/model/host-contracts/work-draft";

/** Compatibility with server composition; quick automations no longer read the assistant pool. */
export function setQuickAutomationModelPool(_next: ModelPoolSource | undefined) {}

/** Empty voice choices follow the automation role at fire time, with a concrete provider fallback. */
export async function assistantQuickAutomationPoolJob(
  job: AssistantQuickAutomationJob,
  fallback?: ModelRoutingTarget,
): Promise<
  AssistantQuickAutomationJob & {
    quickAction: AssistantQuickAutomationJob["quickAction"] & QuickAutomationRoutingFields;
  }
> {
  if (job.quickAction.model !== "") return job;
  const action = job.quickAction as AssistantQuickAutomationJob["quickAction"] &
    QuickAutomationRoutingFields;
  if (action.modelChoice?.kind === "fixed")
    throw new Error("Choose a model for a fixed automation.");
  if (!fallback?.model)
    throw new Error("Choose a fallback model or configure Models before creating this automation.");
  return {
    ...job,
    quickAction: {
      ...job.quickAction,
      harness: fallback.harness,
      providerAccountId: fallback.providerAccountId,
      modelSettings: fallback.modelSettings,
      model: fallback.model,
      modelChoice: action.modelChoice ?? { kind: "default" },
    },
  };
}

export type AssistantQuickAutomationReceipt = {
  jobId: string;
  automationId: string;
  fingerprint: string;
  state: "pending" | "writing" | "completed" | "unknown" | "conflict";
  createdAt: number;
  updatedAt: number;
  message: string;
  automationCreatedAt?: number;
  automationUpdatedAt?: number;
};
export type AssistantQuickAutomationResult = {
  state: "completed" | "waiting";
  automationId?: string;
  message: string;
};
export type AssistantQuickAutomationService = Pick<
  HostAutomations,
  "list" | "save" | "withAuthorization" | "usesStore"
>;
const ONCE_WINDOW = "A one-time automation must run at a future time within one year.";
const quickAutomationRunAtValid = (runAt: number | undefined, now: number) =>
  runAt === undefined || (runAt > now && runAt <= now + AUTOMATION_ONCE_MAX_AHEAD_MS);
/** Rejects a one-time automation whose run time is not in the future or is more than a year away. */
export function assertQuickAutomationSchedule(action: { runAt?: number }, now: number) {
  if (!quickAutomationRunAtValid(action.runAt, now)) throw new Error(ONCE_WINDOW);
}
/** The request a quick job sends to `work.compose`; its automation id derives from it. */
const quickRequestId = (jobId: string) => `assistant-quick:${jobId}`;
export const assistantQuickAutomationId = (jobId: string) => workRecordId(quickRequestId(jobId));
/** The quick action as one repeating task draft in the main automation schema, `once` included. */
export function assistantQuickAutomationDraft(job: AssistantQuickAutomationJob): WorkDraft {
  const action = normalizedQuickAutomationAction(job.quickAction);
  if (!action.enabled) throw new Error("A repeat starts enabled; pause it after it is created.");
  return parseWorkDraft({
    requestId: quickRequestId(job.id),
    request: action.prompt,
    title: action.name,
    projectIds: [action.projectId],
    shape: "task",
    when: {
      kind: "repeat",
      schedule: {
        scheduleKind: action.scheduleKind,
        minute: action.minute,
        time: action.time,
        dayOfWeek: action.dayOfWeek,
        ...(action.runAt === undefined ? {} : { runAt: action.runAt }),
      },
      ...(action.maxRunsPerDay ? { limits: { maxRunsPerDay: action.maxRunsPerDay } } : {}),
    },
    execution: {
      harness: action.harness,
      model: action.model,
      modelSettings: action.modelSettings,
      runtimeMode: action.runtimeMode,
      ...(action.providerAccountId ? { providerAccountId: action.providerAccountId } : {}),
      ...(action.modelChoice ? { modelChoice: action.modelChoice } : {}),
    },
    workspace: { isolate: action.isolate },
    ...(action.maxRunMinutes ? { maxRunMinutes: action.maxRunMinutes } : {}),
    origin: { kind: "assistant" },
  });
}
/** A repeat creates no task now; `composeWork` never reaches this port for it. */
const NO_TASKS = {
  ready: Promise.resolve(),
  get: async () => undefined,
  save: async () => {
    throw new Error("A quick automation creates no task.");
  },
} as unknown as WorkComposePorts["tasks"];
function normalizedQuickAutomationAction(
  action: AssistantQuickAutomationJob["quickAction"] & QuickAutomationRoutingFields,
) {
  return {
    ...normalizeAssistantQuickAutomationAction(action),
    ...(action.modelChoice === undefined ? {} : { modelChoice: action.modelChoice }),
    ...(action.providerAccountId === undefined
      ? {}
      : { providerAccountId: action.providerAccountId }),
  };
}
export function assistantQuickAutomationConfiguration(job: AssistantQuickAutomationJob) {
  const { kind: _, ...action } = normalizedQuickAutomationAction(job.quickAction);
  return parseHostAutomation({ id: assistantQuickAutomationId(job.id), ...action });
}
export function assistantQuickAutomationFingerprint(job: AssistantQuickAutomationJob) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        id: job.id,
        title: job.title,
        request: job.request,
        action: normalizedQuickAutomationAction(job.quickAction),
      }),
    )
    .digest("hex");
}
function configuration(value: HostAutomation) {
  const parsed = parseHostAutomation(value);
  return {
    ...parsed,
    modelSettings: Object.fromEntries(
      Object.entries(parsed.modelSettings).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}
class QuickAutomationConflictError extends Error {}

/** Exactly one reviewed canonical creation. No runNow, generic RPC or model port. */
export class HostAssistantQuickAutomations {
  readonly ready: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly store: HostStore,
    private readonly ports: {
      automations(): AssistantQuickAutomationService;
      authorized(job: AssistantQuickAutomationJob): Promise<boolean>;
      now?(): number;
    },
  ) {
    this.ready = (async () => {
      await store.ready;
      await store.db.scope(() =>
        store.db.exec(
          `CREATE TABLE IF NOT EXISTS assistant_quick_automations(job_id TEXT PRIMARY KEY,value TEXT NOT NULL);
           CREATE INDEX IF NOT EXISTS assistant_quick_automations_owner
             ON assistant_quick_automations(json_extract(value,'$.automationId'))
             WHERE json_extract(value,'$.state')='completed';`,
        ),
      );
    })();
  }
  private now() {
    return this.ports.now?.() ?? Date.now();
  }
  async receipt(id: string): Promise<AssistantQuickAutomationReceipt | undefined> {
    await this.ready;
    const row = await this.store.db
      .prepare("SELECT value FROM assistant_quick_automations WHERE job_id=?")
      .get(id);
    return row ? JSON.parse(row.value) : undefined;
  }
  private write(record: AssistantQuickAutomationReceipt) {
    return this.store.db
      .prepare(
        "INSERT INTO assistant_quick_automations(job_id,value) VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET value=excluded.value",
      )
      .run(record.jobId, JSON.stringify({ ...record, updatedAt: this.now() }));
  }
  run(job: AssistantQuickAutomationJob): Promise<AssistantQuickAutomationResult> {
    const result = this.tail.then(() => this.execute(job));
    this.tail = result.catch(() => undefined);
    return result;
  }
  private async execute(job: AssistantQuickAutomationJob): Promise<AssistantQuickAutomationResult> {
    await this.ready;
    const automationId = assistantQuickAutomationId(job.id),
      fingerprint = assistantQuickAutomationFingerprint(job);
    let expected: ReturnType<typeof assistantQuickAutomationConfiguration>;
    let draft: WorkDraft;
    try {
      let fallback: ModelRoutingTarget | undefined;
      if (!job.quickAction.model) {
        // A concrete fallback is not a run selection: quota-aware resolution happens at fire time.
        fallback = (await readModelRouting(this.store)).entries[0];
        if (!fallback) {
          const execution = (await readAssistantProfile(new AssistantRepository(this.store)))
            .execution;
          if (execution) fallback = execution;
        }
      }
      const resolved = await assistantQuickAutomationPoolJob(job, fallback);
      expected = assistantQuickAutomationConfiguration(resolved);
      draft = assistantQuickAutomationDraft(resolved);
    } catch (error) {
      return {
        state: "waiting",
        message: `The automation configuration is invalid. No creation was issued: ${String(error).slice(0, 500)}`,
      };
    }
    let receipt = await this.receipt(job.id);
    if (receipt && (receipt.automationId !== automationId || receipt.fingerprint !== fingerprint))
      return {
        state: "waiting",
        message:
          "The reviewed automation payload changed. Inspect its original intent; it will not be replayed.",
      };
    if (receipt?.state === "completed")
      return {
        state: "completed",
        automationId,
        message:
          "The reviewed automation was created. Its schedule and later edits have an independent lifecycle.",
      };
    if (!receipt) {
      receipt = {
        jobId: job.id,
        automationId,
        fingerprint,
        state: "pending",
        createdAt: this.now(),
        updatedAt: this.now(),
        message: "The owner reviewed this exact automation configuration.",
      };
      await this.store.transaction(() => this.write(receipt!), "critical");
    }
    let automations: AssistantQuickAutomationService;
    try {
      automations = this.ports.automations();
      if (!automations.usesStore(this.store))
        throw new Error("Automation storage differs from this Host's creation ledger.");
    } catch (error) {
      return {
        state: "waiting",
        message: `Automation storage is unavailable. No creation was issued: ${String(error).slice(0, 500)}`,
      };
    }
    if (receipt.state !== "pending") {
      const existing = (await automations.list()).find((item) => item.id === automationId);
      return {
        state: "waiting",
        message: existing
          ? "An automation exists at the original ID without a confirmed atomic creation receipt. Inspect its configuration; it will not be adopted or overwritten."
          : "The prior automation creation is unknown or missing. Owner inspection is required; no replay was issued.",
      };
    }
    const runAt = job.quickAction.runAt;
    if (!quickAutomationRunAtValid(runAt, this.now()))
      return {
        state: "waiting",
        message: `${ONCE_WINDOW} No creation was issued.`,
      };
    if (!(await this.ports.authorized(job)))
      return {
        state: "waiting",
        message: "This quick job was stopped, paused or changed before automation creation.",
      };
    receipt = {
      ...receipt,
      state: "writing",
      message:
        "The exact automation creation was admitted once; its original identity is retained.",
    };
    await this.store.transaction(() => this.write(receipt!), "critical");
    // Canonical withAuthorization installs its own guard. Preserve the actual
    // caller's outer grant as well as this saved job's final-effect fence.
    const inherited = await this.store.db.captureAuthorization();
    const authorized = async () => {
      await inherited();
      return this.ports.authorized(job);
    };
    try {
      await automations.withAuthorization(authorized, () =>
        this.store.transaction(async () => {
          await this.store.db.checkAuthorization();
          if (!(await this.ports.authorized(job)))
            throw new Error("The owner-held quick job changed before creation.");
          if ((await automations.list()).some((item) => item.id === automationId))
            throw new QuickAutomationConflictError(
              "The deterministic automation ID already exists and will not be overwritten.",
            );
          // The one creation call: `work.compose` routes the repeat to the automation owner.
          let created: HostAutomation | undefined;
          await composeWork(
            {
              store: this.store,
              tasks: NO_TASKS,
              goals: {
                create: async () => {
                  throw new Error("A quick automation creates no epic.");
                },
                exists: async () => false,
              },
              automations: {
                save: async (raw) => (created = await automations.save(raw)),
                exists: async (id) => (await automations.list()).some((item) => item.id === id),
              },
            },
            draft,
          );
          if (!created)
            throw new QuickAutomationConflictError(
              "The automation already existed when work.compose ran; it was not adopted.",
            );
          if (
            JSON.stringify(configuration(created)) !==
            JSON.stringify(configuration({ ...expected, nextRunAt: 0, createdAt: 0, updatedAt: 0 }))
          )
            throw new Error(
              "The actual automation configuration did not match the owner's reviewed payload.",
            );
          await this.write({
            ...receipt!,
            state: "completed",
            automationCreatedAt: created.createdAt,
            automationUpdatedAt: created.updatedAt,
            message:
              "The exact canonical automation and its creation receipt committed atomically.",
          });
        }, "critical"),
      );
      return {
        state: "completed",
        automationId,
        message:
          "The reviewed automation was created. Its schedule and later edits have an independent lifecycle.",
      };
    } catch (error) {
      // The transaction may have committed before its response was lost or revoked.
      // A completed receipt is atomic proof; later owner edits/deletion do not undo it.
      const actual = await this.receipt(job.id);
      if (actual?.state === "completed" && actual.fingerprint === fingerprint)
        return {
          state: "completed",
          automationId,
          message:
            "The reviewed automation was created. Its schedule and later edits have an independent lifecycle.",
        };
      const conflict = error instanceof QuickAutomationConflictError;
      await this.store.db.runRecoveryBookkeeping(() =>
        this.store.transaction(
          () =>
            this.write({
              ...receipt!,
              state: conflict ? "conflict" : "unknown",
              message: `Creation needs inspection; no replay or overwrite is allowed. ${String(error).slice(0, 500)}`,
            }),
          "critical",
        ),
      );
      return {
        state: "waiting",
        message: conflict
          ? "An existing automation occupies this quick job's ID. It was not overwritten; owner inspection is required."
          : "The quick automation creation result is unknown. Inspect Automations before issuing another creation.",
      };
    }
  }
}
