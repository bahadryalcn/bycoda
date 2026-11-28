import type { DockAgentStatus } from "../model/activityDock";

/** Card columns for the run counts that fill even card rows; every other count is a row list. */
const CARD_COLUMNS: Readonly<Record<number, number>> = { 2: 2, 3: 3, 4: 2, 6: 3 };

export type SubagentGroupLayout = { kind: "cards"; columns: number } | { kind: "list" };

/** Two, three, four and six runs are full rows of cards (2, 3, 2×2, 3×2); one, five and more are one full-width row each. */
export function subagentGroupLayout(count: number): SubagentGroupLayout {
  const columns = CARD_COLUMNS[count];
  return columns ? { kind: "cards", columns } : { kind: "list" };
}

/** The header counter of the row list: how many runs finished, and how many of those that ended did not succeed. */
export function subagentGroupProgress(statuses: readonly DockAgentStatus[]): {
  done: number;
  failed: number;
  total: number;
} {
  return {
    done: statuses.filter((status) => status === "done").length,
    failed: statuses.filter((status) => status === "failed").length,
    total: statuses.length,
  };
}
