import { launchHookCommand } from "../../core/launchHooks";
import type { HarnessSessionInput } from "../../core/types";

type Launch = Pick<
  HarnessSessionInput,
  "sessionId" | "providerAccountId" | "skillPolicy" | "installedSkills"
>;
type Prepare = (input: Launch & { hookCommand?: string }) => Promise<string | undefined>;
let prepare: Prepare | undefined;

/** The Host builds the folder that gives one agy launch its command check and its skill switches. */
export function configureAntigravitySkills(value: Prepare | undefined): void {
  prepare = value;
}

/** Rejects when the folder cannot be made: the turn must not start with a disabled skill. */
export async function antigravitySkillDir(input: Launch): Promise<string | undefined> {
  if (!prepare) return undefined;
  const hookCommand = await launchHookCommand(input.sessionId, "antigravity");
  if (input.skillPolicy) return prepare({ ...input, hookCommand });
  return hookCommand
    ? await prepare({ ...input, hookCommand }).catch((error: unknown) => {
        console.warn("[antigravity] could not add the command check:", error);
        return undefined;
      })
    : undefined;
}
