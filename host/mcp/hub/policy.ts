/**
 * How one stdio connection's process is shared.
 * - `shared`: one process for every session that resolves to the connection.
 * - `project`: one process per project folder, shared by that project's sessions.
 * - `session`: one process per session.
 * Sharing multiplexes several clients over one stdio session, so it is only correct for a
 * server that keeps no per-client state and does not depend on the session's folder.
 */
export const MCP_SHARING = ["shared", "project", "session"] as const;
export type McpSharing = (typeof MCP_SHARING)[number];

/** Most tools one connection can have in the owner's list of tools that only read. */
export const MAX_READ_TOOLS = 500;

/** The owner's list, unique and sorted; undefined when the request holds anything but tool names. */
export function readToolNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_READ_TOOLS) return undefined;
  if (!value.every((name) => typeof name === "string" && !!name && name.length <= 200))
    return undefined;
  return [...new Set(value as string[])].sort();
}

export const MCP_HUB_IDLE_MS: Record<McpSharing, number> = {
  shared: 30 * 60_000,
  project: 30 * 60_000,
  session: 15 * 60_000,
};

export type HubDefinitionLike = {
  kind: "stdio" | "http";
  command?: string;
  args?: string[];
  /** The owner's choice for this connection; absent means automatic. */
  sharing?: McpSharing;
};

/** The installed legacy Control adapter is an MCP client of this Host. */
export function isLegacyControlClient(definition: HubDefinitionLike): boolean {
  return (
    definition.kind === "stdio" &&
    (definition.args ?? []).some((arg) =>
      arg.replaceAll("\\", "/").toLowerCase().endsWith("/.bycoda-chatgpt/control/control_stdio.py"),
    )
  );
}

/**
 * Bykit's read-only MCP server is wired per session by the Host (`resolveBykitMcpLaunch`) so each
 * session binds to its own workspace `--cwd`. Keeping global `bykit setup --global` entries out of
 * the generic MCP Hub prevents the Hub from disabling or proxying Bykit behind on-demand discovery.
 */
export function isManagedBykitServer(definition: HubDefinitionLike): boolean {
  if (definition.kind !== "stdio" || !definition.command) return false;
  const base = (definition.command.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase();
  if (base !== "bykit" && base !== "bykit.exe") return false;
  return (definition.args ?? []).includes("mcp");
}

/**
 * Servers that keep no per-client state. Matched on the whole connection name only: a fragment of
 * the launch command proves nothing about what runs.
 */
const STATELESS_SERVER_NAMES = /^(dokploy|rea|rea-agents|blender|mem0.*)$/;

/** Automatic sharing: only servers known to be stateless share; everything else is per session. */
export function automaticSharing(name: string, definition: HubDefinitionLike): McpSharing {
  return definition.kind === "http" || STATELESS_SERVER_NAMES.test(name) ? "shared" : "session";
}

/** The owner's choice wins; an http connection always shares its pooled upstream session. */
export function effectiveSharing(name: string, definition: HubDefinitionLike): McpSharing {
  if (definition.kind === "http") return "shared";
  return definition.sharing ?? automaticSharing(name, definition);
}

export function hubIdleMs(sharing: McpSharing): number {
  return MCP_HUB_IDLE_MS[sharing];
}
