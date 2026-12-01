import { errorText } from "../../../shared/lib/errors";
import type { Session } from "../../sessions/public/session";
import { blockingUsageBudgets } from "../../usage/public/sendBudgetGate";
import { takesAgentText } from "./agentText";
import { refuseFirstRequest, type FirstRequest } from "./firstRequest";
import { gateSendBudget } from "./sendBudgetGate";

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

/** Checks the budgets of a request like those of any new turn, then starts its chat. */
export async function startFirstRequest(
  request: FirstRequest,
  pane: {
    /** The chat and model that the turn would start with now. */
    target: () => Session;
    isCurrent: () => boolean;
    start: () => Promise<void>;
    /** Ends the pane's preparing state. */
    release: () => void;
  },
): Promise<void> {
  try {
    const target = pane.target();
    const matching = request.draft ? [] : blockingUsageBudgets(target);
    if (matching.length) {
      const verdict = await gateSendBudget({
        target,
        matching,
        current: pane.target,
        isCurrent: pane.isCurrent,
      });
      if (verdict.kind === "blocked") throw new Error(verdict.reason);
    }
  } catch (reason) {
    refuseFirstRequest(request.commandId, errorText(reason));
    if (pane.isCurrent()) pane.release();
    return;
  }
  if (pane.isCurrent()) await pane.start();
}
