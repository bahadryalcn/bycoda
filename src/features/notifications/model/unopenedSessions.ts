import type { HostSessionSummary } from "../../connections/public/protocol";
import { newSession, type Session } from "../../sessions/public/session";
import { listedSessionTurnStatus } from "../../sessions/public/sessionIssue";

/**
 * A listed conversation as the notification code reads one: its state without a transcript. The
 * summary has no request to answer, so the ids in it are never sent anywhere.
 */
export function listedNotificationSession(host: HostSessionSummary, project: string): Session {
  const issue = listedSessionTurnStatus(host);
  const failed = issue === "failed" || issue === "usage-limited";
  // An old result keeps its own time in the notification center.
  const endedAt = host.status === "running" ? undefined : host.widgetContext?.completedAt;
  return {
    ...newSession(host.harness, project),
    id: host.id,
    title: host.title,
    busy: host.status === "running",
    retryMessage: issue === "retrying" ? host.issueMessage || "Retrying" : undefined,
    usageLimit: issue === "usage-limited" ? {} : undefined,
    ...(!host.needsInput
      ? {}
      : host.inputKind === "question"
        ? {
            pendingQuestion: {
              requestId: 0,
              title: host.widgetContext?.questionPrompt,
              questions: [],
            },
          }
        : { pendingOwnerApproval: true }),
    blocks: [
      {
        id:
          host.issueTurnId ||
          host.runId ||
          (issue || endedAt === undefined ? host.id : `${host.id}:${endedAt}`),
        role: "user",
        text: "",
        ...(endedAt === undefined ? {} : { startedAt: endedAt, durationMs: 0 }),
      },
      ...(failed && host.issueMessage
        ? [
            {
              id: "issue",
              role: "system" as const,
              notice: "error" as const,
              text: host.issueMessage,
            },
          ]
        : []),
    ],
  };
}

/**
 * This computer's conversations that want the owner and have no tab in any window, for the native
 * counters. Set by the one window that speaks for them.
 */
let unopened: readonly Session[] = [];
const listeners = new Set<() => void>();

const attentionKey = (session: Session) =>
  JSON.stringify([
    session.id,
    session.cwd,
    session.title,
    !!session.pendingQuestion || !!session.pendingOwnerApproval,
  ]);

export function publishUnopenedAttention(next: readonly Session[]): void {
  if (
    next.length === unopened.length &&
    next.every((session, index) => attentionKey(session) === attentionKey(unopened[index]))
  )
    return;
  unopened = next;
  for (const listener of listeners) listener();
}

/** Those of them that `open` does not hold yet: a tab opened a moment ago counts by itself. */
export function unopenedAttention(open: readonly Session[]): readonly Session[] {
  if (!unopened.length) return unopened;
  const ids = new Set(open.map((session) => session.id));
  return unopened.filter((session) => !ids.has(session.id));
}

export function subscribeUnopenedAttention(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
