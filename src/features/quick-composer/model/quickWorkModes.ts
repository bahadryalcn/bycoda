import { t } from "../../../shared/i18n/core";
import { consumeOperatorCommand } from "../../sessions/public/operatorCommand";
import {
  consumeOrchestratorCommand,
  ORCHESTRATOR_COMMAND,
} from "../../sessions/public/orchestratorCommand";
import type { QuickLaunch } from "./quickComposer";

/** A launch that would need Operator or Orchestrator. A draft starts nothing, so it never does. */
function needsWorkMode(launch: Pick<QuickLaunch, "prompt" | "intent" | "draft">): boolean {
  return (
    !launch.draft &&
    (launch.intent === "orchestrate" ||
      consumeOrchestratorCommand(launch.prompt).matched ||
      consumeOperatorCommand(launch.prompt).matched)
  );
}

/** Why the floating composer keeps this launch. It cannot ask the chat's Host about either mode. */
export function quickWorkModeRefusal(
  launch: Pick<QuickLaunch, "prompt" | "intent" | "draft">,
): string | undefined {
  return needsWorkMode(launch)
    ? t("Operator and Orchestrator are not available here. Remove the command and start again.")
    : undefined;
}

/**
 * A launch from an older panel can still be waiting for delivery. Starting it would send a normal
 * turn, and refusing it would retry forever. It becomes an unsent draft that keeps the command. The
 * result is the same for every delivery of the same launch.
 */
export function keepWorkModeLaunch(launch: QuickLaunch): QuickLaunch {
  if (!needsWorkMode(launch)) return launch;
  const { intent, ...rest } = launch;
  return {
    ...rest,
    draft: true,
    prompt:
      intent === "orchestrate" && !consumeOrchestratorCommand(launch.prompt).matched
        ? `/${ORCHESTRATOR_COMMAND.name} ${launch.prompt}`
        : launch.prompt,
  };
}
