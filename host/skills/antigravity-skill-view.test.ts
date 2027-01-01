import { afterEach, beforeEach, expect, it } from "vitest";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareAntigravitySkills } from "./antigravity-skill-view";
import { listHostSkillCandidatesAsync } from "./skills";

let root = "";
let home = "";
let cwd = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bycoda-agy-view-"));
  home = join(root, "home");
  cwd = join(root, "project");
  for (const dir of [home, cwd]) mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function skill(base: string, folder: string, name = folder) {
  const dir = join(home, base, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n`);
  return join(dir, "SKILL.md");
}
async function prepare(disabledNames: string[], disabledPaths: string[] = []) {
  const { skills } = await listHostSkillCandidatesAsync(cwd, home, "antigravity");
  return prepareAntigravitySkills({
    root: join(root, "views"),
    home,
    policy: { disabledNames, disabledPaths },
    skills,
  });
}
const manifest = (dir: string, file: string) =>
  JSON.parse(readFileSync(join(dir, ".agents", file), "utf8")).exclude;

it("starts agy without a view while nothing is off", async () => {
  skill(".agents/skills", "review");
  expect(await prepare([])).toBeUndefined();
});

it("gives agy the command check even while no skill is off", async () => {
  const hookCommand = "node host.mjs pre-tool-hook antigravity";
  const input = { root: join(root, "views"), home, skills: [], hookCommand };
  const dir = (await prepareAntigravitySkills({
    ...input,
    policy: { disabledNames: [], disabledPaths: [] },
  }))!;
  const { bycoda } = JSON.parse(readFileSync(join(dir, ".agents", "hooks.json"), "utf8"));
  expect(bycoda.PreToolUse[0]).toMatchObject({
    matcher: "run_command",
    hooks: [{ type: "command", command: hookCommand }],
  });
  expect(manifest(dir, "skills.json")).toEqual([]);
});

it("hides a disabled skill in every folder agy reads, by the folder agy knows it by", async () => {
  skill(".agents/skills", "review");
  skill(".gemini/skills", "review-folder", "review");
  const only = skill(".agents/skills", "one-copy");
  const dir = (await prepare(["review"], [only]))!;
  expect(manifest(dir, "skills.json")).toEqual([
    "/.agents/skills/one-copy",
    "review",
    "review-folder",
  ]);
  // The same switches give the same folder, and turning one on again gives another.
  expect(await prepare(["review"], [only])).toBe(dir);
  expect(await prepare(["review"])).not.toBe(dir);
});

it("replaces an agy plugin that has a disabled skill with copies of its other skills", async () => {
  const kept = skill(".gemini/config/plugins/firebase/skills", "basics");
  skill(".gemini/config/plugins/firebase/skills", "firestore_rules", "rules");
  skill(".gemini/config/plugins/other/skills", "deploy");
  const dir = (await prepare(["rules"]))!;
  expect(manifest(dir, "plugins.json")).toEqual(["firebase"]);
  expect(readdirSync(join(dir, ".agents/skills"))).toEqual(["basics"]);
  // agy skips a folder that links out of the workspace.
  expect(lstatSync(join(dir, ".agents/skills/basics")).isSymbolicLink()).toBe(false);
  expect(manifest((await prepare(["firebase:rules"]))!, "plugins.json")).toEqual(["firebase"]);
  rmSync(dir, { recursive: true, force: true });
  expect(existsSync(kept)).toBe(true);
});
