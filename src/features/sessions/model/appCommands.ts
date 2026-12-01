import { t } from "../../../shared/i18n/core";
import { consumeDelegationCommand } from "./delegationCommands";
import { consumeWorkCommand } from "./workCommands";

export type AppCommand = { name: "task" | "automation"; request: string } | { refusal: string };

/**
 * What the app does with a typed command before any turn. `/task` and `/automation` are its own,
 * and a command that cannot run here is refused with the reason. `null` leaves the message to the
 * Host, which expands the other commands.
 */
export function readAppCommand(
  text: string,
  options: { plan: boolean; edited: boolean; attachments: boolean },
): AppCommand | null {
  const command = consumeWorkCommand(text) ?? consumeDelegationCommand(text);
  if (!command) return null;
  const { name, request } = command;
  if (name === "automation") {
    if (options.plan || options.edited)
      return { refusal: t("Use /automation from a regular session turn outside Plan mode.") };
    if (options.attachments)
      return {
        refusal: t(
          "Automation proposals do not support attachments. Your draft and attachments were kept.",
        ),
      };
    if (!request) return { refusal: t("Add a recurring request after /automation.") };
    return { name, request };
  }
  if (options.plan && name === "task") return { refusal: t("Use /task outside Plan mode.") };
  if (options.plan && name !== "subagents")
    return { refusal: t("Use work commands outside Plan mode.") };
  if (name === "crew" && !("crew" in command && command.crew))
    return {
      refusal: t("Add a crew and a request. For example: /crew:release-team Prepare the release."),
    };
  if (!request) return { refusal: t("Add a request after /{p0}.", { p0: name }) };
  if (name !== "task") return null;
  if (options.attachments)
    return {
      refusal: t("/task does not take attachments. Your draft and attachments were kept."),
    };
  return { name, request };
}
