import { monotonicNow } from "../../../shared/lib/time/timestamps";

/**
 * Points one agent start passes, in order. The turn runner sets most of them, the process backend
 * the launch, and each provider adapter `initialized`. The checkpoint runs beside them: the
 * process starts meanwhile, and `checkpointWaitMs` is what the prompt still waited for it.
 */
const MARKS = [
  "checkpointStarted",
  "prepared",
  "launchRequested",
  "launched",
  "processStarted",
  "initialized",
  "promptReleased",
  "promptSent",
  "firstEvent",
] as const;
type StageMark = (typeof MARKS)[number];
export type AgentStartupMark = StageMark | "checkpointed";

/** The stage that ends at each mark, as it is named in the log. */
const STAGES: Record<StageMark, string> = {
  checkpointStarted: "admitMs",
  prepared: "instructionsMs",
  launchRequested: "toolsMs",
  launched: "launchMs",
  processStarted: "processMs",
  initialized: "initializeMs",
  promptReleased: "checkpointWaitMs",
  promptSent: "sessionMs",
  firstEvent: "firstEventMs",
};

export type AgentStartupFields = Record<string, string | number | boolean>;
export type AgentStartupOutcome = "ok" | "failed" | "cancelled";

type Startup = {
  startedAt: number;
  marks: Map<AgentStartupMark, number>;
  fields: AgentStartupFields;
  report: (outcome: AgentStartupOutcome, fields: AgentStartupFields) => void;
};

const startups = new Map<string, Startup>();
/** Some adapters run a session's process under `<session>#<n>`. */
const sessionOf = (id: string) => id.replace(/#\d+$/, "");

/**
 * Times the start of one turn's agent. `report` runs once, at the first event or at `end`, and only
 * when the turn opened a new process: a turn sent to a warm agent reports nothing.
 */
export function beginAgentStartup(
  sessionId: string,
  report: Startup["report"],
): { end(outcome: AgentStartupOutcome): void } {
  const startup: Startup = { startedAt: monotonicNow(), marks: new Map(), fields: {}, report };
  startups.set(sessionId, startup);
  return {
    end: (outcome) => {
      if (startups.get(sessionId) === startup) finish(sessionId, startup, outcome);
    },
  };
}

/** Records a point of the session's start; later repeats and sessions without one are ignored. */
export function markAgentStartup(
  id: string,
  mark: AgentStartupMark,
  fields?: AgentStartupFields,
): void {
  const sessionId = sessionOf(id);
  const startup = startups.get(sessionId);
  if (!startup) return;
  if (!startup.marks.has(mark)) startup.marks.set(mark, monotonicNow());
  Object.assign(startup.fields, fields);
  if (mark === "firstEvent") finish(sessionId, startup, "ok");
}

function finish(sessionId: string, startup: Startup, outcome: AgentStartupOutcome) {
  startups.delete(sessionId);
  if (!startup.marks.has("launchRequested")) return;
  const now = monotonicNow();
  const stages: AgentStartupFields = {};
  let previous = startup.startedAt;
  for (const mark of MARKS) {
    const at = startup.marks.get(mark);
    // A stage an adapter does not report is counted in the next one.
    if (at === undefined) continue;
    stages[STAGES[mark]] = Math.round(Math.max(0, at - previous));
    previous = Math.max(previous, at);
  }
  const { marks, startedAt } = startup;
  const checkpointStarted = marks.get("checkpointStarted");
  const checkpointed = marks.get("checkpointed");
  const launched = marks.get("launched");
  if (checkpointStarted !== undefined && checkpointed !== undefined)
    stages.checkpointMs = Math.round(checkpointed - checkpointStarted);
  if (launched !== undefined) stages.toProcessMs = Math.round(launched - startedAt);
  startup.report(outcome, {
    totalMs: Math.round(now - startup.startedAt),
    ...stages,
    ...startup.fields,
  });
}
