import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSkillReach,
  skillReachGroups,
  skillReachProblem,
} from "../../src/features/skills/model/skillReachState";
import {
  listSkillReach,
  listedNatively,
  recordSkillReach,
  resetSkillReachForTest,
} from "./skill-reach";
import { configureFeatureSkills, saveSkillPolicy, setSkillEnabled } from "./skill-policy";

let home = "";
let cwd = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bycoda-skill-reach-"));
  cwd = join(home, "project");
  mkdirSync(cwd);
});
afterEach(() => {
  resetSkillReachForTest();
  configureFeatureSkills(undefined);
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
async function states(name: string) {
  const reach = parseSkillReach(await listSkillReach(cwd, home));
  return Object.fromEntries(
    (skillReachGroups(reach, name) ?? []).flatMap((group) =>
      group.agents.map((agent) => [agent, group.state]),
    ),
  );
}

it("says how each agent gets a skill instead of only that its switch is on", async () => {
  skill(".claude/skills", "claude-css");
  skill(".cursor/skills", "cursor-only");
  skill(".agents/skills", "by-hand", "disable-model-invocation: true\n");
  skill(".agents/skills", "for-codex", "", "codex");
  skill(".codex/skills/.system", "codex-settings");
  skill(".agents/skills", "off-skill");
  skill(".agents/skills", "shared");
  skill("project/.agents/skills", "of-project");
  saveSkillPolicy({ disabledNames: ["off-skill"], disabledPaths: [] }, home);

  expect(await states("claude-css")).toMatchObject({
    claude: "listed",
    grok: "listed",
    codex: "search",
    cursor: "search",
  });
  expect(await states("cursor-only")).toMatchObject({ claude: "listed", codex: "search" });
  expect(await states("shared")).toMatchObject({ omp: "listed", pi: "listed", hermes: "search" });
  expect(await states("of-project")).toMatchObject({ omp: "listed", pi: "search" });
  expect(await states("by-hand")).toMatchObject({ claude: "manual" });
  expect(await states("for-codex")).toMatchObject({ claude: "unsupported", codex: "listed" });
  expect(await states("shared")).toMatchObject({ antigravity: "listed" });
  expect(await states("claude-css")).toMatchObject({ antigravity: "search" });
  // The desktop app's folder; the CLI that bycoda starts does not read it.
  skill(".gemini/antigravity/skills", "app-only");
  skill(".gemini/config/skills", "cli");
  expect(await states("app-only")).toMatchObject({ antigravity: "search" });
  expect(await states("cli")).toMatchObject({ antigravity: "listed" });
  expect(await states("codex-settings")).toMatchObject({ claude: "unsupported", codex: "listed" });
  expect(new Set(Object.values(await states("off-skill")))).toEqual(new Set(["off"]));
});

it("reports a skill that a started session was offered and did not list", async () => {
  skill(".claude/skills", "claude-css");
  recordSkillReach({ provider: "claude", accountId: "work", cwd, missing: ["claude-css"] });
  expect(await states("claude-css")).toMatchObject({ claude: "missing", codex: "search" });
  expect(skillReachProblem(await listSkillReach(cwd, home), "claude-css")).toEqual({
    state: "missing",
    agents: ["claude"],
  });
  // The next session of the same account and project replaces the report.
  recordSkillReach({ provider: "claude", accountId: "work", cwd, missing: [] });
  expect(await states("claude-css")).toMatchObject({ claude: "listed" });
});

it("uses only the latest report per provider in the requested project and clears stale misses on policy changes", async () => {
  skill(".claude/skills", "claude-css");
  skill(".claude/skills", "other-css");
  const otherCwd = join(home, "other-project");
  mkdirSync(otherCwd);

  // A work-account miss is cleared by a later default-account success in the same project.
  recordSkillReach({
    provider: "claude",
    accountId: "work",
    cwd,
    missing: ["claude-css", "other-css"],
  });
  expect(await states("claude-css")).toMatchObject({ claude: "missing" });
  recordSkillReach({ provider: "claude", accountId: "default", cwd, missing: [] });
  expect(await states("claude-css")).toMatchObject({ claude: "listed" });

  // A miss in one project does not bleed into another project or the global (null cwd) view.
  recordSkillReach({ provider: "claude", accountId: "work", cwd, missing: ["claude-css"] });
  const otherReach = parseSkillReach(await listSkillReach(otherCwd, home));
  expect(skillReachProblem(otherReach, "claude-css")).toBeNull();
  const globalReach = parseSkillReach(await listSkillReach(null, home));
  expect(skillReachProblem(globalReach, "claude-css")).toBeNull();

  // Disabling and re-enabling a skill invalidates its obsolete miss without clearing unrelated misses.
  recordSkillReach({
    provider: "claude",
    accountId: "work",
    cwd,
    missing: ["claude-css", "other-css"],
  });
  await setSkillEnabled("claude-css", false, home);
  expect(await states("claude-css")).toMatchObject({ claude: "off" });
  await setSkillEnabled("claude-css", true, home);
  expect(await states("claude-css")).toMatchObject({ claude: "listed" });
  expect(await states("other-css")).toMatchObject({ claude: "missing" });

  // Full policy replacement clears obsolete observations as well.
  saveSkillPolicy({ disabledNames: [], disabledPaths: [] }, home);
  expect(await states("other-css")).toMatchObject({ claude: "listed" });
});

it("distinguishes personal vs project native visibility for added Grok and Antigravity accounts", () => {
  expect(
    listedNatively("grok", { source: "grok", scope: "user", path: "/h/.grok/skills/a/SKILL.md" }),
  ).toBe(true);
  expect(
    listedNatively(
      "grok",
      { source: "grok", scope: "user", path: "/h/.grok/skills/a/SKILL.md" },
      "work",
    ),
  ).toBe(false);
  expect(
    listedNatively(
      "grok",
      { source: "grok", scope: "project", path: "/p/.grok/skills/a/SKILL.md" },
      "work",
    ),
  ).toBe(true);
  expect(
    listedNatively(
      "grok",
      { source: "claude", scope: "user", path: "/h/.claude/skills/a/SKILL.md" },
      "work",
    ),
  ).toBe(true);

  expect(
    listedNatively(
      "antigravity",
      { source: "agents", scope: "user", path: "/h/.agents/skills/a/SKILL.md" },
      "default",
    ),
  ).toBe(true);
  expect(
    listedNatively(
      "antigravity",
      { source: "agents", scope: "user", path: "/h/.agents/skills/a/SKILL.md" },
      "work",
    ),
  ).toBe(false);
  expect(
    listedNatively(
      "antigravity",
      { source: "agents", scope: "project", path: "/p/.agents/skills/a/SKILL.md" },
      "work",
    ),
  ).toBe(true);
  expect(
    listedNatively(
      "antigravity",
      {
        source: "antigravity",
        scope: "user",
        path: "/h/.gemini/antigravity/skills/a/SKILL.md",
      },
      "default",
    ),
  ).toBe(false);
});

it("shows a feature's skill as off while the feature is off", async () => {
  skill(".claude/skills", "bykit");
  configureFeatureSkills(async () => ["bykit"]);
  expect(new Set(Object.values(await states("bykit")))).toEqual(new Set(["off"]));
  expect(skillReachProblem(await listSkillReach(cwd, home), "bykit")).toEqual({ state: "off" });
});
