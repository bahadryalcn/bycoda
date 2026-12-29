import { homedir } from "node:os";
import { resolve } from "node:path";
import { HARNESSES, type HarnessId } from "../../src/shared/model/harnessIdentity";
import type { SkillReach, SkillReachState } from "../../src/features/skills/model/skillReachState";
import { skillDisabled } from "../../src/integrations/harness/core/skillPolicy";
import { onSkillPolicyChange, readTurnSkillPolicy } from "./skill-policy";
import { isCodexBuiltinSkill, listHostSkillCandidatesAsync, skillMatchesProvider } from "./skills";

/**
 * Skill folders that an agent lists by itself or that its launch hands over, measured with each
 * CLI's own inventory (Claude `init`, Codex `skills/list`, `grok inspect`, OpenCode `/api/skill`,
 * omp and Pi RPC, the commands that `agy acp` reports).
 * The session guidance names every other skill and the agent opens it with `skills.read`
 * (`skill-names-hint.ts`).
 */
const LISTED_SOURCES: Partial<Record<HarnessId, readonly string[]>> = {
  antigravity: ["agents", "antigravity"],
  codex: ["agents", "codex"],
  grok: ["agents", "claude", "grok"],
  opencode: ["agents", "claude", "opencode"],
  omp: ["agents", "omp"],
  pi: ["agents", "pi"],
};

export function listedNatively(
  agent: HarnessId,
  skill: { source: string; scope: string; path: string },
  accountId = "default",
): boolean {
  // Its launch hands over every enabled skill, whatever its folder.
  if (agent === "claude") return true;
  if (!LISTED_SOURCES[agent]?.includes(skill.source)) return false;
  const project = skill.scope === "project";
  // Pi reads a project's own folder only after the owner trusted that project in Pi.
  if (agent === "pi") return !project;
  // Only the default login finds `~/.grok/skills`.
  if (agent === "grok") return project || accountId === "default" || skill.source !== "grok";
  if (agent === "antigravity") {
    // The desktop app's folder; the CLI that bycoda starts does not read it.
    if (/[\\/]\.gemini[\\/]antigravity[\\/]skills[\\/]/i.test(skill.path)) return false;
    // An added account runs with a home folder of its own.
    return project || accountId === "default";
  }
  return true;
}

/** Skills that a started session was offered and then did not list, by session source. */
const observed = new Map<string, { cwd: string; provider: HarnessId; missing: string[] }>();
const place = (cwd: string) =>
  process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);

function invalidateObservations(names?: readonly string[]): void {
  if (!names) {
    observed.clear();
    return;
  }
  const affected = new Set(names);
  for (const report of observed.values()) {
    report.missing = report.missing.filter(
      (entry) => !affected.has(entry) && !affected.has(entry.slice(entry.lastIndexOf(":") + 1)),
    );
  }
}

onSkillPolicyChange(invalidateObservations);

export function recordSkillReach(report: {
  provider: HarnessId;
  accountId?: string;
  cwd: string;
  missing: string[];
}): void {
  const cwd = place(report.cwd);
  const key = JSON.stringify([report.provider, report.accountId ?? "default", cwd]);
  observed.delete(key);
  if (observed.size >= 256) observed.delete(observed.keys().next().value!);
  observed.set(key, { cwd, provider: report.provider, missing: [...report.missing] });
  if (report.missing.length)
    console.warn(
      `[host] ${report.provider} did not list ${report.missing.length} skills it was offered: ${report.missing.slice(0, 10).join(", ")}`,
    );
}

/** How every enabled skill reaches each agent, from the same rules that build a launch. */
export async function listSkillReach(
  project: string | null,
  home = homedir(),
): Promise<SkillReach> {
  const [{ skills }, policy] = await Promise.all([
    listHostSkillCandidatesAsync(project, home),
    readTurnSkillPolicy(home),
  ]);
  const agents = HARNESSES.filter((id) => id !== "acp");
  // Select only the latest session report per provider in the requested project; global view
  // (`project === null`) never attributes project-specific failures to unrelated personal copies.
  const latestByProvider = new Map<HarnessId, { missing: string[] }>();
  if (project) {
    const targetCwd = place(project);
    for (const report of observed.values()) {
      if (report.cwd === targetCwd) latestByProvider.set(report.provider, report);
    }
  }
  const out: Record<string, SkillReachState[]> = {};
  for (const { name } of skills) {
    if (name in out) continue;
    const copies = skills.filter((skill) => skill.name === name && !skillDisabled(policy, skill));
    if (!copies.length) {
      // Prune misses for currently disabled skills so external policy edits cannot resurrect them.
      for (const report of latestByProvider.values()) {
        if (report.missing.includes(name))
          report.missing = report.missing.filter((entry) => entry !== name);
      }
    }
    out[name] = agents.map((agent) => {
      if (!copies.length) return "off";
      const usable = copies.filter(
        (skill) =>
          skillMatchesProvider(skill, agent) && (agent === "codex" || !isCodexBuiltinSkill(skill)),
      );
      if (!usable.length) return "unsupported";
      if (usable.every((skill) => skill.modelInvocable === false)) return "manual";
      if (latestByProvider.get(agent)?.missing.includes(name)) return "missing";
      return usable.some((skill) => listedNatively(agent, skill)) ? "listed" : "search";
    });
  }
  return { agents, skills: out };
}

/** Exported for tests. */
export const resetSkillReachForTest = (): void => observed.clear();
