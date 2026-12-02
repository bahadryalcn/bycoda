import { HARNESSES, type HarnessId } from "../../../shared/model/harnessIdentity";
import { localHostRequest } from "../../connections/public/localHost";
import { runMachineCommand } from "../../connections/public/remoteCommands";

type SkillDescriptionCost = { name: string; descriptionCharacters: number };

export type SkillStartCost = {
  provider: HarnessId;
  certainty: "controlled" | "observed" | "unknown";
  truncated: boolean;
  descriptionCharacters: number;
  descriptionBytes: number;
  skills: SkillDescriptionCost[];
};

const command = "list_skill_start_costs";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isSkillStartCost(value: unknown): value is SkillStartCost {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<SkillStartCost>;
  return (
    !!row.provider &&
    HARNESSES.includes(row.provider) &&
    (row.certainty === "controlled" ||
      row.certainty === "observed" ||
      row.certainty === "unknown") &&
    typeof row.truncated === "boolean" &&
    isCount(row.descriptionCharacters) &&
    isCount(row.descriptionBytes) &&
    row.descriptionBytes >= row.descriptionCharacters &&
    Array.isArray(row.skills) &&
    row.skills.length <= 300 &&
    row.skills.every(
      (skill) => typeof skill?.name === "string" && isCount(skill.descriptionCharacters),
    ) &&
    row.skills.reduce((total, skill) => total + skill.descriptionCharacters, 0) ===
      row.descriptionCharacters
  );
}

export async function loadSkillStartCosts(
  cwd: string,
  machineId?: string,
): Promise<SkillStartCost[]> {
  const args = { cwd };
  const value = machineId
    ? await runMachineCommand(machineId, command, args)
    : await localHostRequest<unknown>("workspace.run", { command, args }, true);
  if (
    !Array.isArray(value) ||
    value.length !== HARNESSES.length ||
    !value.every(isSkillStartCost) ||
    new Set(value.map((row) => row.provider)).size !== HARNESSES.length
  )
    throw new Error("Invalid skill start cost response.");
  return value;
}

export function presentSkillStartCost(cost: SkillStartCost) {
  return {
    ...cost,
    estimatedTokens: Math.ceil(cost.descriptionBytes / 4),
    skills: [...cost.skills].sort(
      (a, b) => b.descriptionCharacters - a.descriptionCharacters || a.name.localeCompare(b.name),
    ),
  };
}
