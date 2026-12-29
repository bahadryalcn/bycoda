import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { DiscoveredSkill } from "../../src/platform/tauri/fs";
import { skillInvocationFlags } from "../../src/integrations/harness/core/skillPolicy";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { readStateFile, readStateFileSync } from "../storage/atomic-write";
import {
  claudePluginSettings,
  installedPluginScope,
  pluginEnabled,
  resolveSyncedPlugin,
  syncedManifestEntries,
} from "./claude-plugins";

/**
 * The file skills on this machine for a project, found the way the desktop
 * app finds them on its own computer (src-tauri skills.rs): `.agents/skills`
 * first, then each harness's folder, project before personal; same name,
 * earlier wins.
 */
const MAX_SKILLS = 300;
const MAX_CANDIDATES = 1000;
const MAX_FRONTMATTER_BYTES = 16 * 1024;

/** Migration only: recover the declared name rather than assuming its folder name. */
export function skillNameForPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const fallback = normalized.split("/").at(-2) ?? "";
  if (!/\/skill\.md$/i.test(normalized)) return fallback;
  try {
    return parseFrontmatter(readPrefix(path, MAX_FRONTMATTER_BYTES), fallback).name;
  } catch {
    return fallback;
  }
}

const HARNESS_DIRS: [string, string][] = [
  [".claude/skills", "claude"],
  [".cursor/skills", "cursor"],
  [".codex/skills", "codex"],
  [".opencode/skills", "opencode"],
  [".pi/skills", "pi"],
  [".omp/skills", "omp"],
  [".fx/skills", "fx"],
  [".grok/skills", "grok"],
  [".hermes/skills", "hermes"],
];

/** What the `agy` CLI reads besides `.agents`. The desktop app uses `.gemini/antigravity`. */
const AGY_SKILL_DIRS = [
  ".gemini/config/skills",
  ".gemini/antigravity-cli/skills",
  ".gemini/skills",
];

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export function listHostSkills(
  project: string | null,
  home = homedir(),
  disabledPaths: string[] = [],
  provider?: string,
): DiscoveredSkill[] {
  const byName = new Map<string, DiscoveredSkill>();
  const disabled = new Set(disabledPaths.map((path) => canonical(path)).filter(Boolean));
  for (const skill of listSkillRootsInOrder(project, home)) {
    if (!skillMatchesProvider(skill, provider)) continue;
    if (byName.size >= MAX_SKILLS) break;
    if (disabled.has(canonical(skill.path))) continue;
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * `listHostSkills` for the Host event loop: same source precedence, provider
 * and disabled-path rules, but every filesystem call is async and the scan
 * shares the discovery entry budget. `truncated` is true when the name cap or
 * the budget stopped discovery, so the list is known to be incomplete.
 * Unlike candidate discovery it does not retry on concurrent changes: a
 * listing is a display snapshot, not an authority for a prepared operation.
 */
export async function listHostSkillsAsync(
  project: string | null,
  home = homedir(),
  disabledPaths: string[] = [],
  provider?: string,
): Promise<{ skills: DiscoveredSkill[]; truncated: boolean }> {
  const budget: DiscoveryBudget = { remaining: 10_000, truncated: false, stamps: new Map() };
  const disabled = new Set(
    (await Promise.all(disabledPaths.map((path) => canonicalAsync(path)))).filter(Boolean),
  );
  const byName = new Map<string, DiscoveredSkill>();
  let capped = false;
  for await (const skill of listSkillRootsInOrderAsync(project, home, budget)) {
    if (!skillMatchesProvider(skill, provider)) continue;
    if (disabled.size && disabled.has(await canonicalAsync(skill.path))) continue;
    if (byName.has(skill.name)) continue;
    if (byName.size >= MAX_SKILLS) {
      // A further distinct name exists, so the cap really hid something.
      capped = true;
      break;
    }
    byName.set(skill.name, skill);
  }
  return {
    skills: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    truncated: capped || budget.truncated,
  };
}

export type HostSkillCandidate = DiscoveredSkill & { active: boolean };

/**
 * Every installed copy, including same-name skills that `listHostSkills`
 * shadows, so an agent can compare alternatives instead of the first match.
 * `active` marks the copy that `/name` resolves to.
 */
export function listHostSkillCandidates(
  project: string | null,
  home = homedir(),
  provider?: string,
): { skills: HostSkillCandidate[]; truncated: boolean } {
  const names = new Set<string>();
  const skills: HostSkillCandidate[] = [];
  let truncated = false;
  for (const skill of listSkillRootsInOrder(project, home)) {
    if (!skillMatchesProvider(skill, provider)) continue;
    if (skills.length >= MAX_CANDIDATES) {
      truncated = true;
      break;
    }
    // Same rule as listHostSkills: first copy of a name wins within its cap.
    const active = !names.has(skill.name) && names.size < MAX_SKILLS;
    if (active) names.add(skill.name);
    skills.push({ ...skill, active });
  }
  return { skills, truncated };
}

/** Codex's built-in skills are about Codex itself. Other agents open one only by its name. */
export const isCodexBuiltinSkill = (skill: { path: string }): boolean =>
  /[\\/]\.codex[\\/]skills[\\/]\.system[\\/]/i.test(skill.path);

/** Inventory has no provider; conversation discovery filters before precedence. */
export function skillMatchesProvider(
  skill: Pick<DiscoveredSkill, "installProvider">,
  provider?: string,
): boolean {
  return (
    !provider ||
    !skill.installProvider ||
    skill.installProvider === "all" ||
    skill.installProvider === provider
  );
}

function installedProvider(dir: string): string | undefined | null {
  const marker = join(dir, ".bycoda-install.json");
  try {
    const info = lstatSync(marker);
    if (!info.isFile() || info.size > MAX_FRONTMATTER_BYTES) return null;
    const result = readStateFileSync(marker, (text) => JSON.parse(text), { quarantine: false });
    if (result.status !== "ok") return null;
    const value = result.value;
    if (
      value.schemaVersion !== 1 ||
      typeof value.provider !== "string" ||
      ![
        "all",
        "claude",
        "codex",
        "cursor",
        "opencode",
        "pi",
        "omp",
        "fx",
        "grok",
        "hermes",
        "antigravity",
      ].includes(value.provider)
    )
      return null;
    return value.provider;
  } catch (error) {
    // A malformed or unreadable marker must never broaden provider visibility.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

/** App-owned skills; `.system` keeps them out of deletion. */
export const appSkillsRoot = (home = homedir()) => join(home, ".bycoda-host", "skills", ".system");

type SkillRoot = { root: string; scope: string; source: string; namespace?: string };

/** Every fixed skill folder, highest priority first; enabled plugins follow these. */
function skillRoots(project: string | null, home: string): SkillRoot[] {
  const user = (dir: string, source: string) => ({ root: join(home, dir), scope: "user", source });
  const own = (dir: string, source: string) =>
    project ? [{ root: join(project, dir), scope: "project", source }] : [];
  return [
    // App-owned name: first, so the skill cap or a stale copy cannot hide this version.
    { root: appSkillsRoot(home), scope: "user", source: "bycoda" },
    ...own(".agents/skills", "agents"),
    user(".agents/skills", "agents"),
    ...HARNESS_DIRS.flatMap(([dir, source]) => [...own(dir, source), user(dir, source)]),
    user(".pi/agent/skills", "pi"),
    user(".omp/agent/skills", "omp"),
    user(".codex/skills/.system", "codex"),
    ...own(".gemini/antigravity/skills", "antigravity"),
    user(".gemini/antigravity/skills", "antigravity"),
    ...AGY_SKILL_DIRS.map((dir) => user(dir, "antigravity")),
  ];
}

/** Highest priority first; the same real root is scanned once. */
function* listSkillRootsInOrder(project: string | null, home: string) {
  const seen = new Set<string>();
  function* add(root: string, scope: string, source: string, namespace?: string) {
    let key = root;
    try {
      key = realpathSync(root);
    } catch {
      /* missing root: nothing to scan */
    }
    if (seen.has(key)) return;
    seen.add(key);
    for (const skill of scanRoot(root, scope, source))
      yield namespace ? { ...skill, name: `${namespace}:${skill.name}` } : skill;
  }

  for (const { root, scope, source } of skillRoots(project, home)) yield* add(root, scope, source);
  for (const plugin of claudePluginRoots(home, project)) {
    yield* add(plugin.root, plugin.scope, "claude", plugin.namespace);
  }
}

function scanRoot(root: string, scope: string, source: string): DiscoveredSkill[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const out: DiscoveredSkill[] = [];
  for (const folder of entries) {
    if (folder.startsWith(".") || folder === "skills-cursor") continue;
    const dir = join(root, folder);
    if (!isDir(dir)) continue;
    const installProvider = installedProvider(dir);
    if (installProvider === null) continue;
    const file = [join(dir, "SKILL.md"), join(dir, "skill.md")].find(isFile);
    if (!file) continue;
    const fallback = slugName(folder);
    if (!fallback) continue;
    let text: string;
    try {
      text = readPrefix(file, MAX_FRONTMATTER_BYTES);
    } catch {
      continue;
    }
    const { name, description } = parseFrontmatter(text, fallback);
    if (!name) continue;
    out.push({
      ...(installProvider ? { installProvider } : {}),
      ...skillInvocationFlags(text),
      name,
      description,
      path: file.replace(/\\/g, "/"),
      scope,
      source,
    } as DiscoveredSkill);
  }
  return out;
}

function readPrefix(path: string, max: number): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(max);
    const read = readSync(fd, buffer, 0, max, 0);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function parseFrontmatter(
  text: string,
  fallback: string,
): { name: string; description: string } {
  const trimmed = text.replace(/^﻿/, "");
  if (!trimmed.startsWith("---")) return { name: fallback, description: "" };
  let rest = trimmed.slice(3).replace(/^\r?\n/, "");
  const end = rest.indexOf("\n---");
  if (end >= 0) rest = rest.slice(0, end);
  let name: string | undefined;
  let description = "";
  let inDescription = false;
  let folded = false;
  for (const raw of rest.split("\n")) {
    if (inDescription) {
      if (/^[ \t]/.test(raw)) {
        const piece = raw.trim();
        if (!piece) continue;
        if (description) description += folded ? " " : "\n";
        description += piece;
        continue;
      }
      inDescription = false;
    }
    const line = raw.trimEnd().trimStart();
    if (line.startsWith("name:")) name = unquote(line.slice(5));
    else if (line.startsWith("description:")) {
      const value = line.slice(12).trim();
      if (value.startsWith(">") || value.startsWith("|")) {
        inDescription = true;
        folded = value.startsWith(">");
        description = "";
      } else description = unquote(value);
    }
  }
  return {
    name: name && validName(name) ? name : fallback,
    description: description.trim(),
  };
}

const unquote = (value: string) => {
  const trimmed = value.trim();
  return trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
};

const validName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;

export function slugName(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug;
}

/** Skill folders of enabled Claude Code plugins (installed and synced), project ones first. */
export function claudePluginRoots(
  home: string,
  project: string | null,
): { root: string; scope: string; namespace: string }[] {
  const claudeDir = join(home, ".claude");
  const readJsonSync = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as unknown;
    } catch {
      return undefined;
    }
  };
  const settings = claudePluginSettings(project, claudeDir).map(readJsonSync);
  const resolveHome = (raw: string) =>
    raw === "~"
      ? home
      : raw.startsWith("~/")
        ? join(home, raw.slice(2))
        : isAbsolute(raw)
          ? raw
          : join(home, raw);
  const roots: { root: string; scope: string; namespace: string }[] = [];
  const registry = readJsonSync(join(claudeDir, "plugins/installed_plugins.json"));
  const plugins = (registry as { plugins?: Record<string, unknown> } | undefined)?.plugins;
  if (plugins && typeof plugins === "object") {
    for (const [id, installed] of Object.entries(plugins)) {
      if (!pluginEnabled(settings, id)) continue;
      const namespace = id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id;
      if (!validName(namespace)) continue;
      const entries = Array.isArray(installed)
        ? installed
        : installed && typeof installed === "object"
          ? [installed]
          : [];
      for (const entry of entries as Record<string, unknown>[]) {
        if (typeof entry?.installPath !== "string") continue;
        const scope = installedPluginScope(entry, project, resolveHome);
        if (!scope) continue;
        roots.push({ root: join(resolveHome(entry.installPath), "skills"), scope, namespace });
      }
    }
  }
  const synced = join(claudeDir, "plugins/synced");
  let buckets: string[] = [];
  try {
    buckets = readdirSync(synced)
      .filter((name) => !name.startsWith("."))
      .sort();
  } catch {
    /* no synced plugins directory */
  }
  for (const bucket of buckets) {
    const bucketDir = join(synced, bucket);
    const manifest = readJsonSync(join(bucketDir, "manifest.json"));
    for (const entry of syncedManifestEntries(bucketDir, manifest)) {
      const declared = readJsonSync(join(entry.dir, ".claude-plugin/plugin.json"));
      const plugin = resolveSyncedPlugin(entry, declared, settings);
      if (plugin)
        roots.push({
          root: join(plugin.dir, "skills"),
          scope: plugin.scope,
          namespace: plugin.namespace,
        });
    }
  }
  return roots.sort((a, b) => (a.scope === "project" ? 0 : 1) - (b.scope === "project" ? 0 : 1));
}

type DiscoveryBudget = {
  remaining: number;
  truncated: boolean;
  stamps: Map<string, string>;
  requireCompleteMetadata?: boolean;
};
const discoveryStamp = (value: Awaited<ReturnType<typeof lstat>>) =>
  `${value.dev}:${value.ino}:${value.mode}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
async function discoveryStat(path: string, budget: DiscoveryBudget) {
  try {
    const value = await lstat(path);
    budget.stamps.set(
      path,
      value.isSymbolicLink()
        ? `${discoveryStamp(value)}:target:${discoveryStamp(await stat(path))}`
        : discoveryStamp(value),
    );
    return value;
  } catch (error) {
    budget.stamps.set(path, `error:${(error as NodeJS.ErrnoException).code}`);
    return undefined;
  }
}

class SkillInventoryChangedError extends Error {
  constructor() {
    super("Skill inventory changed during discovery; retry preparation.");
  }
}
/** Parallel child starts can touch skill folders mid-scan; a fresh scan almost always settles. */
const DISCOVERY_ATTEMPTS = 3;
/**
 * An agent's start waits for discovery. One file at a time, a few hundred skills waited for the
 * event loop thousands of times: 0.2 s on an idle Host, but seconds on a busy one.
 */
const DISCOVERY_CONCURRENCY = 64;

/** Async metadata discovery for execution paths; no bodies or policy cached. */
export async function listHostSkillCandidatesAsync(
  project: string | null,
  home = homedir(),
  provider?: string,
  options?: { requireCompleteMetadata: boolean },
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await discoverSkillCandidatesOnce(project, home, provider, options);
    } catch (error) {
      if (!(error instanceof SkillInventoryChangedError) || attempt >= DISCOVERY_ATTEMPTS)
        throw error;
    }
  }
}

async function discoverSkillCandidatesOnce(
  project: string | null,
  home: string,
  provider?: string,
  options?: { requireCompleteMetadata: boolean },
) {
  const budget: DiscoveryBudget = {
    remaining: 10_000,
    truncated: false,
    stamps: new Map(),
    ...options,
  };
  const names = new Set<string>();
  const skills: HostSkillCandidate[] = [];
  for await (const skill of listSkillRootsInOrderAsync(project, home, budget)) {
    if (!skillMatchesProvider(skill, provider)) continue;
    if (skills.length >= MAX_CANDIDATES) {
      budget.truncated = true;
      break;
    }
    const active = !names.has(skill.name) && names.size < MAX_SKILLS;
    if (active) names.add(skill.name);
    skills.push({ ...skill, active });
  }
  // No installation discovered during an await may silently broaden a prepared
  // operation. Changed directory/marker/frontmatter identity requires a fresh try.
  await forEachConcurrent([...budget.stamps], DISCOVERY_CONCURRENCY, async ([path, expected]) => {
    const value = await lstat(path).then(
      async (info) =>
        info.isSymbolicLink()
          ? `${discoveryStamp(info)}:target:${discoveryStamp(await stat(path))}`
          : discoveryStamp(info),
      (error: NodeJS.ErrnoException) => `error:${error.code}`,
    );
    if (value !== expected) throw new SkillInventoryChangedError();
  });
  return { skills, truncated: budget.truncated };
}

async function readPrefixAsync(path: string, max: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(max);
    const { bytesRead } = await file.read(buffer, 0, max, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}

async function installedProviderAsync(
  dir: string,
  budget: DiscoveryBudget,
): Promise<string | undefined | null> {
  const marker = join(dir, ".bycoda-install.json");
  try {
    const info = await discoveryStat(marker, budget);
    if (!info) return budget.stamps.get(marker) === "error:ENOENT" ? undefined : null;
    if (!info.isFile() || info.size > MAX_FRONTMATTER_BYTES) return null;
    const result = await readStateFile(marker, (text) => JSON.parse(text), { quarantine: false });
    if (result.status !== "ok") return null;
    const value = result.value;
    if (
      value.schemaVersion !== 1 ||
      typeof value.provider !== "string" ||
      ![
        "all",
        "claude",
        "codex",
        "cursor",
        "opencode",
        "pi",
        "omp",
        "fx",
        "grok",
        "hermes",
        "antigravity",
      ].includes(value.provider)
    )
      return null;
    return value.provider;
  } catch (error) {
    // A malformed or unreadable marker must never broaden provider visibility.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

/** Highest priority first; the same real root is scanned once. */
async function* listSkillRootsInOrderAsync(
  project: string | null,
  home: string,
  budget: DiscoveryBudget,
) {
  const seen = new Set<string>();
  yield* await scanRootsAsync(skillRoots(project, home), seen, budget);
  if (budget.remaining <= 0) {
    budget.truncated = true;
    return;
  }
  const plugins = await claudePluginRootsAsync(home, project, budget);
  yield* await scanRootsAsync(
    plugins.map((plugin) => ({ ...plugin, source: "claude" })),
    seen,
    budget,
  );
}

/** Folders are read side by side; order and entry budget follow the roots, not the disk. */
async function scanRootsAsync(
  roots: SkillRoot[],
  seen: Set<string>,
  budget: DiscoveryBudget,
): Promise<DiscoveredSkill[]> {
  const keys: string[] = [];
  await forEachConcurrent(roots, DISCOVERY_CONCURRENCY, async ({ root }, index) => {
    // A missing root has nothing to scan.
    keys[index] = await realpath(root).catch(() => root);
  });
  const fresh = roots.filter((_, index) => !seen.has(keys[index]) && seen.add(keys[index]));
  const entries: string[][] = [];
  await forEachConcurrent(fresh, DISCOVERY_CONCURRENCY, async ({ root }, index) => {
    await discoveryStat(root, budget);
    try {
      entries[index] = await readdir(root);
    } catch (error) {
      entries[index] = [];
      const code = (error as NodeJS.ErrnoException).code;
      if (budget.requireCompleteMetadata && code !== "ENOENT" && code !== "ENOTDIR")
        budget.truncated = true;
    }
  });
  const folders: { from: SkillRoot; folder: string }[] = [];
  for (const [index, from] of fresh.entries()) {
    if (budget.remaining <= 0) {
      budget.truncated = true;
      break;
    }
    for (const folder of entries[index]) {
      if (folder.startsWith(".") || folder === "skills-cursor") continue;
      if (budget.remaining-- <= 0) {
        budget.truncated = true;
        break;
      }
      folders.push({ from, folder });
    }
  }
  const found: (DiscoveredSkill | undefined)[] = [];
  await forEachConcurrent(folders, DISCOVERY_CONCURRENCY, async ({ from, folder }, index) => {
    const skill = await readSkillFolder(from, folder, budget);
    found[index] =
      skill && from.namespace ? { ...skill, name: `${from.namespace}:${skill.name}` } : skill;
  });
  return found.filter((skill) => skill !== undefined);
}

async function readSkillFolder(
  { root, scope, source }: SkillRoot,
  folder: string,
  budget: DiscoveryBudget,
): Promise<DiscoveredSkill | undefined> {
  const dir = join(root, folder);
  const entry = await discoveryStat(dir, budget);
  if (!entry || !(await stat(dir).catch(() => undefined))?.isDirectory()) return;
  const installProvider = await installedProviderAsync(dir, budget);
  if (installProvider === null) return;
  let file: string | undefined;
  for (const candidate of [join(dir, "SKILL.md"), join(dir, "skill.md")])
    if (await discoveryStat(candidate, budget)) {
      if ((await stat(candidate).catch(() => undefined))?.isFile()) {
        file = candidate;
        break;
      }
    }
  if (!file) return;
  const fallback = slugName(folder);
  if (!fallback) return;
  let text: string;
  try {
    text = await readPrefixAsync(file, MAX_FRONTMATTER_BYTES);
  } catch {
    if (budget.requireCompleteMetadata) budget.truncated = true;
    return;
  }
  const incomplete =
    budget.requireCompleteMetadata &&
    Buffer.byteLength(text, "utf8") >= MAX_FRONTMATTER_BYTES &&
    /^\uFEFF?---/.test(text) &&
    !/\n---/.test(text);
  // Keep an incomplete record in precedence order so a lower-priority copy cannot replace it.
  if (incomplete) budget.truncated = true;
  const { name, description } = parseFrontmatter(text, fallback);
  if (!name) return;
  return {
    ...(installProvider ? { installProvider } : {}),
    ...(incomplete ? { modelInvocable: false } : skillInvocationFlags(text)),
    name,
    description: incomplete ? "" : description,
    path: file.replace(/\\/g, "/"),
    scope,
    source,
  } as DiscoveredSkill;
}

async function claudePluginRootsAsync(
  home: string,
  project: string | null,
  budget: DiscoveryBudget,
): Promise<{ root: string; scope: string; namespace: string }[]> {
  const claudeDir = join(home, ".claude");
  const readJsonAsync = async (path: string): Promise<unknown> => {
    await discoveryStat(path, budget);
    try {
      return JSON.parse(await readFile(path, "utf8")) as unknown;
    } catch {
      return undefined;
    }
  };
  const settings: unknown[] = [];
  for (const path of claudePluginSettings(project, claudeDir)) {
    const value = await readJsonAsync(path);
    if (value !== undefined) settings.push(value);
  }
  const resolveHome = (raw: string) =>
    raw === "~"
      ? home
      : raw.startsWith("~/")
        ? join(home, raw.slice(2))
        : isAbsolute(raw)
          ? raw
          : join(home, raw);
  const roots: { root: string; scope: string; namespace: string }[] = [];
  const registry = await readJsonAsync(join(claudeDir, "plugins/installed_plugins.json"));
  const plugins = (registry as { plugins?: Record<string, unknown> } | undefined)?.plugins;
  if (plugins && typeof plugins === "object") {
    for (const [id, installed] of Object.entries(plugins)) {
      if (budget.remaining-- <= 0) {
        budget.truncated = true;
        break;
      }
      if (!pluginEnabled(settings, id)) continue;
      const namespace = id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id;
      if (!validName(namespace)) continue;
      const entries = Array.isArray(installed)
        ? installed
        : installed && typeof installed === "object"
          ? [installed]
          : [];
      for (const entry of entries as Record<string, unknown>[]) {
        if (typeof entry?.installPath !== "string") continue;
        const scope = installedPluginScope(entry, project, resolveHome);
        if (!scope) continue;
        roots.push({ root: join(resolveHome(entry.installPath), "skills"), scope, namespace });
      }
    }
  }
  const synced = join(claudeDir, "plugins/synced");
  await discoveryStat(synced, budget);
  const buckets = (await readdir(synced).catch(() => []))
    .filter((name) => !name.startsWith("."))
    .sort();
  for (const bucket of buckets) {
    if (budget.remaining-- <= 0) {
      budget.truncated = true;
      break;
    }
    const bucketDir = join(synced, bucket);
    const manifest = await readJsonAsync(join(bucketDir, "manifest.json"));
    for (const entry of syncedManifestEntries(bucketDir, manifest)) {
      if (budget.remaining-- <= 0) {
        budget.truncated = true;
        break;
      }
      const declared = await readJsonAsync(join(entry.dir, ".claude-plugin/plugin.json"));
      const plugin = resolveSyncedPlugin(entry, declared, settings);
      if (plugin)
        roots.push({
          root: join(plugin.dir, "skills"),
          scope: plugin.scope,
          namespace: plugin.namespace,
        });
    }
  }
  return roots.sort((a, b) => (a.scope === "project" ? 0 : 1) - (b.scope === "project" ? 0 : 1));
}

// ---- Copying a skill between machines -------------------------------------
// `skill_export` / `skill_import`: same names, arguments and results as the
// desktop's Tauri commands (src-tauri skills.rs).

const MAX_TRANSFER_FILES = 200;
const MAX_TRANSFER_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TRANSFER_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_TRANSFER_PATH_LEN = 240;
const MAX_TRANSFER_DEPTH = 16;
const WINDOWS_DEVICE_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export type SkillFile = { path: string; data: string };
export type SkillBundle = { name: string; files: SkillFile[] };

const tooLargeFile = (path: string) =>
  `${path} is larger than 32 MiB, which is the most one file can be when copying a skill.`;
const TOO_LARGE_TOTAL =
  "This skill is more than 64 MiB in total, which is the most that can be copied.";
const TOO_MANY_FILES = `This skill has more than ${MAX_TRANSFER_FILES} files, which is the most that can be copied.`;

/** A relative, `/`-separated path that stays inside the skill folder on every
 * platform (the same rules as the desktop). */
function validateTransferPath(path: string): void {
  const bad = (why: string): never => {
    throw new Error(`Cannot copy file "${path}": ${why}.`);
  };
  if (!path || path.length > MAX_TRANSFER_PATH_LEN) bad("its path is empty or too long");
  if (path.startsWith("/")) bad("its path is not relative");
  for (const segment of path.split("/")) {
    if (!segment || segment === "." || segment === "..")
      bad('its path has an empty, "." or ".." part');
    if (Buffer.byteLength(segment) > 255) bad("a name in its path is too long");
    if (/[\u0000-\u001f\u007f-\u009f\\:*?"<>|]/.test(segment))
      bad("its name has a character that is not allowed");
    if (segment.endsWith(".") || segment.endsWith(" "))
      bad("a name in its path ends with a dot or space");
    if (WINDOWS_DEVICE_NAMES.has(segment.split(".")[0].toUpperCase()))
      bad("its name is reserved on Windows");
  }
}

const canonicalKey = (resolved: string): string => {
  const real = resolved.replace(/\\/g, "/");
  return process.platform === "win32" ? real.replace(/^\/\/\?\//, "").toLowerCase() : real;
};

const canonical = (path: string): string | undefined => {
  try {
    return canonicalKey(realpathSync.native(path));
  } catch {
    return undefined;
  }
};

const canonicalAsync = async (path: string): Promise<string | undefined> => {
  try {
    return canonicalKey(await realpath(path));
  } catch {
    return undefined;
  }
};

/** Only the exact listed folder may be deleted; never follow a skill link. */
export function deleteHostSkill(path: unknown, project: string | null, home = homedir()): void {
  if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0"))
    throw new Error("Invalid skill path");
  const normalize = (value: string) => {
    const normalized = resolve(value).replace(/\\/g, "/");
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  const listed = listHostSkills(project, home).find(
    (skill) => normalize(skill.path) === normalize(path),
  );
  if (!listed) throw new Error("That skill is not one of the skills found on this machine.");
  if (
    listed.name.includes(":") ||
    /\/(?:\.system|plugins)\//i.test(listed.path.replace(/\\/g, "/"))
  )
    throw new Error(
      "System and plugin skills are managed by their provider and cannot be deleted here.",
    );
  const dir = dirname(listed.path);
  const root = dirname(dir);
  const folderName = process.platform === "win32" ? basename(dir).toLowerCase() : basename(dir);
  // A linked skills root can also redirect deletion into another provider's files.
  // Links above the project or home folder (such as macOS's /var) are the
  // system's own layout and do not redirect a skill.
  const boundary = [project, home]
    .filter((value): value is string => !!value)
    .map(normalize)
    .find((base) => normalize(dir).startsWith(`${base}/`));
  for (let ancestor = dir; ; ancestor = dirname(ancestor)) {
    if (boundary && normalize(ancestor) === boundary) break;
    if (lstatSync(ancestor).isSymbolicLink())
      throw new Error("Linked skill folders cannot be deleted here.");
    if (dirname(ancestor) === ancestor) break;
  }
  if (
    lstatSync(dir).isSymbolicLink() ||
    lstatSync(listed.path).isSymbolicLink() ||
    canonical(dir) !== canonical(root) + "/" + folderName
  )
    throw new Error("Linked skill folders cannot be deleted here.");
  rmSync(dir, { recursive: true });
}

/** Every regular file of one listed skill's folder. Only folders that
 * `listHostSkills` itself returns for this project can be read. */
export function exportHostSkill(
  path: unknown,
  project: string | null,
  home = homedir(),
): SkillBundle {
  if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0"))
    throw new Error("Invalid skill path");
  const wanted = canonical(path);
  const listed =
    wanted !== undefined
      ? listHostSkills(project, home).find((skill) => canonical(skill.path) === wanted)
      : undefined;
  if (!listed) throw new Error("That skill is not one of the skills found on this machine.");
  if (!validName(listed.name))
    throw new Error(`${listed.name} cannot be copied: plugin skills are managed by their plugin.`);
  // Resolve first so a skill folder that is itself a link is read in place.
  const dir = dirname(realpathSync.native(path));
  const files: SkillFile[] = [];
  let total = 0;
  const walk = (folder: string, rel: string, depth: number) => {
    if (depth > MAX_TRANSFER_DEPTH)
      throw new Error(`This skill has folders nested deeper than ${MAX_TRANSFER_DEPTH} levels.`);
    for (const name of readdirSync(folder).sort()) {
      if (name === ".DS_Store") continue;
      const full = join(folder, name);
      const info = lstatSync(full);
      // Links could lead out of the skill folder; they are not copied.
      if (info.isSymbolicLink()) continue;
      const relPath = rel ? `${rel}/${name}` : name;
      if (info.isDirectory()) walk(full, relPath, depth + 1);
      else if (info.isFile()) {
        validateTransferPath(relPath);
        if (files.length >= MAX_TRANSFER_FILES) throw new Error(TOO_MANY_FILES);
        if (info.size > MAX_TRANSFER_FILE_BYTES) throw new Error(tooLargeFile(relPath));
        const bytes = readFileSync(full);
        if (bytes.length > MAX_TRANSFER_FILE_BYTES) throw new Error(tooLargeFile(relPath));
        total += bytes.length;
        if (total > MAX_TRANSFER_TOTAL_BYTES) throw new Error(TOO_LARGE_TOTAL);
        files.push({ path: relPath, data: bytes.toString("base64") });
      }
    }
  };
  walk(dir, "", 0);
  return { name: listed.name, files };
}

const exists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Writes a skill to `<home>/.agents/skills/<name>` and returns its SKILL.md
 * path. Fails with a `SKILL_EXISTS:` message when it is already there, unless
 * `overwrite`. File modes are not preserved: scripts arrive non-executable. */
export function importHostSkill(input: unknown, home = homedir()): string {
  const { name, files, overwrite } = (input && typeof input === "object" ? input : {}) as {
    name?: unknown;
    files?: unknown;
    overwrite?: unknown;
  };
  if (typeof name !== "string" || !validName(name))
    throw new Error(
      "Use a lowercase name with letters, numbers, and single hyphens (at most 64 characters).",
    );
  if (!Array.isArray(files)) throw new Error("A skill needs a list of files.");
  if (files.length > MAX_TRANSFER_FILES) throw new Error(TOO_MANY_FILES);
  const decoded: { path: string; bytes: Buffer }[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const file of files as Partial<SkillFile>[]) {
    if (!file || typeof file.path !== "string" || typeof file.data !== "string")
      throw new Error("Each file needs a path and data.");
    validateTransferPath(file.path);
    if (seen.has(file.path.toLowerCase()))
      throw new Error(`The file "${file.path}" appears twice.`);
    seen.add(file.path.toLowerCase());
    if (file.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data))
      throw new Error(`The file "${file.path}" is not valid data.`);
    const bytes = Buffer.from(file.data, "base64");
    if (bytes.length > MAX_TRANSFER_FILE_BYTES) throw new Error(tooLargeFile(file.path));
    total += bytes.length;
    if (total > MAX_TRANSFER_TOTAL_BYTES) throw new Error(TOO_LARGE_TOTAL);
    decoded.push({ path: file.path, bytes });
  }
  const main = ["SKILL.md", "skill.md"].find((candidate) =>
    decoded.some((file) => file.path === candidate),
  );
  if (!main) throw new Error("A skill needs a SKILL.md file at its top level.");

  const root = join(home, ".agents/skills");
  mkdirSync(root, { recursive: true });
  const dest = join(root, name);
  const replacing = exists(dest);
  if (replacing && overwrite !== true)
    throw new Error(`SKILL_EXISTS: A skill named ${name} already exists.`);

  // Dot-prefixed siblings are never listed as skills.
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const staging = join(root, `.${name}.import-${tag}`);
  try {
    mkdirSync(staging);
    for (const file of decoded) {
      const target = join(staging, ...file.path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.bytes);
    }
  } catch (reason) {
    rmSync(staging, { recursive: true, force: true });
    throw reason;
  }

  if (replacing) {
    const old = join(root, `.${name}.old-${tag}`);
    try {
      renameSync(dest, old);
    } catch (reason) {
      rmSync(staging, { recursive: true, force: true });
      throw reason;
    }
    try {
      renameSync(staging, dest);
    } catch (reason) {
      try {
        renameSync(old, dest);
      } catch {
        /* nothing more to restore */
      }
      rmSync(staging, { recursive: true, force: true });
      throw reason;
    }
    rmSync(old, { recursive: true, force: true });
  } else {
    try {
      renameSync(staging, dest);
    } catch (reason) {
      rmSync(staging, { recursive: true, force: true });
      if (exists(dest)) throw new Error(`SKILL_EXISTS: A skill named ${name} already exists.`);
      throw reason;
    }
  }
  return join(dest, main).replace(/\\/g, "/");
}
