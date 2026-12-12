/** Token range the renderer offers for an Antigravity auto-compact window. */
const MIN_WINDOW = 50_000;
const MAX_WINDOW = 1_000_000;

/**
 * Per-session auto-compact threshold for an isolated `agy acp` child. The Antigravity CLI reads
 * `AGY_CLI_AUTO_COMPACT_OVERRIDE` (a token count) from its own environment, so the owner's
 * Antigravity settings file is never written. Only a primitive token count is accepted.
 */
export function antigravityCompactionEnv(args: Record<string, unknown>): Record<string, string> {
  const value = args.autoCompactWindow;
  if (value === undefined) return {};
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_WINDOW ||
    value > MAX_WINDOW ||
    args.binaryProvider !== "antigravity" ||
    args.genericAcpId ||
    !Array.isArray(args.args) ||
    args.args[0] !== "acp"
  )
    throw new Error("Invalid isolated Antigravity compaction setting.");
  return { AGY_CLI_AUTO_COMPACT_OVERRIDE: String(value) };
}
