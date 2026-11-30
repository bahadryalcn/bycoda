import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { sessionDeleteRequest } from "../../features/sessions/model/confirmSessionDelete";
import { t } from "../../shared/i18n";
import type { AppConfirmRequest } from "../../shared/model/appConfirm";
import { groupByOwner } from "./linkedProjectList";

/**
 * "Archive all" and "Delete all" on the Settled shelf of a project that is on several computers.
 * The shelf lists every computer's settled sessions, so each row goes to the Host that owns it
 * and one computer failing never hides or undoes what another did.
 */

export type ShelfBatch = { cwd: string; sessions: SessionSummary[] };

export type ShelfPlan = {
  /** What will be acted on, one batch per owner. Rows of unreachable owners are not in it. */
  batches: ShelfBatch[];
  /** Running sessions, which stay. */
  skippedRunning: number;
  /** Rows whose computer cannot be reached now: never acted on and never counted. */
  unreachable: number;
};

export function planShelfBatches(
  sessions: readonly SessionSummary[],
  can: {
    reachable: (session: SessionSummary) => boolean;
    running: (session: SessionSummary) => boolean;
  },
): ShelfPlan {
  const batches: ShelfBatch[] = [];
  let skippedRunning = 0;
  let unreachable = 0;
  for (const group of groupByOwner(sessions)) {
    const reachable = group.sessions.filter(can.reachable);
    unreachable += group.sessions.length - reachable.length;
    const idle = reachable.filter((session) => !can.running(session));
    skippedRunning += reachable.length - idle.length;
    if (idle.length > 0) batches.push({ cwd: group.cwd, sessions: idle });
  }
  return { batches, skippedRunning, unreachable };
}

/** The shared delete dialog's wording, plus one line per computer with its count. */
export function shelfDeleteRequest(
  plan: ShelfPlan,
  labelOf: (cwd: string) => string,
): AppConfirmRequest {
  const count = plan.batches.reduce((total, batch) => total + batch.sessions.length, 0);
  const request = sessionDeleteRequest({ count, skippedRunning: plan.skippedRunning });
  if (plan.batches.length < 2) return request;
  const lines = plan.batches.map((batch) =>
    t("{p0}: {p1}", { p0: labelOf(batch.cwd), p1: batch.sessions.length }),
  );
  return {
    ...request,
    message: `${request.message}\n${lines.join("\n")}`,
  };
}

export type ShelfOutcome = { cwd: string; failure?: unknown };

/**
 * Runs every owner's batch on its own, all of them even when one fails. Within one owner the
 * `run` callback stops at its first failure, which is reported with that owner.
 */
export async function runShelfBatches(
  batches: readonly ShelfBatch[],
  run: (batch: ShelfBatch) => Promise<unknown>,
): Promise<ShelfOutcome[]> {
  const settled = await Promise.allSettled(batches.map((batch) => run(batch)));
  return settled.map((result, index) => ({
    cwd: batches[index].cwd,
    ...(result.status === "rejected" ? { failure: result.reason } : {}),
  }));
}
