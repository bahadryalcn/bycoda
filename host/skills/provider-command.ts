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
  session: CommandSession,
): Promise<"yes" | "no" | "maybe"> {
  return providerCommandFrom(text, session, await readSavedCommands(text, session));
}

type CommandSession = Pick<Session, "id" | "cwd" | "worktreeCwd" | "harness">;
/** The saved names that a message may start with, and the folder they were read from. */
export type SavedCommands = {
  folder: string;
  disk: Awaited<ReturnType<typeof listHostClaudeCommands>>;
  taken: Set<string>;
};

/** Reads folders, which can be slow: never call it while the database writer is held. */
export async function readSavedCommands(
  text: string,
  { cwd, worktreeCwd, harness }: CommandSession,
): Promise<SavedCommands | undefined> {
  if (harness !== "claude" || !/^\s*\//.test(text)) return undefined;
  if (providerCommand(text, harness, undefined) !== "no") return undefined;
  const folder = worktreeCwd ?? cwd;
  const lists = await Promise.all([
    listHostClaudeCommands(folder),
    listHostSkillCandidatesAsync(folder),
  ]).catch((error) => {
    console.warn("Could not read the commands a message may start with:", error);
    return undefined;
  });
  if (!lists) return undefined;
  const [disk, installed] = lists;
  return { folder, disk, taken: new Set(installed.skills.map((skill) => skill.name)) };
}

/** The same check with names that were read earlier. It reads no folder. */
export function providerCommandFrom(
  text: string,
  { id, cwd, worktreeCwd, harness }: CommandSession,
  saved: SavedCommands | undefined,
): "yes" | "no" | "maybe" {
  const known = providerCommand(text, harness, undefined);
  if (known !== "no" || harness !== "claude" || !/^\s*\//.test(text)) return known;
  // Not known, or the chat moved since. It is handled like OMP: with a card or a quote it is
  // refused, and a discussion keeps its rules.
  if (saved?.folder !== (worktreeCwd ?? cwd)) return "maybe";
  const commands = mergeCliCommands({
    harness,
    reported: getReportedCommands(id),
    disk: saved.disk,
    taken: saved.taken,
  });
  return providerCommand(text, harness, new Set(commands.map((command) => command.name)));
}

/** A command takes everything after its name as its argument, so nothing may be added to it. */
export const commandWithContextRefusal = () =>
  t(
    "A provider command cannot be sent with a card or a quoted reply. Remove them, or send the command on its own. Your message is kept.",
  );
