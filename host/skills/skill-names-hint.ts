import { homedir } from "node:os";
import type { HarnessId } from "../../src/shared/model/harnessIdentity";
import { skillDisabled } from "../../src/integrations/harness/core/skillPolicy";
import { effectiveSkillPolicy } from "./harness-skills";
import { listedNatively } from "./skill-reach";
import { isCodexBuiltinSkill, listHostSkillCandidatesAsync } from "./skills";

const MAX_CHARS = 5_000;
const SCAN_MS = 30_000;

// Reading every skill folder takes about 0.2 s and the turn reads them again for enforcement.
// The switches below are read each time; only a newly installed skill can arrive this much later.
const scans = new Map<
  string,
  { at: number; skills: ReturnType<typeof listHostSkillCandidatesAsync> }
>();
function installed(cwd: string, home: string, provider: string) {
  const key = JSON.stringify([cwd, home, provider]);
  const known = scans.get(key);
  if (known && Date.now() - known.at < SCAN_MS) return known.skills;
  const skills = listHostSkillCandidatesAsync(cwd, home, provider);
  scans.delete(key);
  if (scans.size >= 64) scans.delete(scans.keys().next().value!);
  scans.set(key, { at: Date.now(), skills });
  skills.catch(() => scans.delete(key));
  return skills;
}

/**
 * Enabled skills that the agent's own list lacks, by name. Without the names an agent did not
 * look for them, although `skills.search` finds them. Session guidance carries this text once and
 * again only when it changes, so a switch reaches an open conversation with its next message.
 */
export async function skillNamesHint(
  session: {
    harness: HarnessId;
    cwd: string;
    sessionId: string;
    providerAccountId?: string;
    modelSettings?: Readonly<Record<string, string>>;
  },
  home = homedir(),
): Promise<string> {
  if (session.harness === "claude") return "";
  const { skills } = await installed(session.cwd, home, session.harness);
  const policy = await effectiveSkillPolicy(home, session.sessionId, skills, session.modelSettings);
  const usable = skills.filter(
    (skill) =>
      skill.modelInvocable !== false &&
      !skillDisabled(policy, skill) &&
      (session.harness === "codex" || !isCodexBuiltinSkill(skill)),
  );
  const listed = new Set(
    usable
      .filter((skill) => listedNatively(session.harness, skill, session.providerAccountId))
      .map((skill) => skill.name),
  );
  const names = [...new Set(usable.map((skill) => skill.name))]
    .filter((name) => !listed.has(name))
    .sort();
  if (!names.length) return "";
  let text = "";
  let shown = 0;
  for (const name of names) {
    if (text.length + name.length > MAX_CHARS) break;
    text += `${shown++ ? ", " : ""}${name}`;
  }
  const rest = names.length - shown;
  return `More enabled skills. Before a task that one fits, read it with conversation:skills.read {name}: ${text}${rest ? ` and ${rest} more through skills.search` : ""}.`;
}

/** Exported for tests. */
export const resetSkillNamesForTest = (): void => scans.clear();
