import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/model/crew";

/** Conversation views retain profile identity while excluding private instructions. */
export function redactCrewProfiles<
  T extends { definitions: CrewDefinition[]; agents: SavedCrewAgent[] },
>(view: T) {
  return {
    ...view,
    definitions: view.definitions.map((definition) => ({
      ...definition,
      agents: definition.agents.map((agent) => ({ ...agent, instructions: "" })),
    })),
    agents: view.agents.map((agent) => ({ ...agent, instructions: "" })),
  };
}

/** Read-view redaction of a crew task: no prompt, feedback, notes, summaries or reviewer instructions. */
export function redactCrewTask(task: HostTask) {
  const { attachments: _attachments, ...visible } = task;
  return {
    ...visible,
    prompt: "",
    retryFeedback: undefined,
    reviewNotes: [],
    attemptHistory: task.attemptHistory?.slice(-20).map((attempt) => ({
      attempt: attempt.attempt,
      at: attempt.at,
      workerSessionId: attempt.workerSessionId,
      reviewerSessionId: attempt.reviewerSessionId,
      verdict: attempt.verdict,
      reviewOnly: attempt.reviewOnly,
      workerSummary: "",
      note: "",
      findings: [],
    })),
    reviewerConfig: task.reviewerConfig ? { ...task.reviewerConfig, instructions: "" } : undefined,
    verification: task.verification
      ? {
          ...task.verification,
          command: task.verification.command
            ? {
                ...task.verification.command,
                output: task.verification.command.output.slice(0, 1000),
              }
            : undefined,
        }
      : undefined,
  };
}
