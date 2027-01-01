import { asRecord } from "../../../../shared/lib/records";
import { HOOK_TIMEOUT_SECONDS } from "../../core/preToolHookCommand";

/**
 * App-server arguments that add Bycoda's command check for this process only. Codex keeps the
 * owner's own hooks beside it and no Codex file changes.
 */
export const codexPreToolHookArgs = (command: string): string[] => [
  "-c",
  // A JSON string is also a TOML basic string.
  `hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command=${JSON.stringify(command)},timeout=${HOOK_TIMEOUT_SECONDS}}]}]`,
];

/**
 * Thread config that trusts the hook above, from a `hooks/list` answer. Codex skips a hook it was
 * not told to trust. Only the exact command given on the command line is trusted.
 */
export function codexHookTrust(
  list: unknown,
  command: string,
): { "hooks.state": Record<string, { trusted_hash: string }> } | undefined {
  const folders = asRecord(list)?.data;
  for (const folder of Array.isArray(folders) ? folders : []) {
    const hooks = asRecord(folder)?.hooks;
    for (const entry of Array.isArray(hooks) ? hooks : []) {
      const hook = asRecord(entry);
      if (hook?.source !== "sessionFlags" || hook.command !== command) continue;
      const { key, currentHash } = hook;
      if (typeof key === "string" && typeof currentHash === "string")
        return { "hooks.state": { [key]: { trusted_hash: currentHash } } };
    }
  }
  return undefined;
}
