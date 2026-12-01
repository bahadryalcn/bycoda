import { expect, it } from "vitest";
import { nativeCommandInvocation, nativeCommandPrompt } from "./nativeCommands";

it.each(["subagents", "task", "epic", "crew", "automation"])(
  "keeps a provider's own /%s reachable beside bycoda's command",
  (name) => {
    expect(nativeCommandInvocation("omp", name)).toBe(`omp:${name}`);
    expect(nativeCommandPrompt("omp", `/omp:${name} do it`)).toBe(`/${name} do it`);
    // Another provider's escape is ordinary text.
    expect(nativeCommandPrompt("claude", `/omp:${name} do it`)).toBe(`/omp:${name} do it`);
  },
);

it("leaves other command names as they are", () => {
  expect(nativeCommandInvocation("omp", "tasks")).toBe("tasks");
  expect(nativeCommandPrompt("omp", "/omp:tasks list")).toBe("/omp:tasks list");
});
