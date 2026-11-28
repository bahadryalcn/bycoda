import type {
  AssistantNotification,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import type { RecordValue } from "../repository";
import { AssistantPrWatch } from "./assistant-pr-watch";
import { assistantJobNotificationBody } from "./assistant-job-holds";
import { nudgeStalledJobSessions, type JobsStallDeps } from "./assistant-jobs-stall";
import {
  storeTrackedWorkReader,
  type TrackedKind,
  type TrackedSessionReader,
  type TrackedWork,
  type TrackedWorkReader,
} from "./assistant-tracked-work-reader";

export type { TrackedKind, TrackedWork } from "./assistant-tracked-work-reader";
export const MAX_TRACKED_WORK = 200;
export const TRACKED_TERMINAL_MS = 7 * 24 * 60 * 60 * 1000;
const GONE_GRACE_MS = 5 * 60 * 1000;
const LABEL: Record<TrackedKind, string> = {
  goal: "Goal",
  task: "Task",
  crew: "Crew",
  job: "Job",
  automation: "Automation",
  session: "Session",
};
const NOTIFIED = new Set(["done", "failed", "waiting", "stalled"]);
const TERMINAL = new Set(["done", "failed", "cancelled", "gone"]);
const prefix = "tracked:";
const keyOf = (kind: TrackedKind, id: string) => `${prefix}${kind}:${id}`;
type Row = RecordValue & { value: TrackedWork };
/** `threadId` is the Room thread of direct work; a followed session needs none. */
export type TrackedWorkInput = Pick<TrackedWork, "kind" | "id" | "projectId" | "title"> &
  Partial<Pick<TrackedWork, "threadId" | "requestedBy" | "notify">>;
/** Names the followed work behind a notification: narration speaks its title, delivery rules read it. */
export type FollowedWork = Pick<TrackedWork, "kind" | "id" | "title"> & {
  requestedBy: NonNullable<TrackedWork["requestedBy"]>;
};
export type TrackedWorkNotification = Omit<AssistantNotification, "eligible" | "deferredReason"> & {
  followed?: FollowedWork;
};

export interface TrackedWorkDeps extends JobsStallDeps {
  notify(value: TrackedWorkNotification): Promise<void>;
  read?: TrackedWorkReader;
  /** Summary source of followed sessions, desktop-live ones included. */
  readSessionSummaries?: TrackedSessionReader;
}

/**
 * Work the Room/voice model started directly (goals, top-level tasks, crew runs).
 * Records are observation-only: tracking grants the assistant no authority over the work.
 */
export class AssistantTrackedWork {
  private readonly read: TrackedWorkReader;
  /** Pull requests the Room asked to follow; polled from the same tick. */
  readonly prWatch: AssistantPrWatch;
  /** One session list per project for the running tick, however many of its sessions are followed. */
  private sessionLists?: Map<string, ReturnType<TrackedSessionReader>>;
  constructor(private readonly deps: TrackedWorkDeps) {
    this.prWatch = new AssistantPrWatch(deps);
    this.read =
      deps.read ??
      storeTrackedWorkReader(deps.repository.store, (projectId) => {
        const lists = this.sessionLists;
        if (!lists) return deps.readSessionSummaries?.(projectId);
        if (!lists.has(projectId)) lists.set(projectId, deps.readSessionSummaries?.(projectId));
        return lists.get(projectId);
      });
  }
  /** Jobs mode only: one fixed follow-up per stall of the job's own workers. */
  nudgeStalled(
    job: { id: string },
    sessionIds: readonly string[],
    profile: Pick<AssistantProfile, "autonomy" | "stallMinutes">,
  ) {
    return nudgeStalledJobSessions(this.deps, job, sessionIds, profile);
  }
  private get store() {
    return this.deps.repository.store;
  }
  async track(input: TrackedWorkInput): Promise<void> {
    const id = keyOf(input.kind, input.id);
    await this.store.transaction(async () => {
      const existing = await this.deps.repository.get<Row>("runtime", id);
      // A followed session can take another turn: a finished follow is re-armed, a live one kept.
      const rearm = input.kind === "session" && existing && TERMINAL.has(existing.value.state);
      if (existing && !rearm) return;
      const now = this.deps.now();
      await this.deps.repository.put<Row>(
        "runtime",
        {
          id,
          version: existing?.version ?? 0,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          value: {
            ...input,
            threadId: input.threadId ?? "",
            title: input.title.slice(0, 200),
            createdAt: now,
            state: "tracked",
            stateAt: now,
          },
        },
        existing?.version,
      );
      // Terminal items go first, then the oldest; a full table never blocks new work.
      const rows = await this.store.db
        .prepare(
          "SELECT id FROM assistant_runtime WHERE id>='tracked:' AND id<'tracked;' AND deleted_at IS NULL ORDER BY json_extract(value,'$.value.terminalAt') IS NULL,updated_at,id",
        )
        .all();
      for (const row of rows.slice(0, Math.max(0, rows.length - MAX_TRACKED_WORK)))
        await this.store.db.prepare("DELETE FROM assistant_runtime WHERE id=?").run(row.id);
    }, "critical");
  }
  /** Stops following one item of the project; false when it was not followed. */
  async untrack(kind: TrackedKind, id: string, projectId: string): Promise<boolean> {
    const key = keyOf(kind, id);
    return this.store.transaction(async () => {
      const existing = await this.deps.repository.get<Row>("runtime", key);
      if (!existing || existing.value.projectId !== projectId) return false;
      await this.store.db.prepare("DELETE FROM assistant_runtime WHERE id=?").run(key);
      return true;
    }, "critical");
  }
  /** Polls canonical status and queues one notification per item per notable state. */
  async tick(profile: Pick<AssistantProfile, "stallMinutes">): Promise<void> {
    await this.prWatch.tick().catch((error) => this.deps.onError?.(error));
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM assistant_runtime WHERE id>='tracked:' AND id<'tracked;' AND deleted_at IS NULL ORDER BY updated_at,id LIMIT ?",
      )
      .all(MAX_TRACKED_WORK * 2);
    this.sessionLists = new Map();
    try {
      await this.tickRows(rows, profile);
    } finally {
      this.sessionLists = undefined;
    }
  }
  private async tickRows(
    rows: readonly Record<string, unknown>[],
    profile: Pick<AssistantProfile, "stallMinutes">,
  ): Promise<void> {
    for (const raw of rows) {
      const row = JSON.parse(String(raw.value)) as Row,
        item = row.value,
        now = this.deps.now();
      try {
        if (item.terminalAt !== undefined && now - item.terminalAt > TRACKED_TERMINAL_MS) {
          await this.store.db.prepare("DELETE FROM assistant_runtime WHERE id=?").run(row.id);
          continue;
        }
        // A session follow covers one turn: after its finish or failure only a new follow
        // (`track`) reports again. Waiting and stalled keep it open.
        if (item.kind === "session" && (item.state === "done" || item.state === "failed")) continue;
        const seen = await this.read(item, { now, stallMs: profile.stallMinutes * 60000 });
        const next = seen ?? {
          state: now - item.createdAt > GONE_GRACE_MS ? ("gone" as const) : ("active" as const),
        };
        const title = (seen?.title ?? item.title).slice(0, 200);
        const changed = next.state !== item.state;
        if (!changed && title === item.title) continue;
        const label = `${LABEL[item.kind]}: ${title}`;
        await this.store.transaction(async () => {
          const { terminalAt, ...rest } = item;
          await this.deps.repository.put<Row>(
            "runtime",
            {
              ...row,
              updatedAt: now,
              value: {
                ...rest,
                title,
                state: next.state,
                stateAt: changed ? now : item.stateAt,
                ...(!changed
                  ? terminalAt === undefined
                    ? {}
                    : { terminalAt }
                  : TERMINAL.has(next.state)
                    ? { terminalAt: now }
                    : {}),
              },
            },
            row.version,
          );
          if (!changed || !NOTIFIED.has(next.state)) return;
          const body =
            next.state === "done"
              ? [`${LABEL[item.kind]} is done.`, next.verification].filter(Boolean).join(" ")
              : assistantJobNotificationBody(
                  next.state,
                  next.summary ?? (next.state === "failed" ? `${LABEL[item.kind]} failed.` : ""),
                  next.waitingReason,
                  profile.stallMinutes,
                );
          await this.deps.notify({
            id: `${row.id}:${next.state}${next.turn ? `:${next.turn}` : ""}`,
            kind: `job.${next.state}` as TrackedWorkNotification["kind"],
            title: label,
            body,
            createdAt: now,
            projectId: item.projectId,
            projectIds: [item.projectId],
            ...(item.requestedBy
              ? {
                  followed: {
                    kind: item.kind,
                    id: item.id,
                    title,
                    requestedBy: item.requestedBy,
                  },
                }
              : {}),
          });
        }, "critical");
      } catch (error) {
        this.deps.onError?.(error);
      }
    }
  }
}
