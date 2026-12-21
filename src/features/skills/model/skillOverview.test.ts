import { expect, it } from "vitest";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";
import { copyOff, skillOverview } from "./skillOverview";
import { mergeSkillLibrary, filterSkillEntries, type MachineSkillList } from "./skillLibrary";
const machine = { environmentId: "mac", name: "Mac", cwd: "" };
const skill: DiscoveredSkill = {
  name: "guide",
  description: "",
  scope: "user",
  source: "agents",
  path: "guide",
};
const lists: MachineSkillList[] = [
  { machine: null, skills: [skill] },
  { machine, skills: [skill, { ...skill, name: "other", path: "other" }] },
];
const entries = mergeSkillLibrary(lists);
it("counts each primary once and excludes unknown remote policy from both status filters", () => {
  const off = (copy: (typeof entries)[number]["primary"]) => copyOff(copy, {}, ["guide"], {});
  expect(skillOverview(entries, off, 2, 1)).toEqual({
    enabled: 0,
    off: 1,
    unknown: 1,
    groups: 2,
    machines: 1,
    sources: ["agents"],
  });
  expect(filterSkillEntries(entries, "", "enabled", off, lists)).toEqual([]);
  expect(filterSkillEntries(entries, "", "off", off, lists)).toEqual([entries[0]]);
});
it("does not reuse a stale policy after a failed remote refresh", () => {
  const policies = { mac: { disabledNames: [], disabledPaths: [] } };
  expect(copyOff(entries[1].primary, policies, [], {})).toBe(false);
  expect(copyOff(entries[1].primary, policies, [], { mac: "offline" })).toBeNull();
});
