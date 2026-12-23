import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  additionalProviderFiles,
  inventoryFiles,
  providerDeclaresServer,
} from "../mcp/hub/inventory-sources";
import { providerAccountDir } from "../providers/provider-accounts";
import type { HostStore } from "../store";
import { resolveVerifiedBykitBinary, type ResolveBykitBinaryOptions } from "./bykit-hook";
import { compareBykitVersions } from "./bykit-path";

/** First bykit release that ships `bykit mcp` with `bykit_batch` and the 64 MB read cache. */
export const MINIMUM_BYKIT_MCP_VERSION = "0.4.9";

/** First bykit release that ships `bykit mcp --cwd <PATH>` for explicit worktree binding. */
export const MINIMUM_BYKIT_MCP_CWD_VERSION = "0.4.11";
const MINIMUM_BYKIT_BATCH_ONLY_VERSION = "0.4.20";

/**
 * From this release `bykit setup` leaves Claude without the MCP server: its tool schemas cost
 * tokens in every model turn, and Claude reaches the same commands through the CLI and hook.
 */
const CLAUDE_CLI_ONLY_VERSION = "0.4.34";

type McpPrefix = ["mcp"] | ["mcp", "--batch-only"];

export type BykitMcpLaunch = {
  command: string;
  args: McpPrefix | [...McpPrefix, "--cwd", string];
};

export interface ResolveBykitMcpOptions extends ResolveBykitBinaryOptions {
  /** Session workspace directory to bind via `bykit mcp --cwd <PATH>` when supported. */
  cwd?: string;
  harness?: string;
  /** Delegated sessions use the compact read-only schema when available. */
  child?: boolean;
  providerAccountId?: string;
  home?: string;
}

type SettingsStore = Pick<HostStore, "ready" | "db">;

// ACP merges native config and the session's mcpServers array. Inspect only the
// selected account and worktree. A merged Hub inventory also contains other accounts.
async function hasNativeBykit({
  harness,
  providerAccountId: id,
  cwd,
  home = homedir(),
}: ResolveBykitMcpOptions) {
  if (!harness || !["gemini", "antigravity", "cursor", "grok", "hermes"].includes(harness))
    return false;
  let account: string | null = null;
  if ((harness === "grok" || harness === "antigravity") && id && id !== "default") {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return true;
    account = await providerAccountDir(harness, id);
    if (!account) return true;
  }
  const files = inventoryFiles(process.env, harness === "antigravity" && account ? account : home);
  if (harness === "grok") files.grokHome = account ?? process.env.GROK_HOME;
  const candidates = additionalProviderFiles(files).filter((f) => f.provider === harness);
  if (harness === "antigravity" && !account && process.env.GEMINI_HOME?.trim() && candidates[0]) {
    candidates[0].path = join(process.env.GEMINI_HOME.trim(), "config", "mcp_config.json");
  }
  if (cwd)
    candidates.push(...additionalProviderFiles(files, cwd).filter((f) => f.provider === harness));
  return (
    await Promise.all(
      candidates.map(async (file) => {
        const info = await stat(file.path).catch(() => undefined);
        return (
          !!info?.isFile() && info.size <= 2 * 1024 * 1024 && providerDeclaresServer(file, "bykit")
        );
      }),
    )
  ).some(Boolean);
}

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
 * missing or older binaries never wire an incompatible MCP server, and for Claude from 0.4.34.
 */
export async function resolveBykitMcpLaunch(
  store: SettingsStore,
  options?: ResolveBykitMcpOptions,
): Promise<BykitMcpLaunch | undefined> {
  const verified = await resolveVerifiedBykitBinary(store, MINIMUM_BYKIT_MCP_VERSION, options);
  if (!verified) return undefined;
  if (
    options?.harness === "claude" &&
    compareBykitVersions(verified.version, CLAUDE_CLI_ONLY_VERSION) >= 0
  )
    return undefined;
  if (options && (await hasNativeBykit(options))) return undefined;
  const cwd =
    compareBykitVersions(verified.version, MINIMUM_BYKIT_MCP_CWD_VERSION) >= 0
      ? await validDirectory(options?.cwd)
      : undefined;
  const compact =
    options?.child && compareBykitVersions(verified.version, MINIMUM_BYKIT_BATCH_ONLY_VERSION) >= 0;
  const prefix: McpPrefix = compact ? ["mcp", "--batch-only"] : ["mcp"];
  return { command: verified.path, args: cwd ? [...prefix, "--cwd", cwd] : prefix };
}
