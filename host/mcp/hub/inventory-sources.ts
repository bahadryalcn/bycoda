import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseJsonc } from "../../usage/limits-opencode";
import { parseTomlSubset } from "./toml";
import { parse as parseYaml } from "yaml";

type AdditionalProvider =
  | "claude_desktop"
  | "cursor"
  | "gemini"
  | "antigravity"
  | "grok"
  | "hermes"
  | "pi"
  | "oh-my-pi"
  | "shared";
export type InventoryProvider = "claude" | "codex" | "opencode" | AdditionalProvider;
export type InventorySourceLabel =
  | "bycoda"
  | "bycoda-project"
  | "claude"
  | "claude-plugin"
  | "claude-project"
  | "claude-account"
  | "codex"
  | "codex-project"
  | "codex-account"
  | "grok-account"
  | "opencode"
  | "opencode-project"
  | AdditionalProvider
  | `${AdditionalProvider}-project`;
export type RawDefinition = {
  /** Server key as the provider declares it; becomes the hub name unless it collides. */
  name: string;
  /** Name as the provider itself shows it, used to disable the inherited server. */
  alias: string;
  provider: InventoryProvider;
  source: InventorySourceLabel;
  kind: "stdio" | "http";
  transport?: "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  cwd?: string;
};
export type InventoryFiles = {
  claudeConfig: string;
  claudeDesktopConfig?: string;
  pluginsDir: string;
  codexConfig: string;
  opencodeConfig?: string;
  additionalOpencodeConfigs?: string[];
  additionalHome?: string;
  grokHome?: string;
  hermesHome?: string;
  piAgentDir?: string;
};

const MAX_PLUGIN_FILES = 200;
const MAX_SYNCED_DEPTH = 4;

/** CLAUDE_CONFIG_DIR and CODEX_HOME relocate the same files the CLIs read. */
export function inventoryFiles(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): InventoryFiles {
  // Provider-account profiles are discovered separately; a host env var pointing into
  // them must not replace the user's own default files.
  const outsideAccounts = (value: string | undefined) =>
    value && !/[\\/]provider-accounts[\\/]/i.test(value) ? value.trim() : undefined;
  const claudeDir = outsideAccounts(env.CLAUDE_CONFIG_DIR);
  const codexHome = outsideAccounts(env.CODEX_HOME);
  const claudeRoot = claudeDir ? resolve(claudeDir) : undefined;
  // Match native discovery, independently of Claude Code's profile directory.
  const desktopRoot =
    process.platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : process.platform === "darwin"
        ? join(home, "Library", "Application Support")
        : join(home, ".config");
  const opencodeRoot = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
  return {
    claudeConfig: claudeRoot ? join(claudeRoot, ".claude.json") : join(home, ".claude.json"),
    claudeDesktopConfig: join(desktopRoot, "Claude", "claude_desktop_config.json"),
    pluginsDir: join(claudeRoot ?? join(home, ".claude"), "plugins"),
    codexConfig: join(codexHome ? resolve(codexHome) : join(home, ".codex"), "config.toml"),
    opencodeConfig: join(opencodeRoot, "opencode.json"),
    additionalOpencodeConfigs: [
      join(opencodeRoot, "opencode.jsonc"),
      ...(env.OPENCODE_CONFIG ? [resolve(env.OPENCODE_CONFIG)] : []),
    ],
    additionalHome: home,
    grokHome: outsideAccounts(env.GROK_HOME),
    hermesHome: env.HERMES_HOME,
    piAgentDir: env.PI_CODING_AGENT_DIR,
  };
}

/** Expands `${VAR}` and `${VAR:-fallback}` from the host environment only. */
export function expandPlaceholders(
  value: string,
  vars: Record<string, string | undefined>,
): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_match, name, fallback) => {
      const found = vars[name];
      return found !== undefined && found !== "" ? found : (fallback ?? "");
    },
  );
}

/** Whether `vars` fills every `${VAR}` and `{env:VAR}` placeholder that has no fallback. */
export function placeholdersResolve(
  value: string,
  vars: Record<string, string | undefined>,
): boolean {
  const placeholders = value.matchAll(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
  );
  for (const [, name, fallback, envName] of placeholders)
    if (fallback === undefined && !vars[name ?? envName]) return false;
  return true;
}

/** Project keys in ~/.claude.json use either slash style; Windows paths ignore case. */
export function sameProjectPath(a: string, b: string, platform = process.platform): boolean {
  const normalize = (value: string) => {
    const slashed = value.replace(/\\/g, "/").replace(/\/+$/, "");
    return platform === "win32" ? slashed.toLowerCase() : slashed;
  };
  return normalize(a) === normalize(b);
}

export type InventoryWarning = {
  path: string;
  reason: "unreadable" | "invalid" | "unsupported";
};
type Warn = (warning: InventoryWarning) => void;

async function readConfig(
  path: string,
  parse: (text: string) => unknown,
  warn?: Warn,
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warn?.({ path, reason: "unreadable" });
    return;
  }
  try {
    const value = parse(text);
    if (isObject(value)) return value;
  } catch {
    // Parser messages can include literal connection settings.
  }
  warn?.({ path, reason: "invalid" });
}

const readJson = (path: string, warn?: Warn) => readConfig(path, JSON.parse, warn);
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
const stringMap = (value: unknown): Record<string, string> | undefined =>
  isObject(value) && Object.values(value).every((item) => typeof item === "string")
    ? (value as Record<string, string>)
    : undefined;

/** Turns one provider-style server table into a definition. Placeholders in headers stay
 * literal so credentials are expanded by the harness at use time, never published here. */
function normalize(
  alias: string,
  provider: InventoryProvider,
  source: InventorySourceLabel,
  value: unknown,
  vars: Record<string, string | undefined>,
): RawDefinition | undefined {
  if (!isObject(value) || value.enabled === false || value.disabled === true) return undefined;
  const type = typeof value.type === "string" ? value.type : undefined;
  const expand = (text: string) => expandPlaceholders(text, vars);
  // Placeholder-only entries (plugin manifests ship `url: ""` for unconfigured connectors,
  // and a blank command cannot be spawned) are not servers; skip them instead of publishing
  // a definition the harness would have to reject.
  if (typeof value.command === "string" && value.command.trim() && (!type || type === "stdio")) {
    const args = strings(value.args) ?? [];
    const env = stringMap(value.env) ?? {};
    return {
      name: alias,
      alias,
      provider,
      source,
      kind: "stdio",
      command: expand(value.command),
      args: args.map(expand),
      env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, expand(v)])),
      ...(typeof value.cwd === "string" && value.cwd ? { cwd: expand(value.cwd) } : {}),
    };
  }
  const url = typeof value.url === "string" ? expand(value.url) : "";
  const endpoint = /^https?:\/\/\S+$/i.test(url) ? URL.parse(url) : null;
  if (
    endpoint &&
    !endpoint.username &&
    !endpoint.password &&
    (!type || type === "http" || type === "sse")
  ) {
    const headers = stringMap(value.headers) ?? stringMap(value.http_headers);
    return {
      name: alias,
      alias,
      provider,
      source,
      kind: "http",
      ...(type === "sse" ? { transport: "sse" as const } : {}),
      url,
      ...(headers ? { headers } : {}),
    };
  }
  return undefined;
}

/** `mcpServers` object of a Claude config or project manifest. */
function claudeServers(
  mcpServers: unknown,
  vars: Record<string, string | undefined>,
  source: InventorySourceLabel,
): RawDefinition[] {
  if (!isObject(mcpServers)) return [];
  return Object.entries(mcpServers).flatMap(([name, value]) => {
    const def = normalize(name, "claude", source, value, vars);
    return def ? [def] : [];
  });
}

export async function readClaudeUserServers(
  file: string,
  vars: Record<string, string | undefined>,
  source: "claude" | "claude-account" = "claude",
  warn?: Warn,
): Promise<RawDefinition[]> {
  const root = await readJson(file, warn);
  return isObject(root) ? claudeServers(root.mcpServers, vars, source) : [];
}

/** Servers Claude scopes to one project path inside ~/.claude.json. */
export async function readClaudeProjectServers(
  file: string,
  cwd: string,
  vars: Record<string, string | undefined>,
  warn?: Warn,
): Promise<RawDefinition[]> {
  const root = await readJson(file, warn);
  if (!isObject(root) || !isObject(root.projects)) return [];
  const match = Object.keys(root.projects).find((key) => sameProjectPath(key, cwd));
  const project = match !== undefined ? root.projects[match] : undefined;
  return isObject(project) ? claudeServers(project.mcpServers, vars, "claude-project") : [];
}

/** `<cwd>/.mcp.json`, the project-scoped manifest Claude reads. */
export async function readProjectMcpJson(
  cwd: string,
  vars: Record<string, string | undefined>,
  warn?: Warn,
): Promise<RawDefinition[]> {
  const root = await readJson(join(cwd, ".mcp.json"), warn);
  return isObject(root) ? claudeServers(root.mcpServers, vars, "claude-project") : [];
}

/** Claude settings files that can turn a plugin on or off, most specific first. */
export function pluginSettingsFiles(pluginsDir: string, cwd?: string): string[] {
  return [
    ...(cwd
      ? [join(cwd, ".claude", "settings.local.json"), join(cwd, ".claude", "settings.json")]
      : []),
    join(dirname(pluginsDir), "settings.json"),
  ];
}

/** Whether a project/local-scope plugin entry belongs to `cwd` (its folder or a subfolder). */
function pluginOwnsProject(entry: Record<string, unknown>, cwd: string): boolean {
  if (typeof entry.projectPath !== "string" || !isAbsolute(entry.projectPath)) return false;
  const child = relative(resolve(entry.projectPath), resolve(cwd));
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

/**
 * Installed plugins first, then any synced manifests (bounded depth and count). Like Claude Code,
 * a plugin turned off in `enabledPlugins` is skipped (synced ones are keyed `<name>@synced`, with
 * the name from plugin.json because their folders carry an id); without `cwd` only user-scope plugins are
 * listed, with `cwd` only the project/local-scope plugins installed for that project.
 */
export async function discoverPluginManifests(
  pluginsDir: string,
  cwd?: string,
): Promise<{ path: string; plugin: string; root: string }[]> {
  const found: { path: string; plugin: string; root: string }[] = [];
  const seen = new Set<string>();
  const installed = await readJson(join(pluginsDir, "installed_plugins.json"));
  const plugins = isObject(installed) && isObject(installed.plugins) ? installed.plugins : {};
  const settings = await Promise.all(
    pluginSettingsFiles(pluginsDir, cwd).map(async (path) => {
      const root = await readJson(path);
      return isObject(root) && isObject(root.enabledPlugins) ? root.enabledPlugins : {};
    }),
  );
  const enabled = (key: string) =>
    settings.map((values) => values[key]).find((value) => typeof value === "boolean") !== false;
  for (const [key, entries] of Object.entries(plugins)) {
    if (!enabled(key)) continue;
    const list = Array.isArray(entries) ? entries : [entries];
    for (const entry of list) {
      if (!isObject(entry) || typeof entry.installPath !== "string") continue;
      const projectScope = entry.scope === "project" || entry.scope === "local";
      const userScope = entry.scope === undefined || entry.scope === "user";
      if (cwd ? !projectScope || !pluginOwnsProject(entry, cwd) : !userScope) continue;
      const root = resolve(entry.installPath);
      const path = join(root, ".mcp.json");
      if (seen.has(path)) continue;
      seen.add(path);
      found.push({ path, plugin: key.split("@")[0], root });
    }
  }
  const walk = async (dir: string, depth: number, plugin: string): Promise<void> => {
    if (depth > MAX_SYNCED_DEPTH) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (entries.some((entry) => entry.isDirectory() && entry.name === ".claude-plugin")) {
      const manifest = await readJson(join(dir, ".claude-plugin", "plugin.json"));
      if (typeof manifest?.name === "string" && manifest.name) plugin = manifest.name;
      if (!enabled(`${plugin}@synced`)) return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_PLUGIN_FILES) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1, plugin);
      else if (entry.isFile() && entry.name === ".mcp.json" && !seen.has(full)) {
        seen.add(full);
        found.push({ path: full, plugin, root: dir });
      }
    }
  };
  if (!cwd) await walk(join(pluginsDir, "synced"), 0, "synced");
  return found;
}

/** Plugin servers; with `cwd`, those of plugins installed for that project only. */
export async function readPluginServers(
  pluginsDir: string,
  vars: Record<string, string | undefined>,
  warn?: Warn,
  cwd?: string,
): Promise<RawDefinition[]> {
  const out: RawDefinition[] = [];
  for (const manifest of await discoverPluginManifests(pluginsDir, cwd)) {
    const root = await readJson(manifest.path, warn);
    if (!isObject(root)) continue;
    const servers = isObject(root.mcpServers) ? root.mcpServers : root;
    const pluginVars = { ...vars, CLAUDE_PLUGIN_ROOT: manifest.root };
    for (const [name, value] of Object.entries(servers)) {
      const def = normalize(
        `plugin:${manifest.plugin}:${name}`,
        "claude",
        cwd ? "claude-project" : "claude-plugin",
        value,
        pluginVars,
      );
      if (def) out.push({ ...def, name });
    }
  }
  return out;
}

/** Every `[mcp_servers.*]` table of a Codex config. Disabled entries are kept. */
async function codexTables(file: string, warn?: Warn): Promise<Record<string, unknown>> {
  const root = await readConfig(file, parseTomlSubset, warn);
  return isObject(root?.mcp_servers) ? root.mcp_servers : {};
}

export async function readCodexServers(
  file: string,
  vars: Record<string, string | undefined>,
  source: "codex" | "codex-project" | "codex-account" = "codex",
  warn?: Warn,
): Promise<RawDefinition[]> {
  return Object.entries(await codexTables(file, warn)).flatMap(([name, value]) => {
    if (!isObject(value) || value.enabled === false) return [];
    // The env var name is kept as a placeholder; the secret value is never read here.
    const bearer =
      typeof value.bearer_token_env_var === "string" ? value.bearer_token_env_var : undefined;
    const envHeaders = stringMap(value.env_http_headers);
    const headers = {
      ...stringMap(value.http_headers),
      ...Object.fromEntries(
        Object.entries(envHeaders ?? {}).map(([header, env]) => [header, `\${${env}}`]),
      ),
      ...(bearer ? { Authorization: `Bearer \${${bearer}}` } : {}),
    };
    const def = normalize(
      name,
      "codex",
      source,
      Object.keys(headers).length ? { ...value, http_headers: headers } : value,
      vars,
    );
    return def ? [def] : [];
  });
}

/** OpenCode accepts local command arrays and remote endpoints in its MCP table. */
export async function readOpencodeServers(
  file: string,
  vars: Record<string, string | undefined>,
  source: "opencode" | "opencode-project" = "opencode",
  warn?: Warn,
): Promise<RawDefinition[]> {
  const root = await readConfig(file, parseJsonc, warn);
  if (!isObject(root?.mcp)) return [];
  const readTable = (table: Record<string, unknown>): RawDefinition[] =>
    Object.entries(table).flatMap(([name, value]) => {
      if (!isObject(value) || value.enabled === false || value.disabled === true) return [];
      if (name === "servers" && !value.type) return readTable(value);
      const command = strings(value.command);
      const adapted =
        value.type === "local" && command?.length
          ? {
              ...value,
              type: "stdio",
              command: command[0],
              args: command.slice(1),
              env: value.environment,
            }
          : value.type === "remote"
            ? { ...value, type: "http" }
            : value;
      const def = normalize(name, "opencode", source, adapted, vars);
      return def ? [def] : [];
    });
  return readTable(root.mcp);
}

/** Table names of a Codex config, enabled or not. */
export async function readCodexTableNames(file: string): Promise<Set<string>> {
  return new Set(Object.keys(await codexTables(file)));
}

/** Project-scoped Codex config, if the project has one. */
export function codexProjectConfig(cwd: string): string {
  return join(cwd, ".codex", "config.toml");
}

export function opencodeProjectConfigs(cwd: string): string[] {
  return [
    "opencode.json",
    "opencode.jsonc",
    ".opencode/opencode.json",
    ".opencode/opencode.jsonc",
  ].map((file) => join(cwd, file));
}

type ProviderFile = { provider: AdditionalProvider; path: string };

export function additionalProviderFiles(files: InventoryFiles, cwd?: string): ProviderFile[] {
  const home = files.additionalHome;
  if (cwd)
    return [
      { provider: "cursor", path: join(cwd, ".cursor", "mcp.json") },
      { provider: "gemini", path: join(cwd, ".gemini", "settings.json") },
      { provider: "antigravity", path: join(cwd, ".agents", "mcp_config.json") },
      { provider: "grok", path: join(cwd, ".grok", "config.toml") },
      { provider: "pi", path: join(cwd, ".pi", "mcp.json") },
      { provider: "oh-my-pi", path: join(cwd, ".omp", "mcp.json") },
      { provider: "shared", path: join(cwd, "mcp.json") },
    ];
  if (!home) return [];
  return [
    { provider: "cursor", path: join(home, ".cursor", "mcp.json") },
    { provider: "gemini", path: join(home, ".gemini", "settings.json") },
    { provider: "antigravity", path: join(home, ".gemini", "config", "mcp_config.json") },
    { provider: "grok", path: join(files.grokHome ?? join(home, ".grok"), "config.toml") },
    { provider: "hermes", path: join(files.hermesHome ?? join(home, ".hermes"), "config.yaml") },
    { provider: "pi", path: join(files.piAgentDir ?? join(home, ".pi", "agent"), "mcp.json") },
    {
      provider: "oh-my-pi",
      path: join(files.piAgentDir ?? join(home, ".omp", "agent"), "mcp.json"),
    },
    ...(files.claudeDesktopConfig
      ? [{ provider: "claude_desktop" as const, path: files.claudeDesktopConfig }]
      : []),
  ];
}

async function readAdditionalConfig({ provider, path }: ProviderFile, warn?: Warn) {
  return readConfig(
    path,
    provider === "grok"
      ? parseTomlSubset
      : provider === "hermes"
        ? (text) => parseYaml(text, { maxAliasCount: 20 })
        : JSON.parse,
    warn,
  );
}

/** Include disabled entries: ACP defaults must never take over a provider-owned name. */
export async function providerDeclaresServer(file: ProviderFile, name: string) {
  const root = await readAdditionalConfig(file);
  const table =
    root?.[file.provider === "grok" || file.provider === "hermes" ? "mcp_servers" : "mcpServers"];
  return isObject(table) && Object.hasOwn(table, name);
}

export async function readAdditionalProviderServers(
  file: ProviderFile,
  vars: NodeJS.ProcessEnv,
  home: string,
  cwd?: string,
  warn?: Warn,
): Promise<RawDefinition[]> {
  const { provider, path } = file;
  const grok = provider === "grok";
  const hermes = provider === "hermes";
  const root = await readAdditionalConfig(file, warn);
  const table = root?.[grok || hermes ? "mcp_servers" : "mcpServers"];
  if (table === undefined) return [];
  if (!isObject(table)) {
    warn?.({ path, reason: "invalid" });
    return [];
  }
  const source = cwd ? (`${provider}-project` as const) : provider;
  const expandCursor = (text: string) =>
    text.replace(
      /\$\{(?:env:([A-Za-z_][A-Za-z0-9_]*)|(userHome|workspaceFolder|workspaceFolderBasename|pathSeparator|\/))\}/g,
      (match, env, variable) =>
        env
          ? (vars[env] ?? match)
          : ({
              userHome: home,
              workspaceFolder: cwd,
              workspaceFolderBasename: cwd && basename(cwd),
              pathSeparator: sep,
              "/": sep,
            }[variable as string] ?? match),
    );
  return Object.entries(table).flatMap(([name, entry]) => {
    if (!isObject(entry)) {
      warn?.({ path, reason: "invalid" });
      return [];
    }
    if (
      entry.enabled === false ||
      entry.disabled === true ||
      strings(root?.[grok ? "disabled_mcp_servers" : "disabledServers"])?.includes(name)
    )
      return [];
    // Importing a subset of these options can change which tools or account is visible.
    if (
      [
        "envFile",
        "auth",
        "oauth",
        "authProviderType",
        "includeTools",
        "excludeTools",
        "bearer_token_file",
        "requestIdFormat",
        "tools",
        "client_cert",
        "client_key",
        "ssl_verify",
        "oauth_client_secret_env_var",
        "oauth_client_id",
        "setup",
      ].some((key) => entry[key] !== undefined) ||
      (provider === "pi" && entry.exposure === "hidden") ||
      (provider === "gemini" && entry.url && !entry.httpUrl) ||
      (provider === "gemini" &&
        (root?.mcp as { allowed?: unknown; excluded?: unknown } | undefined)?.allowed !==
          undefined) ||
      (provider === "gemini" &&
        (root?.mcp as { excluded?: unknown } | undefined)?.excluded !== undefined)
    ) {
      warn?.({ path, reason: "unsupported" });
      return [];
    }
    const value =
      provider === "cursor"
        ? Object.fromEntries(
            Object.entries(entry).map(([key, field]) => [
              key,
              typeof field === "string"
                ? expandCursor(field)
                : (strings(field)?.map(expandCursor) ??
                  (stringMap(field)
                    ? Object.fromEntries(
                        Object.entries(stringMap(field)!).map(([item, text]) => [
                          item,
                          expandCursor(text),
                        ]),
                      )
                    : field)),
            ]),
          )
        : entry;
    const bearer =
      grok && typeof value.bearer_token_env_var === "string"
        ? value.bearer_token_env_var
        : provider === "pi" && typeof value.bearerTokenEnvVar === "string"
          ? value.bearerTokenEnvVar
          : undefined;
    const def = normalize(
      name,
      provider,
      source,
      {
        ...value,
        type: provider === "oh-my-pi" ? (value.transport ?? value.type) : value.type,
        url:
          (provider === "gemini"
            ? value.httpUrl
            : provider === "antigravity"
              ? value.serverUrl
              : undefined) ?? value.url,
        ...(bearer
          ? { headers: { ...stringMap(value.headers), Authorization: `Bearer \${${bearer}}` } }
          : {}),
      },
      vars,
    );
    if (!def) warn?.({ path, reason: "unsupported" });
    return def ? [def] : [];
  });
}

/** Files whose metadata decides whether an inventory must be rebuilt. */
export async function inventorySourceFiles(
  files: InventoryFiles,
  cwd: string | undefined,
  accounts: AccountDirs,
): Promise<string[]> {
  const pluginDirs = [files.pluginsDir, ...accounts.claude.map((dir) => join(dir, "plugins"))];
  const manifests = (
    await Promise.all(pluginDirs.map((dir) => discoverPluginManifests(dir, cwd)))
  ).flat();
  // A plugin turned on or off in a settings file changes which manifests are read.
  const plugins = [
    ...pluginDirs.flatMap((dir) => [
      join(dir, "installed_plugins.json"),
      ...pluginSettingsFiles(dir, cwd),
    ]),
    ...manifests.map((manifest) => manifest.path),
  ];
  if (cwd)
    return [
      files.claudeConfig,
      ...accounts.claude.map((dir) => join(dir, ".claude.json")),
      join(cwd, ".mcp.json"),
      codexProjectConfig(cwd),
      ...opencodeProjectConfigs(cwd),
      ...additionalProviderFiles(files, cwd).map(({ path }) => path),
      ...plugins,
    ];
  return [
    files.claudeConfig,
    files.codexConfig,
    ...(files.opencodeConfig ? [files.opencodeConfig] : []),
    ...(files.additionalOpencodeConfigs ?? []),
    ...accounts.claude.map((dir) => join(dir, ".claude.json")),
    ...[...accounts.codex, ...(accounts.grok ?? [])].map((dir) => join(dir, "config.toml")),
    ...plugins,
    ...additionalProviderFiles(files).map(({ path }) => path),
  ];
}

/** Provider-account profile directories (default account excluded). */
export type AccountDirs = { claude: string[]; codex: string[]; grok?: string[] };

export async function statSignature(paths: string[]): Promise<string> {
  const parts = await Promise.all(
    paths.map(async (path) => {
      try {
        const info = await stat(path);
        return `${path}\0${info.mtimeMs}\0${info.size}`;
      } catch (error) {
        return `${path}\0${(error as NodeJS.ErrnoException).code ?? "error"}`;
      }
    }),
  );
  return parts.join("\n");
}
