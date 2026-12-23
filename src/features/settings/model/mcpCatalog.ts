import { collator } from "../../../shared/lib/intl";
import {
  matchesMcpAlias,
  type McpConnectionCheck,
  type McpHubServer,
  type McpLoadingState,
  type McpOAuthServer,
  type McpOAuthState,
} from "./mcp";
import type { McpServerRow } from "./mcpSettingsCache";

/** What the Host knows about one server: it serves it to sessions and may hold its sign-in. */
export type McpHubEntry = {
  /** Hub name used by `mcp.hub.loading.*` and `mcp.oauth.*`; may carry a collision suffix. */
  name: string;
  kind: McpHubServer["kind"];
  /** Where the Host found it, e.g. `claude`, `claude-plugin`, `codex-account`. */
  sources: string[];
  /** Http servers only: Host-held sign-in state; absent until `mcp.oauth.status` answers. */
  oauth?: McpOAuthState;
  oauthClient?: McpHubServer["oauthClient"];
  oauthInherited?: boolean;
  profile?: string;
  /** The name is listed in the loading policy's `direct` list. */
  direct: boolean;
  /** The Host reaches it itself, so it can be wired into every session. */
  directEligible: boolean;
  gatewayClient?: boolean;
  projectCredentialsConfigured?: boolean;
  credentialsConfigured?: boolean;
  managed?: McpHubServer["managed"];
  imported?: McpHubServer["imported"];
  sharing?: McpHubServer["sharing"];
  readTools?: McpHubServer["readTools"];
  connectionScope?: McpHubServer["connectionScope"];
  overridesGlobal?: boolean;
};

/** One server as the owner thinks of it: one name, every provider file that declares it and its Host state. */
export type McpCatalogEntry = {
  name: string;
  /** Provider configuration entries, in discovery order. Empty for plugin- or account-only servers. */
  configs: McpServerRow[];
  hub?: McpHubEntry;
};

/**
 * Groups provider configuration rows by server name and attaches the Host inventory entry
 * whose provider alias matches. Host-only servers (Claude plugins, provider accounts) become
 * entries without configs, so every server the sessions can see is listed once.
 */
export function buildMcpCatalog(
  servers: McpServerRow[],
  loading: McpLoadingState | undefined,
  oauth: McpOAuthServer[] | undefined,
): McpCatalogEntry[] {
  const entries = new Map<string, McpCatalogEntry>();
  for (const server of servers) {
    const entry = entries.get(server.name);
    if (entry) entry.configs.push(server);
    else entries.set(server.name, { name: server.name, configs: [server] });
  }
  const oauthState = new Map(oauth?.map((server) => [server.name, server]));
  const direct = new Set(loading?.policy.direct);
  const eligible = new Set(loading?.servers);
  const hosted = new Map<string, McpCatalogEntry>();
  for (const hub of loading?.inventory ?? []) {
    const hubEntry: McpHubEntry = {
      name: hub.name,
      kind: hub.kind,
      sources: hub.sources,
      ...(hub.kind === "http"
        ? {
            oauth: oauthState.get(hub.name)?.state ?? (hub.signedIn ? "signed-in" : undefined),
            ...(hub.oauthClient ? { oauthClient: hub.oauthClient } : {}),
            oauthInherited: oauthState.get(hub.name)?.inherited,
            profile: oauthState.get(hub.name)?.profile,
          }
        : {}),
      direct: direct.has(hub.name) && !hub.gatewayClient,
      directEligible: eligible.has(hub.name),
      ...(hub.gatewayClient ? { gatewayClient: true } : {}),
      projectCredentialsConfigured: hub.projectCredentialsConfigured,
      credentialsConfigured: hub.credentialsConfigured,
      managed: hub.managed,
      imported: hub.imported,
      sharing: hub.sharing,
      readTools: hub.readTools,
      connectionScope: hub.connectionScope,
      overridesGlobal: hub.overridesGlobal,
    };
    // A provider row matches when the Host names it under that provider's alias.
    const configs: McpServerRow[] = [];
    for (const [key, entry] of entries) {
      const matches = (config: McpServerRow) =>
        hub.aliases.some((alias) => matchesMcpAlias(alias, config));
      const belonging = entry.configs.filter(matches);
      if (!belonging.length) continue;
      configs.push(...belonging);
      const remaining = entry.configs.filter((config) => !matches(config));
      if (remaining.length) entries.set(key, { ...entry, configs: remaining });
      else entries.delete(key);
    }
    const alias = hub.aliases[0]?.name;
    const name = hub.connectionScope
      ? hub.name
      : (configs[0]?.name ?? (alias && !entries.has(alias) ? alias : hub.name));
    const key = !hosted.has(name) ? name : !hosted.has(hub.name) ? hub.name : `hub:${hub.name}`;
    hosted.set(key, { name: key, configs, hub: hubEntry });
  }
  for (const [key, entry] of entries) {
    const name = hosted.has(key) ? `provider:${key}` : key;
    hosted.set(name, { ...entry, name });
  }
  const compare = collator(undefined, { sensitivity: "base" }).compare;
  return [...hosted.values()].sort((a, b) => compare(a.name, b.name));
}

export type McpEntryStatus =
  | "off"
  | "sign-in"
  | "signed-in"
  | "expired"
  | "ready"
  | "configured"
  | "failed";

export function mcpEntryLabel(entry: McpCatalogEntry): string {
  if (entry.hub?.managed) return entry.hub.managed.name;
  if (entry.hub?.connectionScope) return entry.hub.name;
  if (entry.configs.length || !entry.hub?.sources.includes("claude-plugin"))
    return entry.name.startsWith("provider:") ? entry.name.slice("provider:".length) : entry.name;
  return /^plugin:[^:]+:(.+)$/.exec(entry.name)?.[1] ?? entry.name;
}

/**
 * One summary state per server. Only observed connection health counts as ready.
 */
export function mcpEntryStatus(
  entry: McpCatalogEntry,
  isConnected: (row: McpServerRow) => boolean,
  needsSignIn: (row: McpServerRow) => boolean,
  check?: McpConnectionCheck,
): McpEntryStatus {
  const configs = entry.configs;
  const owned = entry.hub?.managed ?? entry.hub?.imported;
  if (owned?.enabled === false) return "off";
  if (!owned && configs.length > 0 && configs.every((config) => config.enabled === false))
    return "off";
  if (check && "failed" in check && check.reason === "sign-in")
    return entry.hub?.oauth === "signed-in" || entry.hub?.oauth === "expired"
      ? "expired"
      : "sign-in";
  if (check) return "failed" in check ? "failed" : "ready";
  if (entry.hub?.credentialsConfigured || entry.hub?.projectCredentialsConfigured)
    return "configured";
  const live = owned ? [] : configs.filter((config) => config.enabled !== false);
  const oauth = entry.hub?.oauth;
  if (live.some(isConnected)) return "ready";
  if (oauth === "signed-in" || live.some((config) => config.auth === "signed_in"))
    return "signed-in";
  if (oauth === "expired") return "expired";
  if (oauth === "none" || oauth === "error" || live.some(needsSignIn)) return "sign-in";
  return "configured";
}

/**
 * Whether an entry belongs in Bycoda's primary MCP servers list rather than the secondary
 * "Found in your agents" import list. Untouched provider-file discoveries stay in the import
 * list until the owner clicks Add, while already-managed, signed-in, credentialed, pinned, or
 * disabled connections stay directly in the primary list.
 */
export function isBycodaManagedEntry(
  entry: McpCatalogEntry,
  managedServersAvailable: boolean,
): boolean {
  if (!managedServersAvailable) return true;
  const hub = entry.hub;
  if (!hub) return false;
  if (hub.managed || hub.gatewayClient) return true;
  if (hub.oauth === "signed-in" || hub.oauth === "expired" || hub.oauth === "error") return true;
  if (
    hub.projectCredentialsConfigured ||
    hub.credentialsConfigured ||
    hub.direct ||
    hub.overridesGlobal
  )
    return true;
  if (hub.imported?.enabled === false || hub.imported?.source) return true;
  return false;
}

/** Search text for one entry: name, account, providers, sources, transports and file paths. */
export function mcpEntrySearchText(entry: McpCatalogEntry, labels: (row: McpServerRow) => string) {
  return [
    entry.name,
    entry.hub?.name ?? "",
    entry.hub?.managed?.name ?? "",
    entry.hub?.profile ?? "",
    ...(entry.hub?.sources ?? []),
    ...entry.configs.flatMap((config) => [labels(config), config.transport, config.configPath]),
  ]
    .join(" ")
    .toLocaleLowerCase();
}
