import { existsSync, readdirSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** An enabled Claude Code plugin; `id` is the key of `enabledPlugins`. */
export type ClaudePlugin = {
  id: string;
  namespace: string;
  dir: string;
  scope: "project" | "user";
};

const pluginName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;

function managedSettingsRoot(platform = process.platform): string {
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
}

/**
 * Settings files that can enable a plugin; the first one that names it decides (as in
 * src-tauri skills.rs). Claude reads project settings from the nearest folder that has them,
 * inside the repository. The home folder's `.claude` is a profile, never a project's settings.
 */
export function claudePluginSettings(project: string | null, claudeDir: string): string[] {
  const managed = managedSettingsRoot();
  let dropins: string[] = [];
  try {
    dropins = readdirSync(join(managed, "managed-settings.d"))
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .sort()
      .reverse()
      .map((name) => join(managed, "managed-settings.d", name));
  } catch {
    /* no managed drop-ins on this machine */
  }
  const files = [...dropins, join(managed, "managed-settings.json")];
  const homes = [resolve(homedir()), resolve(dirname(claudeDir))];
  for (let folder = project && resolve(project); folder; folder = dirname(folder)) {
    if (homes.includes(folder)) break;
    const own = [
      join(folder, ".claude/settings.local.json"),
      join(folder, ".claude/settings.json"),
    ].filter((path) => existsSync(path));
    if (own.length) {
      files.push(...own);
      break;
    }
    if (existsSync(join(folder, ".git")) || dirname(folder) === folder) break;
  }
  return [...new Set([...files, join(claudeDir, "settings.json")])];
}

/** Claude loads an installed plugin only when a settings file enables it. */
export const pluginEnabled = (settings: readonly unknown[], id: string): boolean => {
  for (const value of settings) {
    const enabled = (value as { enabledPlugins?: Record<string, unknown> } | null)
      ?.enabledPlugins?.[id];
    if (typeof enabled === "boolean") return enabled;
  }
  return false;
};

/** Where a registry entry of `installed_plugins.json` applies to this project, if it does. */
export function installedPluginScope(
  entry: Record<string, unknown>,
  project: string | null,
  resolveHome: (path: string) => string,
): "project" | "user" | undefined {
  if (entry.scope === undefined || entry.scope === "user") return "user";
  if (entry.scope !== "project" && entry.scope !== "local") return undefined;
  if (!project || typeof entry.projectPath !== "string") return undefined;
  const child = relative(resolve(resolveHome(entry.projectPath)), resolve(project));
  return child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)
    ? undefined
    : "project";
}

const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
};

/**
 * claude.ai syncs its plugins into every account and turns them on there. One the owner turned
 * off in their own Claude Code stays off, unless the account's own settings say otherwise.
 */
export async function syncedPluginsTurnedOff(
  sharedDir: string,
  claudeDir: string,
): Promise<Set<string>> {
  const [owner, account] = await Promise.all(
    [sharedDir, claudeDir].map(
      async (dir) =>
        (
          (await readJson(join(dir, "settings.json"))) as {
            enabledPlugins?: Record<string, unknown>;
          } | null
        )?.enabledPlugins ?? {},
    ),
  );
  return new Set(
    Object.keys(owner!).filter(
      (id) => id.endsWith("@synced") && owner![id] === false && account![id] === undefined,
    ),
  );
}

/**
 * Plugins that one Claude profile loads by itself: installed ones its settings enable, and
 * those its claude.ai sign-in synced, which are on until its settings turn them off.
 */
export async function claudeProfilePlugins(
  claudeDir: string,
  project: string | null,
  home: string,
): Promise<ClaudePlugin[]> {
  const settings = await Promise.all(claudePluginSettings(project, claudeDir).map(readJson));
  const resolveHome = (path: string) =>
    path.startsWith("~/") ? join(home, path.slice(2)) : isAbsolute(path) ? path : join(home, path);
  const registry = (await readJson(join(claudeDir, "plugins/installed_plugins.json"))) as {
    plugins?: Record<string, unknown>;
  };
  const out: ClaudePlugin[] = [];
  for (const [id, installed] of Object.entries(registry?.plugins ?? {})) {
    const namespace = id.includes("@") ? id.slice(0, id.lastIndexOf("@")) : id;
    if (!pluginName(namespace) || !pluginEnabled(settings, id)) continue;
    for (const entry of (Array.isArray(installed) ? installed : [installed]) as Record<
      string,
      unknown
    >[]) {
      if (typeof entry?.installPath !== "string") continue;
      const scope = installedPluginScope(entry, project, resolveHome);
      if (scope) out.push({ id, namespace, dir: resolveHome(entry.installPath), scope });
    }
  }
  const synced = join(claudeDir, "plugins/synced");
  const buckets = await readdir(synced).catch(() => []);
  for (const bucket of buckets.filter((name) => !name.startsWith("."))) {
    const manifest = (await readJson(join(synced, bucket, "manifest.json"))) as {
      plugins?: { name?: unknown; generation?: unknown }[];
    };
    for (const entry of Array.isArray(manifest?.plugins) ? manifest.plugins : []) {
      if (typeof entry?.name !== "string" || /[\\/]|^\.+$/.test(entry.name)) continue;
      const generation = Number(entry.generation);
      const dir = join(
        synced,
        bucket,
        generation > 1 ? `${entry.name}~g${generation}` : entry.name,
      );
      const declared = (await readJson(join(dir, ".claude-plugin/plugin.json"))) as {
        name?: unknown;
      };
      const namespace = typeof declared?.name === "string" ? declared.name : entry.name;
      const id = `${namespace}@synced`;
      const off = settings.some(
        (value) =>
          (value as { enabledPlugins?: Record<string, unknown> } | undefined)?.enabledPlugins?.[
            id
          ] === false,
      );
      if (pluginName(namespace) && !off) out.push({ id, namespace, dir, scope: "user" });
    }
  }
  return out;
}
