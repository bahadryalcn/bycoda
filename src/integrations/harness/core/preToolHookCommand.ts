import type { McpBridge } from "./mcpTransport";

export type PreToolHookBridgeProvider = "claude" | "codex" | "antigravity" | "grok";

/** A hook that does not answer in time lets the command run, so a busy PC gets room. */
export const HOOK_TIMEOUT_SECONDS = 30;

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

function formatWindowsArg(token: string): string | undefined {
  if (!token || /[\0\r\n"$`]/.test(token)) return undefined;
  const normalized = token.replace(/\\/g, "/");
  return /[\s/()&|<>^%]/.test(normalized) ? `"${normalized}"` : normalized;
}

/**
 * The program in front of a Windows command. Codex runs its hooks in PowerShell, where a command
 * that starts with a quote is only a text. Quotes inside the path work there, in cmd and in bash.
 */
function formatWindowsProgram(path: string): string | undefined {
  if (!formatWindowsArg(path)) return undefined;
  return path
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => (/^[\w.:~-]*$/.test(part) ? part : `"${part}"`))
    .join("/");
}

function formatPosixArg(token: string): string | undefined {
  if (!token || /[\0\r\n]/.test(token)) return undefined;
  return /^[A-Za-z0-9_./:@=-]+$/.test(token) ? token : `'${token.replace(/'/g, "'\\''")}'`;
}

/**
 * Formats a shell-safe launch command for Bycoda's built-in `pre-tool-hook <provider> [--bykit]` CLI
 * using the verified conversation bridge (`node host.mjs` or dev `tsx host/cli.ts`).
 * Returns `undefined` when the bridge is absent or contains unsafe control characters.
 */
export function formatPreToolHookCommand(
  bridge: Pick<McpBridge, "command" | "args"> | null | undefined,
  provider: PreToolHookBridgeProvider,
  platform?: NodeJS.Platform,
  bykit = false,
): string | undefined {
  if (!bridge || typeof bridge.command !== "string" || !bridge.command.trim()) return undefined;
  const rawTokens = [
    bridge.command.trim(),
    ...bridge.args,
    "pre-tool-hook",
    provider,
    ...(bykit ? ["--bykit"] : []),
  ];
  const isWindows =
    platform === "win32" ||
    (platform === undefined &&
      rawTokens.some((token) => WINDOWS_DRIVE_RE.test(token) || token.includes("\\")));
  const formatted: string[] = [];
  for (const [index, token] of rawTokens.entries()) {
    const part = !isWindows
      ? formatPosixArg(token)
      : index === 0 && provider !== "claude"
        ? formatWindowsProgram(token)
        : formatWindowsArg(token);
    if (!part) return undefined;
    formatted.push(part);
  }
  return formatted.join(" ");
}
