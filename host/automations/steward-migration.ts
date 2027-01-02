import { createHash } from "node:crypto";
import { keepsSchedule } from "./schedule";
import type { HostStore } from "../store";
import type {
  HostAutomation,
  HostAutomationInput,
} from "../../src/features/automations/model/hostAutomations";
import type { AutomationSchedule } from "../../src/features/automations/model/automationSchedule";
import type { HostSteward } from "../../src/features/tasks/model/hostStewards";

export const projectScanAutomationId = (id: string) =>
  `scan-${createHash("sha256").update(id).digest("hex").slice(0, 40)}`;

/** A schedule and its next run, owned by the steward's project-scan automation. */
export type StewardSchedule = AutomationSchedule & { nextRunAt: number };

/** A steward as stored. Its schedule lives on its project-scan automation; a row written
 * before that still carries the old schedule fields until its migration strips them. */
export type StoredSteward = Omit<HostSteward, keyof StewardSchedule> & Partial<StewardSchedule>;

/** Keep original definitions, proposals and history. Receipt gates legacy scheduling.
 * A `schedule` (from a save) rewrites the automation; without one the old stored fields seed it once. */
export async function migrateSteward(
  store: HostStore,
  steward: StoredSteward,
  schedule?: StewardSchedule,
  automationInput?: HostAutomationInput,
): Promise<string> {
  return store.transaction(async () => {
    await store.db.exec(
      "CREATE TABLE IF NOT EXISTS steward_automation_migrations (steward_id TEXT PRIMARY KEY, automation_id TEXT NOT NULL UNIQUE, original_value TEXT NOT NULL)",
    );
    const receipt = await store.db
      .prepare("SELECT automation_id FROM steward_automation_migrations WHERE steward_id=?")
      .get(steward.id);
    const id = receipt ? String(receipt.automation_id) : projectScanAutomationId(steward.id);
    const row = await store.db.prepare("SELECT value FROM automations WHERE id=?").get(id);
    if (receipt && !schedule) {
      await stripLegacySchedule(store, steward.id);
      return id;
    }
    if (!receipt && row) throw new Error("Project scan automation identity is already occupied.");
    const source: StewardSchedule | undefined =
      schedule ??
      (steward.scheduleKind && steward.time
        ? {
            scheduleKind: steward.scheduleKind,
            minute: steward.minute ?? 0,
            time: steward.time,
            dayOfWeek: steward.dayOfWeek ?? 0,
            nextRunAt: steward.nextRunAt ?? 0,
          }
        : undefined);
    if (!source) throw new Error("Steward schedule is missing.");
    const previous = row ? (JSON.parse(String(row.value)) as HostAutomation) : undefined;
    const configuration = automationInput ?? previous;
    const automation: HostAutomation = {
      ...configuration,
      id,
      template: { kind: "project-scan", sourceStewardId: steward.id },
      name: configuration?.name ?? "Project scan",
      prompt: steward.focus || "Inspect project and propose next work.",
      ...(steward.attachments ? { attachments: steward.attachments } : {}),
      projectId: steward.projectId,
      harness: steward.harness,
      providerAccountId: steward.providerAccountId,
      modelChoice: steward.modelChoice,
      model: steward.model,
      modelSettings: steward.modelSettings,
      runtimeMode: steward.runtimeMode,
      isolate: steward.isolate,
      maxRunMinutes: configuration?.maxRunMinutes ?? 20,
      maxRunsPerDay: configuration?.maxRunsPerDay ?? 0,
      enabled: steward.enabled,
      scheduleKind: source.scheduleKind,
      minute: source.minute,
      time: source.time,
      dayOfWeek: source.dayOfWeek,
      nextRunAt:
        previous && keepsSchedule(previous, { ...source, enabled: steward.enabled })
          ? previous.nextRunAt
          : source.nextRunAt,
      createdAt: previous?.createdAt ?? steward.createdAt,
      updatedAt: Math.max(steward.updatedAt, (previous?.updatedAt ?? -1) + 1),
      nativeMigrationState: previous?.nativeMigrationState,
      lastRunAt: previous?.lastRunAt ?? steward.lastRunAt,
      lastRunStatus: previous?.lastRunStatus ?? steward.lastRunStatus,
      lastRunError: previous?.lastRunError ?? steward.lastRunError,
      lastSessionId: previous?.lastSessionId ?? steward.lastSessionId,
      needsInput: previous?.needsInput,
    };
    await store.db
      .prepare(
        "INSERT INTO automations(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(id, JSON.stringify(automation));
    if (!receipt)
      await store.db
        .prepare(
          "INSERT INTO steward_automation_migrations(steward_id,automation_id,original_value) VALUES(?,?,?)",
        )
        .run(steward.id, id, JSON.stringify(steward));
    await stripLegacySchedule(store, steward.id);
    return id;
  });
}

/** Drops the schedule a steward row stored before its automation owned it. */
async function stripLegacySchedule(store: HostStore, stewardId: string): Promise<void> {
  await store.db
    .prepare(
      "UPDATE stewards SET value=json_remove(value,'$.scheduleKind','$.minute','$.time','$.dayOfWeek','$.nextRunAt') WHERE id=? AND json_type(value,'$.scheduleKind') IS NOT NULL",
    )
    .run(stewardId);
}
