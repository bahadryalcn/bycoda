import { afterEach, expect, it, vi } from "vitest";
const provider = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: provider.run,
  canRunHarnessTextPrompt: () => true,
}));
vi.mock("../../sessions/public/models", () => ({
  isModelEnabled: () => true,
  modelBelongsToHarness: () => true,
}));
vi.mock("./skillGroupingModel", () => ({
  resolveSkillGroupingModel: async () => ({ harness: "codex", model: "test" }),
}));
import { autoGroupSkills, parseSkillGroupProposal } from "./autoGroupSkills";
const skills = ["a", "b", "c", "d"].map((name) => ({ name, description: name.toUpperCase() }));
const answer = (...groups: [name: string, ...skillNames: string[]][]) =>
  JSON.stringify({ groups: groups.map(([name, ...skillNames]) => ({ name, skillNames })) });
afterEach(() => {
  vi.useRealTimers();
  provider.run.mockReset();
});
it("returns proposals through the selected utility model and leaves skills that fit nowhere alone", async () => {
  provider.run.mockResolvedValue(answer(["Build", "a", "unknown", "a", "b"], ["Lonely", "c"]));
  expect(await autoGroupSkills({ skills, cwd: "/project" })).toEqual([
    { name: "Build", skillNames: ["a", "b"], source: "ai" },
  ]);
  expect(provider.run).toHaveBeenCalledWith(
    expect.objectContaining({ harness: "codex", model: "test", ephemeral: true }),
  );
});
it("adds to an existing group by name and never repeats a skill across groups", () => {
  const existing = [{ id: "own", name: "My Builds", skillNames: ["a"] }];
  expect(
    parseSkillGroupProposal(
      answer(["my builds", "a", "b"], ["Review", "b", "c"], ["review ", "d"]),
      skills,
      existing,
    ),
  ).toEqual([
    { groupId: "own", name: "My Builds", skillNames: ["b"], source: "ai" },
    { name: "Review", skillNames: ["c", "d"], source: "ai" },
  ]);
});
it("tells the model which groups exist", async () => {
  provider.run.mockResolvedValue(answer());
  const existing = [{ id: "own", name: "My Builds", skillNames: ["zeta"] }];
  await autoGroupSkills({ skills, existing, cwd: "" });
  expect(provider.run.mock.calls[0][0].prompt).toContain(
    '[{"name":"My Builds","skillNames":["zeta"]}]',
  );
});
it("reads an answer wrapped in a code fence", () => {
  const fenced = `Here you go:\n\`\`\`json\n${answer(["Build", "a", "b"])}\n\`\`\``;
  expect(parseSkillGroupProposal(fenced, skills)).toHaveLength(1);
});
it("rejects garbage and excessive groups and propagates provider failure", async () => {
  for (const text of [
    "garbage",
    "[]",
    '{"groups":[{"name":4,"skillNames":[]}]}',
    JSON.stringify({ groups: Array(21).fill({ name: "x", skillNames: ["a"] }) }),
  ])
    expect(() => parseSkillGroupProposal(text, skills)).toThrow("Invalid skill grouping response");
  provider.run.mockRejectedValue(new Error("offline"));
  await expect(autoGroupSkills({ skills, cwd: "" })).rejects.toThrow("offline");
});
it("bounds names", () => {
  expect(
    parseSkillGroupProposal(answer(["x".repeat(100), "a", "b"]), skills)[0].name.length,
  ).toBeLessThanOrEqual(80);
});
it("times out and aborts hung providers", async () => {
  vi.useFakeTimers();
  provider.run.mockReturnValue(new Promise(() => {}));
  const pending = autoGroupSkills({ skills, cwd: "", timeoutMs: 10 });
  const rejected = expect(pending).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(10);
  await rejected;
  expect(provider.run.mock.calls[0][0].signal.aborted).toBe(true);
});
