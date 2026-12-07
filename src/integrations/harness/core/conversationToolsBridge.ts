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

/** The dispatcher name conveys no effect. Provider permission handlers ask the Host about its ID. */
export function hubPermissionScope(sessionId: string, name: string, value: unknown) {
  const identity = hubToolIdentity(name);
  if (!identity) return undefined;
  const { group, tool } = identity;
  if (tool === BYCODA_HUB_SEARCH) return "read" as const;
  if (tool === BYCODA_HUB_DESCRIBE && !hubIndexesConnection(value)) return "read" as const;
  if (tool !== BYCODA_HUB_CALL || !value || typeof value !== "object") return undefined;
  const { id } = value as { id?: unknown };
  if (typeof id !== "string") return undefined;
  return invokeProviderCommand<"read" | undefined>("harness_hub_tool_scope", {
    sessionId,
    group,
    toolId: id,
  }).catch(() => undefined);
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
const BYCODA_ONLY_SOURCES = new Set(["bycoda", "bycoda-project"]);
const EXT_MCP_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** ACP mcpServers entries carry no tool deadline, so bycoda cannot raise it for these providers;
 * logs.wait caps them at 50 s (runtime-log-wait.ts). */
export function conversationToolsAcpServers(bridge: ConversationToolsBridge | null) {
  if (!bridge) return [];
  const servers = [
    {
      name: "bycoda-conversation",
      command: bridge.command,
      args: [...bridge.args, "conversation-mcp"],
      env: [],
    },
  ];
  const seen = new Set<string>(RESERVED_ACP_SERVERS);
  for (const server of bridge.externalMcp?.servers ?? []) {
    if (
      server.passthrough ||
      seen.has(server.name) ||
      !EXT_MCP_SERVER_NAME.test(server.name) ||
      server.sources.length === 0 ||
      !server.sources.every((source) => BYCODA_ONLY_SOURCES.has(source))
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
