import { assertDomainAuthority, HostDomainRefusalError, type HostDomainContext } from "../context";
import {
  type AutoSettleSettings,
  type SessionLifecycleRecord,
  type SessionLifecycleStore,
} from "./lifecycle-model";

const DAY_MS = 86_400_000;
/** Saves that land just after a settle are not new activity (the sidebar uses the same grace). */
const SETTLE_ACTIVITY_GRACE_MS = 5000;
/** Automatic settling persists this many sessions per lifecycle file write. */
const AUTO_SETTLE_BATCH = 100;

export interface SessionRunState {
  exists: boolean;
  running: boolean;
  /** Queued follow-ups not yet sent. */
  queued: number;
  /** Latest conversation activity timestamp, used to detect a stale settle superseded by new work. */
  lastActivityAt?: number;
}

/** What automatic settling reads about one Host session. */
export interface SessionActivity {
  sessionId: string;
  lastActivityAt: number;
  pinned: boolean;
  archived: boolean;
  running: boolean;
  /** Waiting for an approval or an answer. */
  needsInput: boolean;
}

export interface SessionLifecyclePorts {
  runState(sessionId: string): Promise<SessionRunState>;
  /** Every session on this Host with what automatic settling needs. */
  activity(): Promise<SessionActivity[]>;
  /** Sets the session's archive flag, as the owner's Archive action does. */
  archive(sessionId: string): Promise<void>;
  now(): number;
}

/** A settings change; an omitted window keeps the saved one. */
export type AutoSettleChange = Partial<AutoSettleSettings>;

export interface TurnOutcome {
  cancelled?: boolean;
  error?: string;
  interrupted?: boolean;
}

/**
 * Settle and un-settle, modelled on the reference app: settling moves a finished session out of the active
 * list and never locks it. A new message wakes it. Settling a running session applies when the
 * turn ends; a failed turn or a queued follow-up leaves it active. Automatic settling picks idle
 * sessions that are not pinned, archived, running, queued or waiting for input, and never one
 * the owner un-settled since its last message. Pin and tasks are never changed here; archive
 * only by the opt-in automatic archiving of sessions that stayed settled, which is reversible.
 */
export function createSessionLifecycleService(
  store: SessionLifecycleStore,
  ports: SessionLifecyclePorts,
) {
  const settled = (
    current: SessionLifecycleRecord,
    by: "owner" | "auto",
  ): SessionLifecycleRecord => ({
    sessionId: current.sessionId,
    participants: current.participants,
    state: "settled",
    settledAt: ports.now(),
    settledBy: by,
  });
  const active = (
    current: SessionLifecycleRecord,
    keepActive: boolean,
  ): SessionLifecycleRecord => ({
    sessionId: current.sessionId,
    participants: current.participants,
    state: "active",
    ...(keepActive ? { keepActive: true } : {}),
  });
  const write = (
    sessionId: string,
    change: (current: SessionLifecycleRecord) => SessionLifecycleRecord,
  ) =>
    store.update(sessionId, (current) => {
      const next = change(current);
      return { next, result: next };
    });

  const hasActivitySinceSettle = (
    record: SessionLifecycleRecord,
    lastActivityAt: number | undefined,
  ): boolean =>
    record.state === "settled" &&
    record.settledAt !== undefined &&
    lastActivityAt !== undefined &&
    lastActivityAt > record.settledAt + SETTLE_ACTIVITY_GRACE_MS;

  const service = {
    get: (sessionId: string) => store.get(sessionId),

    /** Sessions that are settled or waiting to settle; the sidebar files them on their shelf. */
    async list(): Promise<SessionLifecycleRecord[]> {
      return (await store.list()).filter((record) => record.state !== "active");
    },

    async settle(sessionId: string, context: HostDomainContext): Promise<SessionLifecycleRecord> {
      await assertDomainAuthority(context);
      const state = await ports.runState(sessionId);
      if (!state.exists) throw new Error("Session not found");
      return write(sessionId, (current) => {
        if (
          current.state === "settled" &&
          !state.running &&
          !hasActivitySinceSettle(current, state.lastActivityAt)
        )
          return current;
        if (state.running)
          return {
            sessionId,
            participants: current.participants,
            state: "settling",
            settleRequestedAt: ports.now(),
          };
        return settled(current, "owner");
      });
    },

    /** Back to the active list; automatic settling leaves it alone until the next message. */
    async unsettle(sessionId: string, context: HostDomainContext): Promise<SessionLifecycleRecord> {
      await assertDomainAuthority(context);
      return write(sessionId, (current) => active(current, true));
    },

    /** A new message or queue change: the session is active work again. */
    async wake(sessionId: string): Promise<SessionLifecycleRecord> {
      const current = await store.get(sessionId);
      if (current.state === "active" && !current.keepActive) return current;
      return write(sessionId, (row) => active(row, false));
    },

    /** A turn ended. A pending settle applies unless the turn failed or follow-ups wait. */
    async turnEnded(sessionId: string, outcome: TurnOutcome = {}): Promise<SessionLifecycleRecord> {
      const current = await store.get(sessionId);
      if (current.state !== "settling") return current;
      const state = await ports.runState(sessionId);
      if (!state.exists || state.running) return current;
      const failed = Boolean(outcome.error) && !outcome.cancelled;
      return write(sessionId, (row) => {
        if (row.state !== "settling") return row;
        return failed || state.queued > 0 ? active(row, false) : settled(row, "owner");
      });
    },

    /** Restart recovery: a settle that waited for a turn the Host no longer runs applies now,
     *  and any stale settled record superseded by newer activity wakes back to active. */
    async recover(): Promise<number> {
      let finished = 0;
      const records = await store.list();
      for (const record of records) {
        if (record.state !== "settling") continue;
        if ((await service.turnEnded(record.sessionId)).state === "settled") finished += 1;
      }
      const settledById = new Map(
        records
          .filter((record) => record.state === "settled" && record.settledAt !== undefined)
          .map((record) => [record.sessionId, record]),
      );
      if (settledById.size > 0) {
        const staleIds: string[] = [];
        const activityById = new Map<string, number>();
        for (const row of await ports.activity()) {
          const record = settledById.get(row.sessionId);
          if (!record || !hasActivitySinceSettle(record, row.lastActivityAt)) continue;
          staleIds.push(row.sessionId);
          activityById.set(row.sessionId, row.lastActivityAt);
        }
        for (let index = 0; index < staleIds.length; index += AUTO_SETTLE_BATCH) {
          const batch = staleIds.slice(index, index + AUTO_SETTLE_BATCH);
          await store.updateMany(batch, (current) =>
            hasActivitySinceSettle(current, activityById.get(current.sessionId))
              ? { next: active(current, false), result: true }
              : { next: current, result: false },
          );
        }
      }
      return finished;
    },

    autoSettleSettings: () => store.autoSettleSettings(),

    async configure(
      settings: AutoSettleChange,
      context: HostDomainContext,
    ): Promise<AutoSettleSettings> {
      await assertDomainAuthority(context);
      return store.updateAutoSettleSettings((current) => ({
        afterDays: settings.afterDays === undefined ? current.afterDays : settings.afterDays,
        archiveAfterDays:
          settings.archiveAfterDays === undefined
            ? current.archiveAfterDays
            : settings.archiveAfterDays,
      }));
    },

    /** Settles every idle candidate; returns how many sessions it settled. */
    async autoSettle(): Promise<number> {
      const { afterDays } = await store.autoSettleSettings();
      if (afterDays === null) return 0;
      const cutoff = ports.now() - afterDays * DAY_MS;
      const records = new Map((await store.list()).map((record) => [record.sessionId, record]));
      const eligible = (record: SessionLifecycleRecord | undefined, lastActivityAt: number) =>
        !record ||
        (record.state === "active" && !record.keepActive) ||
        hasActivitySinceSettle(record, lastActivityAt);
      let count = 0;
      let batch: string[] = [];
      const activityById = new Map<string, number>();
      // One file write per batch; each row is re-read inside it, so a wake or un-settle that
      // landed since the checks keeps its session active. A failed batch leaves earlier ones saved.
      const flush = async () => {
        const ids = batch;
        batch = [];
        if (!ids.length) return;
        const results = await store.updateMany(ids, (current) =>
          eligible(current, activityById.get(current.sessionId) ?? 0)
            ? { next: settled(current, "auto"), result: true }
            : { next: current, result: false },
        );
        count += results.filter(Boolean).length;
      };
      for (const row of await ports.activity()) {
        if (row.pinned || row.archived || row.running || row.needsInput) continue;
        if (row.lastActivityAt >= cutoff) continue;
        const record = records.get(row.sessionId);
        if (!eligible(record, row.lastActivityAt)) continue;
        // The queue is read last, only for sessions that pass every cheaper test.
        const state = await ports.runState(row.sessionId);
        if (!state.exists || state.running || state.queued > 0) continue;
        activityById.set(row.sessionId, row.lastActivityAt);
        batch.push(row.sessionId);
        if (batch.length >= AUTO_SETTLE_BATCH) await flush();
      }
      await flush();
      return count;
    },

    /**
     * Archives sessions settled for the archive window; returns how many it archived. Pinned,
     * running, queued and waiting sessions stay, as does one that woke since it settled.
     */
    async autoArchive(): Promise<number> {
      const { archiveAfterDays } = await store.autoSettleSettings();
      if (archiveAfterDays === null) return 0;
      const cutoff = ports.now() - archiveAfterDays * DAY_MS;
      const records = new Map((await store.list()).map((record) => [record.sessionId, record]));
      let count = 0;
      for (const row of await ports.activity()) {
        if (row.pinned || row.archived || row.running || row.needsInput) continue;
        const record = records.get(row.sessionId);
        if (record?.state !== "settled" || record.settledAt === undefined) continue;
        if (record.settledAt >= cutoff) continue;
        if (row.lastActivityAt > record.settledAt + SETTLE_ACTIVITY_GRACE_MS) continue;
        const state = await ports.runState(row.sessionId);
        if (!state.exists || state.running || state.queued > 0) continue;
        // A wake between the list read and now keeps the session out of the archive.
        if ((await store.get(row.sessionId)).state !== "settled") continue;
        try {
          await ports.archive(row.sessionId);
        } catch (error) {
          // A turn can start between the last read and the engine's commit.
          if (error instanceof HostDomainRefusalError && error.code === "COMMAND_BUSY") continue;
          throw error;
        }
        count += 1;
      }
      return count;
    },
  };
  return service;
}

export type SessionLifecycleService = ReturnType<typeof createSessionLifecycleService>;
