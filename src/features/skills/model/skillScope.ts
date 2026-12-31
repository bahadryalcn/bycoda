import type { SkillEntry } from "./skillLibrary";
import type { SkillGroup } from "./skillGroups";

/** The part of the library on screen: everything, skills in no group, one group or one computer. */
export type SkillScope =
  | { kind: "all" }
  | { kind: "ungrouped" }
  | { kind: "group"; id: string }
  /** `id` is an environment id, or "local" for this computer. */
  | { kind: "machine"; id: string };

export const ALL_SKILLS: SkillScope = { kind: "all" };

export function parseSkillScope(value: unknown): SkillScope {
  const { kind, id } = (value ?? {}) as { kind?: unknown; id?: unknown };
  if (kind === "ungrouped") return { kind };
  if ((kind === "group" || kind === "machine") && typeof id === "string" && id) return { kind, id };
  return ALL_SKILLS;
}

export const sameSkillScope = (a: SkillScope, b: SkillScope) =>
  a.kind === b.kind && ("id" in a ? a.id : "") === ("id" in b ? b.id : "");

/** A deleted group or a disconnected computer no longer narrows the library. */
export function availableSkillScope(
  scope: SkillScope,
  groups: readonly SkillGroup[],
  machineIds: readonly string[],
): SkillScope {
  if (scope.kind === "group" && !groups.some((group) => group.id === scope.id)) return ALL_SKILLS;
  // "local" is a choice only beside other computers; alone it repeats the whole library.
  if (
    scope.kind === "machine" &&
    (!machineIds.length || ![...machineIds, "local"].includes(scope.id))
  )
    return ALL_SKILLS;
  return scope;
}

/**
 * The rows of one scope. On a computer's page each row stands for that computer's own copy, so
 * its switch, preview and file actions apply there and not to the copy on this computer.
 */
export function skillsInScope(
  entries: readonly SkillEntry[],
  scope: SkillScope,
  groups: readonly SkillGroup[],
): SkillEntry[] {
  if (scope.kind === "group") {
    const names = new Set(groups.find((group) => group.id === scope.id)?.skillNames);
    return entries.filter((entry) => names.has(entry.name));
  }
  if (scope.kind === "ungrouped") {
    const grouped = new Set(groups.flatMap((group) => group.skillNames));
    return entries.filter((entry) => !grouped.has(entry.name));
  }
  if (scope.kind === "machine")
    return entries.flatMap((entry) => {
      const primary = entry.copies.find(
        (copy) => (copy.machine?.environmentId ?? "local") === scope.id,
      );
      return primary ? [{ ...entry, primary }] : [];
    });
  return [...entries];
}
