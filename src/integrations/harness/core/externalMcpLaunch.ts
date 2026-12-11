import { bycodaMcpOnly } from "./nativeToolLimits";
import {
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
} from "../../../shared/model/host-contracts/delegation";

/** Host "MCP hub" metadata: user MCP servers are exposed over HTTP by the Host, so a
 * Claude/Codex launch can stop spawning them locally. Absent or invalid metadata keeps
 * the previous launch exactly as it was (fail-closed to the old behavior). */
export type ExternalMcpServer = {
  name: string;
  /** The key Codex sees. Differs from `name` when ~/.codex/config.toml already defines that
   * name as stdio: Codex merges overrides, and command plus url fails to load. */
  codexName: string;
  url: string;
  kind: "stdio" | "http";
  /** Provider-owned aliases. Only a safe declaration can be copied into a strict launch. */
  passthrough?: {
    url?: string;
    headers?: Record<string, string>;
    aliases: { claude: string[]; codex: string[]; opencode: string[] };
  };
  sources: string[];
};
export type ExternalMcp = {
  servers: ExternalMcpServer[];
  disable: { claude: string[]; codex: string[]; opencode?: string[] };
  /** Server names other agents load from their own configuration, by inventory provider. */
  native?: Record<string, string[]>;
  generation?: number;
};

/**
 * Whether a launch of this provider wires the servers the loading policy loads with the session,
 * when the Host has no record of that launch. Pi and Oh My Pi have no MCP transport and reach the
 * Hub through the Host CLI. A delegated child gets only its parent's wired servers, so the policy
 * says nothing about it.
 */
export const wiresHostedMcp = (provider: string, delegated: boolean) =>
  !delegated && provider !== "pi" && provider !== "omp";

/** Scoped session token; passed by env reference only, never as an argv value. */
const HUB_TOKEN_ENV = "BYCODA_CONVERSATION_TOKEN";

export type BykitMcpLaunch = {
  command: string;
  args: readonly string[];
};

export const BYKIT_MCP_SERVER_NAME = "bykit";

/** All 8 read-only `bykit mcp` tools (`readOnlyHint: true`), auto-allowed for Claude when Bycoda wires `bykit`. */
export const BYKIT_MCP_ALLOWED_TOOLS = [
  "mcp__bykit__bykit_batch",
  "mcp__bykit__bykit_find",
  "mcp__bykit__bykit_read",
  "mcp__bykit__bykit_symbol",
  "mcp__bykit__bykit_json",
  "mcp__bykit__bykit_sql",
  "mcp__bykit__bykit_diff",
  "mcp__bykit__bykit_log",
] as const;

export function parseBykitMcp(value: unknown): BykitMcpLaunch | undefined {
  if (!isRecord(value)) return undefined;
  const { command, args } = value;
  if (typeof command !== "string") return undefined;
  const trimmed = command.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;
  const parsedArgs = strings(args);
  if (!parsedArgs || parsedArgs.some((item) => /[\0\r\n]/.test(item))) return undefined;
  return { command: trimmed, args: [...parsedArgs] };
}

/** OpenCode loads this inline document after global config; {env:VAR} resolves at runtime.
 * Verified with OpenCode v2.2.5 serve (mcp list may attach to another server).
 * Note: OpenCode v2's shared `service` daemon has no per-session child launch environment, so
 * launch-time `bykit` MCP wiring applies to child-spawned `serve` (v1) and `acp` (v2) launches only. */
export function opencodeConfigContent(
  external: ExternalMcp | undefined,
  version: 1 | 2 = 1,
  bykitMcp?: BykitMcpLaunch,
  suppressBykit = false,
): string | undefined {
  const mcp: Record<string, unknown> = {};
  for (const name of [
    ...(external?.disable.opencode ?? []),
    ...(external?.servers.filter((s) => s.kind === "stdio").map((s) => s.name) ?? []),
  ])
    mcp[name] = {
      type: "local",
      command: ["bycoda-hub-hosted"],
      ...(version === 2 ? { disabled: true } : { enabled: false }),
    };
  for (const server of external?.servers ?? []) {
    if (server.passthrough) continue;
    mcp[server.name] = {
      type: "remote",
      url: server.url,
      headers: { Authorization: `Bearer {env:${HUB_TOKEN_ENV}}` },
      ...(version === 2
        ? { protocol: "legacy", oauth: false, codemode: false }
        : { enabled: true }),
    };
  }
  const hasBykitConflict =
    BYKIT_MCP_SERVER_NAME in mcp ||
    (external?.servers ?? []).some((server) => server.name === BYKIT_MCP_SERVER_NAME);
  if (bykitMcp && !hasBykitConflict) {
    mcp[BYKIT_MCP_SERVER_NAME] = {
      type: "local",
      command: [bykitMcp.command, ...bykitMcp.args],
      ...(version === 2 ? {} : { enabled: true }),
    };
  } else if (suppressBykit && !hasBykitConflict) {
    // Explicitly mask any global `~/.config/opencode/opencode.json` `mcp.bykit` entry when
    // Bycoda disables bykit for this session (setting off, nativeReadOnly, or bycodaMcpOnly).
    mcp[BYKIT_MCP_SERVER_NAME] = {
      type: "local",
      command: ["bycoda-hub-hosted"],
      ...(version === 2 ? { disabled: true } : { enabled: false }),
    };
  }
  return Object.keys(mcp).length
    ? JSON.stringify({ mcp: version === 2 ? { servers: mcp } : mcp })
    : undefined;
}
/** Env for an `opencode acp` / `serve` child; empty when the bridge carries no hub or bykit metadata.
 * OpenCode reads its MCP table from its own config, so the hub and bykit reach it through this
 * inline config document in the child environment rather than through launch args.
 * OpenCode v2's shared `service` daemon is not launched per session and does not receive this env. */
export function opencodeLaunchEnv(
  external: ExternalMcp | undefined,
  autoCompact?: "on" | "off",
  version: 1 | 2 = 1,
  bykitMcp?: BykitMcpLaunch,
  suppressBykit = false,
): Record<string, string> | undefined {
  const content =
    external || bykitMcp || suppressBykit
      ? opencodeConfigContent(external, version, bykitMcp, suppressBykit)
      : undefined;
  if (autoCompact === "on" || autoCompact === "off") {
    const merged = JSON.stringify({
      ...(content ? JSON.parse(content) : {}),
      compaction: { auto: autoCompact === "on" },
    });
    if (new TextEncoder().encode(merged).byteLength > 64 * 1024)
      throw new Error(
        "OpenCode inline configuration is too large to apply auto-compaction settings.",
      );
    return { OPENCODE_CONFIG_CONTENT: merged };
  }
  return content ? { OPENCODE_CONFIG_CONTENT: content } : undefined;
}
const MAX_SERVERS = 100;
/** Hub names may carry dots; the key Codex sees may not (see BARE_KEY). */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODEX_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** Our own servers are wired separately and must never be shadowed by hub entries. */
const RESERVED = new Set(["bycoda-conversation", "bycoda-social", "bycoda-runtime-logs"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? (value as string[])
    : undefined;
const stringRecord = (value: unknown): Record<string, string> | undefined => {
  if (value === undefined) return {};
  if (!isRecord(value) || !Object.values(value).every((item) => typeof item === "string"))
    return undefined;
  return value as Record<string, string>;
};
const httpUrl = (value: unknown, protocols: string[]): string | undefined => {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
};
/** The hub is always a loopback HTTP listener, as for bycoda-conversation's mcpUrl. */
const hubUrl = (value: unknown): string | undefined => {
  const href = httpUrl(value, ["http:"]);
  if (!href) return undefined;
  const url = new URL(href);
  return url.hostname === "127.0.0.1" && !url.username && !url.password && !url.hash
    ? href
    : undefined;
};

function parseServer(value: unknown): ExternalMcpServer | undefined {
  if (!isRecord(value)) return undefined;
  const { name, kind, sources, passthrough } = value;
  if (typeof name !== "string" || !NAME.test(name) || RESERVED.has(name)) return undefined;
  const codexName = value.codexName === undefined ? name : value.codexName;
  if (typeof codexName !== "string" || !CODEX_NAME.test(codexName) || RESERVED.has(codexName))
    return undefined;
  if (kind !== "stdio" && kind !== "http") return undefined;
  const list = strings(sources);
  if (!list) return undefined;
  if (passthrough !== undefined) {
    if (kind !== "http" || !isRecord(passthrough) || !isRecord(passthrough.aliases))
      return undefined;
    const claude = strings(passthrough.aliases.claude);
    const codex = strings(passthrough.aliases.codex);
    const opencode = strings(passthrough.aliases.opencode);
    const url = passthrough.url === undefined ? "" : httpUrl(passthrough.url, ["http:", "https:"]);
    const headers = stringRecord(passthrough.headers);
    if (url === undefined || !headers || !claude || !codex || !opencode) return undefined;
    return {
      name,
      codexName,
      url,
      kind,
      sources: list,
      passthrough: { ...(url ? { url, headers } : {}), aliases: { claude, codex, opencode } },
    };
  }
  const url = hubUrl(value.url);
  return url ? { name, codexName, url, kind, sources: list } : undefined;
}

/** Returns null when the metadata is missing or malformed in any way. */
export function parseExternalMcp(value: unknown): ExternalMcp | undefined {
  if (!isRecord(value) || !Array.isArray(value.servers) || !isRecord(value.disable))
    return undefined;
  const claude = strings(value.disable.claude);
  const codex = strings(value.disable.codex);
  const opencode = value.disable.opencode === undefined ? [] : strings(value.disable.opencode);
  if (!claude || !codex || !opencode || value.servers.length > MAX_SERVERS) return undefined;
  const generation = value.generation;
  if (
    generation !== undefined &&
    (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0)
  )
    return undefined;
  const servers: ExternalMcpServer[] = [];
  const names = new Set<string>();
  const codexNames = new Set<string>();
  for (const raw of value.servers) {
    const server = parseServer(raw);
    // A malformed passthrough entry (a user's unconfigured http connector) only loses itself;
    // a malformed hub entry still rejects the whole payload, since hub wiring changes launches.
    if (!server && isRecord(raw) && raw.passthrough !== undefined) continue;
    if (
      !server ||
      names.has(server.name) ||
      (!server.passthrough && codexNames.has(server.codexName))
    )
      return undefined;
    names.add(server.name);
    if (!server.passthrough) codexNames.add(server.codexName);
    servers.push(server);
  }
  // Only a hint for skipping duplicates: a malformed list is dropped, never the hub wiring.
  const native = isRecord(value.native)
    ? Object.fromEntries(
        Object.entries(value.native).flatMap(([provider, list]) => {
          const names = strings(list);
          return names ? [[provider, names] as const] : [];
        }),
      )
    : undefined;
  return {
    servers,
    disable: { claude, codex, opencode },
    ...(native && Object.keys(native).length ? { native } : {}),
    ...(generation !== undefined ? { generation } : {}),
  };
}

/** The Host publishes hub URLs on its relay port; the desktop broker re-exposes only
 * `/mcp/ext/<name>` on its own port, reported as the bridge `mcpUrl`. Hub servers move to
 * that origin, passthrough URLs stay as published. Without a broker URL the published URL is kept. */
export function rebaseExternalMcp(external: ExternalMcp, mcpUrl: string | undefined): ExternalMcp {
  let origin: string | undefined;
  try {
    origin = mcpUrl ? new URL(mcpUrl).origin : undefined;
  } catch {
    origin = undefined;
  }
  if (!origin) return external;
  return {
    ...external,
    servers: external.servers.map((server) =>
      server.passthrough ? server : { ...server, url: `${origin}${new URL(server.url).pathname}` },
    ),
  };
}

/** Claude: every hub server is HTTP with the session token referenced from env. */
export function claudeExternalMcpServers(external: ExternalMcp): Record<string, unknown> {
  return Object.fromEntries(
    external.servers.flatMap(({ name, url, passthrough }) => {
      if (!passthrough)
        return [
          [name, { type: "http", url, headers: { Authorization: `Bearer \${${HUB_TOKEN_ENV}}` } }],
        ];
      if (!passthrough.url) return [];
      return passthrough.aliases.claude.map((alias) => [
        alias,
        {
          type: "http",
          url: passthrough.url,
          ...(Object.keys(passthrough.headers ?? {}).length
            ? { headers: passthrough.headers }
            : {}),
        },
      ]);
    }),
  );
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/** Codex `-c` keys split on every dot, even inside quotes, so only bare names can be
 * addressed per launch. Verified with codex-cli 0.167.0: `mcp_servers."a.b"` fails to
 * load. shortcut: dotted user server names stay enabled, upgrade if Codex accepts quoted keys. */
export function codexExternalMcpArgs(external: ExternalMcp): string[] {
  const args: string[] = [];
  const set = (value: string) => args.push("-c", value);
  // Disable only after config/read: discovery cannot know which project layers
  // this account trusts. An absent server plus enabled=false has no transport.
  for (const server of external.servers) {
    if (server.passthrough) continue;
    const base = `mcp_servers.${server.codexName}`;
    set(`${base}.url=${JSON.stringify(server.url)}`);
    set(`${base}.bearer_token_env_var=${JSON.stringify(HUB_TOKEN_ENV)}`);
  }
  return args;
}

/** Thread overrides use Codex's effective config, never the hub's file inventory. */
export function codexExternalMcpConfig(
  external: ExternalMcp,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const servers = isRecord(config.mcp_servers) ? config.mcp_servers : {};
  return Object.fromEntries(
    external.disable.codex
      .filter((name) => BARE_KEY.test(name) && isRecord(servers[name]))
      .map((name) => [`mcp_servers.${name}.enabled`, false]),
  );
}

/**
 * Thread overrides for a delegated child: every configured MCP server except bycoda's own and
 * the Hub servers wired for it (`keep`, already narrowed to its parent's) is disabled for this
 * thread only; no config file is touched. `shortcut`: names with a dot cannot be addressed (see
 * BARE_KEY) and stay enabled, upgrade when Codex accepts quoted keys.
 */
export function codexBycodaOnlyMcpConfig(
  config: Record<string, unknown>,
  keep: readonly string[] = [],
): Record<string, unknown> {
  const servers = isRecord(config.mcp_servers) ? config.mcp_servers : {};
  return Object.fromEntries(
    Object.keys(servers)
      .filter(
        (name) => BARE_KEY.test(name) && name !== "bycoda-conversation" && !keep.includes(name),
      )
      .map((name) => [`mcp_servers.${name}.enabled`, false]),
  );
}

type ModelSettings = Readonly<Record<string, string>> | undefined;

/** Whether a Codex thread needs per-thread MCP overrides (hub disables, bykit suppression, or a delegated child). */
export function codexThreadMcpNeeded(
  external: ExternalMcp | undefined,
  settings: ModelSettings,
  suppressBykit = false,
) {
  return bycodaMcpOnly(settings) || suppressBykit || Boolean(external?.disable.codex.length);
}

/** Codex per-thread MCP overrides: hub disables, optional bykit suppression, plus every non-bycoda server for a delegated child. */
export function codexThreadMcpConfig(
  external: ExternalMcp | undefined,
  config: Record<string, unknown>,
  settings: ModelSettings,
  suppressBykit = false,
): Record<string, unknown> {
  const servers = isRecord(config.mcp_servers) ? config.mcp_servers : {};
  const advisor =
    bycodaMcpOnly(settings) &&
    decodeDelegationParent(settings?.[DELEGATION_PARENT_KEY])?.kind === "advisor" &&
    "bycoda-conversation" in servers;
  return {
    ...(external ? codexExternalMcpConfig(external, config) : {}),
    ...(suppressBykit && isRecord(servers[BYKIT_MCP_SERVER_NAME])
      ? { [`mcp_servers.${BYKIT_MCP_SERVER_NAME}.enabled`]: false }
      : {}),
    ...(bycodaMcpOnly(settings)
      ? codexBycodaOnlyMcpConfig(
          config,
          (external?.servers ?? []).flatMap((server) =>
            server.passthrough ? [] : [server.codexName],
          ),
        )
      : {}),
    // Advisors run in Codex Plan mode (`approvalPolicy: "never"`), where Codex rejects
    // `conversation_tools_call` unless pre-approved. The Host already restricts advisor calls
    // on `bycoda-conversation` to passive reads and `agents.send` to parent.
    ...(advisor
      ? { "mcp_servers.bycoda-conversation.default_tools_approval_mode": "approve" }
      : {}),
  };
}

/** A member's MCP allowlist: other hub servers are dropped and disabled in the provider. */
export function narrowExternalMcp(external: ExternalMcp, allow: readonly string[]): ExternalMcp {
  const dropped = external.servers.filter((server) => !allow.includes(server.name));
  return {
    servers: external.servers.filter((server) => allow.includes(server.name)),
    disable: {
      claude: [...external.disable.claude, ...dropped.map((server) => server.name)],
      codex: [
        ...external.disable.codex,
        ...dropped.flatMap((server) => server.passthrough?.aliases.codex ?? [server.codexName]),
      ],
      opencode: [
        ...(external.disable.opencode ?? []),
        ...dropped.flatMap((server) => server.passthrough?.aliases.opencode ?? [server.name]),
      ],
    },
    ...(external.native ? { native: external.native } : {}),
    ...(external.generation !== undefined ? { generation: external.generation } : {}),
  };
}

/** The bridge fragment narrowed to an allowlist. Without readable hub metadata the allowlist
 * cannot be applied, so the launch is refused instead of running with every server. */
export function narrowPublishedMcp(
  published: { externalMcp: unknown } | undefined,
  allow: readonly string[],
): { externalMcp: ExternalMcp } {
  const external = published ? parseExternalMcp(published.externalMcp) : undefined;
  if (!external)
    throw new Error(
      "The MCP server list is unavailable, so this member's MCP servers cannot be restricted. Try again.",
    );
  return { externalMcp: narrowExternalMcp(external, allow) };
}

const parseRecord = (value: string | undefined) => {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/** Applies hub wiring to an already-assembled launch. Claude interactive launches
 * switch to --strict-mcp-config so the user's global/project/plugin stdio servers
 * are not spawned; the user's other settings (hooks, permissions, plugins) still load
 * because --setting-sources is unchanged. */
export function withExternalMcpArgs(
  provider: string | undefined,
  args: string[],
  external: ExternalMcp,
): string[] {
  if (provider === "claude" && args[0]?.startsWith("-")) {
    const next = [...args];
    const index = next.lastIndexOf("--mcp-config");
    const parsed = index >= 0 ? parseRecord(next[index + 1]) : undefined;
    const config = JSON.stringify({
      ...parsed,
      mcpServers: {
        ...(parsed && isRecord(parsed.mcpServers) ? parsed.mcpServers : {}),
        ...claudeExternalMcpServers(external),
      },
    });
    if (parsed && index >= 0) {
      next[index + 1] = config;
      return [...next.slice(0, index), "--strict-mcp-config", ...next.slice(index)];
    }
    // A user-owned config file argument stays intact; the hub config is added beside it.
    return [...next, "--strict-mcp-config", "--mcp-config", config];
  }
  let index = 0;
  while (args[index] === "-c" && typeof args[index + 1] === "string") index += 2;
  if (provider === "codex" && args[index] === "app-server")
    return [...codexExternalMcpArgs(external), ...args];
  return args;
}
