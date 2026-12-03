import type { LeaseHolder } from "../../src/shared/model/host-contracts/native-devices";

/** Owner string an agent conversation claims device control with. The one place that builds it. */
export function conversationLeaseOwner(tokenHash: string, sessionId: string): string {
  return `conversation:${tokenHash}:${sessionId}`;
}

export function assistantThreadLeaseOwner(threadId: string): string {
  return `assistant-thread:${threadId}`;
}

/**
 * Public holder identity for an agent session, assistant thread, or person's controller.
 * Never returns the token hash or lease id.
 */
export function leaseHolderFromOwner(owner: string): LeaseHolder {
  if (owner.startsWith("assistant-thread:"))
    return { kind: "assistant-thread", threadId: owner.slice("assistant-thread:".length) };
  const match = /^conversation:[^:]+:(.+)$/s.exec(owner);
  return match ? { kind: "session", sessionId: match[1]! } : { kind: "controller" };
}
