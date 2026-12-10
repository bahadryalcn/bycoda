import { socialBridge, socialSpawnArgs } from "./socialBridge";
import { runtimeLogsBridge, runtimeLogsSpawnArgs } from "./runtimeLogsBridge";
import {
  conversationToolsBridge,
  conversationToolsSpawnArgs,
  hasClaudeMcpServer,
} from "./conversationToolsBridge";
import {
  BYKIT_MCP_ALLOWED_TOOLS,
  BYKIT_MCP_SERVER_NAME,
  opencodeLaunchEnv,
} from "./externalMcpLaunch";
import { BYCODA_HUB_SEARCH } from "../../../shared/model/bycoda-tool-guidance";

export type BridgedLaunch = { launchArgs: string[]; launchEnv?: Record<string, string> };
type BinaryProvider = Parameters<typeof socialSpawnArgs>[0];

/**
 * Claude then loads only the --mcp-config servers (the bycoda ones), not the owner's global,
 * project or plugin servers. Their settings, hooks and permissions still apply.
 */
export function strictClaudeMcp(args: string[]): string[] {
  return args[0]?.startsWith("-") && !args.includes("--strict-mcp-config")
    ? ["--strict-mcp-config", ...args]
    : args;
}

/** Providers whose launch goes through the Host tool bridges. */
export function bridgedProvider(provider: BinaryProvider): boolean {
  return provider === "claude" || provider === "codex" || provider === "opencode";
}

/**
 * Launch arguments and environment that route a provider child through the Host's tool
 * bridges. Claude and Codex take the social, runtime-log and conversation bridges as
 * launch arguments; OpenCode reads its MCP table from its own config, so the hub reaches it
 * through an inline config document in the child environment instead.
 */
export async function bridgedLaunch(
  binaryProvider: BinaryProvider,
  sessionId: string,
  args: string[],
  autoCompact?: "on" | "off",
  bycodaMcpOnly?: boolean,
): Promise<BridgedLaunch> {
  if (binaryProvider === "claude" || binaryProvider === "codex") {
    // A child needs the conversation tools (agents.*) only; social and runtime logs stay with the owner's sessions.
    const [socialBridgeValue, logsBridgeValue, conversation] = await Promise.all([
      bycodaMcpOnly ? null : socialBridge(sessionId),
      bycodaMcpOnly ? null : runtimeLogsBridge(sessionId),
      conversationToolsBridge(sessionId),
    ]);
    const social = conversation?.hubGroups?.includes("social") ? null : socialBridgeValue;
    const logs = conversation?.hubGroups?.includes("runtime-logs") ? null : logsBridgeValue;
    const withLogs = runtimeLogsSpawnArgs(
      binaryProvider,
      socialSpawnArgs(binaryProvider, args, social),
      logs,
    );
    // A child's Hub servers arrive already narrowed to its parent's wired ones by the Host;
    // default bykit MCP stays off for bycodaMcpOnly children.
    const scoped =
      bycodaMcpOnly && conversation ? { ...conversation, bykitMcp: undefined } : conversation;
    const launchArgs = conversationToolsSpawnArgs(binaryProvider, withLogs, scoped);
    const bycodaServers = [
      conversation && "bycoda-conversation",
      social && "bycoda-social",
      logs && "bycoda-runtime-logs",
    ].filter(Boolean);
    const bykitWired =
      binaryProvider === "claude" &&
      !bycodaMcpOnly &&
      Boolean(scoped?.bykitMcp) &&
      !hasClaudeMcpServer(withLogs, BYKIT_MCP_SERVER_NAME) &&
      !scoped?.externalMcp?.disable.claude.includes(BYKIT_MCP_SERVER_NAME) &&
      !(scoped?.externalMcp?.servers ?? []).some((server) => server.name === BYKIT_MCP_SERVER_NAME);
    let allowed = launchArgs;
    if (
      binaryProvider === "claude" &&
      args[0]?.startsWith("-") &&
      !args.includes("--max-turns") &&
      !args.includes("--strict-mcp-config") &&
      (bycodaServers.length || bykitWired)
    ) {
      const names = [
        ...bycodaServers.map((server) => `mcp__${server}__${BYCODA_HUB_SEARCH}`),
        ...(bykitWired ? BYKIT_MCP_ALLOWED_TOOLS : []),
      ];
      const index = launchArgs.lastIndexOf("--allowedTools");
      allowed =
        index < 0
          ? [...launchArgs, "--allowedTools", ...names]
          : [...launchArgs.slice(0, index + 1), ...names, ...launchArgs.slice(index + 1)];
    }
    return {
      launchArgs: bycodaMcpOnly && binaryProvider === "claude" ? strictClaudeMcp(allowed) : allowed,
    };
  }
  if (binaryProvider === "opencode") {
    const bridge = await conversationToolsBridge(sessionId);
    const bykitMcp = bycodaMcpOnly ? undefined : bridge?.bykitMcp;
    const suppressBykit = Boolean(bridge) && !bykitMcp;
    return {
      launchArgs: args,
      launchEnv: opencodeLaunchEnv(
        bridge?.externalMcp,
        autoCompact,
        args[0] === "acp" ? 2 : 1,
        bykitMcp,
        suppressBykit,
      ),
    };
  }
  return { launchArgs: args };
}
