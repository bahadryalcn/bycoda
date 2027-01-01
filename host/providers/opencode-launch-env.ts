import {
  opencodeConfigContent,
  parseExternalMcp,
  type BykitMcpLaunch,
} from "../../src/integrations/harness/core/externalMcpLaunch";

/**
 * Environment that points an OpenCode child at the MCP hub and default read-only `bykit` MCP:
 * the Host's published `externalMcp` fragment and optional `bykitMcp` launch become OpenCode's
 * inline config (`OPENCODE_CONFIG_CONTENT`), which OpenCode merges after the user's global file.
 * OpenCode v2's shared `service` daemon has no per-session child launch environment, so this
 * applies to child-spawned `serve` (v1) and `acp` (v2) processes only.
 */
export function opencodeLaunchEnv(
  published: unknown,
  version: 1 | 2,
  bykitMcp?: BykitMcpLaunch,
  suppressBykit = false,
  /** A plugin folder that OpenCode 2 loads beside the owner's plugins. */
  plugin?: string,
): Record<string, string> {
  const fragment =
    published && typeof published === "object" && "externalMcp" in published
      ? (published as { externalMcp: unknown }).externalMcp
      : undefined;
  const external = parseExternalMcp(fragment);
  const content =
    external || bykitMcp || suppressBykit
      ? opencodeConfigContent(external, version, bykitMcp, suppressBykit)
      : undefined;
  if (!plugin) return content ? { OPENCODE_CONFIG_CONTENT: content } : {};
  const config = content ? (JSON.parse(content) as Record<string, unknown>) : {};
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, plugins: [plugin] }) };
}

/** Only an isolated serve process accepts a renderer's primitive compaction choice. */
export function opencodeSessionCompaction(args: Record<string, unknown>): "on" | "off" | undefined {
  const value = args.autoCompact;
  if (value === undefined) return undefined;
  if (
    (value !== "on" && value !== "off") ||
    args.binaryProvider !== "opencode" ||
    args.genericAcpId ||
    !Array.isArray(args.args) ||
    args.args[0] !== "serve"
  ) {
    throw new Error("Invalid isolated OpenCode compaction setting.");
  }
  return value;
}

/** Merge into Host-owned config; renderer environment/MCP credentials are never copied. */
export function opencodeCompactionEnv(
  content: string | undefined,
  mode: "on" | "off" | undefined,
): Record<string, string> {
  if (!mode) return {};
  if (content && content.length > 64 * 1024)
    throw new Error("OpenCode inline configuration is too large.");
  const config: unknown = content ? JSON.parse(content) : {};
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Invalid OpenCode inline configuration.");
  const current = config as Record<string, unknown>;
  const compaction = current.compaction;
  if (
    compaction !== undefined &&
    (!compaction || typeof compaction !== "object" || Array.isArray(compaction))
  )
    throw new Error("Invalid OpenCode compaction configuration.");
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...current,
      compaction: { ...(compaction as Record<string, unknown>), auto: mode === "on" },
    }),
  };
}
