// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  groupProviderKey,
  loadOwnProjectProviderSettings,
  setProjectGroupChainReader,
  setProjectSessionDefaults,
} from "../../sessions/public/projectProviders";
import { clearMemberHelpers, memberHelpers, restoreMemberHelpers } from "./memberHelpers";

const lock = {
  lockedGroupIds: new Set<string>(),
  lockedProjectKeys: new Set<string>(),
} as unknown as Parameters<typeof memberHelpers>[1];
const old = '[{"harness":"claude","model":"claude:sonnet"}]';
const extrasOf = (project: string) =>
  loadOwnProjectProviderSettings(project).defaults?.claude?.extras;

beforeEach(() => {
  localStorage.clear();
  // C:/work/team is in a workspace of the Work group; C:/loose is in no group.
  setProjectGroupChainReader((project) => {
    if (project.toLowerCase() === "c:/work/app") return ["work"];
    if (project.toLowerCase() === "c:/work/team") return ["team", "work"];
    return project === groupProviderKey("team") ? ["work"] : [];
  });
  for (const project of ["C:/work/app", "C:/work/team", "C:/loose", groupProviderKey("work")])
    setProjectSessionDefaults(project, "claude", {
      runtimeMode: "auto",
      extras: { crossSubagents: old, imageModels: "[]" },
    });
});
afterEach(() => setProjectGroupChainReader(undefined));

it("finds the projects a group's or All projects' helpers do not reach", () => {
  const projects = (target: Parameters<typeof memberHelpers>[0]) =>
    Object.keys(memberHelpers(target, lock)).map((path) => path.toLowerCase());
  expect(projects({ kind: "group", id: "work" })).toEqual(["c:/work/app", "c:/work/team"]);
  expect(projects({ kind: "group", id: "team" })).toEqual(["c:/work/team"]);
  expect(projects({ kind: "global" })).toEqual(["c:/loose"]);
  expect(projects({ kind: "project", path: "C:/work/app" })).toEqual([]);
});

it("clears only the helpers, and undo keeps a value chosen since", () => {
  const members = memberHelpers({ kind: "group", id: "work" }, lock);
  expect(clearMemberHelpers(members)).toEqual({ state: "saved" });

  expect(loadOwnProjectProviderSettings("C:/work/app").defaults?.claude).toEqual({
    runtimeMode: "auto",
    extras: { imageModels: "[]" },
  });
  expect(extrasOf("C:/loose")?.crossSubagents).toBe(old);
  expect(extrasOf(groupProviderKey("work"))?.crossSubagents).toBe(old);

  setProjectSessionDefaults("C:/work/team", "claude", { extras: { crossSubagents: "[]" } });
  expect(restoreMemberHelpers(members)).toEqual({ state: "saved" });
  expect(extrasOf("C:/work/app")?.crossSubagents).toBe(old);
  expect(extrasOf("C:/work/team")?.crossSubagents).toBe("[]");
});
