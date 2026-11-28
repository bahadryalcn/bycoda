import { t } from "../../../shared/i18n";
import type { AssistantProfilePatch } from "../../../shared/model/host-contracts/assistant";

/** One answer to "how freely may the assistant work?". Each preset sets the five job controls
 * together; any other combination is "custom" and keeps the owner's individual choices. */
export type AssistantWorkPreset = "watch" | "ask" | "free" | "full-autonomy";

type PresetValues = Required<
  Pick<AssistantProfilePatch, "autonomy" | "planApproval" | "confirmJobs" | "allowRoutineQuestions">
> & {
  runtimeMode: "supervised" | "full-access";
  /** Set only by a preset that changes the critical exclusions; the others leave them alone. */
  criticalExclusions?: NonNullable<AssistantProfilePatch["criticalExclusions"]>;
};

export const ASSISTANT_WORK_PRESETS: Record<AssistantWorkPreset, PresetValues> = {
  watch: {
    autonomy: "report",
    planApproval: "always",
    confirmJobs: true,
    allowRoutineQuestions: false,
    runtimeMode: "supervised",
  },
  ask: {
    autonomy: "chief",
    planApproval: "large",
    confirmJobs: true,
    allowRoutineQuestions: true,
    runtimeMode: "supervised",
  },
  free: {
    autonomy: "chief",
    planApproval: "never",
    confirmJobs: false,
    allowRoutineQuestions: true,
    runtimeMode: "full-access",
  },
  // Owner decision D6 (2026-11-28): never the default. Spend is the one default exclusion
  // dropped; deleting, pushing to main, sending and Computer use keep their approvals.
  "full-autonomy": {
    autonomy: "chief",
    planApproval: "never",
    confirmJobs: false,
    allowRoutineQuestions: true,
    runtimeMode: "full-access",
    criticalExclusions: [
      "pushMain",
      "deleteProject",
      "deleteSession",
      "sendMessages",
      "computerUse",
    ],
  },
};

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/** The translated label and one-line description of a preset; call it while rendering. */
export function assistantWorkPresetText(name: AssistantWorkPreset): {
  label: string;
  description: string;
} {
  switch (name) {
    case "watch":
      return {
        label: t("Only watch"),
        description: t("Talks with you and reports what happens. Starts no jobs."),
      };
    case "ask":
      return {
        label: t("Work and ask"),
        description: t("Runs jobs you assign. Asks before commands, file changes and big plans."),
      };
    case "free":
      return {
        label: t("Work freely"),
        description: t(
          "Runs jobs without asking. Commands and file changes run without confirmation.",
        ),
      };
    case "full-autonomy":
      return {
        label: t("Full autonomy"),
        description: t(
          "Starts jobs, tasks, goals and crews without asking. Messaging sessions, commands, terminals, dev servers, deleting, pushing to main, sending and Computer use still ask.",
        ),
      };
  }
}

/** The preset the profile matches exactly, or "custom". A profile without a worker model
 * matches by its job controls alone, since there is no permission to compare. */
export function assistantWorkPreset(value: AssistantProfilePatch): AssistantWorkPreset | "custom" {
  // Presets that pin the exclusions come first so "free", which ignores them, cannot shadow one.
  const entries = (
    Object.entries(ASSISTANT_WORK_PRESETS) as [AssistantWorkPreset, PresetValues][]
  ).sort(([, a], [, b]) => Number(!!b.criticalExclusions) - Number(!!a.criticalExclusions));
  for (const [name, preset] of entries) {
    if (
      preset.criticalExclusions &&
      !sameSet(preset.criticalExclusions, value.criticalExclusions ?? [])
    )
      continue;
    if (
      value.autonomy === preset.autonomy &&
      (value.planApproval ?? "large") === preset.planApproval &&
      (value.confirmJobs ?? false) === preset.confirmJobs &&
      (value.allowRoutineQuestions ?? false) === preset.allowRoutineQuestions &&
      (!value.execution || value.execution.runtimeMode === preset.runtimeMode)
    )
      return name;
  }
  return "custom";
}

/** The profile patch a preset applies. The worker model is kept; only its permission changes.
 * A job preset without a worker model leaves `execution` for the caller to fill. */
export function applyAssistantWorkPreset(
  value: AssistantProfilePatch,
  name: AssistantWorkPreset,
): AssistantProfilePatch {
  const { runtimeMode, criticalExclusions, ...jobs } = ASSISTANT_WORK_PRESETS[name];
  return {
    ...jobs,
    ...(criticalExclusions ? { criticalExclusions: [...criticalExclusions] } : {}),
    ...(value.execution ? { execution: { ...value.execution, runtimeMode } } : {}),
  };
}
