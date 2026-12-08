import { resolveOnPath } from "../mcp/hub/launch";

export type BykitPlatformProfile = "windows" | "macos" | "linux";
export type BykitHintRole = "owner" | "child";
export type BykitSource = "managed" | "bundled" | "path" | "none";
export type BykitProbedTool = "rg" | "jq" | "sqlite3";
export type BykitNativeTools = Record<BykitProbedTool, boolean>;

export interface BykitStatusSnapshot {
  available: boolean;
  enabled: boolean;
  source: BykitSource;
  version: string | null;
  platform: BykitPlatformProfile;
  missingTools: BykitProbedTool[];
}

export const PROBED_NATIVE_TOOLS: readonly BykitProbedTool[] = ["rg", "jq", "sqlite3"];

const LOOKUP_DEADLINE_MS = 1_500;
const CACHE_MS = 60_000;

type Lookup = (command: string) => Promise<string | undefined>;

let cachedTools: { at: number; tools: BykitNativeTools } | undefined;

/** Maps Node's platform tag to the bykit OS guidance profile. */
export function bykitPlatformProfile(
  platform: NodeJS.Platform = process.platform,
): BykitPlatformProfile {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  return "linux";
}

async function probeTool(command: BykitProbedTool, lookup: Lookup): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_DEADLINE_MS);
  });
  const found = await Promise.race([lookup(command).catch(() => undefined), deadline]).finally(() =>
    clearTimeout(timer),
  );
  return !!found;
}

/**
 * Probes which native CLI tools are present on PATH.
 * Each probe has a bounded deadline and the combined result is cached for a minute.
 */
export async function detectNativeTools(
  lookup: Lookup = (command) => resolveOnPath(command),
  now: () => number = Date.now,
): Promise<BykitNativeTools> {
  if (cachedTools && now() - cachedTools.at < CACHE_MS) return { ...cachedTools.tools };
  const results = await Promise.all(
    PROBED_NATIVE_TOOLS.map(async (tool) => [tool, await probeTool(tool, lookup)] as const),
  );
  const tools = Object.fromEntries(results) as BykitNativeTools;
  cachedTools = { at: now(), tools };
  return { ...tools };
}

export function resetNativeToolsCache(): void {
  cachedTools = undefined;
}

/** Formats the OS- and role-specific bykit runtime guidance without overriding Bycoda browser tools. */
export function formatBykitHint(options?: {
  platform?: NodeJS.Platform;
  role?: BykitHintRole;
  nativeTools?: Partial<BykitNativeTools>;
}): string {
  const profile = bykitPlatformProfile(options?.platform);
  const role = options?.role ?? "owner";
  const hasRg = options?.nativeTools?.rg ?? true;
  const explore = hasRg
    ? "map, multi-range read, symbol, refs, deps"
    : "map, find, multi-range read, symbol, refs, deps";
  const childExplore = hasRg
    ? "map, read, symbol, refs, deps"
    : "map, find, read, symbol, refs, deps";
  if (role === "child") {
    if (profile === "windows") {
      return "Never write files via python/node/shell scripts. Native edits for 1-2 small files; for 3+ files use atomic bykit edit (stdin). Use bykit for find, map, read, symbol, refs, diff, run -- <cmd>, json, sql.";
    }
    return `Never write files via python/node/shell scripts. Native edits for 1-2 small files; for 3+ files use atomic bykit edit (stdin). Use bykit for ${childExplore}, diff, run -- <cmd>, json, sql.`;
  }
  if (profile === "windows") {
    return "Never write files via python/node/shell scripts. Native edits for 1-2 small files; for 3+ files or bulk patches use atomic bykit edit via stdin (preserves CRLF/LF & UTF-8; see bykit skill). Use bykit for map, find, multi-range read, symbol, refs, diff, run -- <cmd>, json, sql, port, http (bykit <cmd> --help).";
  }
  return `Never write files via python/node/shell scripts. Native edits for 1-2 small files; for 3+ files or bulk patches use atomic bykit edit via stdin (see bykit skill). Use bykit for ${explore}, diff, run -- <cmd>, log, json, sql, port, wait (bykit <cmd> --help).`;
}
