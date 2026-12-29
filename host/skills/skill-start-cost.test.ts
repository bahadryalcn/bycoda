import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HARNESSES, type HarnessId } from "../../src/shared/model/harnessIdentity";
import { configureFeatureSkills } from "./skill-policy";
import { listSkillStartCosts } from "./skill-start-cost";

let root: string;
let home: string;
let project: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bycoda-skill-cost-"));
  home = join(root, "home");
  project = join(root, "project");
});

afterEach(async () => {
  configureFeatureSkills(undefined);
  await rm(root, { recursive: true, force: true });
});

async function writeSkill(
  parent: string,
  directory: string,
  name: string,
  description: string,
  options: { target?: HarnessId; flags?: string } = {},
) {
  const folder = join(parent, directory, name);
  await mkdir(folder, { recursive: true });
  const path = join(folder, "SKILL.md");
  await writeFile(
    path,
    `---\nname: ${name}\ndescription: ${description}\n${options.flags ?? ""}---\n\n${"body ".repeat(5000)}`,
  );
  if (options.target)
    await writeFile(
      join(folder, ".bycoda-install.json"),
      JSON.stringify({ schemaVersion: 1, provider: options.target }),
    );
  return path;
}

async function measurement(provider: HarnessId, cwd: string | null = project) {
  return (await listSkillStartCosts(cwd, home)).find((row) => row.provider === provider)!;
}

it("measures descriptions using shared native eligibility, precedence, provider targets, and turn policy", async () => {
  const target = HARNESSES[0]; // claude
  const explicitPathsProvider = HARNESSES[5]; // pi
  const shared = ".agents/skills";
  await writeSkill(project, shared, "winner", "é🚀", { target });
  await writeSkill(home, shared, "winner", "personal");
  await writeSkill(home, `.${target}/skills`, "native", "native root");
  await writeSkill(home, `.${explicitPathsProvider}/skills`, "other-provider", "cross-folder");
  await writeSkill(home, ".cursor/skills", "cursor-note", "cursor");
  await writeSkill(home, ".codex/skills", "codex-note", "codex");
  await writeSkill(home, ".codex/skills/.system", "codex-builtin", "codex only");
  await writeSkill(home, ".bycoda-host/skills/.system", "bykit", "bykit guide");
  await writeSkill(home, shared, "manual", "exclude", {
    flags: "disable-model-invocation: true\n",
  });
  await writeSkill(home, shared, "automatic", "yes", { flags: "user-invocable: false\n" });
  await writeSkill(home, shared, "disabled-name", "exclude");
  const disabled = await writeSkill(project, shared, "disabled-path", "exclude");
  await writeSkill(home, shared, "disabled-path", "shadowed");
  await mkdir(join(home, ".bycoda-host"), { recursive: true });
  await writeFile(
    join(home, ".bycoda-host/skill-policy.json"),
    JSON.stringify({ disabledNames: ["disabled-name"], disabledPaths: [disabled] }),
  );
  configureFeatureSkills(async () => ["bykit"]);

  const rows = await listSkillStartCosts(project, home);
  expect(rows.map((row) => row.provider)).toEqual(HARNESSES);
  // Claude receives enabled skills across folders, excludes Codex builtins and feature-off bykit.
  expect(rows[0]).toMatchObject({
    certainty: "observed",
    descriptionCharacters: 39,
    descriptionBytes: 43,
    truncated: false,
    skills: [
      { name: "winner", descriptionCharacters: 2 },
      { name: "automatic", descriptionCharacters: 3 },
      { name: "native", descriptionCharacters: 11 },
      { name: "cursor-note", descriptionCharacters: 6 },
      { name: "codex-note", descriptionCharacters: 5 },
      { name: "other-provider", descriptionCharacters: 12 },
    ],
  });
  // Codex includes its .system builtin and personal .codex skill, not .claude/.cursor/.pi.
  const codex = rows.find((row) => row.provider === "codex")!;
  expect(codex.skills.map((skill) => skill.name).sort()).toEqual([
    "automatic",
    "codex-builtin",
    "codex-note",
    "winner",
  ]);
  // Grok and OpenCode natively list .claude/skills in addition to .agents and their own folder.
  for (const id of ["grok", "opencode"] as const) {
    const row = rows.find((entry) => entry.provider === id)!;
    expect(row.skills.map((skill) => skill.name).sort()).toEqual(["automatic", "native", "winner"]);
  }
  expect(rows[5]).toMatchObject({ certainty: "controlled" });
  expect(rows[5].skills).toContainEqual({ name: "winner", descriptionCharacters: 8 });
  expect(rows[6]).toMatchObject({ provider: "omp", certainty: "observed" });
  expect(rows[2]).toMatchObject({ certainty: "unknown" });
  expect((await measurement(target, null)).skills).toContainEqual({
    name: "winner",
    descriptionCharacters: 8,
  });

  // Turning bykit back on restores it to Claude's estimate without adding it to Codex.
  configureFeatureSkills(async () => []);
  expect((await measurement("claude")).skills.map((skill) => skill.name)).toContain("bykit");
  expect((await measurement("codex")).skills.map((skill) => skill.name)).not.toContain("bykit");
});

it("excludes Codex builtins for other providers before deduplicating lower-priority copies", async () => {
  await writeSkill(home, ".codex/skills/.system", "shared-builtin", "codex builtin");
  await writeSkill(home, ".gemini/config/skills", "shared-builtin", "agy copy");
  expect((await measurement("claude")).skills).toEqual([
    { name: "shared-builtin", descriptionCharacters: 8 },
  ]);
  expect((await measurement("codex")).skills).toEqual([
    { name: "shared-builtin", descriptionCharacters: 13 },
  ]);
});

it("reports observed discovery before effective launch restrictions", async () => {
  const explicitPathsProvider = HARNESSES[5];
  await expect(measurement(explicitPathsProvider)).resolves.toMatchObject({
    certainty: "observed",
    skills: [],
  });
  await expect(measurement("omp")).resolves.toMatchObject({
    certainty: "observed",
    skills: [],
  });
  await writeSkill(project, ".agents/skills", "targeted", "metadata", { target: HARNESSES[0] });
  await expect(measurement(explicitPathsProvider)).resolves.toMatchObject({
    certainty: "controlled",
    skills: [],
  });
  await expect(measurement("omp")).resolves.toMatchObject({
    certainty: "observed",
    skills: [],
  });
});

it("reports a partial total only when a further eligible name exceeds the response bound", async () => {
  for (let index = 0; index < 300; index++)
    await writeSkill(home, ".agents/skills", `skill-${index}`, "x");
  await expect(measurement(HARNESSES[0])).resolves.toMatchObject({
    truncated: false,
    descriptionCharacters: 300,
  });
  await writeSkill(home, ".agents/skills", "skill-overflow", "x");
  await expect(measurement(HARNESSES[0])).resolves.toMatchObject({
    truncated: true,
    descriptionCharacters: 300,
    skills: expect.arrayContaining([{ name: "skill-0", descriptionCharacters: 1 }]),
  });
});

it("excludes an oversized frontmatter record and reports the missing measurement", async () => {
  await writeSkill(project, ".agents/skills", "oversized", "x".repeat(17_000));
  await writeSkill(home, ".agents/skills", "oversized", "shadowed");
  await expect(measurement(HARNESSES[0])).resolves.toMatchObject({
    truncated: true,
    descriptionCharacters: 0,
    skills: [],
  });
});
