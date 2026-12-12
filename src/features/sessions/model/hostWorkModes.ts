import { t } from "../../../shared/i18n/core";
import { WORK_ATTACHMENTS_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { consumeOperatorCommand } from "./operatorCommand";
import { consumeOrchestratorCommand } from "./orchestratorCommand";

/** The Host creates one epic for each `send` with the `orchestrate` intent. */
export const HOST_ORCHESTRATE_CAPABILITY = "sessions.orchestrate.v1";
/** The Host reads the owner's `/operator` command. */
export const HOST_OPERATOR_CAPABILITY = "sessions.operator.v1";

/** A leading `/command` or `$skill`. A path such as `/usr/bin` is not one. */
export const startsWithCommand = (text: string): boolean =>
  /^\s*[/$][A-Za-z][\w.:-]*(?=\s|$)/.test(text);

/** Why a mode is off. A mode without a reason works. */
export type HostWorkModeReasons = { operator?: string; orchestrator?: string };

/** The same rule for this computer and a connected one: the Host that runs the chat decides. */
export function hostWorkModeReasons(capabilities: readonly string[]): HostWorkModeReasons {
  return {
    ...(capabilities.includes(HOST_OPERATOR_CAPABILITY)
      ? {}
      : { operator: t("Update this computer's Host to use Operator.") }),
    ...(capabilities.includes(HOST_ORCHESTRATE_CAPABILITY)
      ? {}
      : { orchestrator: t("Update this computer's Host to use Orchestrator.") }),
  };
}

/**
 * Why the composer must keep this message. Check it before the message is queued or sent: an
 * older Host would send `/operator` to the agent as plain text. The Host checks again.
 */
export function hostWorkModeRefusal(
  message: { text: string; intent?: string; attachments: boolean; cards: boolean },
  capabilities: readonly string[],
): string | undefined {
  const off = hostWorkModeReasons(capabilities);
  const operator = consumeOperatorCommand(message.text);
  if (operator.matched) {
    if (off.operator) return off.operator;
    if (message.intent && message.intent !== "default")
      return t("Use Operator in a regular message, without Plan or Orchestrator.");
    if (startsWithCommand(operator.text))
      return t("Operator does not take another command. Remove it and send again.");
    if (message.cards)
      return t(
        "Operator does not take cards or context from another chat or agent. Remove them, or send a regular message first.",
      );
  }
  if (message.intent !== "orchestrate") {
    // The composer turns a typed command into the intent. Text that still has it comes from a
    // saved draft or an older launch, and would start a normal turn.
    if (!consumeOrchestratorCommand(message.text).matched) return undefined;
    return (
      off.orchestrator ?? t("Send Orchestrator requests from the composer, not from a saved draft.")
    );
  }
  if (off.orchestrator) return off.orchestrator;
  if (message.attachments && !capabilities.includes(WORK_ATTACHMENTS_CAPABILITY))
    return t("Update this computer's Host to use Orchestrator.");
  if (message.cards) return t("Remove the attached cards to use Orchestrator.");
  if (!message.text.trim()) return t("Add a request for Orchestrator.");
  if (startsWithCommand(message.text))
    return t("Orchestrator does not take another command. Remove it and send again.");
  return undefined;
}
