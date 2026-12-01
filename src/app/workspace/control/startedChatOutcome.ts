import type { AppStartOutcome } from "../../../features/agent-app/model/agentApp";
import type { Session } from "../../../features/sessions/model/session";

const CHECK_MS = 500;
const CHECKS = 20;

/**
 * Waits for the Host's record of a new chat's first message, and never sends. A pane that took the
 * message proves nothing: its budget, its account or the Host can still refuse it.
 */
export async function confirmStartedChat(
  read: () => Promise<Session | undefined>,
  text: string,
): Promise<AppStartOutcome> {
  for (let check = 0; check < CHECKS; check += 1) {
    if (check) await new Promise<void>((resolve) => setTimeout(resolve, CHECK_MS));
    // A Host that cannot be read proves nothing either way.
    const chat = await read().catch(() => undefined);
    const first = chat?.blocks.find((block) => block.role === "user");
    if (first) return first.text !== text ? "unknown" : first.draft ? "draft" : "sent";
  }
  return "unknown";
}
