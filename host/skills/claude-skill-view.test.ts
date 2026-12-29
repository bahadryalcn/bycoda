import { afterEach, beforeEach, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { prepareClaudeSkills, pruneClaudeSkillViews } from "./claude-skill-view";
import { listHostSkillCandidatesAsync } from "./skills";

let root = "";
let home = "";
let cwd = "";
let account = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bycoda-skill-view-"));
  home = join(root, "home");
  cwd = join(root, "project");
  account = join(root, "accounts/work");
  for (const dir of [home, join(cwd, ".git"), account]) mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function skill(base: string, name: string, frontmatter = "") {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} guidance\n${frontmatter}---\nbody`,
  );
  return dir;
}

/** An installed, enabled plugin that also ships a hook and an MCP server. */
function plugin(claudeDir: string, id: string, skills: string[]) {
  const namespace = id.split("@")[0]!;
  const dir = join(claudeDir, "plugins/cache", namespace);
  for (const name of skills) skill(join(dir, "skills"), name);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(dir, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: namespace, version: "1.0.0", skills: "./skills/" }),
  );
  mkdirSync(join(dir, "hooks"), { recursive: true });
  writeFileSync(join(dir, "hooks/hooks.json"), "{}");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts/run.js"), "");
  writeFileSync(join(dir, ".mcp.json"), "{}");
  writeFileSync(
    join(claudeDir, "plugins/installed_plugins.json"),
    JSON.stringify({ plugins: { [id]: [{ scope: "user", installPath: dir }] } }),
  );
  writeFileSync(
    join(claudeDir, "settings.json"),
    JSON.stringify({ enabledPlugins: { [id]: true } }),
  );
  return dir;
}

const shared = () => join(home, ".claude");
async function prepare(disabledNames: string[] = [], configDir = account, extra = {}) {
  const { skills } = await listHostSkillCandidatesAsync(cwd, home, "claude");
  return prepareClaudeSkills({
    root: join(root, "views"),
    home,
    configDir,
    cwd,
    policy: { disabledNames, disabledPaths: [], ...extra },
    skills,
  });
}
const listed = (dir: string) => readdirSync(join(dir, ".claude/skills")).sort();

it("offers an added account the enabled personal and plugin skills under their own names", async () => {
  skill(join(shared(), "skills"), "good-css");
  skill(join(home, ".agents/skills"), "ui-ux-pro-max");
  plugin(shared(), "kit@market", ["review", "plan"]);
  const launch = await prepare();
  expect(listed(launch.addDir)).toEqual(["good-css", "ui-ux-pro-max"]);
  expect(launch.pluginDirs).toHaveLength(1);
  const view = launch.pluginDirs[0]!;
  expect(JSON.parse(readFileSync(join(view, ".claude-plugin/plugin.json"), "utf8")).name).toBe(
    "kit",
  );
  expect(readdirSync(join(view, "skills")).sort()).toEqual(["plan", "review"]);
  // The owner's hooks and MCP servers run commands, so they never follow a skill to an account.
  expect(existsSync(join(view, "hooks"))).toBe(false);
  expect(existsSync(join(view, ".mcp.json"))).toBe(false);
  expect(existsSync(join(view, "scripts/run.js"))).toBe(true);
  expect(launch.offered).toEqual({
    "good-css": "good-css",
    "ui-ux-pro-max": "ui-ux-pro-max",
    "kit:plan": "kit:plan",
    "kit:review": "kit:review",
  });
  // The account's own folder is never written.
  expect(readdirSync(account)).toEqual([]);
});

it("takes a disabled skill away and gives it back in the same folder", async () => {
  const css = skill(join(shared(), "skills"), "good-css");
  const plug = plugin(shared(), "kit@market", ["review", "plan"]);
  const first = await prepare();
  const off = await prepare(["good-css", "kit:review"]);
  expect(off.addDir).toBe(first.addDir);
  expect(listed(off.addDir)).toEqual([]);
  expect(readdirSync(join(off.pluginDirs[0]!, "skills"))).toEqual(["plan"]);
  expect(off.offered).toEqual({ "kit:plan": "kit:plan" });
  expect(off.key).not.toBe(first.key);
  // Removing a link must never reach into the owner's skill.
  expect(existsSync(join(css, "SKILL.md"))).toBe(true);
  expect(existsSync(join(plug, "skills/review/SKILL.md"))).toBe(true);
  const on = await prepare();
  expect(on.key).toBe(first.key);
  expect(listed(on.addDir)).toEqual(["good-css"]);
  expect(readdirSync(join(on.pluginDirs[0]!, "skills")).sort()).toEqual(["plan", "review"]);
});

it("never lets another copy of a disabled name take over", async () => {
  skill(join(shared(), "skills"), "review");
  skill(join(home, ".agents/skills"), "review");
  skill(join(account, "skills"), "review");
  plugin(shared(), "kit@market", ["review", "plan"]);
  const launch = await prepare(["review"]);
  expect(listed(launch.addDir)).toEqual([]);
  expect(readdirSync(join(launch.pluginDirs[0]!, "skills"))).toEqual(["plan"]);
  // The account's own copy and the one claude.ai syncs are native, so they are hidden by name.
  expect(launch.hiddenNames).toEqual(
    expect.arrayContaining(["review", "kit:review", "anthropic-skills:review"]),
  );
});

it("leaves the shared profile native and replaces only a plugin with a disabled skill", async () => {
  skill(join(shared(), "skills"), "good-css");
  const agents = skill(join(home, ".agents/skills"), "linked");
  symlinkSync(
    agents,
    join(shared(), "skills/linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  skill(join(home, ".agents/skills"), "agents-only");
  plugin(shared(), "kit@market", ["review", "plan"]);
  const native = await prepare([], shared());
  // Offering a skill that Claude already loads would list it twice under a prefixed name.
  expect(listed(native.addDir)).toEqual(["agents-only"]);
  expect(native.pluginDirs).toEqual([]);
  expect(native.disabledPlugins).toEqual([]);
  expect(Object.keys(native.offered).sort()).toEqual([
    "agents-only",
    "good-css",
    "kit:plan",
    "kit:review",
    "linked",
  ]);

  const off = await prepare(["kit:review"], shared());
  expect(off.disabledPlugins).toEqual(["kit@market"]);
  const view = off.pluginDirs[0]!;
  expect(readdirSync(join(view, "skills"))).toEqual(["plan"]);
  // The owner enabled this plugin in this profile: its other parts keep working there.
  expect(existsSync(join(view, "hooks/hooks.json"))).toBe(true);
  expect(existsSync(join(view, ".mcp.json"))).toBe(true);
  // A manifest that names its own skill folders could bring the disabled one back.
  expect(JSON.parse(readFileSync(join(view, ".claude-plugin/plugin.json"), "utf8"))).toEqual({
    name: "kit",
    version: "1.0.0",
  });
});

it("applies the switch to plugins that an account's own claude.ai sign-in synced", async () => {
  const bucket = join(account, "plugins/synced/user_org");
  const dir = join(bucket, "design~g2");
  skill(join(dir, "skills"), "ux-copy");
  skill(join(dir, "skills"), "design-system");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "design" }));
  writeFileSync(
    join(bucket, "manifest.json"),
    JSON.stringify({ plugins: [{ name: "design", generation: 2 }] }),
  );
  expect((await prepare()).disabledPlugins).toEqual([]);
  const off = await prepare(["ux-copy"]);
  expect(off.disabledPlugins).toEqual(["design@synced"]);
  expect(off.hiddenNames).toContain("design:ux-copy");
  expect(readdirSync(join(off.pluginDirs[0]!, "skills"))).toEqual(["design-system"]);
});

it("applies first-boolean settings precedence to synced plugins in both override directions and when absent", async () => {
  const bucket = join(shared(), "plugins/synced/user_org");
  const dir = join(bucket, "design~g2");
  skill(join(dir, "skills"), "ux-copy");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "studio" }));
  writeFileSync(
    join(bucket, "manifest.json"),
    JSON.stringify({ plugins: [{ name: "design", generation: 2 }] }),
  );

  // Absent settings: synced plugins default to on and reach added accounts from the owner's profile.
  expect((await prepare()).offered).toMatchObject({ "studio:ux-copy": "studio:ux-copy" });

  // User false overridden by project-local true: first boolean wins, so the synced plugin stays on.
  writeFileSync(
    join(shared(), "settings.json"),
    JSON.stringify({ enabledPlugins: { "studio@synced": false } }),
  );
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  writeFileSync(
    join(cwd, ".claude/settings.local.json"),
    JSON.stringify({ enabledPlugins: { "studio@synced": true } }),
  );
  expect((await prepare()).offered).toMatchObject({ "studio:ux-copy": "studio:ux-copy" });

  // Project-local false overrides user true: first boolean wins, so the synced plugin is excluded.
  writeFileSync(
    join(shared(), "settings.json"),
    JSON.stringify({ enabledPlugins: { "studio@synced": true } }),
  );
  writeFileSync(
    join(cwd, ".claude/settings.local.json"),
    JSON.stringify({ enabledPlugins: { "studio@synced": false } }),
  );
  expect((await prepare()).offered).not.toHaveProperty("studio:ux-copy");
});

it("keeps a synced plugin off in every account once the owner turned it off in Claude Code", async () => {
  const bucket = join(account, "plugins/synced/user_org");
  for (const name of ["legal", "design", "data"]) {
    skill(join(bucket, name, "skills"), `${name}-brief`);
    mkdirSync(join(bucket, name, ".claude-plugin"), { recursive: true });
    writeFileSync(join(bucket, name, ".claude-plugin/plugin.json"), JSON.stringify({ name }));
  }
  writeFileSync(
    join(bucket, "manifest.json"),
    JSON.stringify({ plugins: [{ name: "legal" }, { name: "design" }, { name: "data" }] }),
  );
  mkdirSync(shared(), { recursive: true });
  writeFileSync(
    join(shared(), "settings.json"),
    JSON.stringify({ enabledPlugins: { "legal@synced": false, "data@synced": false } }),
  );
  // A choice the account made itself wins over the owner's own profile.
  const own = JSON.stringify({ enabledPlugins: { "data@synced": true } });
  writeFileSync(join(account, "settings.json"), own);
  // An account in two organizations has the same plugin twice.
  const second = join(account, "plugins/synced/user_other");
  skill(join(second, "legal", "skills"), "legal-brief");
  writeFileSync(join(second, "manifest.json"), JSON.stringify({ plugins: [{ name: "legal" }] }));
  expect((await prepare()).disabledPlugins).toEqual(["legal@synced"]);
  expect(readFileSync(join(account, "settings.json"), "utf8")).toBe(own);
});

it("keeps project skills native and lists enabled skills from other agents' folders", async () => {
  skill(join(cwd, ".claude/skills"), "release");
  skill(join(home, ".agents/skills"), "release");
  skill(join(home, ".codex/skills"), "from-codex");
  skill(join(home, ".codex/skills/.system"), "codex-settings");
  writeFileSync(
    join(skill(join(home, ".codex/skills"), "made-for-codex"), ".bycoda-install.json"),
    JSON.stringify({ schemaVersion: 1, provider: "codex" }),
  );
  const launch = await prepare();
  expect(listed(launch.addDir)).toEqual(["from-codex"]);
  expect(launch.offered).toEqual({ release: "release", "from-codex": "from-codex" });
  expect(listed((await prepare(["from-codex"])).addDir)).toEqual([]);
});

it("offers a crew member only the skills its allowlist names", async () => {
  skill(join(shared(), "skills"), "review");
  plugin(shared(), "kit@market", ["review", "plan"]);
  const launch = await prepare(["review", "kit:plan"], account, {
    exactNames: ["review", "kit:plan"],
  });
  expect(launch.offered).toEqual({ "kit:review": "kit:review" });
});

it("removes only its own old views and never what they link to", async () => {
  const css = skill(join(shared(), "skills"), "good-css");
  const launch = await prepare();
  const view = dirname(launch.addDir);
  expect(realpathSync(join(launch.addDir, ".claude/skills/good-css"))).toBe(realpathSync(css));
  await pruneClaudeSkillViews(join(root, "views"));
  expect(existsSync(view)).toBe(true);
  const old = new Date(Date.now() - 60 * 86_400_000);
  utimesSync(view, old, old);
  await pruneClaudeSkillViews(join(root, "views"));
  expect(existsSync(view)).toBe(false);
  expect(existsSync(join(css, "SKILL.md"))).toBe(true);
  expect(existsSync(dirname(css))).toBe(true);
});
