import { describe, expect, it } from "vitest";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";
import { mergeSkillLibrary } from "./skillLibrary";
import type { SkillGroup } from "./skillGroups";
import { ALL_SKILLS, availableSkillScope, parseSkillScope, skillsInScope } from "./skillScope";

const skill = (name: string, path: string): DiscoveredSkill => ({
  name,
  path,
  description: "",
  scope: "user",
  source: "agents",
});
const mac = { environmentId: "env-mac", name: "Mac mini", cwd: "" };
const entries = mergeSkillLibrary([
  { machine: null, skills: [skill("arc", "local/arc"), skill("notes", "local/notes")] },
  { machine: mac, skills: [skill("arc", "mac/arc"), skill("remote", "mac/remote")] },
]);
const groups: SkillGroup[] = [
  { id: "g", name: "Design", skillNames: ["arc", "gone"], source: "manual", updatedAt: 1 },
];
const paths = (scope: Parameters<typeof skillsInScope>[1]) =>
  skillsInScope(entries, scope, groups).map((entry) => entry.primary.skill.path);

describe("skill scope", () => {
  it("lists a group's members and the skills in no group", () => {
    expect(paths({ kind: "group", id: "g" })).toEqual(["local/arc"]);
    expect(paths({ kind: "ungrouped" })).toEqual(["local/notes", "mac/remote"]);
  });

  it("stands each row for the chosen computer's own copy", () => {
    expect(paths({ kind: "machine", id: "env-mac" })).toEqual(["mac/arc", "mac/remote"]);
    expect(paths({ kind: "machine", id: "local" })).toEqual(["local/arc", "local/notes"]);
  });

  it("falls back to every skill when the group or computer is gone or the value is damaged", () => {
    expect(availableSkillScope({ kind: "group", id: "x" }, groups, [])).toBe(ALL_SKILLS);
    expect(availableSkillScope({ kind: "machine", id: "env-mac" }, groups, ["other"])).toBe(
      ALL_SKILLS,
    );
    expect(availableSkillScope({ kind: "machine", id: "local" }, groups, [])).toBe(ALL_SKILLS);
    expect(parseSkillScope({ kind: "group" })).toBe(ALL_SKILLS);
    expect(parseSkillScope(null)).toBe(ALL_SKILLS);
  });
});
