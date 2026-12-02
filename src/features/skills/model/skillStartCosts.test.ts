import { beforeEach, expect, it, vi } from "vitest";
import { HARNESSES } from "../../../shared/model/harnessIdentity";
import { loadSkillStartCosts, presentSkillStartCost, type SkillStartCost } from "./skillStartCosts";

const { localHostRequest, runMachineCommand } = vi.hoisted(() => ({
  localHostRequest: vi.fn(),
  runMachineCommand: vi.fn(),
}));
vi.mock("../../connections/model/localHost", () => ({ localHostRequest }));
vi.mock("../../connections/model/remoteCommands", () => ({ runMachineCommand }));

const response = HARNESSES.map((provider): SkillStartCost => ({
  provider,
  certainty: "unknown",
  descriptionCharacters: 0,
  descriptionBytes: 0,
  truncated: false,
  skills: [],
}));

beforeEach(() => {
  vi.resetAllMocks();
});

it("requests the selected machine and scope through the owning Host", async () => {
  localHostRequest.mockResolvedValue(response);
  runMachineCommand.mockResolvedValue(response);
  await expect(loadSkillStartCosts("C:/project")).resolves.toEqual(response);
  expect(localHostRequest).toHaveBeenCalledWith(
    "workspace.run",
    { command: "list_skill_start_costs", args: { cwd: "C:/project" } },
    true,
  );
  await expect(loadSkillStartCosts("", "fixture-machine")).resolves.toEqual(response);
  expect(runMachineCommand).toHaveBeenCalledWith("fixture-machine", "list_skill_start_costs", {
    cwd: "",
  });
});

it("rejects malformed, duplicate-provider and oversized responses", async () => {
  for (const value of [
    null,
    response.slice(1),
    response.map(() => response[0]),
    [{ ...response[0], descriptionCharacters: 1 }, ...response.slice(1)],
    [{ ...response[0], truncated: undefined }, ...response.slice(1)],
    [
      {
        ...response[0],
        skills: Array.from({ length: 301 }, () => ({ name: "example", descriptionCharacters: 0 })),
      },
      ...response.slice(1),
    ],
  ]) {
    localHostRequest.mockResolvedValue(value);
    await expect(loadSkillStartCosts("")).rejects.toThrow("Invalid skill start cost response.");
  }
});

it("preserves unknown and partial states, ranking longest descriptions first without mutating the snapshot", () => {
  const cost: SkillStartCost = {
    ...response[0],
    truncated: true,
    descriptionCharacters: 11,
    descriptionBytes: 13,
    skills: [
      { name: "first", descriptionCharacters: 1 },
      { name: "third", descriptionCharacters: 5 },
      { name: "second", descriptionCharacters: 5 },
    ],
  };
  const presented = presentSkillStartCost(cost);
  expect(presented).toMatchObject({ certainty: "unknown", truncated: true, estimatedTokens: 4 });
  expect(presented.skills.map((skill) => skill.name)).toEqual(["second", "third", "first"]);
  expect(cost.skills[0].name).toBe("first");
});
