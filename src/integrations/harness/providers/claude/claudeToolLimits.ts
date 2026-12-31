/** Everything that edits files or runs commands; a read-only crew member loses all of it. */
export const CLAUDE_WRITE_TOOLS: readonly string[] = [
  "Bash",
  "PowerShell",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
];

/**
 * The only built-in tools of an isolated read-only run (`--tools`). Unlike the removal list
 * above, this also leaves out subagents, skills and any tool a later CLI adds.
 */
export const CLAUDE_READ_TOOLS = "Read,Grep,Glob";

/**
 * Tools a Claude turn may not use. `subagentModel: "off"` means the owner's
 * subagent selection has no model Claude's native Agent tool can honor, so the
 * tool is removed instead of letting it pick any Claude model.
 */
/** Native-tool restrictions a Claude launch carries: owner-disabled skills, crew read-only. */
export type ClaudeNativeLimits = {
  disabledSkills?: readonly string[];
  nativeReadOnly?: boolean;
  /** An isolated run that only answers: no built-in tool and no browser. */
  noNativeTools?: boolean;
};

export function claudeDisallowedTools(
  input: { subagentModel?: string } & ClaudeNativeLimits,
): string[] {
  return [
    ...(input.nativeReadOnly ? CLAUDE_WRITE_TOOLS : []),
    ...(input.disabledSkills ?? []).map((name) => `Skill(${name})`),
    ...(input.subagentModel === "off" ? ["Agent", "Task"] : []),
    ...(input.nativeReadOnly || (input.subagentModel && input.subagentModel !== "default")
      ? ["Workflow"]
      : []),
  ];
}
