import { HARNESSES, type HarnessId } from "../../../shared/model/harnessIdentity";
import { localHostRequest } from "../../connections/public/localHost";
import { runMachineCommand } from "../../connections/public/remoteCommands";

/**
 * How an agent gets a skill that is on: `listed` when its session starts, `search` by the name
 * that bycoda's guidance carries, `manual` only when the owner names it. `missing` means a session was
 * offered the skill and did not list it; `off` that a bycoda setting keeps it away.
 */
const REACH_STATES = ["listed", "search", "manual", "missing", "unsupported", "off"] as const;
export type SkillReachState = (typeof REACH_STATES)[number];
/** States are in the order of `agents`. */
export type SkillReach = { agents: HarnessId[]; skills: Record<string, SkillReachState[]> };

export function parseSkillReach(value: unknown): SkillReach {
  const raw = value as Partial<SkillReach> | null;
  const agents = raw?.agents;
  const skills = raw?.skills;
  if (
    !Array.isArray(agents) ||
    !agents.every((agent) => HARNESSES.includes(agent)) ||
    !skills ||
    typeof skills !== "object" ||
    !Object.values(skills).every(
      (states) =>
        Array.isArray(states) &&
        states.length === agents.length &&
        states.every((state) => REACH_STATES.includes(state)),
    )
  )
    throw new Error("Invalid skill reach response.");
  return { agents, skills };
}

export type SkillReachGroup = { state: SkillReachState; agents: HarnessId[] };

/** One skill's agents grouped by how they get it, best state first; null when not reported. */
export function skillReachGroups(
  reach: SkillReach | undefined,
  name: string,
): SkillReachGroup[] | null {
  const states = reach?.skills[name];
  // A skill may be named like an object's own method; only a parsed row is an array.
  if (!Array.isArray(states)) return null;
  return REACH_STATES.map((state) => ({
    state,
    agents: reach!.agents.filter((_, index) => states[index] === state),
  })).filter((group) => group.agents.length > 0);
}

/** Why a skill whose switch is on still does not reach an agent; null when it does. */
export function skillReachProblem(
  reach: SkillReach | undefined,
  name: string,
): { state: "missing"; agents: HarnessId[] } | { state: "off" } | null {
  const groups = skillReachGroups(reach, name);
  const missing = groups?.find((group) => group.state === "missing");
  if (missing) return { state: "missing", agents: missing.agents };
  return groups?.length && groups.every((group) => group.state === "off") ? { state: "off" } : null;
}

const command = "list_skill_reach";
export async function loadSkillReach(cwd: string, machineId?: string): Promise<SkillReach> {
  const args = { cwd };
  return parseSkillReach(
    machineId
      ? await runMachineCommand(machineId, command, args)
      : await localHostRequest<unknown>("workspace.run", { command, args }, true),
  );
}
