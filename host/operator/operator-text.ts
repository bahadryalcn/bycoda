import { consumeOperatorCommand } from "../../src/features/sessions/model/operatorCommand";
import { trimMessage } from "../../src/shared/lib/text/trimMessage";

/**
 * The request in an Operator message: what the engine gives the provider and the crew step. The
 * chat keeps the message with its command. `undefined` when the text has no such command.
 */
export function operatorRequest(text: string): string | undefined {
  const command = consumeOperatorCommand(text);
  if (!command.matched) return undefined;
  // Crews are read from this text. Indented code must stay code.
  return trimMessage(command.text) || "Explain what you can do in bycoda with Operator.";
}
