import type { UserQuestionReply } from "../../../shared/model/userQuestion";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import type { HostCommand, HostSession } from "./protocol";
import { remoteIntentAuthorityMatches } from "./remoteOutbox";
import { stopRunEnded } from "./remoteTurnStop";

/** Only the ordinary send path owns these messages. Queues and app requests
 * have their own recovery rules. A visible snapshot can prompt a check, but
 * settling without a receipt requires a fresh Host read under the same authority. */
export function savedSendState(command: HostCommand | undefined, host: HostSession | undefined) {
  if (
    command?.type !== "send" ||
    command.queued ||
    isAppRequestId(command.commandId) ||
    !host ||
    host.session.id !== command.sessionId ||
    !remoteIntentAuthorityMatches(command, host)
  )
    return undefined;
  const block = host.session.blocks.find((item) => item.id === command.commandId);
  if (block) return block.role === "user" && !block.draft ? "delivered" : undefined;
  // The Host keeps the last run ID after completion, including across restarts.
  return host.status === "idle" ? "idle" : undefined;
}

/**
 * - `over`: it can no longer do anything, so only its saved copy is left to clear.
 * - `open`: its question still waits. It may be sent again with the same command id.
 * - `unknown`: nothing is proven. Keep it.
 */
export type SavedRunRequestState = "over" | "open" | "unknown";

/**
 * What a saved answer, approval or Stop can still do once the Host said it has no receipt for it.
 * `host` must be a read the Host answered after that. The Host checks the run and the request
 * before it runs any of these, and it saves an answer's delivery state together with the receipt
 * before the provider gets the answer. A late or repeated copy can therefore never run twice.
 */
export function savedRunRequest(command: HostCommand, host: HostSession): SavedRunRequestState {
  if (command.type !== "answer" && command.type !== "approve" && command.type !== "cancel")
    return "unknown";
  if (command.sessionId !== host.session.id) return "unknown";
  if (stopRunEnded(host, command.runId)) return "over";
  if (command.type !== "answer" || host.runId !== command.runId) return "unknown";
  const question = host.session.pendingQuestion;
  if (question?.requestId !== command.requestId) return "over";
  if (question.delivery && question.delivery !== "failed") return "unknown";
  const { reply } = command;
  // A request number can come back for another question, whose answers must be the owner's own.
  const fits =
    reply.kind === "skipped" ||
    Object.keys(reply.answers).every((id) => question.questions.some((item) => item.id === id));
  return fits ? "open" : "unknown";
}

/** What the owner picked or wrote, to show when an answer can no longer be sent. */
export function questionReplyText(reply: UserQuestionReply): string {
  if (reply.kind === "skipped") return "";
  const ids = new Set([
    ...Object.keys(reply.answers),
    ...Object.keys(reply.custom ?? {}),
    ...Object.keys(reply.notes ?? {}),
  ]);
  return [...ids]
    .flatMap((id) => [...(reply.answers[id] ?? []), reply.custom?.[id], reply.notes?.[id]])
    .filter((text) => text?.trim())
    .join(" · ");
}
