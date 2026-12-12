import type { DockAgentStatus } from "../model/activityDock";

/** Card columns for the run counts that fill even card rows; every other count is a row list. */
const CARD_COLUMNS: Readonly<Record<number, number>> = { 2: 2, 3: 3, 4: 2, 6: 3 };

export type SubagentGroupLayout = { kind: "cards"; columns: number } | { kind: "list" };

/** Two, three, four and six runs are full rows of cards (2, 3, 2×2, 3×2); one, five and more are one full-width row each. */
export function subagentGroupLayout(count: number): SubagentGroupLayout {
  const columns = CARD_COLUMNS[count];
  return columns ? { kind: "cards", columns } : { kind: "list" };
}

export type SubagentGroupRun = {
  id: string;
  status: DockAgentStatus;
  needsInput: boolean;
  stopFailed: boolean;
};

export type SubagentGroupSummary = {
  /** What the line's mark says: the most pressing state of any run. */
  state: DockAgentStatus | "needsInput";
  needsInput: number;
  failed: number;
  interrupted: number;
  stopped: number;
  done: number;
  total: number;
  /** Runs that stay visible while the group is closed. */
  attention: string[];
  /** The run the line names: waiting, failed, interrupted, running, then the first. */
  focus?: string;
};

export function subagentGroupSummary(runs: readonly SubagentGroupRun[]): SubagentGroupSummary {
  const waiting = runs.filter((run) => run.needsInput && run.status === "running");
  const of = (status: DockAgentStatus) => runs.filter((run) => run.status === status);
  const failed = of("failed");
  const interrupted = of("interrupted");
  const running = of("running");
  const stopped = of("stopped");
  return {
    state: waiting.length
      ? "needsInput"
      : failed.length
        ? "failed"
        : interrupted.length
          ? "interrupted"
          : running.length
            ? "running"
            : stopped.length
              ? "stopped"
              : "done",
    needsInput: waiting.length,
    failed: failed.length,
    interrupted: interrupted.length,
    stopped: stopped.length,
    done: of("done").length,
    total: runs.length,
    attention: runs
      .filter(
        (run) =>
          run.needsInput ||
          run.stopFailed ||
          run.status === "failed" ||
          run.status === "interrupted",
      )
      .map((run) => run.id),
    focus: (waiting[0] ?? failed[0] ?? interrupted[0] ?? running[0] ?? runs[0])?.id,
  };
}
