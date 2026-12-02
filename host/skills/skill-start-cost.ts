import { homedir } from "node:os";
import { HARNESSES, type HarnessId } from "../../src/shared/model/harnessIdentity";
import { skillDisabled, type SkillPolicy } from "../../src/integrations/harness/core/skillPolicy";
import { withInstalledSkillScope } from "../../src/features/skills/model/skillProviderScope";
import { readSkillPolicyAsync } from "./skill-policy";
import { listHostSkillCandidatesAsync, skillMatchesProvider } from "./skills";

type Certainty = "controlled" | "observed" | "unknown";

function launchCertainty(
  provider: HarnessId,
  policy: SkillPolicy,
  candidates: Awaited<ReturnType<typeof listHostSkillCandidatesAsync>>["skills"],
  truncated: boolean,
): Certainty {
  if (provider === "pi" || provider === "omp") {
    const effective = withInstalledSkillScope(policy, provider, candidates);
    if (policy.disabledNames.length || policy.disabledPaths.length) return "controlled";
    if (!truncated && (effective.disabledNames.length || effective.disabledPaths.length))
      return "controlled";
    return "observed";
  }
  if (provider === "codex" || provider === "claude") return "observed";
  return "unknown";
}

/**
 * A file metadata snapshot for the owning machine and project. Source conventions
 * and installation markers indicate eligibility. Native catalogs and prompt payloads
 * are owned by the adapters and are outside this file estimate.
 */
export async function listSkillStartCosts(project: string | null, home = homedir()) {
  const inventory = await listHostSkillCandidatesAsync(project, home, undefined, {
    requireCompleteMetadata: true,
  });
  const policy = await readSkillPolicyAsync(home);
  const candidates = inventory.skills.map((skill) => ({
    ...skill,
    descriptionCharacters: [...skill.description].length,
    descriptionBytes: Buffer.byteLength(skill.description, "utf8"),
  }));

  return HARNESSES.map((provider) => {
    const seen = new Set<string>();
    const skills: { name: string; descriptionCharacters: number }[] = [];
    let truncated = inventory.truncated;
    let descriptionCharacters = 0;
    let descriptionBytes = 0;
    for (const skill of candidates) {
      if (skill.source !== "agents" && skill.source !== provider) continue;
      if (!skillMatchesProvider(skill, provider) || seen.has(skill.name)) continue;
      seen.add(skill.name);
      if (skill.modelInvocable === false || skillDisabled(policy, skill)) continue;
      if (skills.length >= 300) {
        truncated = true;
        break;
      }
      descriptionCharacters += skill.descriptionCharacters;
      descriptionBytes += skill.descriptionBytes;
      skills.push({ name: skill.name, descriptionCharacters: skill.descriptionCharacters });
    }
    return {
      provider,
      certainty: launchCertainty(provider, policy, inventory.skills, inventory.truncated),
      truncated,
      descriptionCharacters,
      descriptionBytes,
      skills,
    };
  });
}
