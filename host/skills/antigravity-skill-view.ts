import { createHash, randomBytes } from "node:crypto";
import { cp, mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  EMPTY_SKILL_POLICY,
  skillDisabled,
  skillNameDisabled,
  type SkillPolicy,
} from "../../src/integrations/harness/core/skillPolicy";
import { HOOK_TIMEOUT_SECONDS } from "../../src/integrations/harness/core/preToolHookCommand";
import { configureAntigravitySkills } from "../../src/integrations/harness/providers/antigravity/antigravitySkills";
import { providerAccountEnvironment } from "../providers/provider-accounts";
import { writeFileAtomic } from "../storage/atomic-write";
import { skillNameForPath } from "./skills";

/**
 * The folder one agy launch gets with `--add-dir`, or undefined while there is nothing to tell
 * it. agy runs the command check in the folder's `.agents/hooks.json` and applies the `exclude`
 * list of its `.agents/skills.json` to every folder it reads, so the owner's own agy files stay as
 * they are. The folder is named by its content: a changed switch is a different folder, which also
 * starts agy again, and an open conversation keeps its own.
 */
export async function prepareAntigravitySkills(input: {
  root: string;
  /** The home agy sees; an added account has its own. */
  home: string;
  policy: SkillPolicy;
  skills: readonly { name: string; path: string }[];
  /** Checks each shell command before agy runs it. */
  hookCommand?: string;
}): Promise<string | undefined> {
  const { policy, skills, hookCommand } = input;
  // agy matches folder names, and a skill's file can declare another name than its folder.
  const hidden = new Set(policy.disabledNames.filter((name) => !name.includes(":")));
  for (const skill of skills) {
    if (skill.name.includes(":") || !skillDisabled(policy, skill)) continue;
    const folder = dirname(skill.path);
    if (skillNameDisabled(policy, skill.name)) hidden.add(basename(folder));
    else hidden.add(`/${folder.replace(/\\/g, "/").split("/").slice(-3).join("/")}`);
  }

  // agy cannot leave out one skill of a plugin, so the plugin gives way to its other skills.
  const plugins: string[] = [];
  const copies: [folder: string, source: string, changedAt: number][] = [];
  const pluginRoot = join(input.home, ".gemini/config/plugins");
  for (const plugin of await readdir(pluginRoot).catch(() => [])) {
    const dir = join(pluginRoot, plugin, "skills");
    const folders = await readdir(dir).catch(() => []);
    const on = folders.filter((folder) =>
      [folder, skillNameForPath(join(dir, folder, "SKILL.md"))].every(
        (name) => !skillNameDisabled(policy, `${plugin}:${name}`),
      ),
    );
    if (on.length === folders.length) continue;
    plugins.push(plugin);
    for (const name of on) {
      const file = await stat(join(dir, name, "SKILL.md")).catch(() => undefined);
      if (file && !hidden.has(name)) copies.push([name, join(dir, name), file.mtimeMs]);
    }
  }
  if (!hidden.size && !plugins.length && !hookCommand) return undefined;

  const files = {
    "skills.json": JSON.stringify({ exclude: [...hidden].sort() }),
    ...(plugins.length ? { "plugins.json": JSON.stringify({ exclude: plugins.sort() }) } : {}),
    ...(hookCommand
      ? {
          "hooks.json": JSON.stringify({
            bycoda: {
              PreToolUse: [
                {
                  matcher: "run_command",
                  hooks: [{ type: "command", command: hookCommand, timeout: HOOK_TIMEOUT_SECONDS }],
                },
              ],
            },
          }),
        }
      : {}),
  };
  const id = createHash("sha256")
    .update(JSON.stringify(["antigravity", files, copies]))
    .digest("hex")
    .slice(0, 16);
  const base = join(input.root, id);
  const dir = join(base, "bycoda-skills");
  if (!(await stat(dir).catch(() => null))) {
    // Built aside, so a launch never sees half of it. The name lets the monthly prune find a
    // leftover, like every other folder here (`pruneClaudeSkillViews`).
    const draft = join(input.root, randomBytes(8).toString("hex"));
    const agents = join(draft, "bycoda-skills/.agents");
    await mkdir(agents, { recursive: true });
    for (const [name, text] of Object.entries(files))
      await writeFileAtomic(join(agents, name), text);
    // agy reads no link that leaves the folder.
    for (const [name, source] of copies)
      await cp(source, join(agents, "skills", name), { recursive: true, dereference: true });
    await rename(draft, base).catch(async (error: unknown) => {
      await rm(draft, { recursive: true, force: true, maxRetries: 3 });
      // Another conversation made the same folder first.
      if (!(await stat(dir).catch(() => null))) throw error;
    });
  }
  const now = new Date();
  await utimes(base, now, now);
  return dir;
}

export function connectAntigravitySkills(dataDir: string): void {
  configureAntigravitySkills(async (launch) => {
    const { providerAccountId, skillPolicy, installedSkills, hookCommand } = launch;
    const account = await providerAccountEnvironment({
      provider: "antigravity",
      id: providerAccountId,
    });
    return prepareAntigravitySkills({
      root: join(dataDir, "skill-views"),
      home: account?.set.HOME ?? homedir(),
      policy: skillPolicy ?? EMPTY_SKILL_POLICY,
      skills: installedSkills ?? [],
      hookCommand,
    });
  });
}
