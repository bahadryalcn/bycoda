/** The Models page tabs, in display order. */
export const PROVIDERS_TABS = ["providers", "defaults", "work"] as const;
export type ProvidersTab = (typeof PROVIDERS_TABS)[number];

/** The tab that holds a searched setting; undefined leaves the current tab. */
export function providersTabForSetting(id: string | null): ProvidersTab | undefined {
  if (!id) return undefined;
  if (id === "models-order" || id === "models-roles") return "work";
  if (
    [
      "models-chat",
      "default-provider",
      "agent-clis",
      "models-delegation",
      "subagents",
      "advisor",
      "subagent-max-effort",
      "image-models",
      "bykit-instructions",
      "bykit-status",
      "bykit-auto-update",
    ].includes(id)
  )
    return "defaults";
  if (
    id === "harness-updates" ||
    id.startsWith("cli-path-") ||
    id === "enabled-models" ||
    id === "ollama-models" ||
    id === "ollama-port" ||
    id === "claude-hooks" ||
    id === "ollama-models" ||
    id === "ollama-port" ||
    id === "antigravity-account" ||
    id === "provider-accounts" ||
    id.startsWith("terminal-account-profiles") ||
    id.startsWith("acp-")
  ) {
    return "providers";
  }
  return undefined;
}
