import type { Block } from "../../src/features/sessions/model/session";
import { t } from "../../src/shared/i18n/core";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { TOO_MANY_FILES_FOR_TURN_HISTORY } from "./session-file-revert";

const MAX_REASON = 200;

/** What went wrong, without the command line that the pool puts in front of Git's own words. */
function causeOf(reason: string): string {
  if (reason.startsWith("Command timed out")) return t("Git did not answer in time.");
  const lines = reason.split(/\r?\n/).map((line) => line.trim());
  if (lines[0].startsWith("Command failed:")) lines.shift();
  const line = lines.find((text) => /^(?:fatal|error):/.test(text)) ?? lines.find(Boolean) ?? "";
  return truncateGraphemes(line, MAX_REASON);
}

/**
 * The conversation row for a turn that runs without an undo point, or undefined when the
 * conversation says it already: a folder with too many files, or one that Git refuses because it
 * belongs to another user, has that answer for every turn.
 */
export function unprotectedTurnNotice(
  reason: string,
  blocks: readonly Block[],
): string | undefined {
  const text = t(
    "No undo point was saved for this turn, so its file changes may not be possible to undo. {p0}",
    { p0: causeOf(reason) },
  ).trim();
  const lasting =
    reason === TOO_MANY_FILES_FOR_TURN_HISTORY || reason.includes("dubious ownership");
  if (lasting && blocks.some((block) => block.role === "system" && block.text === text))
    return undefined;
  return text;
}
