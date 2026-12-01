import type { HostSession } from "../../src/features/connections/model/protocol";
import { startsWithCommand } from "../../src/features/sessions/model/hostWorkModes";
import { consumeOperatorCommand } from "../../src/features/sessions/model/operatorCommand";
import { t } from "../../src/shared/i18n/core";
import { HostDomainRefusalError } from "../domains/context";
import { ownedByOtherWork } from "../sessions/session-owner";
import type { HostStore } from "../store";
import { operatorRequest } from "./operator-text";

/**
 * Reads the Operator command. `operator-control.ts` checks the rest of the message,
 * `operator-grant.ts` holds the grant, `operator-approval.ts` decides what it covers, and
 * `operator-limit.ts` limits the messages it approved.
 */

const refusal = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);

const OPERATOR_CONTEXT = [
  "<bycoda_app>",
  "The owner turned on Operator for this turn only. It ends with the turn, or earlier if the owner turns it off or stops the turn, or if a message from an agent joins it.",
  "Find and read other conversations in this project with sessions.list and sessions.read. Read sessions.configuration, then use sessions.message to continue one. Use projects.organization.patch for session folders.",
  "Operator skips the owner's approval only for a plain message to a conversation that has no more access or folders than this one, and for session folder changes. Everything else asks as usual. If an approval is requested or refused, do not look for a way around it.",
  "Keep the requestId of each change, and never repeat an uncertain one under a new id. To get a reply, read the other conversation again.",
  "</bycoda_app>",
].join("\n");

/** Whether the text starts with an Operator command. A steer with one waits for its own turn. */
export const isOperatorMessage = (text: string): boolean => consumeOperatorCommand(text).matched;

/**
 * Reads the owner's Operator command. Call it only with text the owner wrote. Throws before
 * anything is written when Operator cannot run here, so its text is never sent as a prompt.
 */
export async function readOperatorMessage(
  store: Pick<HostStore, "db">,
  value: HostSession,
  text: string,
  intent: string | undefined,
): Promise<{ text: string; context: string } | undefined> {
  // The crew step compares a retry with this same text.
  const request = operatorRequest(text);
  if (request === undefined) return undefined;
  if (intent !== undefined && intent !== "default")
    throw refusal(t("Use Operator in a regular message, without Plan or Orchestrator."));
  // The added context would become part of a command like `/review` or `/goal`.
  if (startsWithCommand(request))
    throw refusal(t("Operator does not take another command. Remove it and send again."));
  if (await ownedByOtherWork(store, value))
    throw refusal(t("Operator works only in your own chats."));
  return { text: request, context: OPERATOR_CONTEXT };
}
