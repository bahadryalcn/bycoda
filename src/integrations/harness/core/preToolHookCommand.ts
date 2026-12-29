import type { McpBridge } from "./mcpTransport";

export type PreToolHookBridgeProvider = "claude" | "codex";

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

function formatWindowsArg(token: string): string | undefined {
  if (!token || /[\0\r\n"$`]/.test(token)) return undefined;
  const normalized = token.replace(/\\/g, "/");
  return /[\s/()&|<>^%]/.test(normalized) ? `"${normalized}"` : normalized;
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
  for (const token of rawTokens) {
    const part = isWindows ? formatWindowsArg(token) : formatPosixArg(token);
    if (!part) return undefined;
    formatted.push(part);
  }
  return formatted.join(" ");
}
