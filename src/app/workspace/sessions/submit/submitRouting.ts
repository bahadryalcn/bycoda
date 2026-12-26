import type { SubmitDeps, SubmitInput } from "./submitTypes";
import { remoteSessionActions } from "../../../../features/connections/model/remoteSessionActions";
import { projectMoveHeld } from "../../../../features/connections/model/projectClones";
import { sessionsRef } from "../../../../features/sessions/model/sessionsStore";
import { t } from "../../../../shared/i18n";
import { showSubmitNotice } from "./submitNotice";
import { type SubmissionAcceptance } from "../../../model/submissionAcceptance";

/**
 * Hands a composer send to the Host that owns the session. Every session belongs to a Host (this
 * computer's for local projects), so there is no local execution path: the open pane's Host
 * actions take the message, or the send is refused with the reason and the text stays in the
 * composer.
 */
export function routeSubmitSession(
  ctx: Pick<SubmitDeps, "refs">,
  input: SubmitInput,
): SubmissionAcceptance {
  const { windowTransferPendingRef, movingSessionIds, editedResends, retiringTurns } = ctx.refs;
  const { sessionId, text, attachments, options } = input;
  // A send that cannot start says why, as a notice that stays in the transcript
  // (a status line folds into the running turn); the composer keeps the text.
  const refuse = (reason: string): false => {
    showSubmitNotice(sessionId, reason);
    options?.onRefused?.(reason);
    return false;
  };
  if (projectMoveHeld(sessionId))
    return refuse(t("Wait for the project to open on the selected computer or cancel the move."));
  // Preserve composer text while this session is handed to another window.
  if (windowTransferPendingRef.current || movingSessionIds.current.has(sessionId))
    return refuse(t("This conversation is being moved to another window. Send again in a moment."));
  if (editedResends.isActive(sessionId))
    return refuse(t("This conversation is being changed. Send again in a moment."));
  if (retiringTurns.current.has(sessionId))
    return refuse(t("The previous turn is still being cleaned up. Send again in a moment."));
  const session = sessionsRef.current.find((entry) => entry.id === sessionId);
  if (!session) return false;
  if (session.historyLoading)
    return refuse(
      session.historyLoadError
        ? t("Earlier messages could not be loaded. Reopen this chat to retry.")
        : t("This conversation is still loading. Send again in a moment."),
    );
  const actions = remoteSessionActions(sessionId);
  if (!actions)
    return refuse(
      t("The computer that runs this conversation is not connected. Your message is kept."),
    );
  const accepted = actions.submit(text, attachments, options);
  // The pane's owner changed while the send was handed over: the text stays in the
  // composer, and the reason is said rather than dropped silently.
  if (accepted === undefined)
    return refuse(
      t("The conversation changed before this message was sent. Your message is kept."),
    );
  return !!accepted;
}
