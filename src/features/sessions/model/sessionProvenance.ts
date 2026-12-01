import { SessionMessageAuthorSchema } from "../../../shared/model/host-contracts/message-author";
import type { AssistantSessionManagement, SessionMessageAuthor } from "./session";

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
/**
 * Validates display provenance only. This does not establish an execution grant. It is the check
 * that Host clients use too, so a row either keeps its exact author everywhere or is not read.
 */
export function sessionMessageAuthor(value: unknown): SessionMessageAuthor | undefined {
  return SessionMessageAuthorSchema.safeParse(value).data;
}
