import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { skillDisabled, type SkillPolicy } from "../../src/integrations/harness/core/skillPolicy";
import { writeFileAtomic } from "../storage/atomic-write";
import { isCodexBuiltinSkill } from "./skills";
import { claudeProfilePlugins, syncedPluginsTurnedOff, type ClaudePlugin } from "./claude-plugins";

type InstalledSkill = { name: string; path: string; source?: string };

/** What one Claude launch passes so its skill list matches the owner's Skills switches. */
export type ClaudeSkillLaunch = {
  /** `--add-dir`: its `.claude/skills` links the skills this profile does not load itself. */
  addDir: string;
  /** `--plugin-dir`, one per plugin, so plugin skills keep their `plugin:skill` names. */
  pluginDirs: string[];
  /** Native plugins to turn off for this launch, because a filtered view replaces them. */
  disabledPlugins: string[];
  /** Names Claude must hide although a file it loads itself declares them. */
  hiddenNames: string[];
  /** bycoda's skill name → the name Claude lists it under. */
  offered: Record<string, string>;
  /** Changes when the launch has to change. */
  key: string;
};

/** Parts of a plugin that a skill's own text may point at. Everything that runs by itself
 * (hooks, MCP and language servers, monitors, commands, agents) is left out on purpose. */
const SUPPORT_DIRS = [
  "assets",
  "data",
  "docs",
  "examples",
  "lib",
  "references",
  "resources",
  "scripts",
  "shared",
  "templates",
];
const MAX_PLUGIN_FILE_BYTES = 1024 * 1024;
const VIEW_MAX_AGE_MS = 30 * 86_400_000;
const LINK = process.platform === "win32" ? "junction" : "dir";

const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const real = async (path: string) => pathKey(await realpath(path).catch(() => path));
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Skill folders inside one directory, by folder name. */
async function skillFolders(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => []);
  const found = await Promise.all(
    names
      .filter((name) => !name.startsWith(".") && name !== "synced")
      .map(async (name) =>
        (await stat(join(dir, name, "SKILL.md")).catch(() => null)) ? name : "",
      ),
  );
  return found.filter(Boolean);
}

/** Claude reads project skills from the working folder up to the repository root. */
async function projectSkillDirs(cwd: string): Promise<string[]> {
  const dirs: string[] = [];
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    dirs.push(join(folder, ".claude/skills"));
    if ((await lstat(join(folder, ".git")).catch(() => null)) || dirname(folder) === folder) break;
  }
  return dirs;
}

/** Unlinks a link itself. Only plain folders and files that a view owns are removed with content. */
async function removeEntry(path: string): Promise<void> {
  const info = await lstat(path).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!info) return;
  if (info.isSymbolicLink()) await unlink(path);
  else await rm(path, { recursive: true, force: true, maxRetries: 3 });
}

/** Makes `dir` hold exactly these links; what must go is gone before anything is added. */
async function syncLinks(dir: string, wanted: ReadonlyMap<string, string>, keep: string[] = []) {
  await mkdir(dir, { recursive: true });
  const present = new Set<string>();
  for (const name of await readdir(dir)) {
    if (keep.includes(name)) continue;
    const target = wanted.get(name);
    const current = target && (await readlink(join(dir, name)).catch(() => undefined));
    if (target && current && pathKey(current) === pathKey(target)) present.add(name);
    else await removeEntry(join(dir, name));
  }
  const linked = new Set(present);
  await Promise.all(
    [...wanted].map(async ([name, target]) => {
      if (present.has(name)) return;
      try {
        await symlink(target, join(dir, name), LINK);
        linked.add(name);
      } catch (error) {
        // One unreadable skill must not stop the conversation; it is then not offered.
        console.warn(`[host] could not offer the skill "${name}" to Claude:`, error);
      }
    }),
  );
  return linked;
}

type PluginView = { plugin: ClaudePlugin; whole: boolean; skills: Map<string, string> };

/** A plugin folder with only the enabled skills. `whole` keeps the plugin's other parts. */
async function writePluginView(dir: string, { plugin, whole, skills }: PluginView) {
  const manifestFile = join(plugin.dir, ".claude-plugin/plugin.json");
  const manifest = await readFile(manifestFile, "utf8").then(
    (text) => JSON.parse(text) as Record<string, unknown>,
    () => ({}) as Record<string, unknown>,
  );
  // Its own skill folders could bring back a skill that is off.
  delete manifest.skills;
  const { version, description } = manifest;
  const links = new Map<string, string>();
  const files = [".claude-plugin", "skills"];
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  for (const entry of await readdir(plugin.dir, { withFileTypes: true })) {
    if (files.includes(entry.name) || [".git", ".in_use"].includes(entry.name)) continue;
    const source = join(plugin.dir, entry.name);
    if (entry.isDirectory()) {
      if (whole || SUPPORT_DIRS.includes(entry.name)) links.set(entry.name, source);
    } else if (whole && entry.isFile() && (await stat(source)).size <= MAX_PLUGIN_FILE_BYTES) {
      files.push(entry.name);
      await copyFile(source, join(dir, entry.name));
    }
  }
  await syncLinks(dir, links, files);
  await writeFileAtomic(
    join(dir, ".claude-plugin/plugin.json"),
    JSON.stringify(
      whole
        ? { ...manifest, name: plugin.namespace }
        : {
            name: plugin.namespace,
            ...(typeof version === "string" ? { version } : {}),
            ...(typeof description === "string" ? { description } : {}),
          },
    ),
  );
  return syncLinks(join(dir, "skills"), skills);
}

/** One writer per view: two conversations of the same project and account share it. */
const writers = new Map<string, Promise<unknown>>();
function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (writers.get(key) ?? Promise.resolve()).catch(() => undefined).then(run);
  writers.set(key, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (writers.get(key) === next) writers.delete(key);
    });
  return next;
}

/**
 * Gives a Claude launch exactly the skills that are on in bycoda. Claude reads personal skills
 * and plugins from its profile folder, and an added account has its own, so those skills reach
 * it through a folder of links that bycoda owns. Nothing in a profile is written: sign-ins,
 * history and settings of accounts stay apart. A failure to take a disabled skill away rejects.
 */
export async function prepareClaudeSkills(input: {
  root: string;
  configDir: string;
  cwd: string;
  policy: SkillPolicy;
  skills: readonly InstalledSkill[];
  home?: string;
}): Promise<ClaudeSkillLaunch> {
  const { configDir, cwd, policy, skills } = input;
  const home = input.home ?? homedir();
  const shared = join(home, ".claude");
  const sharedProfile = (await real(configDir)) === (await real(shared));
  const [projectDirs, profilePlugins, sharedPlugins, turnedOff] = await Promise.all([
    projectSkillDirs(cwd),
    claudeProfilePlugins(configDir, cwd, home),
    sharedProfile ? [] : claudeProfilePlugins(shared, cwd, home),
    sharedProfile ? new Set<string>() : syncedPluginsTurnedOff(shared, configDir),
  ]);
  const hidden = new Set(policy.disabledNames);
  const offered = new Map<string, string>();

  // Skills Claude loads from its own folders. A name set by the folder can differ from the file's.
  const native = new Set<string>();
  const nativeTargets = new Map<string, string>();
  for (const dir of [...projectDirs, join(configDir, "skills")])
    for (const folder of await skillFolders(dir)) {
      native.add(folder);
      nativeTargets.set(await real(join(dir, folder)), folder);
    }

  const links = new Map<string, string>();
  const names = new Set<string>();
  for (const skill of skills) {
    const folder = dirname(skill.path);
    const off = skillDisabled(policy, skill);
    if (off && !skill.name.includes(":")) {
      const listedAs = nativeTargets.get(await real(folder));
      if (listedAs) hidden.add(listedAs);
      // The claude.ai sign-in of a profile syncs its skills under this prefix.
      hidden.add(`anthropic-skills:${skill.name}`);
    }
    if (off || skill.name.includes(":") || names.has(skill.name) || isCodexBuiltinSkill(skill))
      continue;
    const listedAs =
      nativeTargets.get(await real(folder)) ?? (native.has(skill.name) ? skill.name : undefined);
    names.add(skill.name);
    if (listedAs) offered.set(skill.name, listedAs);
    else links.set(skill.name, folder);
  }
  for (const name of policy.disabledNames)
    if (!name.includes(":") && !policy.exactNames?.includes(name))
      hidden.add(`anthropic-skills:${name}`);

  const views: PluginView[] = [];
  const disabledPlugins: string[] = [];
  const namespaces = new Set<string>();
  for (const [plugins, own] of [
    [profilePlugins, true],
    [sharedPlugins, false],
  ] as const)
    for (const plugin of plugins) {
      if (own && turnedOff.has(plugin.id)) {
        disabledPlugins.push(plugin.id);
        continue;
      }
      // The profile's own plugin wins over a shared one with the same name.
      if (namespaces.has(plugin.namespace)) continue;
      namespaces.add(plugin.namespace);
      const enabled = new Map<string, string>();
      let filtered = false;
      for (const folder of await skillFolders(join(plugin.dir, "skills"))) {
        const path = join(plugin.dir, "skills", folder);
        const listed = skills.find(
          (skill) => skill.name.includes(":") && pathKey(dirname(skill.path)) === pathKey(path),
        );
        const listedAs = `${plugin.namespace}:${folder}`;
        const name = listed?.name ?? listedAs;
        if (
          skillDisabled(policy, { name: listedAs, path: listed?.path }) ||
          skillDisabled(policy, { name })
        ) {
          hidden.add(listedAs).add(name);
          filtered = true;
        } else {
          enabled.set(folder, path);
          if (listed) offered.set(name, listedAs);
        }
      }
      if (own && !filtered) continue;
      if (own) disabledPlugins.push(plugin.id);
      if (enabled.size || own) views.push({ plugin, whole: own, skills: enabled });
    }

  // Stable across switch changes: Claude announces a skill again when its folder's name changes.
  // A name Claude must hide is hidden for every copy, so none of them counts as offered.
  for (const [name, listedAs] of offered) if (hidden.has(listedAs)) offered.delete(name);
  for (const name of links.keys()) if (hidden.has(name)) links.delete(name);
  const viewId = createHash("sha256")
    .update(JSON.stringify([pathKey(configDir), pathKey(cwd), policy.exactNames ?? []]))
    .digest("hex")
    .slice(0, 16);
  const base = join(input.root, viewId);
  const addDir = join(base, "bycoda-skills");
  const pluginRoot = join(base, "plugins");
  const pluginDirs = await inOrder(base, async () => {
    const linked = await syncLinks(join(addDir, ".claude/skills"), links);
    for (const name of linked) offered.set(name, name);
    await mkdir(pluginRoot, { recursive: true });
    const wanted = new Set(views.map((view) => view.plugin.namespace));
    for (const name of await readdir(pluginRoot))
      if (!wanted.has(name)) await removeEntry(join(pluginRoot, name));
    const now = new Date();
    await utimes(base, now, now);
    return Promise.all(
      views.map(async (view) => {
        const dir = join(pluginRoot, view.plugin.namespace);
        const kept = await writePluginView(dir, view);
        for (const folder of view.skills.keys())
          if (!kept.has(folder)) offered.delete(`${view.plugin.namespace}:${folder}`);
        return dir;
      }),
    );
  });
  const launch = {
    addDir,
    pluginDirs: pluginDirs.sort(),
    disabledPlugins: [...new Set(disabledPlugins)].sort(),
    hiddenNames: [...hidden].sort(),
    offered: Object.fromEntries([...offered].sort(([a], [b]) => a.localeCompare(b))),
  };
  return {
    ...launch,
    key: createHash("sha256").update(JSON.stringify(launch)).digest("hex").slice(0, 16),
  };
}

/** Removes views no launch has used for a month. Links are unlinked, never followed. */
export async function pruneClaudeSkillViews(root: string, now = Date.now()): Promise<void> {
  for (const name of await readdir(root).catch(() => [])) {
    if (!/^[0-9a-f]{16}$/.test(basename(name))) continue;
    const dir = join(root, name);
    const info = await lstat(dir).catch(() => null);
    if (!info?.isDirectory() || now - info.mtimeMs < VIEW_MAX_AGE_MS) continue;
    await inOrder(dir, () => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  }
}
