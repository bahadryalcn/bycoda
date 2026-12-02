import { narrowPublishedMcp } from "../../../src/integrations/harness/core/externalMcpLaunch";
import type { McpHub } from "./hub";

/** The hub as a provider launch sees it: the session id lets a member's allowlist apply. */
export type SessionMcpHub = {
  externalMcp(
    mcpUrl: string | undefined,
    projectId?: string,
    sessionId?: string,
  ): Promise<{ externalMcp: unknown } | undefined>;
};

/** Names from the provider's launch configuration, restricted to its own relay origin. */
export function wiredMcpServerNames(
  args: readonly string[],
  inlineConfig: string | undefined,
  relay: string | undefined,
): string[] {
  const origin = relay ? URL.parse(relay)?.origin : undefined;
  if (!origin) return [];
  const names = new Set<string>();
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
  const add = (value: unknown) => {
    const url = typeof value === "string" ? URL.parse(value) : null;
    if (!url || url.origin !== origin || url.search || url.hash) return;
    const name = /^\/mcp\/ext\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(url.pathname)?.[1];
    if (name) names.add(name);
  };
  const addServers = (servers: unknown) => {
    for (const definition of Object.values(object(servers))) add(object(definition).url);
  };
  for (let index = 0; index < args.length - 1; index++) {
    const value = args[index + 1];
    if (args[index] === "--mcp-config") addServers(object(parse(value)).mcpServers);
    if (args[index] === "-c") {
      const literal = /^mcp_servers\.[A-Za-z0-9_-]+\.url=(.+)$/.exec(value)?.[1];
      if (literal) add(parse(literal));
    }
  }
  const inline = object(object(parse(inlineConfig)).mcp);
  addServers(inline.servers ?? inline);
  return [...names];
}

/**
 * Narrows the published MCP servers to a crew member's allowlist. `allowlist` returns
 * undefined for a session without one. Without hub metadata an allowlist cannot be applied,
 * so the launch is refused rather than started with every server.
 */
export function memberMcpHub(
  hub: Pick<McpHub, "externalMcp">,
  allowlist: (sessionId: string) => Promise<readonly string[] | undefined>,
): SessionMcpHub {
  return {
    async externalMcp(mcpUrl, projectId, sessionId) {
      const published = await hub.externalMcp(mcpUrl, projectId);
      const allow = sessionId ? await allowlist(sessionId.replace(/#\d+$/, "")) : undefined;
      return allow ? narrowPublishedMcp(published, allow) : published;
    },
  };
}
