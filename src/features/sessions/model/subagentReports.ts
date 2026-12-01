import type { QueuedMessage } from "./session";

type Row = Pick<QueuedMessage, "id" | "author" | "deliveryUnknown">;

/**
 * A report from a subagent: a completion notice or an agent message. A `session_control_` row is
 * a deliberate `sessions.message` from another conversation or the assistant, not a report.
 */
export function isSubagentReport(row: Pick<Row, "id" | "author"> | undefined): boolean {
  return !!row && (row.author?.kind === "delegation" || row.id.startsWith("agent_message_"));
}

/**
 * The rows that say what comes next or need the owner: every message except a subagent report
 * that merely waits. A report whose delivery is unconfirmed needs the owner, so it counts.
 */
export function rowsBesideReports<T extends Row>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.deliveryUnknown || !isSubagentReport(row));
}
