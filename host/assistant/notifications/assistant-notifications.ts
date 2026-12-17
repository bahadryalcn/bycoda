import type {
  AssistantEffectivePresence,
  AssistantNotification,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import { taskNeedsInput } from "../../../src/shared/model/host-contracts/task-stop";
import { assistantPolicy } from "../../../src/shared/model/assistantPolicy";
import type { StoreDatabase } from "../../store-db";
import { assistantNotificationUrgent } from "../work/assistant-job-holds";
import type { FollowedWork } from "../work/assistant-tracked-work";

const DAY = 86_400_000;
/** Pending notifications expire after seven days, matching Assistant trash retention. */
export const PENDING_NOTIFICATION_TTL_MS = 7 * DAY;
const RETIRE_BATCH = 1000;

export type PendingNotification = Omit<AssistantNotification, "eligible" | "deferredReason"> & {
  acknowledgedAt?: number;
  supersededBy?: string;
  /** Set for work the assistant or the owner asked to follow; never leaves the Host. */
  followed?: FollowedWork;
};

type NotificationPorts = {
  db: Pick<StoreDatabase, "prepare" | "readScope">;
  presence(): Promise<AssistantEffectivePresence>;
  now(): number;
  manualPolicy(): Promise<{ enabled: boolean; projectIds: string[] }>;
  profile(): Promise<AssistantProfile>;
  taskNotificationAllowed?(notification: AssistantNotification): Promise<boolean>;
  jobWaitingApprovals(jobId: string): Promise<boolean>;
  safeOutput(text: string): Promise<string>;
};

/** Retires pending notifications belonging to a deleted job so they no longer occupy the pending window. */
export async function retireJobNotifications(
  db: Pick<StoreDatabase, "prepare">,
  jobId: string,
  now: number,
): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE assistant_runtime
       SET value = json_set(value, '$.value.supersededBy', 'job:deleted', '$.updatedAt', ?, '$.version', version + 1),
           version = version + 1,
           updated_at = ?
       WHERE id >= 'notification:' AND id < 'notification;'
         AND deleted_at IS NULL
         AND json_extract(value, '$.value.acknowledgedAt') IS NULL
         AND json_extract(value, '$.value.supersededBy') IS NULL
         AND json_extract(value, '$.value.jobId') = ?`,
    )
    .run(now, now, jobId);
  return Number(result?.changes ?? 0);
}

/**
 * Retires stale pending notifications past their lifetime or linked to deleted/purged jobs.
 * Rows are marked with `supersededBy` rather than deleted so deterministic `notification:*`
 * keys keep preventing duplicate re-enqueueing on replay.
 */
export async function retireStaleNotifications(
  db: Pick<StoreDatabase, "prepare">,
  now: number,
): Promise<number> {
  const cutoff = now - PENDING_NOTIFICATION_TTL_MS;
  const expired = await db
    .prepare(
      `UPDATE assistant_runtime
       SET value = json_set(value, '$.value.supersededBy', 'expired', '$.updatedAt', ?, '$.version', version + 1),
           version = version + 1,
           updated_at = ?
       WHERE id IN (
         SELECT id FROM assistant_runtime
         WHERE id >= 'notification:' AND id < 'notification;'
           AND deleted_at IS NULL
           AND json_extract(value, '$.value.acknowledgedAt') IS NULL
           AND json_extract(value, '$.value.supersededBy') IS NULL
           AND coalesce(json_extract(value, '$.value.createdAt'), updated_at) <= ?
         ORDER BY updated_at, id
         LIMIT ${RETIRE_BATCH}
       )`,
    )
    .run(now, now, cutoff);
  const deletedJobs = await db
    .prepare(
      `UPDATE assistant_runtime
       SET value = json_set(value, '$.value.supersededBy', 'job:deleted', '$.updatedAt', ?, '$.version', version + 1),
           version = version + 1,
           updated_at = ?
       WHERE id IN (
         SELECT id FROM assistant_runtime
         WHERE id >= 'notification:' AND id < 'notification;'
           AND deleted_at IS NULL
           AND json_extract(value, '$.value.acknowledgedAt') IS NULL
           AND json_extract(value, '$.value.supersededBy') IS NULL
           AND json_extract(value, '$.value.jobId') IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM assistant_jobs j
             WHERE j.id = json_extract(assistant_runtime.value, '$.value.jobId')
               AND j.deleted_at IS NULL
           )
         ORDER BY updated_at, id
         LIMIT ${RETIRE_BATCH}
       )`,
    )
    .run(now, now);
  return Number(expired?.changes ?? 0) + Number(deletedJobs?.changes ?? 0);
}

/** Current pending notifications with their source, task identity and delivery policy revalidated. */
export async function readAssistantNotifications(
  profile: AssistantProfile,
  ports: NotificationPorts,
): Promise<AssistantNotification[]> {
  const now = ports.now();
  const cutoff = now - PENDING_NOTIFICATION_TTL_MS;
  const rows = await ports.db.readScope(() =>
    ports.db
      .prepare(
        `SELECT value FROM assistant_runtime
       WHERE id>='notification:' AND id<'notification;'
         AND deleted_at IS NULL
         AND json_extract(value,'$.value.acknowledgedAt') IS NULL
         AND json_extract(value,'$.value.supersededBy') IS NULL
         AND coalesce(json_extract(value,'$.value.createdAt'), updated_at) > ?
         AND (
           json_extract(value,'$.value.jobId') IS NULL
           OR EXISTS (
             SELECT 1 FROM assistant_jobs j
             WHERE j.id = json_extract(assistant_runtime.value,'$.value.jobId')
               AND j.deleted_at IS NULL
           )
         )
         AND (?=1 OR json_extract(value,'$.value.kind') NOT IN ('task.done','task.needsInput'))
       ORDER BY updated_at DESC, id DESC
       LIMIT 100`,
      )
      .all(cutoff, ports.taskNotificationAllowed ? 1 : 0),
  );
  if (!rows.length) return [];
  const presence = await ports.presence(),
    hour = new Date(now).getHours();
  const quiet =
    profile.quietStart !== profile.quietEnd &&
    (profile.quietStart < profile.quietEnd
      ? hour >= profile.quietStart && hour < profile.quietEnd
      : hour >= profile.quietStart || hour < profile.quietEnd);
  const approvals = new Map<string, Promise<boolean>>();
  const disclosed = await Promise.all(
    rows.map(async (row) => {
      const {
        acknowledgedAt: _,
        supersededBy: __,
        followed,
        ...value
      } = (JSON.parse(row.value) as { value: PendingNotification }).value;
      if (value.createdAt <= cutoff) return null;
      if (value.kind === "task.done" || value.kind === "task.needsInput") {
        if (
          !value.projectId ||
          !value.taskId ||
          value.taskCreatedAt === undefined ||
          !ports.taskNotificationAllowed ||
          !(await ports.taskNotificationAllowed({
            ...value,
            eligible: false,
            deferredReason: "unknown",
          }))
        )
          return null;
        const currentManual = await ports.manualPolicy();
        const currentProfile = await ports.profile();
        const currentPolicy = assistantPolicy(currentProfile);
        if (
          !currentManual.enabled ||
          !currentManual.projectIds.includes(value.projectId) ||
          !currentProfile.enabled ||
          !currentProfile.setupComplete ||
          (value.kind === "task.done"
            ? !currentPolicy.observationTaskDone
            : !currentPolicy.observationTaskNeedsInput)
        )
          return null;
        const row = await ports.db.prepare("SELECT value FROM tasks WHERE id=?").get(value.taskId);
        const task = row
          ? (JSON.parse(String(row.value)) as {
              id?: string;
              projectId?: string;
              status?: string;
              stop?: { nextAction: string };
              createdAt?: number;
            })
          : undefined;
        if (
          !task ||
          task.id !== value.taskId ||
          task.projectId !== value.projectId ||
          task.createdAt !== value.taskCreatedAt ||
          (value.kind === "task.done"
            ? task.status !== "done"
            : !taskNeedsInput(task) || task.status === "done")
        )
          return null;
        if (
          !(await ports.taskNotificationAllowed({
            ...value,
            eligible: false,
            deferredReason: "unknown",
          }))
        )
          return null;
      }
      let urgent = assistantNotificationUrgent(value.kind);
      if (value.kind === "job.waiting" && value.jobId) {
        let pending = approvals.get(value.jobId);
        if (!pending) {
          pending = ports.jobWaitingApprovals(value.jobId);
          approvals.set(value.jobId, pending);
        }
        urgent = await pending;
      }
      // Followed work that needs the owner is urgent: it reaches a phone even when the policy only lets urgent items through.
      if (followed && value.kind === "job.waiting") urgent = true;
      const policy = assistantPolicy(profile),
        choice = presence === "present" ? policy.notificationPresent : policy.notificationAway;
      const reason: AssistantNotification["deferredReason"] =
        !profile.enabled || !profile.setupComplete
          ? "unknown"
          : presence === "dnd"
            ? "dnd"
            : quiet && !(followed && value.kind === "job.waiting" && presence !== "present")
              ? // Followed work that needs the owner is the one thing that skips quiet hours (D2).
                "quiet"
              : // Followed work reaches an owner who is away whatever the away policy says; a present owner keeps the policy.
                (followed && presence !== "present") ||
                  choice === "all" ||
                  (choice === "urgent" && urgent)
                ? null
                : presence === "present"
                  ? "settings"
                  : presence;
      return {
        ...value,
        title: (await ports.safeOutput(value.title)).slice(0, 200),
        body: (await ports.safeOutput(value.body)).slice(0, 2000),
        eligible: reason === null,
        deferredReason: reason,
        urgent,
        repeatCount: profile.urgentNotificationRepeats ?? 2,
        repeatIntervalMinutes: profile.urgentNotificationIntervalMinutes ?? 30,
      };
    }),
  );
  return disclosed.filter((item) => item !== null).slice(0, 100);
}
