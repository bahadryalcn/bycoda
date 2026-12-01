import { remoteSessionFor } from "../../../features/connections/model/connections";
import { discardRunningTasks, hasRunningTask } from "../../../features/connections/model/keptTasks";
import { remoteCreateIntent } from "../../../features/connections/model/remoteCreateIntent";
import { sendInProgress } from "../../../features/connections/model/sendInProgress";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import { clearUnsentRows, hasUnsentRows } from "../../../features/sessions/model/draftCache";
import { t } from "../../../shared/i18n";
import { confirmInApp } from "../../../shared/model/appConfirm";

/** A chat can be opened again, with its unsent messages. A tab without one cannot. */
function hasChat(sessionId: string): boolean {
  try {
    return !!remoteSessionFor(sessionId) || !!hostSessionBinding({ id: sessionId })?.created;
  } catch {
    // The owner is still loading. Asking once too often loses nothing.
    return false;
  }
}

/** The panes whose unsent message, or message being sent, nothing could reach after a close. */
export function panesLosingUnsent(sessionIds: readonly string[]): string[] {
  return sessionIds.filter(
    (id) =>
      !hasChat(id) &&
      (hasUnsentRows(id) ||
        hasRunningTask(id) ||
        !!remoteCreateIntent(id) ||
        // A message that is still being prepared may not be saved anywhere yet.
        sendInProgress(id)),
  );
}

export function confirmLosingUnsent(): Promise<boolean> {
  return confirmInApp({
    title: t("Close with an unsent message?"),
    message: t(
      "A message here was not sent or is still being sent. Its chat does not exist yet, so closing deletes an unsent message. One that is already on its way may still start a chat or create a task.",
    ),
    confirmLabel: t("Delete and close"),
    tone: "danger",
  });
}

/** Only for closed panes whose loss the owner approved. A chat that exists by now keeps its own. */
export function clearLostUnsent(approved: Iterable<string>): void {
  for (const id of approved) {
    if (hasChat(id)) continue;
    discardRunningTasks(id);
    if (hasUnsentRows(id)) clearUnsentRows(id);
  }
}

/**
 * Runs `close` once the owner has agreed to lose what is unsent in these panes, if anything.
 * `close` returns whether the panes closed. If they stay open, nothing is deleted.
 */
export function closeUnlessUnsent(sessionIds: readonly string[], close: () => boolean): void {
  const finish = (approved: readonly string[]) => {
    const losing = panesLosingUnsent(sessionIds);
    // More can become unsent while the owner is asked.
    if (losing.some((id) => !approved.includes(id))) {
      void confirmLosingUnsent()
        .then((ok) => ok && finish(losing))
        .catch(console.error);
      return;
    }
    if (close()) clearLostUnsent(losing);
  };
  finish([]);
}
