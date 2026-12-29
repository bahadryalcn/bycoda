import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { ManagedMcpServers } from "./managed-servers";
import { osSecretValues, type SecretValueStore } from "../../secrets/secret-store";
import { McpOAuth, type OAuthServerRef } from "./oauth/manager";
import { measure } from "../../diagnostics/perf-metrics";
import { HubCacheStore, type HubCache } from "./cache";
import { McpChild, REQUEST_TIMEOUT_MS, STOP_GRACE_MS } from "./child";
import {
  McpInventory,
  mcpConnectionSettings,
  mcpServerIdentity,
  resolveMcpConnections,
  type InventoryDefinition,
} from "./inventory";
import { AdoptedMcpServers } from "./adopted-servers";
import { readLoadingPolicy, type McpLoadingPolicy } from "./load-policy";
import {
  effectiveSharing,
  hubIdleMs,
  isLegacyControlClient,
  MCP_SHARING,
  readToolNames,
  type McpSharing,
} from "./policy";
import {
  osProjectMcpCredentialValues,
  partitionImportCredentials,
  projectMcpAccount,
  ProjectMcpCredentials,
} from "./project-credentials";
import { HubMemoryWatch } from "./rss";
import {
  inventoryFiles,
  placeholdersResolve,
  sameProjectPath,
  type AccountDirs,
  type InventoryFiles,
} from "./inventory-sources";
import { HubCapacity } from "./capacity";
import { formatPublication, isProjectScopedDefinition } from "./publication";

type Rpc = Record<string, any>;

/** The describe call is on the session spawn path; the web side re-fetches a hub-less answer. */
export const EXTERNAL_MCP_WAIT_MS = 1_000;
/** A served publication is refreshed in the background once it is this old. */
export const PUBLICATION_REFRESH_MS = 30_000;
/** Old listing caches are cleared this long after the Host starts serving. */
export const CACHE_PRUNE_DELAY_MS = 60_000;

export type HubOptions = {
  /** Host data directory; caches live in `<dataDir>/mcp-hub/`. */
  dataDir: string;
  /** Test seam. Defaults to read-only discovery of the user's global MCP definitions. */
  inventory?: (cwd?: string) => Promise<InventoryDefinition[]>;
  /** Resolves a session's project to its folder, for project-scoped servers. */
  projectCwd?: (projectId: string) => Promise<string | undefined>;
  now?: () => number;
  maxChildren?: number;
  /** Longest a start waits for a slot at `maxChildren`. Defaults to `CAPACITY_WAIT_MS` (capacity.ts). */
  capacityWaitMs?: number;
  /** Handshake time after which a starting child may be evicted. Defaults to `STARTUP_GRACE_MS` (capacity.ts). */
  startupGraceMs?: number;
  idleMs?: Partial<Record<McpSharing, number>>;
  requestTimeoutMs?: number;
  stopGraceMs?: number;
  /** A child whose process tree is over this memory (private bytes on Windows, proportional set on
   * Linux, resident set on macOS) on two consecutive samples is stopped. Defaults to
   * `MEMORY_LIMIT_BYTES` (rss.ts). */
  memoryLimitBytes?: number;
  /** Test seam. Defaults to `RSS_SAMPLE_MS` (rss.ts). */
  rssSampleMs?: number;
  /** Test seam: process-tree bytes by launcher pid. Defaults to one OS process-table query
   * through `readTreeRssBytes` (rss.ts). */
  readRss?: (pids: number[]) => Promise<Map<number, number>>;
  /** User config files; defaults to the host user's own Claude and Codex files. */
  files?: InventoryFiles;
  /** Provider-account profile dirs; defaults to discovery on this Host. */
  accountDirs?: () => Promise<AccountDirs>;
  /** Longest `externalMcp` waits for discovery before answering without the hub. */
  externalMcpWaitMs?: number;
  /** Test seam. Defaults to `<dataDir>/mcp-hub/loading.json`. */
  policy?: () => Promise<McpLoadingPolicy>;
  /** Test seam. Defaults to Host-held OAuth backed by the encrypted secrets vault. */
  oauth?: McpOAuth;
  projectCredentialValues?: SecretValueStore;
  adoptedValues?: SecretValueStore;
};

/** Longest an on-demand client request waits before giving up; callers may pass less. */
export const CLIENT_DEADLINE_MS = 110_000;

/** What a cached server answered at its last real start. */
export type HubPeek = {
  serverInfo?: { name?: string; version?: string };
  instructions?: string;
  tools: unknown[];
  resources?: unknown[];
  resourceTemplates?: unknown[];
  prompts?: unknown[];
};

const memoryValues = (): SecretValueStore => {
  const values = new Map<string, string>();
  return {
    get: async (ref) => values.get(ref),
    set: async (ref, value) => {
      values.set(ref, value);
    },
    delete: async (ref) => {
      values.delete(ref);
    },
  };
};

/** `null` clears the owner's choice and returns the connection to automatic sharing. */
const isSharingChoice = (value: unknown): value is McpSharing | null | undefined =>
  value === null || value === undefined || MCP_SHARING.includes(value as McpSharing);

/** How this connection's process is shared: the owner's choice, otherwise automatic. */
export const sharingOf = (def: InventoryDefinition): McpSharing =>
  effectiveSharing(def.name, { ...def, sharing: def.profile?.sharing });

/** Hosts inherited stdio MCP servers behind `/mcp/ext/<name>`, one child per (name, scope). */
export class McpHub {
  private readonly children = new Map<string, McpChild>();
  /** Probe children released from `children` whose launchers have not exited yet. */
  private readonly released = new Set<McpChild>();
  private closing = false;
  private readonly cacheStore: HubCacheStore;
  private readonly cacheMemo = new Map<string, Promise<HubCache | undefined>>();
  private readonly now: () => number;
  private readonly capacity: HubCapacity;
  private readonly codexSets: (cwd?: string) => Promise<Set<string>[]>;
  private readonly refreshInventory: () => void;
  readonly recheckInventory: () => void;
  private readonly projectCredentials: ProjectMcpCredentials;
  private readonly managed: ManagedMcpServers;
  private readonly adopted: AdoptedMcpServers;
  private readonly scan: McpInventory["scan"];
  private readonly connectionResets = new Set<() => void>();
  private readonly memory: HubMemoryWatch;

  constructor(private readonly options: HubOptions) {
    this.cacheStore = new HubCacheStore(options.dataDir);
    this.now = options.now ?? Date.now;
    this.capacity = new HubCapacity(this.children, options, this.now);
    this.memory = new HubMemoryWatch(this.children, options, this.now);
    const discovered = new McpInventory(
      options.files ?? inventoryFiles(),
      Date.now,
      undefined,
      options.accountDirs,
    );
    this.scan = (cwd) => discovered.scan(cwd);
    const credentialValues =
      options.projectCredentialValues ?? osProjectMcpCredentialValues(options.dataDir);
    const vaultValues =
      options.adoptedValues ?? (options.files ? memoryValues() : credentialValues);
    this.managed = new ManagedMcpServers(join(options.dataDir, "mcp-hub", "servers"), vaultValues);
    // Fixture config files never reach the OS vault unless a test names its own store.
    this.adopted = new AdoptedMcpServers(vaultValues);
    this.codexSets = (cwd) => discovered.codexNameSets(cwd);
    this.refreshInventory = () => discovered.invalidate();
    this.recheckInventory = () => discovered.recheck();
    this.projectCredentials = new ProjectMcpCredentials(credentialValues);
  }

  private oauthManager?: McpOAuth;

  /** Host-held OAuth for http servers; created on first use so no vault is touched before. */
  get oauth(): McpOAuth {
    this.oauthManager ??=
      this.options.oauth ??
      new McpOAuth({
        dataDir: this.options.dataDir,
        values: osSecretValues(
          join(this.options.dataDir, "mcp-hub", "oauth"),
          `mcp-oauth-${createHash("sha256").update(this.options.dataDir).digest("hex").slice(0, 12)}`,
        ),
        onChange: () => this.resetPublications(),
      });
    return this.oauthManager;
  }

  /** Bearer header for an http server the owner signed into; undefined otherwise. */
  async httpAuth(server: OAuthServerRef): Promise<Record<string, string> | undefined> {
    return await this.oauth.httpAuth(await this.oauthRuntimeRef(server));
  }

  async rejectHttpAuth(server: OAuthServerRef, authorization: string): Promise<void> {
    await this.oauth.rejectHttpAuth(await this.oauthRuntimeRef(server), authorization);
  }

  async oauthStatus(server: OAuthServerRef) {
    return (await this.oauth.status([server]))[0]?.state;
  }

  /** A signed-in http server is hub-hosted for loading purposes. */
  async oauthSignedIn(server: OAuthServerRef): Promise<boolean> {
    return await this.oauth.signedIn(await this.oauthRuntimeRef(server));
  }

  oauthServerRef(
    def: Pick<InventoryDefinition, "name" | "url" | "profile" | "oauthClient">,
    cwd?: string,
  ): OAuthServerRef {
    return {
      name: def.name,
      url: def.url!,
      ...(def.profile ? { connectionId: def.profile.id } : {}),
      ...(def.oauthClient ? { oauthClient: def.oauthClient } : {}),
      ...(cwd
        ? { account: projectMcpAccount(cwd), inheritOwner: def.profile?.scope !== "project" }
        : {}),
    };
  }

  /** Same as `oauthServerRef`, with any vault-stored client secret materialized for Host OAuth calls. */
  async oauthServerRefWithSecrets(
    def: Pick<InventoryDefinition, "name" | "url" | "profile" | "oauthClient">,
    cwd?: string,
  ): Promise<OAuthServerRef> {
    const base = this.oauthServerRef(def, cwd);
    if (!def.oauthClient?.hasClientSecret || !def.profile?.id) return base;
    const clientSecret = await this.managed.clientSecret(def.profile.id);
    if (!clientSecret) return base;
    return {
      ...base,
      oauthClient: { ...def.oauthClient, clientSecret },
    };
  }

  private async oauthRuntimeRef(server: OAuthServerRef): Promise<OAuthServerRef> {
    if (!server.account || !server.inheritOwner || (await this.oauth.hasAccountState(server)))
      return server;
    return { ...server, account: undefined, inheritOwner: undefined };
  }

  async oauthProjectScoped(def: InventoryDefinition, cwd?: string): Promise<boolean> {
    return (
      !!cwd &&
      def.kind === "http" &&
      (await this.oauth.hasAccountState(this.oauthServerRef(def, cwd)))
    );
  }

  async inventory(cwd?: string, includeDisabled = false): Promise<InventoryDefinition[]> {
    const [imports, global, project] = await Promise.all([
      this.discovered(cwd),
      this.managed.list(),
      cwd ? this.managed.list(cwd) : [],
    ]);
    // A server added in bycoda replaces the provider-file connection for the same server.
    const scoped = (
      scope: "user" | "project",
      discovered: InventoryDefinition[],
      entries: typeof global,
    ) => {
      const managed = entries.map((item): InventoryDefinition => {
        const from = scope === "project" ? "bycoda-project" : "bycoda";
        return {
          name: `bycoda-${item.name}-${item.id.replaceAll("-", "").slice(0, 12)}`,
          kind: "url" in item.config ? "http" : "stdio",
          source: from,
          sources: [from],
          aliases: [],
          managed: { name: item.name, scope, revision: item.revision, enabled: item.enabled },
          profile: {
            id: item.id,
            revision: item.revision,
            scope,
            enabled: item.enabled,
            ...(item.sharing ? { sharing: item.sharing } : {}),
            ...(item.readTools ? { readTools: item.readTools } : {}),
          },
          ...("url" in item.config
            ? {
                url: item.config.url,
                ...(item.config.type === "sse" ? { transport: "sse" as const } : {}),
                ...(item.config.oauth ? { oauthClient: item.config.oauth } : {}),
              }
            : {
                command: item.config.command,
                args: item.config.args,
                ...(item.config.cwd
                  ? { cwd: item.config.cwd }
                  : scope === "project"
                    ? { cwd }
                    : {}),
              }),
        };
      });
      const connections = [...discovered];
      for (const def of managed) {
        const identity = mcpServerIdentity(def);
        const at = connections.findIndex((item) => mcpServerIdentity(item) === identity);
        const inherited = connections[at];
        if (!inherited) connections.push(def);
        else
          connections[at] = {
            ...def,
            name: inherited.name,
            aliases: inherited.aliases,
            sources: [...def.sources, ...inherited.sources],
          };
      }
      return connections;
    };
    const connections = resolveMcpConnections(
      scoped("user", imports.global, global),
      scoped("project", imports.project, project),
    ).filter((def) => includeDisabled || def.profile?.enabled !== false);
    // Only a provider connection adopted into the user registry can inherit its
    // old name-bound login. Never attach it to a replacement or project server.
    const adopted = connections.filter(
      (def) =>
        def.kind === "http" &&
        def.url &&
        def.profile?.scope === "user" &&
        !def.managed &&
        !def.oauthClient &&
        !def.profile.source &&
        def.profile.enabled,
    );
    if (adopted.length) {
      const unavailable = await this.oauth.adoptSignIns(
        adopted.flatMap((def) => [
          this.oauthServerRef(def),
          ...(cwd ? [this.oauthServerRef(def, cwd)] : []),
        ]),
      );
      if (unavailable.size)
        return connections.filter((def) => !def.profile || !unavailable.has(def.profile.id));
    }
    return connections;
  }

  /** Provider-file connections per scope, adopted into the Hub registry. */
  private async discovered(cwd?: string) {
    if (this.options.inventory)
      return { global: await this.options.inventory(cwd), project: [] as InventoryDefinition[] };
    const scanned = await this.scan(cwd);
    const [global, project] = await Promise.all([
      this.adopted.adopt(undefined, scanned.global),
      cwd ? this.adopted.adopt(cwd, scanned.project) : [],
    ]);
    return { global, project };
  }

  async discoveryStatus(cwd?: string) {
    if (this.options.inventory) return;
    const [{ warnings, conflicts }, definitions] = await Promise.all([
      this.scan(cwd),
      this.inventory(cwd, true),
    ]);
    const drifted = (state: "changed" | "removed") =>
      definitions.filter((def) => def.profile?.source === state).map((def) => def.name);
    return { warnings, conflicts, changed: drifted("changed"), removed: drifted("removed") };
  }

  async manageServer(
    input: Record<string, unknown>,
    cwd: string | undefined,
    authorize: () => Promise<void>,
  ) {
    if (input.action === "import") {
      return await this.importDiscoveredServer(input, cwd, authorize);
    }
    const adopted = await this.manageAdopted(input, cwd, authorize);
    if (adopted) {
      this.refreshConfiguration();
      return adopted;
    }
    const result = await this.managed.call(input, cwd, authorize);
    if (input.action !== "get") this.refreshConfiguration();
    return result;
  }

  /** One-click import of a discovered provider-file server into Bycoda's managed Hub registry. */
  private async importDiscoveredServer(
    input: Record<string, unknown>,
    cwd: string | undefined,
    authorize: () => Promise<void>,
  ) {
    const targetName = typeof input.name === "string" ? input.name.trim() : "";
    if (!targetName) throw new Error("Invalid Hub server configuration.");
    const defs = await this.inventory(cwd, true);
    const def = defs.find((item) => item.name === targetName);
    if (!def) throw new Error("Unknown MCP server in this scope.");
    if (def.managed) throw new Error("This MCP server is already managed by bycoda.");
    const existing = await this.managed.list(cwd);
    const used = new Set(existing.map((item) => item.name));
    const cleaned = targetName.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
    const base = (cleaned || "server").slice(0, 34);
    let candidate = base;
    for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
    const warnings: {
      setting: "header" | "env" | "cwd";
      name?: string;
      reason:
        | "templated"
        | "empty"
        | "reserved"
        | "invalid"
        | "storageFailed"
        | "insecureEndpoint"
        | "unsupportedCwd";
    }[] = [];
    let customCwd: string | undefined;
    if (def.kind === "stdio" && def.cwd) {
      const trimmedCwd = def.cwd.trim();
      const matchesScopeCwd = Boolean(cwd && sameProjectPath(trimmedCwd, cwd));
      if (!matchesScopeCwd) {
        if (
          trimmedCwd.length > 0 &&
          trimmedCwd.length <= 4096 &&
          isAbsolute(trimmedCwd) &&
          !["\0", "\r", "\n"].some((ch) => trimmedCwd.includes(ch))
        ) {
          customCwd = trimmedCwd;
        } else {
          warnings.push({ setting: "cwd", reason: "unsupportedCwd" });
        }
      }
    }
    const config =
      def.kind === "http"
        ? { type: (def.transport ?? "http") as "http" | "sse", url: def.url! }
        : {
            type: "stdio" as const,
            command: def.command!,
            ...(def.args?.length ? { args: def.args } : {}),
            ...(customCwd ? { cwd: customCwd } : {}),
          };
    const saved = (await this.managed.call(
      { action: "add", name: candidate, config },
      cwd,
      authorize,
    )) as { name: string; id: string; revision: string; config: unknown };
    this.refreshConfiguration();
    const after = await this.inventory(cwd, true);
    const effective = after.find((item) => item.profile?.id === saved.id);
    // Preserve static headers/env from the discovered definition inside the encrypted Host vault.
    let credentialsSaved = false;
    let needsCredentials = false;
    const rawValues = def.kind === "http" ? def.headers : def.env;
    const settingKind = def.kind === "http" ? "header" : "env";
    if (rawValues && Object.keys(rawValues).length > 0) {
      const { storable, skipped } = partitionImportCredentials(def.kind, rawValues, def.url);
      for (const item of skipped) {
        warnings.push({
          setting: settingKind,
          ...(item.name ? { name: item.name } : {}),
          reason: item.reason,
        });
        if (item.reason === "templated" || item.reason === "empty") needsCredentials = true;
      }
      const storableKeys = Object.keys(storable);
      if (storableKeys.length > 0) {
        if (!effective) {
          for (const key of storableKeys)
            warnings.push({ setting: settingKind, name: key, reason: "storageFailed" });
          needsCredentials = true;
        } else {
          try {
            await this.projectCredentials.set(cwd, effective, storable);
            credentialsSaved = true;
            this.resetPublications();
          } catch {
            // Non-storable or vault errors stay out of the vault; report safe names so the owner can finish setup.
            for (const key of storableKeys)
              warnings.push({ setting: settingKind, name: key, reason: "storageFailed" });
            needsCredentials = true;
          }
        }
      }
    }
    const hubName = effective?.name ?? saved.name;
    const hasCredentials =
      credentialsSaved || Boolean(effective && (await this.projectCredentialsFor(cwd, effective)));
    const signedIn =
      def.kind === "http" && effective
        ? await this.oauthSignedIn(this.oauthServerRef(effective, cwd))
        : false;
    return {
      ...saved,
      hubName,
      kind: def.kind,
      needsSignIn: def.kind === "http" && !hasCredentials && !signedIn && !needsCredentials,
      ...(needsCredentials ? { needsCredentials: true } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Edits one adopted connection by id; undefined when the request addresses an added server. */
  private async manageAdopted(
    input: Record<string, unknown>,
    cwd: string | undefined,
    authorize: () => Promise<void>,
  ) {
    const { action, name, revision } = input;
    if (this.options.inventory || typeof name !== "string" || typeof revision !== "string")
      return undefined;
    if (action === "setEnabled" && typeof input.enabled === "boolean")
      return await this.adopted.setEnabled(cwd, name, revision, input.enabled, authorize);
    if (action === "setSharing" && isSharingChoice(input.sharing))
      return await this.adopted.setSharing(
        cwd,
        name,
        revision,
        input.sharing ?? undefined,
        authorize,
      );
    const readTools = action === "setReadTools" ? readToolNames(input.readTools) : undefined;
    if (readTools)
      return await this.adopted.setReadTools(cwd, name, revision, readTools, authorize);
    if (action !== "reimport" && action !== "remove") return undefined;
    const scanned = await this.scan(cwd);
    const declared = cwd ? scanned.project : scanned.global;
    return action === "reimport"
      ? await this.adopted.reimport(cwd, name, revision, declared, authorize)
      : await this.adopted.remove(cwd, name, revision, declared, authorize);
  }

  ownCredentialsFor(cwd: string | undefined, definition: InventoryDefinition) {
    return cwd || definition.profile?.scope === "user" || definition.managed?.scope === "user"
      ? this.projectCredentials.get(cwd, definition)
      : Promise.resolve(undefined);
  }

  async projectCredentialsFor(cwd: string | undefined, definition: InventoryDefinition) {
    const own = await this.ownCredentialsFor(cwd, definition);
    return (
      own ??
      (cwd &&
      (definition.profile?.scope === "user" || definition.managed?.scope === "user") &&
      !(await this.oauthProjectScoped(definition, cwd))
        ? await this.ownCredentialsFor(undefined, definition)
        : undefined)
    );
  }

  private async credentialTarget(cwd: string | undefined, name: string) {
    const definition = (await this.inventory(cwd)).find((item) => item.name === name);
    if (
      !definition ||
      (!cwd && (definition.profile?.scope ?? definition.managed?.scope) !== "user")
    )
      throw new Error("Unknown MCP server in this scope.");
    return definition;
  }

  async projectCredentialStatus(cwd: string | undefined, name: string) {
    const definition = await this.credentialTarget(cwd, name);
    return {
      kind: definition.kind,
      configured: !!(await this.projectCredentials.get(cwd, definition)),
    };
  }

  async setProjectCredentials(
    cwd: string | undefined,
    name: string,
    values: unknown,
    options?: { merge?: boolean },
  ) {
    const definition = await this.credentialTarget(cwd, name);
    await this.projectCredentials.set(cwd, definition, values, options);
    this.resetPublications();
    return { kind: definition.kind, configured: true };
  }

  async clearProjectCredentials(cwd: string | undefined, name: string) {
    const definition = await this.credentialTarget(cwd, name);
    await this.projectCredentials.clear(cwd, definition);
    this.resetPublications();
    return { kind: definition.kind, configured: false };
  }

  /** The connection the Hub serves under `/mcp/ext/<name>`, when it can reach it itself. */
  async hosted(name: string, cwd?: string): Promise<InventoryDefinition | undefined> {
    const def = (await this.inventory(cwd)).find((item) => item.name === name);
    return def && !isLegacyControlClient(def) && (await this.hubConnects(def, cwd))
      ? def
      : undefined;
  }

  /** Returns the response for a request, or undefined for a notification. */
  async serve(
    name: string,
    scopeKey: string,
    message: Rpc,
    cwd?: string,
    signal?: AbortSignal,
    live = false,
    onDispatch?: () => void,
  ): Promise<Rpc | undefined> {
    return await measure("mcp.ext.request", async () => {
      if (this.closing) throw new Error("MCP hub is shutting down.");
      const definition = (await this.inventory(cwd)).find(
        (def) => def.name === name && def.kind === "stdio" && !isLegacyControlClient(def),
      );
      if (!definition) throw new Error("Unknown MCP server.");
      this.capacity.prune();
      const credential = await this.projectCredentialsFor(cwd, definition);
      if (this.closing || signal?.aborted) throw new Error("MCP hub request cancelled.");
      const mode = sharingOf(definition);
      const launchCwd = effectiveLaunchCwd(definition, cwd);
      // A connection test (`live`) never joins a running process.
      const scope = live
        ? scopeKey
        : mode === "shared"
          ? "shared"
          : mode === "project" && cwd
            ? `project:${projectMcpAccount(cwd)}`
            : scopeKey;
      // Launch identity keeps same-named project servers from different folders apart.
      const launch = launchKey(definition, credential?.revision, launchCwd);
      const key = `${name}\0${launch}\0${scope}`;
      const cacheKey = cacheKeyFor(definition, credential?.revision, cwd);
      let child = this.children.get(key);
      if (!child) {
        child = new McpChild({
          definition,
          projectEnv: credential?.values,
          scopeKey: scope,
          // Only a process shared across projects runs outside the session's project folder.
          cwd: launchCwd,
          idleMs: this.options.idleMs?.[mode] ?? hubIdleMs(mode),
          requestTimeoutMs: this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
          stopGraceMs: this.options.stopGraceMs ?? STOP_GRACE_MS,
          now: this.now,
          loadCache: () => this.loadCache(cacheKey),
          saveCache: async (cache) =>
            this.saveCache(cacheKey, await this.redactDiscovery(cwd, cache)),
          beforeStart: (starting, waitSignal) => this.capacity.reserve(starting, waitSignal),
          onCapacityChange: () => this.capacity.wake(),
          onSpawn: () => this.memory.watch(),
        });
        this.children.set(key, child);
      }
      return await child.handle(message, signal, live, onDispatch);
    });
  }

  /** Cached initialize and tools/list for a hub-hosted server. Never starts a process. */
  async peek(name: string, cwd?: string): Promise<HubPeek | undefined> {
    const definition = (await this.inventory(cwd)).find(
      (def) => def.name === name && def.kind === "stdio",
    );
    if (!definition) return undefined;
    const credential = await this.projectCredentialsFor(cwd, definition);
    const cache = await this.loadCache(cacheKeyFor(definition, credential?.revision, cwd));
    if (!cache) return undefined;
    const init = cache.initialize as {
      serverInfo?: HubPeek["serverInfo"];
      instructions?: unknown;
    };
    const lists = (cache.lists ?? {}) as Record<string, Record<string, unknown> | undefined>;
    const resources = Array.isArray(lists["resources/list"]?.resources)
      ? (lists["resources/list"]!.resources as unknown[])
      : undefined;
    const resourceTemplates = Array.isArray(lists["resources/templates/list"]?.resourceTemplates)
      ? (lists["resources/templates/list"]!.resourceTemplates as unknown[])
      : undefined;
    const prompts = Array.isArray(lists["prompts/list"]?.prompts)
      ? (lists["prompts/list"]!.prompts as unknown[])
      : undefined;
    return {
      serverInfo: init.serverInfo,
      ...(typeof init.instructions === "string" ? { instructions: init.instructions } : {}),
      tools: cache.tools,
      ...(resources ? { resources } : {}),
      ...(resourceTemplates ? { resourceTemplates } : {}),
      ...(prompts ? { prompts } : {}),
    };
  }

  /** `serve` with a hard deadline and optional cancellation; resolves to a JSON-RPC error when
   * the deadline passes or `signal` aborts. A late reply is dropped. */
  async request(
    name: string,
    scopeKey: string,
    message: Rpc,
    cwd?: string,
    deadlineMs: number = CLIENT_DEADLINE_MS,
    live = false,
    signal?: AbortSignal,
    onDispatch?: () => void,
  ): Promise<Rpc | undefined> {
    if (signal?.aborted) {
      return {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code: -32800, message: `${name} MCP request cancelled.` },
      };
    }
    let timer: NodeJS.Timeout | undefined;
    // Cancels slot wait, start or an in-flight request once the caller cancels or times out.
    const cancel = new AbortController();
    let onAbort: (() => void) | undefined;
    const late = new Promise<Rpc>((resolve) => {
      timer = setTimeout(
        () => {
          cancel.abort();
          resolve({
            jsonrpc: "2.0",
            id: message.id ?? null,
            error: { code: -32001, message: `${name} MCP timed out.` },
          });
        },
        Math.max(1, Math.min(deadlineMs, CLIENT_DEADLINE_MS)),
      );
      if (signal) {
        onAbort = () => {
          cancel.abort(signal.reason);
          resolve({
            jsonrpc: "2.0",
            id: message.id ?? null,
            error: { code: -32800, message: `${name} MCP request cancelled.` },
          });
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
    try {
      const served = this.serve(name, scopeKey, message, cwd, cancel.signal, live, onDispatch);
      // Avoid an unhandled rejection if `late` wins the race and `serve` rejects afterwards.
      void served.catch(() => undefined);
      return await Promise.race([served, late]);
    } finally {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      cancel.abort();
    }
  }

  /** Host data directory; owner RPCs persist the loading policy under it. */
  get dataDir(): string {
    return this.options.dataDir;
  }

  onConnectionReset(reset: () => void): void {
    this.connectionResets.add(reset);
  }

  /** Release the isolated child created for an owner connection check. Shared children stay warm. */
  releaseProbe(scopeKey: string): void {
    for (const [key, child] of this.children) {
      if (child.scopeKey !== scopeKey) continue;
      child.retire();
      this.children.delete(key);
      // Out of the map but maybe still in its stop grace period, which shutdown must wait for.
      this.released.add(child);
      const settled = () => this.released.delete(child);
      void child.stopped().then(settled, settled);
    }
  }

  async loadingPolicy(): Promise<McpLoadingPolicy> {
    return await (this.options.policy?.() ?? readLoadingPolicy(this.options.dataDir));
  }

  /** Drops cached publications so the next launch sees a changed loading policy. */
  resetPublications(): void {
    for (const reset of this.connectionResets) reset();
    this.generation++;
    this.publications.clear();
    this.userPublications.clear();
    this.publishing.clear();
    if (this.warmOrigin && !this.closing) {
      const origin = this.warmOrigin;
      // oxlint-disable-next-line bycoda/handled-background-promise -- refreshPublication swallows its own failures
      void this.refreshPublication([origin, ""].join("\n"), origin, undefined);
    }
  }

  refreshConfiguration(): void {
    this.refreshInventory();
    this.resetPublications();
  }

  configurationGeneration(): number {
    return this.generation;
  }

  private loadCache(name: string): Promise<HubCache | undefined> {
    let memo = this.cacheMemo.get(name);
    if (!memo) {
      memo = this.cacheStore.read(name);
      this.cacheMemo.set(name, memo);
    }
    return memo;
  }

  private async saveCache(name: string, cache: HubCache): Promise<void> {
    this.cacheMemo.set(name, Promise.resolve(cache));
    await this.cacheStore.write(name, cache).catch(() => undefined);
  }

  private discoveryRedactor?: <T>(cwd: string, value: T) => Promise<T>;

  setDiscoveryRedactor(redact: <T>(cwd: string, value: T) => Promise<T>) {
    this.discoveryRedactor = redact;
  }

  async redactDiscovery<T>(cwd: string | undefined, value: T): Promise<T> {
    return cwd && this.discoveryRedactor ? await this.discoveryRedactor(cwd, value) : value;
  }

  /** The per-child memory limit and the children stopped for staying over it; each restarts on
   * its next call. Secret-free, so the owner's inventory can show it. */
  memoryReport() {
    return {
      memoryLimitBytes: this.memory.limitBytes,
      memoryStops: this.memory.stops().map(({ child, rssBytes, at }) => ({
        name: child.name,
        scope: child.scopeKind,
        rssBytes,
        at,
      })),
    };
  }

  /** Resident memory is the memory watch's last sample of each child's process tree (one OS
   * query per 10 s while a child runs), so reading status never waits on the OS. */
  async status() {
    const running = [...this.children.values()].filter((child) => child.proc);
    const definitions = await this.inventory();
    return {
      cap: this.capacity.maxChildren,
      running: running.length,
      children: running.map((child) => {
        const pid = child.proc?.pid;
        return {
          name: child.name,
          scope: child.scopeKind,
          pid,
          rssBytes: this.memory.rssOf(pid),
          pending: child.pendingCount,
          startedAt: child.startedAt ?? null,
        };
      }),
      rssSampledAt: this.memory.sampledAt || null,
      memoryMetric:
        process.platform === "win32"
          ? "privateBytes"
          : process.platform === "linux"
            ? "pssOrRss"
            : "rss",
      ...this.memoryReport(),
      inventory: {
        servers: definitions.length,
        stdio: definitions.filter((def) => def.kind === "stdio").length,
        http: definitions.filter((def) => def.kind === "http").length,
        unshared: definitions.filter((def) => def.kind === "stdio" && sharingOf(def) !== "shared")
          .length,
      },
    };
  }

  /**
   * Whether the Hub itself can reach this connection. An http server with no credentials here
   * may still rely on a provider's own sign-in, which the Hub cannot use, so it stays with that
   * provider until the owner signs in or saves credentials in the Hub.
   */
  async hubConnects(def: InventoryDefinition, cwd?: string): Promise<boolean> {
    if (def.kind === "stdio" || def.managed) return true;
    // Headers the Host environment cannot fill would reach the server empty.
    const headers = Object.values(def.headers ?? {});
    if (headers.length && headers.every((value) => placeholdersResolve(value, process.env)))
      return true;
    const parsedUrl = def.url ? URL.parse(def.url) : null;
    if (
      headers.length === 0 &&
      parsedUrl &&
      (parsedUrl.hostname === "127.0.0.1" ||
        parsedUrl.hostname === "localhost" ||
        parsedUrl.hostname === "[::1]")
    )
      return true;
    if (await this.projectCredentialsFor(cwd, def)) return true;
    // A project's own sign-in or sign-out keeps the connection here: it must never fall back to
    // a provider's copy of the owner's account.
    if (await this.oauthProjectScoped(def, cwd)) return true;
    return await this.oauthSignedIn(this.oauthServerRef(def, cwd));
  }

  /** What the app publishes to the harness. Launch details and credentials never leave the host. */
  async publication(endpoint: string, cwd?: string) {
    return (await this.publicationSnapshot(endpoint, cwd)).value;
  }

  private async publicationSnapshot(endpoint: string, cwd?: string) {
    // Every `[mcp_servers.*]` table, including disabled ones, is a name Codex already owns.
    // A session's account is not known here, so each candidate config is considered.
    const codexSets = await this.codexSets(cwd);
    const codexNames = new Set(codexSets.flatMap((set) => [...set]));
    const policy = await this.loadingPolicy();
    const connections = await Promise.all(
      (await this.inventory(cwd, true)).map(async (def) => {
        const credential = await this.projectCredentialsFor(cwd, def);
        return {
          def,
          enabled: def.profile?.enabled !== false,
          hosted: await this.hubConnects(def, cwd),
          // A project's own account must never fall back to a provider's global copy.
          projectAccount:
            !!cwd && (credential?.scope === "project" || (await this.oauthProjectScoped(def, cwd))),
        };
      }),
    );
    const value = formatPublication(
      this.generation,
      endpoint,
      connections,
      codexSets,
      codexNames,
      policy,
    );
    if (!cwd) return { value, userScope: value };
    const userConnections = await Promise.all(
      connections
        .filter(({ def }) => !isProjectScopedDefinition(def))
        .map(async ({ def, enabled, hosted, projectAccount }) => {
          const userSources = def.sources.filter((source) => !source.endsWith("-project"));
          return {
            def: {
              ...def,
              sources: userSources.length ? userSources : def.sources,
              aliases: def.aliases.filter((alias) => alias.scope !== "project"),
            },
            enabled,
            hosted: projectAccount ? await this.hubConnects(def, undefined) : hosted,
            projectAccount: false,
          };
        }),
    );
    const userScope = formatPublication(
      this.generation,
      endpoint,
      userConnections,
      codexSets,
      codexNames,
      policy,
    );
    return { value, userScope };
  }

  /** Published hub fragments by relay origin and project, refreshed off the request path. */
  private readonly publications = new Map<string, { value: unknown; at: number }>();
  /** Latest user-scope publication per relay origin, used as an instant fallback for cold projects. */
  private readonly userPublications = new Map<
    string,
    { value: unknown; at: number; exact: boolean }
  >();
  private readonly publishing = new Map<string, Promise<unknown>>();
  private warmOrigin?: string;
  private generation = 0;

  private refreshPublication(key: string, origin: string, cwd: string | undefined) {
    let pending = this.publishing.get(key);
    if (!pending) {
      const generation = this.generation;
      pending = this.publicationSnapshot(origin, cwd)
        .then(({ value, userScope }) => {
          if (generation === this.generation) {
            const at = this.now();
            this.publications.set(key, { value, at });
            const existingUser = this.userPublications.get(origin);
            if (!cwd || !existingUser?.exact) {
              this.userPublications.set(origin, { value: userScope, at, exact: !cwd });
            }
          }
          return value;
        })
        .catch(() => undefined)
        .finally(() => {
          if (generation === this.generation) this.publishing.delete(key);
        });
      this.publishing.set(key, pending);
    }
    return pending;
  }

  /** Conversation bridge fragment; the relay origin is the endpoint the harness can reach.
   * The describe call sits on the session spawn path and is cut off by the desktop after
   * about two seconds, so a known publication is answered at once (and refreshed in the
   * background when older than the inventory's 30 s re-stat window); a cold project on a
   * known origin immediately receives the latest user-scope publication while its own
   * project publication refreshes in the background, keeping strict MCP isolation active. */
  async externalMcp(
    mcpUrl: string | undefined,
    projectId?: string,
  ): Promise<{ externalMcp: unknown } | undefined> {
    const match = /^(.*)\/mcp\/conversation$/.exec(mcpUrl ?? "");
    if (!match) return undefined;
    const origin = match[1];
    const cwd = projectId
      ? await this.options.projectCwd?.(projectId).catch(() => undefined)
      : undefined;
    const key = [origin, cwd ?? ""].join("\n");
    const known = this.publications.get(key);
    if (known) {
      if (this.now() - known.at > PUBLICATION_REFRESH_MS)
        // oxlint-disable-next-line bycoda/handled-background-promise -- refreshPublication swallows its own failures
        void this.refreshPublication(key, origin, cwd);
      return known.value ? { externalMcp: known.value } : undefined;
    }
    if (cwd) {
      const fallback =
        this.publications.get([origin, ""].join("\n")) ?? this.userPublications.get(origin);
      if (fallback?.value) {
        // oxlint-disable-next-line bycoda/handled-background-promise -- refreshPublication swallows its own failures
        void this.refreshPublication(key, origin, cwd);
        return { externalMcp: fallback.value };
      }
    }
    let timer: number | undefined;
    const projectPending = this.refreshPublication(key, origin, cwd);
    const userWarmPending = cwd ? this.publishing.get([origin, ""].join("\n")) : undefined;
    const candidate = userWarmPending
      ? new Promise<unknown>((resolve) => {
          let settled = false;
          let remaining = 2;
          const finish = (value: unknown) => {
            if (settled) return;
            remaining--;
            if (value !== undefined || remaining === 0) {
              settled = true;
              resolve(value);
            }
          };
          void projectPending.then(finish, () => finish(undefined));
          void userWarmPending.then(finish, () => finish(undefined));
        })
      : projectPending;
    const externalMcp = await Promise.race([
      candidate,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, this.options.externalMcpWaitMs ?? EXTERNAL_MCP_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    return externalMcp ? { externalMcp } : undefined;
  }

  /** Runs the first discovery off the request path so the first describe finds it warm. */
  warm(port: number): void {
    this.pruneCachesLater();
    this.warmOrigin = `http://127.0.0.1:${port}`;
    this.externalMcp(`${this.warmOrigin}/mcp/conversation`).catch(() => undefined);
  }

  private pruneTimer?: NodeJS.Timeout;

  /** Once per Host start, well after it, and never on a request. */
  private pruneCachesLater(): void {
    this.pruneTimer ??= setTimeout(() => {
      this.cacheStore.prune(new Set(this.cacheMemo.keys())).catch(() => undefined);
    }, CACHE_PRUNE_DELAY_MS).unref();
  }

  /** Pre-warms a project's publication off the request path once the Host port is known. */
  warmProject(cwd: string | undefined): void {
    const origin = this.warmOrigin;
    if (!origin || !cwd) return;
    const key = [origin, cwd].join("\n");
    if (this.publications.has(key)) return;
    // oxlint-disable-next-line bycoda/handled-background-promise -- refreshPublication swallows its own failures
    void this.refreshPublication(key, origin, cwd);
  }

  /** Resolves once every server has exited or had its process tree killed. */
  async shutdown(): Promise<void> {
    this.closing = true;
    clearTimeout(this.pruneTimer);
    for (const reset of this.connectionResets) reset();
    // Waiters must not spawn after shutdown.
    this.capacity.close();
    this.memory.close();
    const stopped = [...this.children.values(), ...this.released].map((child) =>
      child.stopForShutdown(),
    );
    this.children.clear();
    this.released.clear();
    this.capacity.wake();
    await Promise.all(stopped);
  }
}

/** Short digest of the saved connection; a changed setting or credential starts a new process. */
function launchKey(
  def: InventoryDefinition,
  credentialRevision?: string,
  launchCwd?: string,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        mcpConnectionSettings(def),
        def.profile?.id,
        def.profile?.revision,
        launchCwd,
        ...(credentialRevision ? [credentialRevision] : []),
      ]),
    )
    .digest("hex")
    .slice(0, 10);
}

const effectiveLaunchCwd = (def: InventoryDefinition, cwd?: string) =>
  def.cwd ?? (sharingOf(def) !== "shared" && cwd ? cwd : homedir());

const cacheKeyFor = (def: InventoryDefinition, credentialRevision?: string, cwd?: string) =>
  `${def.name.slice(0, 40)}-${launchKey(def, credentialRevision, effectiveLaunchCwd(def, cwd))}`;
