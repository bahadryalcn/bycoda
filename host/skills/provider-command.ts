import {
  mergeCliCommands,
  providerCommand,
} from "../../src/features/skills/model/cliCommandCatalog";
import type { Session } from "../../src/features/sessions/model/session";
import { t } from "../../src/shared/i18n/core";
import { getReportedCommands } from "../../src/integrations/harness/core/reportedCommands";
import { listHostClaudeCommands } from "../providers/claude-commands";
import { listHostSkillCandidatesAsync } from "./skills";

/**
 * Whether the owner's message starts with one of the provider's own commands. It uses the app's
 * check, with the names that the app's menu also has: reported by the chat or saved as a file.
 * The Host expands installed skills itself, so they are not commands.
 */
export async function hostProviderCommand(
  text: string,
  { id, cwd, worktreeCwd, harness }: Pick<Session, "id" | "cwd" | "worktreeCwd" | "harness">,
): Promise<"yes" | "no" | "maybe"> {
  const known = providerCommand(text, harness, undefined);
  if (known !== "no" || harness !== "claude" || !/^\s*\//.test(text)) return known;
  const folder = worktreeCwd ?? cwd;
  const lists = await Promise.all([
    listHostClaudeCommands(folder),
    listHostSkillCandidatesAsync(folder),
  ]).catch((error) => {
    console.warn("Could not read the commands a message may start with:", error);
    return undefined;
  });
  // Not known, so it is handled like OMP: with a card or a quote it is refused, and a
  // discussion keeps its rules.
  if (!lists) return "maybe";
  const [disk, installed] = lists;
  const commands = mergeCliCommands({
    harness,
    reported: getReportedCommands(id),
    disk,
    taken: new Set(installed.skills.map((skill) => skill.name)),
  });
  return providerCommand(text, harness, new Set(commands.map((command) => command.name)));
}

/** A command takes everything after its name as its argument, so nothing may be added to it. */
export const commandWithContextRefusal = () =>
  t(
    "A provider command cannot be sent with a card or a quoted reply. Remove them, or send the command on its own. Your message is kept.",
  );
