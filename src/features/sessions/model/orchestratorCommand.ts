import { t } from "../../../shared/i18n/core";
import { messageAfterCommand } from "../../../shared/lib/text/trimMessage";
import type { BuiltinSkill } from "../../skills/model/skills";

export const ORCHESTRATOR_COMMAND: BuiltinSkill = {
  kind: "builtin",
  name: "orchestrator",
  invocation: "orchestrator",
  get description() {
    return t("Plan and coordinate agent work.");
  },
  scope: "builtin",
  source: "bycoda",
};

/** Consume `/orchestrator` when it is used as the leading composer command. */
export function consumeOrchestratorCommand(text: string): {
  text: string;
  matched: boolean;
} {
  const match = text.match(/^\s*\/orchestrator(?=\s|$)/i);
  if (!match) return { text, matched: false };
  return { text: messageAfterCommand(text.slice(match[0].length)), matched: true };
}
