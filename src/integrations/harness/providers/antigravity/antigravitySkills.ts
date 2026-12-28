import type { HarnessSessionInput } from "../../core/types";

type Launch = Pick<HarnessSessionInput, "providerAccountId" | "skillPolicy" | "installedSkills">;
let prepare: ((input: Launch) => Promise<string | undefined>) | undefined;

/** The Host builds the folder that takes disabled skills out of one agy launch. */
export function configureAntigravitySkills(value: typeof prepare): void {
  prepare = value;
}

/** Rejects when the folder cannot be made: the turn must not start with a disabled skill. */
export async function antigravitySkillDir(input: Launch): Promise<string | undefined> {
  return input.skillPolicy ? prepare?.(input) : undefined;
}
