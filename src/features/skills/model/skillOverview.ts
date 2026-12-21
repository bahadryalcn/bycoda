import { skillDisabled, type SkillPolicy } from "../../../integrations/harness/core/skillPolicy";
import type { SkillEntry, SkillCopy } from "./skillLibrary";

export function copyOff(
  { skill, machine }: SkillCopy,
  policies: Record<string, SkillPolicy>,
  disabledPaths: string[],
  errors: Record<string, string>,
) {
  const key = machine?.environmentId ?? "local";
  if (machine && (errors[key] || !policies[key])) return null;
  return policies[key] ? skillDisabled(policies[key], skill) : disabledPaths.includes(skill.path);
}

export function skillOverview(
  entries: SkillEntry[],
  isOff: (copy: SkillCopy) => boolean | null,
  groups: number,
  machines: number,
) {
  let enabled = 0,
    off = 0,
    unknown = 0;
  const sources = new Set<string>();
  for (const entry of entries) {
    sources.add(entry.primary.skill.source);
    const state = isOff(entry.primary);
    if (state === null) unknown++;
    else if (state) off++;
    else enabled++;
  }
  return { enabled, off, unknown, groups, machines, sources: [...sources].sort() };
}
