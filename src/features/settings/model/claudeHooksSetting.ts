import { loadAgentDefault, saveAgentDefault, subscribeAgentDefaults } from "./agentDefaultsStore";

export const CLAUDE_HOOKS_DEFAULT = true;

/** A Host-owned agent default, so the Claude adapter running in the Host sees the owner's choice. */
export const subscribeClaudeHooks = subscribeAgentDefaults;

export function loadClaudeHooks(): boolean {
  return loadAgentDefault("claudeHooks");
}

export function saveClaudeHooks(value: boolean) {
  saveAgentDefault("claudeHooks", value);
}
