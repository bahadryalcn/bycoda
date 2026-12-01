import type { AssistantSessionManagement, SessionMessageAuthor } from "./session";
import type { SubagentAddress } from "./subagentRelay";

const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
export function assistantSessionManagement(value: unknown): AssistantSessionManagement | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  if (
    row.assistant !== true ||
    (row.jobId !== undefined) === (row.supervisionId !== undefined) ||
    bounded(row.jobId, 200) === bounded(row.supervisionId, 200) ||
    !Number.isSafeInteger(row.managedAt) ||
    (row.managedAt as number) < 0
  )
    return;
  return {
    assistant: true,
    managedAt: row.managedAt as number,
    ...(bounded(row.jobId, 200)
      ? { jobId: row.jobId }
      : { supervisionId: row.supervisionId as string }),
  };
}
/** Validates display provenance only. This does not establish an execution grant. */
export function sessionMessageAuthor(value: unknown): SessionMessageAuthor | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  if (row.kind === "delegation") {
    if (
      !bounded(row.runId, 200) ||
      !bounded(row.title, 400) ||
      (row.reason !== "completion" && row.reason !== "message")
    )
      return;
    return { kind: "delegation", runId: row.runId, title: row.title, reason: row.reason };
  }
  if (!bounded(row.name, 200) || !bounded(row.reason, 200)) return;
  if (row.kind === "subagent") {
    const address = row.address as Record<string, unknown> | null | undefined;
    if (
      !bounded(row.blockId, 200) ||
      row.reason !== "message" ||
      !address ||
      typeof address !== "object" ||
      !bounded(address.harness, 40) ||
      !bounded(address.providerSessionId, 200) ||
      !bounded(address.id, 200)
    )
      return;
    return {
      kind: "subagent",
      name: row.name,
      blockId: row.blockId,
      address: {
        harness: address.harness as SubagentAddress["harness"],
        providerSessionId: address.providerSessionId,
        id: address.id,
      },
      reason: "message",
    };
  }
  if (row.kind === "assistant-room") {
    if (
      !bounded(row.threadId, 200) ||
      !bounded(row.operationId, 1000) ||
      (row.reason !== "kickoff" && row.reason !== "message") ||
      row.jobId !== undefined ||
      row.supervisionId !== undefined
    )
      return;
    return {
      kind: "assistant-room",
      name: row.name,
      threadId: row.threadId,
      reason: row.reason,
      operationId: row.operationId,
    };
  }
  if (row.kind === "assistant-manual") {
    if (
      !bounded(row.supervisionId, 200) ||
      row.jobId !== undefined ||
      !bounded(row.operationId, 1000) ||
      !["nudge", "answer", "steer", "kickoff"].includes(row.reason) ||
      (row.activityId !== undefined && !bounded(row.activityId, 200))
    )
      return;
    return {
      kind: "assistant-manual",
      name: row.name,
      supervisionId: row.supervisionId,
      reason: row.reason as "nudge" | "answer" | "steer" | "kickoff",
      operationId: row.operationId,
      ...(row.activityId ? { activityId: row.activityId as string } : {}),
    };
  }
  if (row.kind === "assistant") {
    if (
      !bounded(row.jobId, 200) ||
      row.supervisionId !== undefined ||
      !bounded(row.operationId, 1000) ||
      !["nudge", "answer", "steer", "kickoff"].includes(row.reason)
    )
      return;
    if (row.activityId !== undefined && !bounded(row.activityId, 200)) return;
    return {
      kind: "assistant",
      name: row.name,
      jobId: row.jobId,
      reason: row.reason as "nudge" | "answer" | "steer" | "kickoff",
      operationId: row.operationId,
      ...(row.activityId ? { activityId: row.activityId as string } : {}),
    };
  }
  if (
    (row.kind === "task" ||
      row.kind === "automation" ||
      row.kind === "steward" ||
      row.kind === "conversation") &&
    bounded(row.id, 200)
  ) {
    if (row.operationId !== undefined && !bounded(row.operationId, 1000)) return;
    return {
      kind: row.kind,
      id: row.id,
      name: row.name,
      reason: row.reason,
      ...(row.operationId ? { operationId: row.operationId as string } : {}),
    };
  }
}
