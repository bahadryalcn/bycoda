import { stat } from "node:fs/promises";
import type { HostStore } from "../store";
import { resolveVerifiedBykitBinary, type ResolveBykitBinaryOptions } from "./bykit-hook";
import { compareBykitVersions } from "./bykit-path";

/** First bykit release that ships `bykit mcp` with `bykit_batch` and the 64 MB read cache. */
export const MINIMUM_BYKIT_MCP_VERSION = "0.4.9";

/** First bykit release that ships `bykit mcp --cwd <PATH>` for explicit worktree binding. */
export const MINIMUM_BYKIT_MCP_CWD_VERSION = "0.4.11";

export type BykitMcpLaunch = {
  command: string;
  args: ["mcp"] | ["mcp", "--cwd", string];
};

export interface ResolveBykitMcpOptions extends ResolveBykitBinaryOptions {
  /** Session workspace directory to bind via `bykit mcp --cwd <PATH>` when supported. */
  cwd?: string;
}

type SettingsStore = Pick<HostStore, "ready" | "db">;

async function validDirectory(cwd: string | undefined): Promise<string | undefined> {
  const trimmed = cwd?.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;
  try {
    return (await stat(trimmed)).isDirectory() ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the launch-time `{ command, args }` descriptor when `bykitInstructions` is enabled
 * and a verified `bykit >= 0.4.9` binary is available on the Host. Binds `--cwd <dir>` when a
 * valid session directory is provided and `bykit >= 0.4.11`. Returns `undefined` otherwise so
 * missing or older binaries never wire an incompatible MCP server.
 */
export async function resolveBykitMcpLaunch(
  store: SettingsStore,
  options?: ResolveBykitMcpOptions,
): Promise<BykitMcpLaunch | undefined> {
  const verified = await resolveVerifiedBykitBinary(store, MINIMUM_BYKIT_MCP_VERSION, options);
  if (!verified) return undefined;
  const cwd =
    compareBykitVersions(verified.version, MINIMUM_BYKIT_MCP_CWD_VERSION) >= 0
      ? await validDirectory(options?.cwd)
      : undefined;
  return {
    command: verified.path,
    args: cwd ? ["mcp", "--cwd", cwd] : ["mcp"],
  };
}
