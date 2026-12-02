import { runtimeAutomaticSubagents } from "./automaticSubagents";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  CROSS_SUBAGENTS_KEY,
  decodeAdvisor,
  decodeSubagents,
  nativeAdvisor,
} from "../../../shared/model/host-contracts/delegation";
import type { RuntimeHintThread, RuntimeToolCapabilities } from "./runtimeGuidance";

/**
 * Runtime guidance for the owner's cross-provider advisor and subagents.
 * Empty when neither is set, so the hint stays out of ordinary sessions.
 */
export function delegationGuidance(
  settings: Readonly<Record<string, string>> | undefined,
  thread?: RuntimeHintThread,
  availability?: Pick<RuntimeToolCapabilities, "advisor" | "subagents">,
): string {
  const offered = availability?.subagents === false ? undefined : settings?.[CROSS_SUBAGENTS_KEY];
  const automatic = offered === "auto";
  const subagents = automatic ? runtimeAutomaticSubagents(thread) : decodeSubagents(offered);
  const ceiling = settings?.[CROSS_SUBAGENT_MAX_EFFORT_KEY];
  const advisor =
    availability?.advisor === false ? undefined : decodeAdvisor(settings?.[CROSS_ADVISOR_KEY]);
  if (!subagents.length && !advisor && !automatic) return "";
  const native =
    thread?.harness === "claude"
      ? subagents.filter(
          (ref) =>
            ref.harness === "claude" &&
            (ref.providerAccountId ?? "default") === (thread.providerAccountId ?? "default"),
        )
      : [];
  const nativeAgent = !ceiling && native.length === 1 && (!automatic || subagents.length === 1);
  // A provider that can select ACP after hint assembly cannot claim native suppression here.
  const nativeSuppressed = ["claude", "codex", "grok"].some(
    (harness) => harness === thread?.harness,
  );
  const advisorText = advisor
    ? `For a read-only second opinion, use ${nativeAdvisor(thread?.harness, settings, thread?.providerAccountId) ? "your configured native advisor" : "conversation:agents.consult"}.`
    : "";
  const subagentText =
    subagents.length || automatic
      ? [
          "Discover selected subagents with conversation:agents.options before delegating.",
          nativeAgent
            ? "Your native agent is fixed to its configured model."
            : nativeSuppressed
              ? "Built-in subagents are off."
              : "",
          // Owner decisions 2026-11-07 and 2026-11-12 (feature-providers decisions.md): no
          // routing between the selected models, but splittable work is delegated unasked.
          "Delegate independent parts without being asked and keep small, sequential or single-file work yourself. Pick the selected model that fits each part: usefulness first, then cost.",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  return [subagentText, advisorText].filter(Boolean).join(" ");
}
