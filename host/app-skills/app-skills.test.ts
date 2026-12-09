import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_SKILLS, installAppSkills } from "./app-skills";

it("routes a clear installed skill match through the advertised Hub calls", () => {
  const router = APP_SKILLS["bycoda-skill-router"]["SKILL.md"];
  expect(router).toContain("A clear exact match needs one search");
  expect(router).toContain("conversation_tools_call");
  expect(router).not.toContain("conversation_skills_search");
});
import { appSkillsRoot, deleteHostSkill, listHostSkills } from "../skills/skills";
import { readHarnessSkill, searchHarnessSkills } from "../skills/harness-skills";
import { prepareHostSkillPrompt } from "../skills/prompt-skills";
import { saveSkillPolicy } from "../skills/skill-policy";

const homes: string[] = [];
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("installs the bundled guide where every provider can discover but not delete it", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-app-skills-"));
  homes.push(home);
  const dir = join(appSkillsRoot(home), "bycoda");
  installAppSkills(home);
  writeFileSync(join(dir, "SKILL.md"), "stale");
  writeFileSync(join(dir, "references", "retired.md"), "old");
  installAppSkills(home);

  expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toBe(APP_SKILLS.bycoda["SKILL.md"]);
  expect(existsSync(join(dir, "references", "retired.md"))).toBe(false);
  for (const [name, files] of Object.entries(APP_SKILLS))
    for (const [path, text] of Object.entries(files))
      expect(readFileSync(join(appSkillsRoot(home), name, path), "utf8")).toBe(text);

  const skill = listHostSkills(null, home).find((item) => item.name === "bycoda");
  expect(skill).toMatchObject({ scope: "user", source: "bycoda" });
  expect(skill?.description).toContain("bycoda");
  expect(() => deleteHostSkill(skill?.path, null, home)).toThrow(/cannot be deleted/);
  for (const query of ["bycoda-conversation", "bycoda-social", "bycoda-runtime-logs"])
    expect((await searchHarnessSkills(home, { query }, home)).skills[0]?.name).toBe("bycoda");
});

it("makes the bundled router discoverable, readable and explicitly invocable", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-skill-router-"));
  homes.push(home);
  installAppSkills(home);

  const name = "bycoda-skill-router";
  const skill = (await searchHarnessSkills(home, { query: name }, home)).skills[0];
  expect(skill).toMatchObject({ name, source: "bycoda", active: true, enabled: true });
  for (const query of ["choose skills automatically"])
    expect((await searchHarnessSkills(home, { query }, home)).skills[0]?.name).toBe(name);

  const read = await readHarnessSkill(home, { name, source: skill.source, maxChars: 16000 }, home);
  expect(read.text).toBe(APP_SKILLS[name]["SKILL.md"]);
  expect(read.nextOffset).toBeNull();
  const prompt = await prepareHostSkillPrompt(`$${name} choose skills for this task`, home, home);
  expect(prompt).not.toContain(read.text.trim());
  expect(prompt).toContain(`Skill file: ${read.path}`);
});

it("honors disabling the router across the bundled and project copies", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-skill-router-policy-"));
  homes.push(home);
  installAppSkills(home);
  const name = "bycoda-skill-router";
  const shadow = join(home, "project", ".agents", "skills", name);
  mkdirSync(shadow, { recursive: true });
  writeFileSync(join(shadow, "SKILL.md"), APP_SKILLS[name]["SKILL.md"]);
  const project = join(home, "project");
  saveSkillPolicy({ disabledNames: [name], disabledPaths: [] }, home);

  const results = (await searchHarnessSkills(project, { query: name }, home)).skills;
  expect(results.some((skill) => skill.name === name)).toBe(false);
  expect(results.some((skill) => skill.name === "bycoda")).toBe(true);
  for (const source of ["bycoda", "agents"])
    await expect(readHarnessSkill(project, { name, source }, home)).rejects.toThrow("disabled");
  await expect(prepareHostSkillPrompt(`$${name} do the task`, project, home)).rejects.toThrow(
    "disabled",
  );
});

it("installs the bundled bykit skill so providers can discover, read, and not delete it", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-bykit-skill-"));
  homes.push(home);
  installAppSkills(home);

  const skill = listHostSkills(null, home).find((item) => item.name === "bykit");
  expect(skill).toMatchObject({ scope: "user", source: "bycoda" });
  expect(skill?.description).toContain("bykit");
  expect(() => deleteHostSkill(skill?.path, null, home)).toThrow(/cannot be deleted/);

  const discovered = (await searchHarnessSkills(home, { query: "bykit" }, home)).skills[0];
  expect(discovered).toMatchObject({
    name: "bykit",
    source: "bycoda",
    active: true,
    enabled: true,
  });

  const read = await readHarnessSkill(
    home,
    { name: "bykit", source: discovered.source, maxChars: 16000 },
    home,
  );
  expect(read.text).toBe(APP_SKILLS.bykit["SKILL.md"]);
  expect(read.nextOffset).toBeNull();
  expect(read.text).toContain("bykit_batch");
  expect(read.text).toContain("bykit run -- <cmd>");
  expect(read.text).toContain("native file tools");
  expect(read.text).not.toContain("Never write files via python");
  expect(read.text).not.toContain("3+ related files");
  expect(read.text).toContain("*** src/a.ts");
  expect(read.text).toContain("*** src/b.ts");
  expect(read.text).toContain("bykit edit <<'PATCH'");
  expect(read.text).toContain("@' ... '@ | bykit edit");
  expect(read.text).toContain("headless.page");
  expect(read.text).not.toContain("bykit 0.4.2");
});
