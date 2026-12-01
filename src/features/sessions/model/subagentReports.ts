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
 * The rows the owner can see: every message except a delegation notice that merely waits, which
 * the queue panel does not list. An unconfirmed one needs the owner, so it counts. So does an
 * `agent_message_` row without an author: it is a report, but the panel lists it.
 */
export function rowsBesideReports<T extends Row>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.deliveryUnknown || row.author?.kind !== "delegation");
}
