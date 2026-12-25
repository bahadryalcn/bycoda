import { createHash, randomUUID } from "node:crypto";
import { DesktopRelayPreDeliveryError } from "../conversation/conversation-desktop-relay";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import { announceOwnerWait } from "../voice/voice-owner-wait";
import { VoiceToolError } from "../voice/voice-tool-error";
import type { ServerBindings } from "./bindings";

/** The native dialog refuses a larger review. */
const MAX_REVIEW_BYTES = 32_000;

export function approvalFailure(error: unknown, expired: boolean, cancelled: boolean) {
  const text = error instanceof Error ? error.message : "";
  const code = expired
    ? "APPROVAL_EXPIRED"
    : cancelled
      ? "REQUEST_CANCELLED"
      : error instanceof DesktopRelayPreDeliveryError
        ? "APPROVAL_UNAVAILABLE"
        : (error instanceof VoiceToolError && error.code === "DESKTOP_RELAY_TIMEOUT") ||
            /approval expired/i.test(text)
          ? "APPROVAL_EXPIRED"
          : /revoked|consent changed|issuer changed/i.test(text)
            ? "AUTHORITY_REVOKED"
            : "APPROVAL_UNAVAILABLE";
  // The change starts only after the owner's answer, so nothing has happened yet.
  return new VoiceToolError(code, "The owner approval did not complete.", true);
}

/** The conversation that asks: a global Room thread, or a thread or session with its project folder. */
export type ApprovalSource =
  | { threadId: string; environmentId: string }
  | { principal: RuntimeLogSubjectPrincipal; cwd: string };

/** One native question that no standing permission answers. True only for this exact operation. */
export async function askOwner(
  desktop: Pick<ServerBindings["conversationDesktop"], "call" | "callAssistantThread">,
  source: ApprovalSource,
  /** `fields` is what the owner reads; `reviewed` is the exact operation they stand for. */
  operation: {
    action: string;
    requestId: string;
    fields: Record<string, unknown>;
    reviewed: unknown;
  },
  limits: {
    authorized: () => Promise<boolean>;
    signal: AbortSignal;
    timeoutMs: number;
    expired: () => boolean;
  },
): Promise<boolean> {
  const { authorized, signal, timeoutMs } = limits;
  if (!(await authorized())) return false;
  // The client finds the pending dialog by this requestId and waits for it.
  const details = { ...operation.fields, requestId: operation.requestId };
  if (Buffer.byteLength(JSON.stringify(details, null, 2)) > MAX_REVIEW_BYTES)
    throw new VoiceToolError("REVIEW_TOO_LARGE", "The review is too long.", true);
  if (timeoutMs <= 0) throw approvalFailure(undefined, true, false);
  const operationHash = createHash("sha256")
    .update(JSON.stringify([source, operation.action, operation.reviewed, details, randomUUID()]))
    .digest("hex");
  const payload = {
    operation: { action: operation.action, input: details, operationHash },
    requireOwnerApproval: true,
  };
  const route = "management.write.authorize";
  announceOwnerWait();
  let decision: { approved?: boolean; operationHash?: string } | undefined;
  try {
    decision = (await ("principal" in source
      ? desktop.call(
          route,
          payload,
          source.cwd,
          source.principal,
          authorized,
          undefined,
          signal,
          timeoutMs,
        )
      : desktop.callAssistantThread(route, payload, source, authorized, {
          signal,
          timeoutMs,
        }))) as typeof decision;
  } catch (error) {
    throw approvalFailure(error, limits.expired(), signal.aborted);
  }
  return (
    decision?.approved === true && decision.operationHash === operationHash && (await authorized())
  );
}
