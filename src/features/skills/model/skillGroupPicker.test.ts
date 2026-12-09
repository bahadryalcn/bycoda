// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn(), policy: vi.fn() }));
vi.mock("./skills", () => ({
  loadSkills: mocks.load,
  slugSkillName: (name: string) => name.toLowerCase(),
}));
vi.mock("./skillPreferences", () => ({ loadSkillRestrictions: mocks.policy }));
import { createSkillGroup } from "./skillGroups";
import {
  expandSkillGroupTokens,
  skillGroupInsertion,
  skillGroupPickerItems,
  withUniqueSkillGroupInvocations,
} from "./skillGroupPicker";
import type { Skill } from "./skills";
it("gives AI-proposed groups commands no other group uses", () => {
  const proposal: { name: string; skillNames: string[]; invocation?: string }[] = [
    { name: "testing", skillNames: ["a"] },
    { name: "", skillNames: ["b"] },
    { name: "", skillNames: ["c"] },
    { name: "docs", skillNames: ["d"] },
  ];
  expect(
    withUniqueSkillGroupInvocations(proposal, [
      { name: "testing" },
      { name: "x", invocation: "group-skills" },
    ]).map((group) => group.invocation),
  ).toEqual(["group-testing-2", "group-skills-2", "group-skills-3", undefined]);
  expect(withUniqueSkillGroupInvocations(proposal, [])[0]).toBe(proposal[0]);
});
it("inserts one group token while skipping missing, disabled and hidden skills", async () => {
  localStorage.clear();
  const group = createSkillGroup({ name: "Build", skillNames: ["a", "b", "c", "missing"] });
  const skills: Skill[] = ["a", "b", "c"].map((name) => ({
    kind: "file",
    name,
    invocation: name,
    description: "",
    scope: "user",
    source: "agents",
    path: `/skills/${name}/SKILL.md`,
    ...(name === "c" ? { userInvocable: false as const } : {}),
  }));
  mocks.load.mockResolvedValue(skills);
  mocks.policy.mockResolvedValue({ disabledNames: ["b"], disabledPaths: [] });
  const item = skillGroupPickerItems([group], skills, {
    disabledNames: ["b"],
    disabledPaths: [],
  })[0];
  expect(item.description).toBe("a");
  expect(item.memberCount).toBe(1);
  expect(item.members).toEqual(["a"]);
  expect(await skillGroupInsertion(group.id, { harness: "codex", cwd: "" }, "$")).toBe(
    "$group-build",
  );
  expect(mocks.policy).toHaveBeenCalledWith("", { refresh: true });
  mocks.policy.mockRejectedValue(new Error("policy unavailable"));
  await expect(skillGroupInsertion(group.id, { harness: "codex", cwd: "" })).rejects.toThrow(
    "policy unavailable",
  );
});

it("expands group tokens to member invocations at send, keeping the introducer", () => {
  localStorage.clear();
  const group = createSkillGroup({ name: "UI", skillNames: ["a", "b"] });
  const skills: Skill[] = ["a", "b"].map((name) => ({
    kind: "file",
    name,
    invocation: name,
    description: "",
    scope: "user",
    source: "agents",
    path: `/skills/${name}/SKILL.md`,
  }));
  const items = skillGroupPickerItems([group], skills, { disabledNames: [], disabledPaths: [] });
  expect(expandSkillGroupTokens("/group-ui fix it", items)).toBe("/a /b fix it");
  expect(expandSkillGroupTokens("use $group-ui\n/other", items)).toBe("use $a $b\n/other");
  expect(expandSkillGroupTokens("path/group-ui stays", items)).toBe("path/group-ui stays");
});

it("names saved groups this session cannot resolve instead of sending them as unknown commands", async () => {
  const { unavailableSkillGroups, skillGroupExpansion } = await import("./skillGroupPicker");
  localStorage.clear();
  const ui = createSkillGroup({ name: "UI", skillNames: ["a", "b"] });
  const other = createSkillGroup({ name: "Other", skillNames: ["z"], invocation: "bahadr" });
  const skills: Skill[] = ["a", "b"].map((name) => ({
    kind: "file",
    name,
    invocation: name,
    description: "",
    scope: "user",
    source: "agents",
    path: `/skills/${name}/SKILL.md`,
  }));
  const items = skillGroupPickerItems([ui, other], skills, {
    disabledNames: [],
    disabledPaths: [],
  });
  // A group whose members are not installed for this agent resolves to nothing here.
  expect(items.map((item) => item.invocation)).toEqual(["group-ui"]);
  expect(unavailableSkillGroups("/bahadr ile bunları da düzenle", items)).toEqual(["/bahadr"]);
  expect(unavailableSkillGroups("$bahadr and /bahadr, /bahadr", items)).toEqual([
    "$bahadr",
    "/bahadr",
  ]);
  expect(unavailableSkillGroups("/group-ui fix it", items)).toEqual([]);
  // Unknown commands, quoted code and paths are not saved groups.
  expect(unavailableSkillGroups("/unknown `/bahadr` path/bahadr", items)).toEqual([]);
  expect(unavailableSkillGroups("/bahadr", [])).toEqual(["/bahadr"]);
  expect(skillGroupExpansion(items[0], "$")).toBe("$a $b");
});

it("reads a sent group's expanded members as the group again", async () => {
  const { skillGroupRuns } = await import("./skillGroupPicker");
  const groups = [
    { name: "Design", members: ["a", "b"] },
    { name: "All", members: ["a", "b", "c"] },
  ];
  const text = "/a /b /c fix it /a /b $a $b /a  /b";
  const runs = skillGroupRuns(text, groups);
  expect(runs.map((run) => run.text).join("")).toBe(text);
  expect(runs.filter((run) => run.group).map((run) => [run.text, run.group?.name])).toEqual([
    ["/a /b /c", "All"],
    ["/a /b", "Design"],
    ["$a $b", "Design"],
  ]);
  expect(skillGroupRuns("/a $b", groups)).toEqual([{ text: "/a $b" }]);
});

it("folds a copied sent message's member runs back into group tokens", async () => {
  const { collapseSkillGroupRuns } = await import("./skillGroupPicker");
  const groups = [
    { name: "Mine", invocation: "bahadr", members: ["a", "b"] },
    { name: "Design", invocation: "group-design", members: ["b", "c", "d"] },
  ];
  const text = "fix /a /b with /b /c /d and $a $b\n/a  /b /c";
  expect(collapseSkillGroupRuns(text, groups)).toBe(
    "fix /bahadr with /group-design and $bahadr\n/a  /b /c",
  );
  expect(collapseSkillGroupRuns(text, [])).toBe(text);
});
