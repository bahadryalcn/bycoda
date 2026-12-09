import { narrowPublishedMcp } from "../../../src/integrations/harness/core/externalMcpLaunch";
import { crewMcpServers } from "../../crews/crew-native-tools";
import type { McpDelegation } from "./approval-policy";
import type { McpHub } from "./hub";

/** The hub as a provider launch sees it: the session id lets a member's allowlist apply. */
export type SessionMcpHub = {
  externalMcp(
    mcpUrl: string | undefined,
    projectId?: string,
    sessionId?: string,
    /** Hub servers the named session's running launch wired; undefined when none is running. */
    wiredOf?: (sessionId: string) => readonly string[] | undefined,
  ): Promise<{ externalMcp: unknown } | undefined>;
};

export type WiredMcpServers = {
  /** Hub names, from the `/mcp/ext/<name>` URLs on this process relay. */
  names: string[];
  /** The configuration keys the provider shows for those servers. */
  keys: string[];
  /** Every other configured key, so a tool name is attributed to its longest matching key. */
  otherKeys: string[];
};

/** Hub servers in the provider's launch configuration, restricted to its own relay origin. */
export function wiredMcpServers(
  args: readonly string[],
  inlineConfig: string | undefined,
  relay: string | undefined,
): WiredMcpServers {
  const origin = relay ? URL.parse(relay)?.origin : undefined;
  if (!origin) return { names: [], keys: [], otherKeys: [] };
  const names = new Set<string>();
  const keys = new Set<string>();
  const otherKeys = new Set<string>();
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const parse = (value: string | undefined): unknown => {
    try {
      return value ? JSON.parse(value) : undefined;
    } catch {
      return undefined;
    }
  };
  const add = (key: string, value: unknown) => {
    const url = typeof value === "string" ? URL.parse(value) : null;
    const name =
      url && url.origin === origin && !url.search && !url.hash
        ? /^\/mcp\/ext\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(url.pathname)?.[1]
        : undefined;
    if (!name) {
      otherKeys.add(key);
      return;
    }
    names.add(name);
    keys.add(key);
  };
  const addServers = (servers: unknown) => {
    for (const [key, definition] of Object.entries(object(servers)))
      add(key, object(definition).url);
  };
  for (let index = 0; index < args.length - 1; index++) {
    const value = args[index + 1];
    if (args[index] === "--mcp-config") addServers(object(parse(value)).mcpServers);
    if (args[index] === "-c") {
      const literal = /^mcp_servers\.([A-Za-z0-9_-]+)\.url=(.+)$/.exec(value);
      if (literal) add(literal[1], parse(literal[2]));
    }
  }
  const inline = object(object(parse(inlineConfig)).mcp);
  addServers(inline.servers ?? inline);
  for (const key of keys) otherKeys.delete(key);
  return { names: [...names], keys: [...keys], otherKeys: [...otherKeys] };
}

/** Claude shows `mcp__<key>__<tool>` with other characters replaced; ACP agents `<key>:<tool>`. */
const toolPrefixes = (key: string) => [`mcp__${key.replace(/[^A-Za-z0-9_-]/g, "_")}__`, `${key}:`];

/**
 * Whether a provider tool name, or the server of a Codex elicitation, belongs to a server this
 * launch wired from the Hub. A tool name goes to the longest configured key it starts with, and
 * a tie goes to the provider's own server, so a lookalike name keeps the provider prompt.
 */
export function wiredHubTool(
  keys: { hub: ReadonlySet<string>; other: ReadonlySet<string> },
  call: { toolName?: unknown; server?: unknown },
): boolean {
  if (typeof call.server === "string")
    return keys.hub.has(call.server) && !keys.other.has(call.server);
  const name = call.toolName;
  if (typeof name !== "string" || name.length > 512) return false;
  let best: { length: number; hub: boolean } | undefined;
  const consider = (key: string, hub: boolean) => {
    for (const prefix of toolPrefixes(key)) {
      if (!name.startsWith(prefix) || name.length === prefix.length) continue;
      if (!best || prefix.length > best.length || (prefix.length === best.length && !hub))
        best = { length: prefix.length, hub };
    }
  };
  for (const key of keys.hub) consider(key, true);
  for (const key of keys.other) consider(key, false);
  return best?.hub === true;
}

/**
 * Whether an OpenCode tool name belongs to a server this launch wired from the Hub. OpenCode
 * shows `<key>_<tool>` with other characters replaced by `_`, and keys may contain `_` too, so
 * the name must start with a wired key and with no other key the provider loads (`docs` beside
 * `docs_admin`); any such overlap keeps the provider prompt.
 */
export function openCodeWiredTool(
  keys: { hub: ReadonlySet<string>; other: ReadonlySet<string> },
  toolName: unknown,
  /** Keys the provider loads from its own files, which the launch configuration does not list. */
  ownKeys: readonly string[] = [],
): boolean {
  if (typeof toolName !== "string" || toolName.length > 512) return false;
  const owns = (key: string) => {
    const prefix = `${key.replace(/[^A-Za-z0-9_-]/g, "_")}_`;
    return toolName.startsWith(prefix) && toolName.length > prefix.length;
  };
  return [...keys.hub].some(owns) && ![...keys.other, ...ownKeys].some(owns);
}

/**
 * Narrows the published MCP servers for one session: a crew member's allowlist, and for a
 * delegated child the servers its parent's running launch wired (none when the parent is not
 * running here). `settings` returns undefined for a session this Host does not know; `delegation`
 * reads the delegation store link first and the settings marker second. Without hub metadata a
 * restriction cannot be applied, so the launch is refused rather than started with every server.
 */
export function memberMcpHub(
  hub: Pick<McpHub, "externalMcp">,
  settings: (sessionId: string) => Promise<Readonly<Record<string, string>> | undefined>,
  delegationOf: (
    sessionId: string,
    settings?: Readonly<Record<string, string>>,
  ) => Promise<McpDelegation | undefined>,
): SessionMcpHub {
  return {
    async externalMcp(mcpUrl, projectId, sessionId, wiredOf) {
      const published = await hub.externalMcp(mcpUrl, projectId);
      if (!sessionId) return published;
      const id = sessionId.replace(/#\d+$/, "");
      const own = await settings(id);
      const crew = crewMcpServers(own);
      const delegation = await delegationOf(id, own);
      const parentWired = delegation
        ? ((delegation.parentSessionId ? wiredOf?.(delegation.parentSessionId) : undefined) ?? [])
        : undefined;
      const allow = parentWired
        ? crew
          ? crew.filter((name) => parentWired.includes(name))
          : parentWired
        : crew;
      if (!allow) return published;
      // A child without hub metadata simply gets no Hub servers; a crew allowlist must apply.
      if (!published && !crew) return undefined;
      return narrowPublishedMcp(published, allow);
    },
  };
}
