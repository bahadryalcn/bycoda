import { httpMcpArgs, MCP_TOOL_TIMEOUT_SECONDS, mcpMetadata, type McpBridge } from "./mcpTransport";
import { invokeProviderCommand } from "./child";
import {
  BYCODA_HUB_CALL,
  BYCODA_HUB_SEARCH,
  BYCODA_HUB_DESCRIBE,
  hubIndexesConnection,
} from "../../../shared/model/bycoda-tool-guidance";
import { createBridgeLookup } from "./bridgeLookup";
import type { ConfigurableBinaryProvider } from "../../../features/providers/model/providerBinaryPaths";
import {
  parseExternalMcp,
  rebaseExternalMcp,
  withExternalMcpArgs,
  type ExternalMcp,
} from "./externalMcpLaunch";

export type ConversationToolsBridge = McpBridge & {
  externalMcp?: ExternalMcp;
  hubGroups?: readonly ("social" | "runtime-logs")[];
};

/** Renderer metadata has no token. Native/headless spawn supplies the grant. A slow,
 * offline or older Host is answered `null` after a short cap, reused briefly. */
const lookup = createBridgeLookup<ConversationToolsBridge>(
  async (sessionId) => {
    const bridge = await invokeProviderCommand<ConversationToolsBridge | null>(
      "harness_conversation_tools_bridge",
      { sessionId },
    );
    if (
      bridge &&
      typeof bridge.command === "string" &&
      bridge.command.length > 0 &&
      Array.isArray(bridge.args) &&
      bridge.args.every((value) => typeof value === "string")
    ) {
      // Copy only executable metadata; never forward an accidental host credential.
      const metadata: ConversationToolsBridge = mcpMetadata(bridge);
      if (Array.isArray(bridge.hubGroups))
        metadata.hubGroups = bridge.hubGroups.filter(
          (group) => group === "social" || group === "runtime-logs",
        );
      const externalMcp = parseExternalMcp(bridge.externalMcp);
      return externalMcp
        ? { ...metadata, externalMcp: rebaseExternalMcp(externalMcp, metadata.mcpUrl) }
        : metadata;
    }
    return null;
  },
  undefined,
  undefined,
  (bridge) => Boolean(bridge.externalMcp),
);
export function conversationToolsBridge(
  sessionId: string,
): Promise<ConversationToolsBridge | null> {
  return lookup(sessionId.replace(/#\d+$/, ""));
}

/** Drop cached bridge answers immediately after Host MCP hub publications reset. */
export function clearConversationToolsBridgeCache(): void {
  lookup.clear();
}

export async function externalMcpGeneration(sessionId: string): Promise<number | undefined> {
  return (await conversationToolsBridge(sessionId))?.externalMcp?.generation;
}

/**
 * `read`: a passive Hub read any turn may run. `host`: an MCP call the Host's own approval policy
 * gates (a wired Hub server's tool or the gateway's MCP call), so the provider must not prompt
 * again outside plan turns. Anything else, or a failed lookup, keeps the provider's prompt.
 */
export type HubPermissionScope = "read" | "host" | undefined;

// A synchronous failure fails closed as well.
const hostScope = (args: Record<string, unknown>): Promise<HubPermissionScope> =>
  Promise.resolve()
    .then(() => invokeProviderCommand<unknown>("harness_hub_tool_scope", args))
    .then(
      (scope) => (scope === "read" || scope === "host" ? scope : undefined),
      () => undefined,
    );

/** Provider tool names that can belong to an MCP server; built-in tools never ask the Host. */
const MCP_TOOL_NAME = /^(?:mcp__.+__.|[A-Za-z0-9][A-Za-z0-9._-]{0,63}:.)/;

/** The dispatcher name conveys no effect. Provider permission handlers ask the Host about its ID. */
export function hubPermissionScope(
  sessionId: string,
  name: string,
  value: unknown,
): HubPermissionScope | Promise<HubPermissionScope> {
  const identity = hubToolIdentity(name);
  if (!identity)
    return MCP_TOOL_NAME.test(name) && name.length <= 512
      ? hostScope({ sessionId, toolName: name })
      : undefined;
  const { group, tool } = identity;
  if (tool === BYCODA_HUB_SEARCH) return "read";
  if (tool === BYCODA_HUB_DESCRIBE && !hubIndexesConnection(value)) return "read";
  if (tool !== BYCODA_HUB_CALL || !value || typeof value !== "object") return undefined;
  const { id } = value as { id?: unknown };
  if (typeof id !== "string") return undefined;
  return hostScope({ sessionId, group, toolId: id });
}

/** Whether a Codex elicitation comes from a server this launch wired from the Hub. */
export function hubServerScope(sessionId: string, server: string): Promise<HubPermissionScope> {
  return server.length <= 128 ? hostScope({ sessionId, server }) : Promise.resolve(undefined);
}

/** Provider-qualified identities for servers installed by the launcher. */
export function hubToolIdentity(name: string) {
  const match = name.match(
    /^(?:mcp__bycoda-(conversation|social|runtime-logs)__|bycoda-(conversation|social|runtime-logs):)(conversation_tools_(?:search|describe|call))$/,
  );
  return match?.[0] === name ? { group: match[1] ?? match[2], tool: match[3] } : undefined;
}

const RESERVED_ACP_SERVERS = new Set([
  "bycoda-conversation",
  "bycoda-social",
  "bycoda-runtime-logs",
]);
const EXT_MCP_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Whether the ACP agent already loads this server from its own configuration. */
const loadsNatively = (
  server: { name: string; sources: readonly string[] },
  provider: string,
  native: readonly string[],
) =>
  native.includes(server.name) ||
  server.sources.some((source) => source === provider || source.startsWith(`${provider}-`));

/**
 * ACP mcpServers entries carry no tool deadline, so bycoda cannot raise it for these providers;
 * logs.wait caps them at 50 s (runtime-log-wait.ts). Every server the Hub hosts for this session
 * is wired as a Host `ext-mcp` entry, except one the agent loads itself. OpenCode gets the Hub
 * servers from its inline configuration, so it gets none here.
 */
export function conversationToolsAcpServers(
  bridge: ConversationToolsBridge | null,
  provider?: string,
) {
  if (!bridge) return [];
  const servers = [
    {
      name: "bycoda-conversation",
      command: bridge.command,
      args: [...bridge.args, "conversation-mcp"],
      env: [],
    },
  ];
  if (provider === "opencode") return servers;
  const native = (provider && bridge.externalMcp?.native?.[provider]) || [];
  const seen = new Set<string>(RESERVED_ACP_SERVERS);
  for (const server of bridge.externalMcp?.servers ?? []) {
    if (
      server.passthrough ||
      seen.has(server.name) ||
      !EXT_MCP_SERVER_NAME.test(server.name) ||
      (provider && loadsNatively(server, provider, native))
    )
      continue;
    seen.add(server.name);
    servers.push({
      name: server.name,
      command: bridge.command,
      args: [...bridge.args, "ext-mcp", server.name],
      env: [],
    });
  }
  return servers;
}

export function conversationToolsSpawnArgs(
  provider: ConfigurableBinaryProvider | undefined,
  args: string[],
  bridge: ConversationToolsBridge | null,
): string[] {
  if (!bridge || args.includes("--strict-mcp-config") || args.includes("--max-turns")) return args;
  const launch = conversationToolsBridgeArgs(provider, args, bridge);
  if (bridge.externalMcp) return withExternalMcpArgs(provider, launch, bridge.externalMcp);
  return launch;
}

function conversationToolsBridgeArgs(
  provider: ConfigurableBinaryProvider | undefined,
  args: string[],
  bridge: ConversationToolsBridge,
): string[] {
  const http = httpMcpArgs(
    provider,
    args,
    bridge,
    "bycoda-conversation",
    "BYCODA_CONVERSATION_TOKEN",
    MCP_TOOL_TIMEOUT_SECONDS,
  );
  if (http) return http;
  const server = {
    command: bridge.command,
    args: [...bridge.args, "conversation-mcp"],
  };
  if (provider === "claude" && args[0]?.startsWith("-")) {
    // Per-server deadline: Claude uses this over MCP_TOOL_TIMEOUT, which would also
    // change the deadline of the user's own MCP servers.
    const claudeServer = { ...server, timeout: MCP_TOOL_TIMEOUT_SECONDS * 1000 };
    // Merge the app's existing Social Media MCP config, preserving other servers.
    const index = args.lastIndexOf("--mcp-config");
    if (index >= 0 && args[index + 1]) {
      try {
        const config = JSON.parse(args[index + 1]);
        if (config && typeof config === "object" && !Array.isArray(config)) {
          const next = [...args];
          next[index + 1] = JSON.stringify({
            ...config,
            mcpServers: { ...config.mcpServers, "bycoda-conversation": claudeServer },
          });
          return next;
        }
      } catch {
        /* A user-owned file/config argument remains intact. */
      }
    }
    return [
      ...args,
      "--mcp-config",
      JSON.stringify({ mcpServers: { "bycoda-conversation": claudeServer } }),
    ];
  }
  let commandIndex = 0;
  while (args[commandIndex] === "-c" && typeof args[commandIndex + 1] === "string")
    commandIndex += 2;
  if (provider === "codex" && args[commandIndex] === "app-server") {
    const quote = (value: string) => JSON.stringify(value);
    return [
      "-c",
      `mcp_servers.bycoda-conversation.command=${quote(server.command)}`,
      "-c",
      `mcp_servers.bycoda-conversation.args=[${server.args.map(quote).join(",")}]`,
      "-c",
      `mcp_servers.bycoda-conversation.tool_timeout_sec=${MCP_TOOL_TIMEOUT_SECONDS}`,
      "-c",
      'mcp_servers.bycoda-conversation.env_vars=["BYCODA_CONVERSATION_TOKEN","BYCODA_CONVERSATION_ENDPOINT","BYCODA_CONVERSATION_ENVIRONMENT","BYCODA_APP_ENDPOINT","BYCODA_APP_TOKEN"]',
      ...args,
    ];
  }
  return args;
}
