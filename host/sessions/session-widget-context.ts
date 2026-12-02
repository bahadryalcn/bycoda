import type {
  HostSession,
  HostSessionSummary,
} from "../../src/features/connections/model/protocol";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { SessionTurnStatus } from "../../src/features/sessions/model/sessionIssue";

/** Authenticated summary only. Never send this object through push providers. */
export function sessionWidgetContext(
  value: HostSession,
  startedAt?: number,
  durationMs?: number,
  turnStatus?: SessionTurnStatus,
): HostSessionSummary["widgetContext"] {
  const question = value.session.pendingQuestion;
  const failureCategory =
    turnStatus === "stopped" || value.status === "interrupted"
      ? "stopped"
      : turnStatus === "usage-limited" || value.session.usageLimit
        ? "rate_limited"
        : turnStatus === "failed"
          ? "failed"
          : undefined;
  return {
    ...(value.status === "idle" &&
    Number.isFinite(startedAt) &&
    Number.isFinite(durationMs) &&
    durationMs! >= 0
      ? { completedAt: startedAt! + durationMs! }
      : {}),
    ...(question && !["sending", "queued"].includes(question.delivery ?? "")
      ? {
          questionPrompt: truncateGraphemes(
            question.questions[0]?.prompt ?? question.title ?? "",
            100,
          ),
        }
      : {}),
    ...(value.status === "running" && startedAt ? { startedAt } : {}),
    ...(failureCategory ? { failureCategory } : {}),
  };
}
