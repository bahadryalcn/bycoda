import type { Session } from "../../sessions/public/session";
import {
  getComposerAttachments,
  getComposerDraft,
  getComposerMcpTags,
  setComposerAttachments,
  setComposerDraft,
} from "../../sessions/public/draftCache";
import type { OptimisticTurn } from "./remoteSessionTypes";
import {
  checkSendBudgets,
  exceededBudgetMessage,
  unverifiedBudgetMessage,
  type blockingUsageBudgets,
} from "../../usage/public/sendBudgetGate";
import { t } from "../../../shared/i18n";

/** What a usage budget matches a send on: the session and the target the turn would start with. */
export function sendBudgetIdentity(session: Session): string {
  return JSON.stringify([
    session.id,
    session.harness,
    session.model,
    session.cwd,
    session.worktreeCwd,
    session.providerAccountId,
    session.runtimeMode,
    session.modelSettings,
  ]);
}

/**
 * Puts an unsent message back as its chat's draft after the pane closed during the check, when no
 * mounted composer can take it. A newer draft wins. A saved draft or plan still exists where it
 * was sent from, and so does a queued message, which callers leave out. Returns false when the
 * message is kept nowhere yet.
 */
export function keepUnsentAsDraft(
  sessionId: string,
  turn: Pick<OptimisticTurn, "text" | "attachments" | "draftBlockId" | "planBlockId">,
): boolean {
  if (turn.draftBlockId || turn.planBlockId) return true;
  if (
    getComposerDraft(sessionId) ||
    getComposerAttachments(sessionId).length ||
    getComposerMcpTags(sessionId).length
  )
    return false;
  setComposerAttachments(sessionId, turn.attachments);
  setComposerDraft(sessionId, turn.text);
  return true;
}

export type SendBudgetVerdict =
  | { kind: "send"; warning?: string }
  /** The send must not go out; `reason` says why and the composer text is kept. */
  | { kind: "blocked"; reason: string }
  /** A newer submission, a Stop or a closed pane owns the state now: touch nothing. */
  | { kind: "stale" };

/**
 * Reads the blocking budgets of one send. Blocks only when usage is known to be over the limit;
 * an unverifiable or slow reading warns and sends. After the wait the session and its target must
 * be what was checked, otherwise the send is refused rather than sent against another target.
 */
export async function gateSendBudget(input: {
  target: Session;
  matching: ReturnType<typeof blockingUsageBudgets>;
  /** The session and target as they are now, read after the wait. */
  current: () => Session;
  /** False once a newer submission, a Stop or an unmount took over this send. */
  isCurrent: () => boolean;
}): Promise<SendBudgetVerdict> {
  const checked = await checkSendBudgets(input.target, input.matching);
  if (!input.isCurrent()) return { kind: "stale" };
  if (checked.exceeded)
    return { kind: "blocked", reason: exceededBudgetMessage(checked.exceeded.label) };
  if (sendBudgetIdentity(input.current()) !== sendBudgetIdentity(input.target))
    return {
      kind: "blocked",
      reason: t("Session changed while checking its usage budget. Try again."),
    };
  return {
    kind: "send",
    ...(checked.unverified ? { warning: unverifiedBudgetMessage(checked.unverified.label) } : {}),
  };
}
