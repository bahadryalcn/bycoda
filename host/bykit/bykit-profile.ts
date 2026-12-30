import { resolveOnPath } from "../mcp/hub/launch";
// Compatibility fallback for older and PATH-only installs. Only the verified
// binary's live guidance may advertise newer commands such as inspect.
import snapshot from "./bykit-guidance.json";

export type BykitPlatformProfile = "windows" | "macos" | "linux";
export type BykitHintRole = "owner" | "child";
export type BykitSource = "managed" | "bundled" | "path" | "none";
export type BykitProbedTool = "rg" | "jq" | "sqlite3";
export type BykitNativeTools = Record<BykitProbedTool, boolean>;
export type BykitUpdateErrorCause = "checksum" | "rate_limit" | "network" | "download" | "install";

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
  /** Which operation `updateError` came from. Absent on older Hosts. */
  updateErrorOperation?: "check" | "install" | null;
  /** Structured cause of `updateError`. Absent on older Hosts. */
  updateErrorCause?: BykitUpdateErrorCause | null;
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

/** Antigravity runs Windows searches in PowerShell, without Codex's private rg.exe. */
export async function nativeSearchHint(
  harness: string,
  platform: NodeJS.Platform = process.platform,
  lookup?: Lookup,
): Promise<string> {
  if (platform !== "win32" || harness !== "antigravity") return "";
  return (await detectNativeTools(lookup)).rg
    ? ""
    : "PowerShell search: use Select-String or native search (rg not detected).";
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

/**
 * The binary's text names its commands and differs by version. That they replace the shell's own
 * readers is the Host's rule: with only the list, Opus kept reading with `cat` and `for` loops.
 */
const BYKIT_RULE =
  "Read and search files with bykit, never cat/sed/head/find/grep/rg/for loops/Get-Content. Join all steps in one command:";
const BYKIT_SEARCH_AND_READ = ["Search: bykit find 'A|B' DIR", "Files: bykit read F G:10-80 H"];

/** Formats the OS-, role-, and harness-specific bykit runtime guidance without overriding Bycoda browser tools. */
export function formatBykitHint(
  options?: {
    platform?: NodeJS.Platform;
    role?: BykitHintRole;
    nativeTools?: Partial<BykitNativeTools>;
    harness?: string;
  },
  guidance = snapshot,
): string {
  const profile = bykitPlatformProfile(options?.platform);
  const role = options?.role ?? "owner";
  const nativeFiles = hasNativeFileTools(options?.harness);
  const list = guidance[role].split("\n");
  // Every binary that prints its own commands also reads several files in one call. Its heading and
  // its own search and read lines would repeat these.
  const commands = (
    guidance === snapshot
      ? [BYKIT_RULE, ...list]
      : [
          BYKIT_RULE,
          ...BYKIT_SEARCH_AND_READ,
          ...list.filter((line) => !/:$|^bykit (?:read |find ')/.test(line)),
        ]
  ).join("\n");
  const edit = bykitEditHint(profile, nativeFiles);
  return edit ? commands + " " + edit : commands;
}

export function bykitEditHint(profile: BykitPlatformProfile, nativeFiles: boolean): string {
  if (nativeFiles)
    return `Edit: ${profile === "windows" ? "edit tool (CRLF/LF & UTF-8)" : "edit tool"} or bykit replace OLD NEW PATH --apply, never sed -i/scripts.`;
  return profile === "windows" ? "bykit edit (stdin, CRLF/LF & UTF-8)." : "bykit edit (stdin).";
}
