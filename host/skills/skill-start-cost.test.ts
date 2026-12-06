import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HARNESSES, type HarnessId } from "../../src/shared/model/harnessIdentity";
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

it("measures only descriptions after applying source, provider, precedence and enablement rules", async () => {
  const target = HARNESSES[0];
  const explicitPathsProvider = HARNESSES[5];
  const shared = ".agents/skills";
  await writeSkill(project, shared, "winner", "é🚀", { target });
  await writeSkill(home, shared, "winner", "personal");
  await writeSkill(home, `.${target}/skills`, "native", "native root");
  await writeSkill(home, `.${explicitPathsProvider}/skills`, "other-provider", "exclude");
  await writeSkill(home, ".bycoda-host/skills/.system", "app-instructions", "exclude");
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

  const rows = await listSkillStartCosts(project, home);
  expect(rows.map((row) => row.provider)).toEqual(HARNESSES);
  expect(rows[0]).toMatchObject({
    certainty: "observed",
    descriptionCharacters: 16,
    descriptionBytes: 20,
    truncated: false,
    skills: [
      { name: "winner", descriptionCharacters: 2 },
      { name: "automatic", descriptionCharacters: 3 },
      { name: "native", descriptionCharacters: 11 },
    ],
  });
  expect(rows[5]).toMatchObject({ certainty: "controlled" });
  expect(rows[5].skills).toContainEqual({ name: "winner", descriptionCharacters: 8 });
  expect(rows[6]).toMatchObject({ provider: "omp", certainty: "observed" });
  expect(rows[2]).toMatchObject({ certainty: "unknown" });
  expect((await measurement(target, null)).skills).toContainEqual({
    name: "winner",
    descriptionCharacters: 8,
  });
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
