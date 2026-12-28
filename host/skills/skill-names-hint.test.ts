import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveSkillPolicy } from "./skill-policy";
import { resetSkillNamesForTest, skillNamesHint } from "./skill-names-hint";

let home = "";
let cwd = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bycoda-skill-names-"));
  cwd = join(home, "project");
  mkdirSync(cwd);
});
afterEach(() => {
  resetSkillNamesForTest();
  rmSync(home, { recursive: true, force: true });
});
function skill(root: string, name: string, frontmatter = "", provider?: string) {
  const dir = join(home, root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\n${frontmatter}---\n`);
  if (provider)
    writeFileSync(
      join(dir, ".bycoda-install.json"),
      JSON.stringify({ schemaVersion: 1, provider }),
    );
}
const hint = (harness: string, extra = {}) =>
  skillNamesHint({ harness: harness as "codex", cwd, sessionId: "names", ...extra }, home);

it("names the enabled skills that the agent's own list lacks", async () => {
  skill(".agents/skills", "shared");
  skill(".agents/skills", "css");
  skill(".claude/skills", "css");
  skill(".claude/skills", "shaders");
  skill(".claude/skills", "by-hand", "disable-model-invocation: true\n");
  skill(".claude/skills", "for-claude", "", "claude");
  skill(".codex/skills/.system", "codex-settings");

  const codex = await hint("codex");
  expect(codex).toContain("conversation:skills.read {name}");
  expect(codex).toMatch(/: shaders\.$/);
  // Its launch lists every enabled skill, so names would only repeat them.
  expect(await hint("claude")).toBe("");
  // No list of this agent was ever verified.
  expect(await hint("cursor")).toMatch(/: css, shaders, shared\.$/);
});

it("follows the switch on the next message and a crew's own limits", async () => {
  skill(".claude/skills", "shaders");
  skill(".claude/skills", "motion");
  expect(await hint("codex")).toMatch(/: motion, shaders\.$/);
  saveSkillPolicy({ disabledNames: ["shaders"], disabledPaths: [] }, home);
  expect(await hint("codex")).toMatch(/: motion\.$/);
  saveSkillPolicy({ disabledNames: ["shaders", "motion"], disabledPaths: [] }, home);
  expect(await hint("codex")).toBe("");
  saveSkillPolicy({ disabledNames: [], disabledPaths: [] }, home);
  expect(await hint("codex")).toMatch(/: motion, shaders\.$/);
});

it("names an added Grok account's skills that only the default login lists", async () => {
  skill(".grok/skills", "release");
  expect(await hint("grok")).toBe("");
  expect(await hint("grok", { providerAccountId: "work" })).toMatch(/: release\.$/);
});

it("names everything personal to an added Antigravity account, which has its own home", async () => {
  skill(".agents/skills", "shared");
  skill("project/.agents/skills", "of-project");
  expect(await hint("antigravity")).toBe("");
  expect(await hint("antigravity", { providerAccountId: "work" })).toMatch(/: shared\.$/);
});

it("does not repeat to OpenCode the folders it lists by itself", async () => {
  for (const source of ["agents", "claude", "opencode", "codex", "cursor"])
    skill(`.${source}/skills`, `from-${source}`);
  expect(await hint("opencode")).toMatch(/: from-codex, from-cursor\.$/);
});

it("bounds a very large library and says where the rest is", async () => {
  for (let index = 0; index < 200; index++)
    skill(".claude/skills", `a-rather-long-skill-name-${String(index).padStart(3, "0")}`);
  const text = await hint("codex");
  expect(text.length).toBeLessThanOrEqual(5_200);
  expect(text).toMatch(/ and \d+ more through skills\.search\.$/);
});
