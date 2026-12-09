import type { HostStore } from "../store";
import { resolveVerifiedBykitBinary, type ResolveBykitBinaryOptions } from "./bykit-hook";

/** First bykit release that ships `bykit mcp` with `bykit_batch` and the 64 MB read cache. */
export const MINIMUM_BYKIT_MCP_VERSION = "0.4.9";

export type BykitMcpLaunch = {
  command: string;
  args: ["mcp"];
};

type SettingsStore = Pick<HostStore, "ready" | "db">;

/**
 * Resolves the launch-time `{ command, args: ["mcp"] }` descriptor when `bykitInstructions` is
 * enabled and a verified `bykit >= 0.4.9` binary is available on the Host. Returns `undefined`
 * otherwise so missing or older binaries never wire an incompatible MCP server.
 */
export async function resolveBykitMcpLaunch(
  store: SettingsStore,
  options?: ResolveBykitBinaryOptions,
): Promise<BykitMcpLaunch | undefined> {
  const verified = await resolveVerifiedBykitBinary(store, MINIMUM_BYKIT_MCP_VERSION, options);
  if (!verified) return undefined;
  return { command: verified.path, args: ["mcp"] };
}
