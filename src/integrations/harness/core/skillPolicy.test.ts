import { describe, expect, it } from "vitest";
import {
  assertSkillInvocationsEnabled,
  parseSkillPolicy,
  skillDisabled,
  withSkillPolicy,
  skillInvocationFlags,
} from "./skillPolicy";

it("distinguishes manual-only and automatic-only skills without reading flags from body copy", () => {
  expect(
    skillInvocationFlags("---\ndisable-model-invocation: true\nuser-invocable: false\n---\nbody"),
  ).toEqual({ modelInvocable: false, userInvocable: false });
  expect(
    skillInvocationFlags(
      "---\ndescription: |\n  disable-model-invocation: true\n---\nuser-invocable: false",
    ),
  ).toEqual({});
});

const policy = { disabledNames: ["good-css"], disabledPaths: ["C:/Skills/good-css/SKILL.md"] };

it("blocks same-name copies and normalizes Windows path aliases without folding Unix case", () => {
  expect(skillDisabled(policy, { name: "good-css", path: "/other/source/SKILL.md" })).toBe(true);
  expect(
    skillDisabled(policy, { name: "alias", path: "\\\\?\\c:\\skills\\GOOD-CSS\\skill.md" }),
  ).toBe(true);
  expect(
    skillDisabled(
      { disabledNames: [], disabledPaths: ["/Home/skill.md"] },
      { name: "alias", path: "/home/skill.md" },
    ),
  ).toBe(false);
});

it("lists only the disabled paths that the names do not already cover", () => {
  const { text } = withSkillPolicy(
    "antigravity",
    { text: "go" },
    {
      disabledNames: ["good-css"],
      disabledPaths: ["C:\\Skills\\good-css\\SKILL.md", "/skills/claude-only/SKILL.md"],
    },
  );
  expect(text).toContain('Disabled skill names: ["good-css"].');
  expect(text).toContain('Disabled skill paths: ["/skills/claude-only/SKILL.md"].');
});

it("turns off a plugin's copy with the shared name, and one plugin's copy with its full name", () => {
  const shared = { disabledNames: ["review"], disabledPaths: [] };
  expect(skillDisabled(shared, { name: "kit:review" })).toBe(true);
  expect(() => assertSkillInvocationsEnabled("/kit:review fix", shared)).toThrow("disabled");
  const plugin = { disabledNames: ["kit:review"], disabledPaths: [] };
  expect(skillDisabled(plugin, { name: "kit:review" })).toBe(true);
  expect(skillDisabled(plugin, { name: "review" })).toBe(false);
  expect(skillDisabled(plugin, { name: "other:review" })).toBe(false);
  // A crew that allows only the plugin's copy denies `review` for itself, not for the plugin.
  const crew = { ...shared, exactNames: ["review"] };
  expect(skillDisabled(crew, { name: "review" })).toBe(true);
  expect(skillDisabled(crew, { name: "kit:review" })).toBe(false);
});

it("blocks explicit slash, dollar and Pi invocations but allows quoted examples", () => {
  for (const text of ["/good-css fix", "$good-css fix", "/skill:good-css fix"])
    expect(() => assertSkillInvocationsEnabled(text, policy)).toThrow("disabled");
  for (const text of ["`$good-css`", "> /good-css", "```\n/good-css\n```", "inspect good-css"])
    expect(() => assertSkillInvocationsEnabled(text, policy)).not.toThrow();
});

describe.each([
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "acp",
])("%s owner restrictions", (harness) => {
  it("carries current restrictions and preserves native command position", () => {
    const input = withSkillPolicy(
      harness,
      { text: "/compact", runtimeInstructions: "existing guidance" },
      policy,
    );
    expect(input.text.startsWith("/compact")).toBe(true);
    if (harness === "codex") {
      expect(input.runtimeInstructions).toContain("same-name copies");
      expect(input.runtimeInstructions).not.toContain("Disabled skill paths:");
    } else expect(input.text).toBe("/compact");
    expect(input.skillPolicy).toEqual(policy);
    const enabled = withSkillPolicy(
      harness,
      { text: "continue" },
      { disabledNames: [], disabledPaths: [] },
    );
    expect(harness === "codex" ? enabled.runtimeInstructions : enabled.text).toContain(
      "replaces older",
    );
  });
});

it("checks only the text that can start a skill, and all of it when that is not known", () => {
  const prompt = "Fix it\n\n---\nRun /good-css or $good-css now";
  expect(withSkillPolicy("codex", { text: prompt, skillText: "Fix it" }, policy).text).toBe(prompt);
  expect(() => withSkillPolicy("codex", { text: prompt }, policy)).toThrow("disabled");
  expect(() =>
    withSkillPolicy("codex", { text: prompt, skillText: "$good-css Fix it" }, policy),
  ).toThrow("disabled");
});

it("starts no command from text the owner did not type", () => {
  const sent = (text: string, skillText: string) =>
    withSkillPolicy("claude", { text, skillText }, policy).text;
  expect(sent("/compact", "")).toMatch(/^Message:\n\n\/compact/);
  expect(sent("/compact", "/compact")).toBe("/compact");
});

it("rejects corrupt or permission-pattern names instead of enabling everything", () => {
  for (const value of [
    null,
    {},
    { disabledNames: ["*"], disabledPaths: [] },
    { disabledNames: [], disabledPaths: [42] },
  ])
    expect(() => parseSkillPolicy(value)).toThrow();
});
