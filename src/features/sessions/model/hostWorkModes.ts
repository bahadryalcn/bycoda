import { t } from "../../../shared/i18n/core";
import { consumeOperatorCommand } from "./operatorCommand";

/** The Host creates one epic for each `send` with the `orchestrate` intent. */
export const HOST_ORCHESTRATE_CAPABILITY = "sessions.orchestrate.v1";
/** The Host reads the owner's `/operator` command. */
export const HOST_OPERATOR_CAPABILITY = "sessions.operator.v1";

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
  const operator = consumeOperatorCommand(message.text).matched;
  if (operator && off.operator) return off.operator;
  if (operator && message.intent && message.intent !== "default")
    return t("Use Operator in a regular message, without Plan or Orchestrator.");
  if (message.intent !== "orchestrate") return undefined;
  if (off.orchestrator) return off.orchestrator;
  if (message.attachments || message.cards)
    return t("Orchestrator takes only text. Remove the attached files and cards.");
  return undefined;
}
