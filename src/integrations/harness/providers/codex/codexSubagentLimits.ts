import { leanContext } from "../../core/nativeToolLimits";
import { codexAutoCompactConfig } from "./codexCompaction";

/** Keys present in codex-cli 0.169 (`memories.*`, `features.memories`, `skills.include_instructions`). */
const CODEX_MEMORIES_OFF = {
  "features.memories": false,
  "memories.use_memories": false,
  "memories.generate_memories": false,
};

const CODEX_SKILLS_OFF = {
  "skills.include_instructions": false,
};

const CODEX_LEAN_CONFIG = {
  ...CODEX_MEMORIES_OFF,
  ...CODEX_SKILLS_OFF,
};

/**
 * Thread config for thread/start and thread/resume. Codex's native subagents
 * inherit the main model, so they cannot be held to the owner's subagent
 * selection: `nativeSubagents: "off"` removes them and selected models run
 * through the Host agents tools, which enforce the selection. 0.167.2 removes the
 * agent tools with `agents.enabled`; 0.166.x needs the feature flags too.
 */
export function codexThreadConfig(
  base: Record<string, unknown> | undefined,
  modelSettings: Readonly<Record<string, string>> | undefined,
): Record<string, unknown> | undefined {
  const policy = modelSettings?.nativeSubagents;
  // A chat-only child needs neither provider memory nor the skill listing.
  const lean = leanContext(modelSettings) ? CODEX_LEAN_CONFIG : undefined;
  const memoriesOff =
    !lean && modelSettings?.codexMemories === "off" ? CODEX_MEMORIES_OFF : undefined;
  const skillsOff =
    !lean && modelSettings?.codexSkillInstructions === "off" ? CODEX_SKILLS_OFF : undefined;
  const compact = codexAutoCompactConfig(modelSettings);
  const overrides =
    compact || lean || memoriesOff || skillsOff
      ? { ...base, ...compact, ...lean, ...memoriesOff, ...skillsOff }
      : base;
  if (policy !== "off" && policy !== "on") return overrides;
  return {
    ...overrides,
    "agents.enabled": policy === "on",
    "features.multi_agent": policy === "on",
    // Off by default in Codex: "on" restores the default tools, it never opts into v2.
    "features.multi_agent_v2": false,
  };
}
