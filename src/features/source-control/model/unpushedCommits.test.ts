import { expect, it } from "vitest";
import { unpushedCommits } from "./unpushedCommits";

const commit = (sha: string, parents: string[], remote?: string, head = false) => ({
  sha,
  parents,
  head,
  refs: remote ? [{ name: remote, kind: "remote" as const }] : [],
});

it("marks only the branch's own commits, through merges and past other branches", () => {
  const commits = [
    commit("other", ["base"]),
    commit("merge", ["mine", "pushedSide"], undefined, true),
    commit("mine", ["base"]),
    commit("pushedSide", ["base"], "origin/work"),
    commit("base", []),
  ];
  expect([...unpushedCommits(commits, "origin/work", 2)]).toEqual(["merge", "mine"]);
});

it("trusts Git's count while the upstream tip is outside the loaded history", () => {
  const commits = [commit("c", ["b"], undefined, true), commit("b", ["a"]), commit("a", ["z"])];
  expect([...unpushedCommits(commits, "origin/work", 2)]).toEqual(["c", "b"]);
});

it("compares an unpublished branch with every remote branch", () => {
  const commits = [commit("mine", ["base"], undefined, true), commit("base", [], "origin/main")];
  expect([...unpushedCommits(commits, null, 1)]).toEqual(["mine"]);
});

it("marks nothing when everything is pushed", () => {
  const commits = [commit("a", [], "origin/work", true)];
  expect(unpushedCommits(commits, "origin/work", 3).size).toBe(0);
  expect(unpushedCommits(commits, "origin/work", 0).size).toBe(0);
});
