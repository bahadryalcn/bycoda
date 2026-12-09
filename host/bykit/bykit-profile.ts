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
  /** Latest published bykit version seen by the Host updater, if checked. */
  latestVersion?: string | null;
  /** True when a newer bykit release is available to install. */
  updateAvailable?: boolean;
  /** Whether the Host installs verified bykit updates automatically in the background. */
  autoUpdate?: boolean;
  /** True while a release check is in flight. */
  checking?: boolean;
  /** True while a verified update download/install is in flight. */
  updating?: boolean;
  /** Last update check or install failure message, cleared on the next success. */
  updateError?: string | null;
  /** Timestamp (epoch ms) of the last completed release check, if any. */
  checkedAt?: number | null;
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

/** Harnesses with native file read/edit tools that do not need shell-patch file-edit guidance. */
const NATIVE_FILE_TOOL_HARNESSES = new Set([
  "claude",
  "antigravity",
  "gemini",
  "codex",
  "opencode",
]);

export function hasNativeFileTools(harness?: string): boolean {
  return !!harness && NATIVE_FILE_TOOL_HARNESSES.has(harness);
}

/** Formats the OS-, role-, and harness-specific bykit runtime guidance without overriding Bycoda browser tools. */
export function formatBykitHint(options?: {
  platform?: NodeJS.Platform;
  role?: BykitHintRole;
  nativeTools?: Partial<BykitNativeTools>;
  harness?: string;
}): string {
  const profile = bykitPlatformProfile(options?.platform);
  const role = options?.role ?? "owner";
  const hasRg = options?.nativeTools?.rg ?? true;
  const nativeFiles = hasNativeFileTools(options?.harness);
  const ownerQueries =
    profile === "windows"
      ? "map, find, symbol, refs, diff, json, sql, port, http, page/shot"
      : hasRg
        ? "map, symbol, refs, diff, json, sql, port, page/shot"
        : "map, find, symbol, refs, diff, json, sql, port, page/shot";
  const childQueries =
    profile === "windows" || !hasRg
      ? "map, find, symbol, refs, diff, json, sql"
      : "map, symbol, refs, diff, json, sql";
  const queries = role === "child" ? childQueries : ownerQueries;

  if (nativeFiles) {
    if (role === "child") {
      const windowsNote =
        profile === "windows"
          ? " On Windows, avoid script-editing existing files (CRLF/LF & UTF-8 risk)."
          : "";
      return `Use bykit run -- <test/build> for compact errors/logs, and bykit for ${queries}.${windowsNote}`;
    }
    if (profile === "windows") {
      return `Prefer bykit_batch MCP for multi-file reads/searches, bykit run -- <test/build> for compact logs, and bykit for ${queries}. Avoid script-editing (CRLF/LF & UTF-8).`;
    }
    return `Prefer bykit_batch MCP for multi-file reads/searches, bykit run -- <test/build> for compact logs, and bykit for ${queries} (bykit <cmd> --help).`;
  }

  if (role === "child") {
    const edit = profile === "windows" ? "edit (stdin, preserves CRLF/LF & UTF-8)" : "edit (stdin)";
    return `Use bykit run -- <test/build> for compact errors/logs, and bykit for ${queries}, ${edit}.`;
  }
  const edit =
    profile === "windows"
      ? "edit (stdin, CRLF/LF & UTF-8; bykit <cmd> --help)"
      : "edit (stdin; bykit <cmd> --help)";
  return `Use bykit_batch MCP for multi-file reads/searches, bykit run -- <test/build> for logs, and bykit for ${queries}, ${edit}.`;
}
