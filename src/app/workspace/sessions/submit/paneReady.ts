import { remoteSessionFor } from "../../../../features/connections/model/connections";
import {
  remoteSessionActions,
  subscribeRemoteSessionActions,
  waitForRemoteSessionActions,
} from "../../../../features/connections/model/remoteSessionActions";
import { hostSessionBinding } from "../../../../features/connections/model/sessionExecutionBinding";
import { sessionsRef } from "../../../../features/sessions/model/sessionsStore";

const WAIT_MS = 10_000;

/** A pane that shows only cached messages, or still loads them, refuses every message. */
function loaded(sessionId: string): boolean {
  const actions = remoteSessionActions(sessionId);
  if (!actions) return false;
  if (!actions.approvalSource) return true;
  const source = actions.approvalSource();
  return !!source && !source.snapshot.historyLoading;
}

/**
 * Waits until the chat's pane is open and, for a started chat, has the Host's current messages.
 * Gives up after a while: the pane then refuses the message and says why.
 */
export async function waitForPane(sessionId: string): Promise<void> {
  if (!(await waitForRemoteSessionActions(sessionId, WAIT_MS))) return;
  const session = sessionsRef.current.find((entry) => entry.id === sessionId);
  // A chat that has not started has nothing to load.
  if (!session || !(remoteSessionFor(sessionId) || hostSessionBinding(session)?.created)) return;
  if (loaded(sessionId)) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      release();
      resolve();
    };
    const release = subscribeRemoteSessionActions(sessionId, () => {
      if (loaded(sessionId)) finish();
    });
    const timeout = setTimeout(finish, WAIT_MS);
  });
}
