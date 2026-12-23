import {
  additionalProviderFiles,
  codexProjectConfig,
  inventoryFiles,
  inventorySourceFiles,
  opencodeProjectConfigs,
  readAdditionalProviderServers,
  readClaudeProjectServers,
  readClaudeUserServers,
  readCodexServers,
  readCodexTableNames,
  readOpencodeServers,
  readPluginServers,
  readProjectMcpJson,
  statSignature,
  type AccountDirs,
  type InventoryFiles,
  type InventoryProvider,
  type InventorySourceLabel,
  type InventoryWarning,
  type RawDefinition,
} from "./inventory-sources";
import { discoverAccountDirs } from "./accounts";
import { isManagedBykitServer, type McpSharing } from "./policy";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type InventoryDefinition = {
  /** Name the hub serves under `/mcp/ext/<name>`; unique within one inventory. */
  name: string;
  source: InventorySourceLabel;
  /** Every provider or source that declared this exact launch or endpoint. */
  sources: string[];
  /** Harness-visible names per provider, used to switch inherited servers off. */
  aliases: { provider: InventoryProvider; name: string; scope?: "user" | "project" }[];
  kind: "stdio" | "http";
  transport?: "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  cwd?: string;
  /** Scope of the connection; the published name can come from its global counterpart. */
  profile?: {
    id: string;
    revision: string;
    scope: "project" | "user";
    enabled: boolean;
    /** The owner's process-sharing choice; absent means automatic. */
    sharing?: McpSharing;
    /** Tools the server does not classify and the owner says only read. */
    readTools?: string[];
    /** Set while the provider files no longer match what was adopted. */
    source?: "changed" | "removed";
  };
  overridesGlobal?: boolean;
  managed?: { name: string; scope: "user" | "project"; revision: string; enabled: boolean };
  /** Secret-free pre-registered OAuth client metadata for managed HTTP servers. */
  oauthClient?: {
    clientId: string;
    hasClientSecret?: boolean;
    issuer?: string;
    tokenEndpoint?: string;
  };
};

const REFRESH_MS = 30_000;
const MAX_PROJECT_SNAPSHOTS = 32;

/** Programs that start another program; only these are compared by name instead of by path. */
const LAUNCHERS = new Set([
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "bunx",
  "bun",
  "uvx",
  "uv",
  "pipx",
  "node",
  "deno",
  "python",
  "python3",
  "py",
  "docker",
  "podman",
]);
const PACKAGE_RUNNERS = new Set(["npx", "bunx", "uvx", "pipx"]);
const programName = (command: string) =>
  (command.replaceAll("\\", "/").split("/").pop() ?? command)
    .replace(/\.(cmd|exe|bat|ps1)$/i, "")
    .toLowerCase();

/**
 * The launch two provider files mean when they spell one server differently: a Windows
 * `cmd /c` wrapper, a launcher's path or extension, a package runner's `-y` and an explicit
 * `@latest` do not change which server starts. Used for identity only, never to launch.
 */
export function normalizedLaunch(
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  let rest = [...args];
  if (programName(command) === "cmd") {
    const at = rest.findIndex((arg) => arg.toLowerCase() === "/c");
    if (
      at >= 0 &&
      at + 1 < rest.length &&
      rest.slice(0, at).every((arg) => /^\/[a-z]$/i.test(arg))
    ) {
      command = rest[at + 1]!;
      rest = rest.slice(at + 2);
    }
  }
  const name = programName(command);
  if (!LAUNCHERS.has(name)) return { command, args: rest };
  if (PACKAGE_RUNNERS.has(name)) {
    const first = rest.findIndex((arg) => !arg.startsWith("-"));
    const flags = (first < 0 ? rest : rest.slice(0, first)).filter(
      (arg) => arg !== "-y" && arg !== "--yes",
    );
    const run = first < 0 ? [] : rest.slice(first);
    if (run[0]) run[0] = run[0].replace(/(?<=.)@latest$/, "");
    rest = [...flags, ...run];
  }
  return { command: name, args: rest };
}

/** What a server is, independent of its alias, its provider file and its credentials. */
export function mcpServerIdentity(
  def: Pick<InventoryDefinition, "kind" | "command" | "args" | "url">,
) {
  if (def.kind === "stdio") {
    const launch = normalizedLaunch(def.command ?? "", def.args ?? []);
    return JSON.stringify(["stdio", launch.command, launch.args]);
  }
  const url = def.url && URL.parse(def.url);
  return JSON.stringify(["http", url ? url.origin + url.pathname.replace(/\/+$/, "") : def.url]);
}

export function mcpConnectionSettings(def: InventoryDefinition) {
  const headers = Object.entries(def.headers ?? {}).map(([key, value]) => [
    key.toLowerCase(),
    value,
  ]);
  const env = Object.entries(def.env ?? {}).map(([key, value]) => [
    process.platform === "win32" ? key.toUpperCase() : key,
    value,
  ]);
  return JSON.stringify([mcpServerIdentity(def), def.url, def.cwd, headers.sort(), env.sort()]);
}

function combinedAliases(
  first: InventoryDefinition["aliases"],
  second: InventoryDefinition["aliases"],
) {
  return [
    ...new Map(
      [...first, ...second].map((alias) => [
        JSON.stringify([alias.provider, alias.name, alias.scope]),
        alias,
      ]),
    ).values(),
  ];
}

/** First configured connection wins inside one scope. Never merge account values. */
export function mergeDefinitions(
  raw: RawDefinition[],
  onConflict?: (name: string) => void,
): InventoryDefinition[] {
  const byIdentity = new Map<string, InventoryDefinition>();
  const definitions: InventoryDefinition[] = [];
  const names = new Set<string>();
  for (const def of raw) {
    const identity = mcpServerIdentity(def);
    const alias = { provider: def.provider, name: def.alias };
    const existing = byIdentity.get(identity);
    if (existing) {
      if (!existing.sources.includes(def.source)) existing.sources.push(def.source);
      if (
        mcpConnectionSettings(existing) !==
        mcpConnectionSettings({ ...existing, ...def, env: def.env, headers: def.headers })
      )
        onConflict?.(existing.name);
      existing.aliases = combinedAliases(existing.aliases, [alias]);
      continue;
    }
    // Hub names are URL path segments, so only the safe subset survives.
    const base =
      def.name
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/^[^A-Za-z0-9]+|-+$/g, "")
        .slice(0, 48) || "server";
    const project = def.source.endsWith("-project");
    const suffix = project ? "project" : def.source;
    let name = base;
    if (names.has(name)) name = `${base}-${suffix}`;
    for (let n = 2; names.has(name); n++) name = `${base}-${suffix}-${n}`;
    names.add(name);
    const entry: InventoryDefinition = {
      name,
      source: def.source,
      sources: [def.source],
      aliases: [alias],
      kind: def.kind,
      ...(def.kind === "stdio"
        ? {
            command: def.command,
            args: def.args ?? [],
            env: def.env ?? {},
            ...(def.cwd ? { cwd: def.cwd } : {}),
          }
        : {
            url: def.url,
            ...(def.transport === "sse" ? { transport: "sse" as const } : {}),
            ...(def.headers ? { headers: def.headers } : {}),
          }),
    };
    byIdentity.set(identity, entry);
    definitions.push(entry);
  }
  return definitions;
}

/** Project connections keep the stable global name when they override the same server. */
export function resolveMcpConnections(
  global: InventoryDefinition[],
  project: InventoryDefinition[],
) {
  const remaining = new Map(project.map((def) => [mcpServerIdentity(def), def]));
  const effective = global.map((def) => {
    const identity = mcpServerIdentity(def);
    const local = remaining.get(identity);
    if (!local) return def;
    remaining.delete(identity);
    return {
      ...local,
      name: def.name,
      aliases: combinedAliases(local.aliases, def.aliases),
      sources: [...new Set([...local.sources, ...def.sources])],
      overridesGlobal: true,
    };
  });
  const names = new Set(effective.map((def) => def.name));
  for (const def of remaining.values()) {
    const base = def.name.slice(0, 48);
    let name = def.name;
    if (names.has(name)) name = `${base}-project`;
    for (let n = 2; names.has(name); n++) name = `${base}-project-${n}`;
    names.add(name);
    effective.push({ ...def, name });
  }
  return effective;
}

type Snapshot = {
  signature: string;
  definitions: InventoryDefinition[];
  warnings: InventoryWarning[];
  conflicts: string[];
  checkedAt: number;
};

/** Read-only discovery. Files are re-stat'ed at most every 30 s; nothing is watched.
 * Sources are the default user files plus every provider-account profile, and without a
 * cwd no project sources. A cwd adds that project's files. */
export class McpInventory {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly pending = new Map<string, Promise<Snapshot>>();
  private generation = 0;

  constructor(
    private readonly files: InventoryFiles = inventoryFiles(),
    private readonly now: () => number = Date.now,
    private readonly refreshMs = REFRESH_MS,
    private readonly accountDirs: () => Promise<AccountDirs> = discoverAccountDirs,
  ) {}

  async definitions(cwd?: string): Promise<InventoryDefinition[]> {
    const scanned = await this.scan(cwd);
    return resolveMcpConnections(scanned.global, scanned.project);
  }

  async scan(cwd?: string) {
    const [global, project] = await Promise.all([this.scope(), cwd ? this.scope(cwd) : undefined]);
    return {
      global: global.definitions,
      project: project?.definitions ?? [],
      warnings: [...global.warnings, ...(project?.warnings ?? [])],
      conflicts: [...new Set([...global.conflicts, ...(project?.conflicts ?? [])])],
    };
  }

  private async scope(cwd?: string): Promise<Snapshot> {
    const key = cwd ?? "";
    const snapshot = this.snapshots.get(key);
    if (snapshot && this.now() - snapshot.checkedAt < this.refreshMs) return snapshot;
    // Concurrent sessions share one scan; callers never wait on each other's stat calls.
    let pending = this.pending.get(key);
    if (!pending) {
      const generation = this.generation;
      pending = this.refresh(cwd, generation).finally(() => {
        if (generation === this.generation) this.pending.delete(key);
      });
      this.pending.set(key, pending);
    }
    return pending;
  }

  invalidate(): void {
    this.generation++;
    this.pending.clear();
    this.snapshots.clear();
  }

  recheck(): void {
    for (const snapshot of this.snapshots.values()) snapshot.checkedAt = Number.NEGATIVE_INFINITY;
  }

  /** One codex table-name set per config a session may load: the default config and each
   * account's, each joined with the project config when a cwd is known. */
  async codexNameSets(cwd?: string): Promise<Set<string>[]> {
    const accounts = await this.accounts();
    const project = cwd ? await readCodexTableNames(codexProjectConfig(cwd)) : new Set<string>();
    const configs = [
      this.files.codexConfig,
      ...accounts.codex.map((dir) => join(dir, "config.toml")),
    ];
    return Promise.all(
      configs.map(async (file) => new Set([...(await readCodexTableNames(file)), ...project])),
    );
  }

  private accounts(): Promise<AccountDirs> {
    return this.accountDirs().catch(() => ({ claude: [], codex: [] }));
  }

  private async refresh(cwd: string | undefined, generation: number): Promise<Snapshot> {
    const key = cwd ?? "";
    const accounts = await this.accounts();
    const signature = await statSignature(await inventorySourceFiles(this.files, cwd, accounts));
    const previous = this.snapshots.get(key);
    if (previous && previous.signature === signature) {
      previous.checkedAt = this.now();
      return previous;
    }
    const warnings: InventoryWarning[] = [];
    const warn = (warning: InventoryWarning) => {
      if (!warnings.some((item) => item.path === warning.path && item.reason === warning.reason))
        warnings.push(warning);
    };
    const vars = process.env;
    const home = this.files.additionalHome ?? homedir();
    const extra = additionalProviderFiles(this.files, cwd).map((file) =>
      readAdditionalProviderServers(file, vars, home, cwd, warn),
    );
    let sources: Promise<RawDefinition[]>[];
    if (cwd) {
      const claudeFiles = [
        this.files.claudeConfig,
        ...accounts.claude.map((dir) => join(dir, ".claude.json")),
      ];
      sources = [
        ...claudeFiles.map((file) => readClaudeProjectServers(file, cwd, vars, warn)),
        readProjectMcpJson(cwd, vars, warn),
        ...[this.files.pluginsDir, ...accounts.claude.map((dir) => join(dir, "plugins"))].map(
          (dir) => readPluginServers(dir, vars, warn, cwd),
        ),
        readCodexServers(codexProjectConfig(cwd), vars, "codex-project", warn),
        ...opencodeProjectConfigs(cwd).map((file) =>
          readOpencodeServers(file, vars, "opencode-project", warn),
        ),
        ...extra,
      ];
    } else {
      const opencode = [this.files.opencodeConfig, ...(this.files.additionalOpencodeConfigs ?? [])];
      sources = [
        readClaudeUserServers(this.files.claudeConfig, vars, "claude", warn),
        readPluginServers(this.files.pluginsDir, vars, warn),
        readCodexServers(this.files.codexConfig, vars, "codex", warn),
        ...opencode.flatMap((file) =>
          file ? [readOpencodeServers(file, vars, "opencode", warn)] : [],
        ),
        ...accounts.claude.flatMap((dir) => [
          readClaudeUserServers(join(dir, ".claude.json"), vars, "claude-account", warn),
          readPluginServers(join(dir, "plugins"), vars, warn),
        ]),
        ...accounts.codex.map((dir) =>
          readCodexServers(join(dir, "config.toml"), vars, "codex-account", warn),
        ),
        ...extra,
        ...(accounts.grok ?? []).map(async (dir) => {
          const defs = await readAdditionalProviderServers(
            { provider: "grok", path: join(dir, "config.toml") },
            vars,
            home,
            undefined,
            warn,
          );
          return defs.map((def) => ({ ...def, source: "grok-account" as const }));
        }),
      ];
    }
    const conflicts = new Set<string>();
    const raw = (await Promise.all(sources))
      .flat()
      .filter((def) => !isManagedBykitServer(def))
      .map((def) =>
        def.kind === "stdio" && (cwd || def.cwd)
          ? { ...def, cwd: resolve(cwd ?? home, def.cwd ?? ".") }
          : def,
      );
    const scanned = {
      signature,
      definitions: mergeDefinitions(raw, (name) => conflicts.add(name)),
      warnings,
      conflicts: [...conflicts],
      checkedAt: this.now(),
    };
    if (generation !== this.generation) return scanned;
    if (!previous && this.snapshots.size > MAX_PROJECT_SNAPSHOTS && cwd) {
      const oldest = [...this.snapshots.keys()].find(Boolean);
      if (oldest) this.snapshots.delete(oldest);
    }
    this.snapshots.set(key, scanned);
    return scanned;
  }
}
