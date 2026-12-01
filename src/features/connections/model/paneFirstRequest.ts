import { takesAgentText } from "./agentText";
import { refuseFirstRequest, type FirstRequest } from "./firstRequest";
import type { FirstSendCheck } from "./firstSend";
import type { Configuration } from "./remoteSessionTypes";

/** Whether the Host can start a chat with this request in one step. */
export function hostTakesFirstRequest(
  capabilities: readonly string[] | undefined,
  request: FirstRequest,
): boolean {
  return (
    !!capabilities?.includes("sessions.managedCreation.v1") &&
    capabilities.includes("sessions.createFirstTurn") &&
    (!request.agentText || takesAgentText(capabilities))
  );
}

/** Settles the account and the budgets like any first send, then starts the request's chat. */
export async function startFirstRequest(
  request: FirstRequest,
  pane: {
    check: () => FirstSendCheck | Promise<FirstSendCheck>;
    isCurrent: () => boolean;
    start: (target: Configuration) => Promise<void>;
    /** Ends the pane's preparing state. */
    release: () => void;
  },
): Promise<void> {
  const checked = await pane.check();
  if (checked.kind === "refused") {
    refuseFirstRequest(request.commandId, checked.reason);
    if (pane.isCurrent()) pane.release();
    return;
  }
  // A request that ends before it was offered is refused by its handover.
  if (checked.kind === "send" && pane.isCurrent()) await pane.start(checked.configuration);
}
