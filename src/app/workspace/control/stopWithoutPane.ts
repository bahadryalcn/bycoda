import { remoteSessionFor } from "../../../features/connections/model/connections";
import { remoteIntentAuthority } from "../../../features/connections/model/remoteOutbox";
import { requestRemoteStop } from "../../../features/connections/model/remoteTurnStop";
import type { Session } from "../../../features/sessions/model/session";
import { getSession } from "../../../features/sessions/data/sessionStore";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { t } from "../../../shared/i18n";
import { noteShownRun, shownRun } from "./shownRuns";
import { findStartedChat, readStartedChat, startedChatClient } from "./startedChat";

/**
 * Stops a chat's run through its Host when its pane cannot. It stops only the run that the app
 * showed when Stop was pressed, never a newer one. It shares the pane's one attempt per run, so
 * two Stops for a run send one. Throws with the reason when the run may still be going;
 * `onUnconfirmed` runs when the Host took the Stop but the turn did not end in time.
 */
export async function stopWithoutPane(
  sessionId: string,
  session: Session | undefined,
  onUnconfirmed: () => void,
): Promise<void> {
  // Read before anything waits: a newer run can start in between.
  const runId = shownRun(remoteSessionFor(sessionId) ?? sessionId);
  const target = session ?? (await getSession(sessionId));
  const chat = target ? await findStartedChat(target, true) : undefined;
  if (!chat) throw new Error(t("This chat was not found, so nothing was stopped."));
  const host = await readStartedChat(chat);
  // The next Stop then means the run that the Host has now.
  noteShownRun(chat.sessionId, host);
  if (host.status !== "running") return;
  if (!runId || host.runId !== runId)
    throw new Error(
      t("A turn that was not shown here is running, so it was not stopped. Check the chat first."),
    );
  const command = {
    type: "cancel",
    commandId: newRequestId(),
    sessionId: chat.sessionId,
    runId,
    ...remoteIntentAuthority(host),
  } as const;
  await requestRemoteStop({
    viewId: sessionId,
    runId,
    runKey: `${chat.environmentId}:${chat.sessionId}:${runId}`,
    dispatch: () => startedChatClient(chat).dispatchCommand(command),
    read: () => readStartedChat(chat),
    onUnconfirmed,
  });
}
