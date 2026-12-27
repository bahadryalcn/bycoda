import { monotonicNow } from "../../../shared/lib/time/timestamps";

/**
 * The points one agent start passes, with the log's name for the stage that ends there. The turn
 * runner sets most of them, the process backend the launch, and each provider adapter
 * `initialized`. `sessionReady` is when an adapter that starts beside the checkpoint has its
 * provider session and asks to send the prompt.
 */
const STAGES = {
  checkpointStarted: "admitMs",
  prepared: "instructionsMs",
  launchRequested: "toolsMs",
  launched: "launchMs",
  processStarted: "processMs",
  initialized: "initializeMs",
  sessionReady: "sessionMs",
  promptSent: "sendMs",
  firstEvent: "firstEventMs",
} as const;
type StageMark = keyof typeof STAGES;
/** `checkpointed` ends no stage: the checkpoint runs beside the others. */
export type AgentStartupMark = StageMark | "checkpointed";

/** Waits that can fall inside any stage. Each has its own name and counts in no stage. */
export type AgentStartupWait = "checkpointWaitMs" | "modelListMs" | "helperAccountsMs";

export type AgentStartupFields = Record<string, string | number | boolean>;
export type AgentStartupOutcome = "ok" | "failed" | "cancelled";

type Startup = {
  startedAt: number;
  marks: Map<AgentStartupMark, number>;
  waits: { name: AgentStartupWait; from: number; to?: number }[];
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
  const startup: Startup = {
    startedAt: monotonicNow(),
    marks: new Map(),
    waits: [],
    fields: {},
    report,
  };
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

/** Runs `work` and logs its time under `name` instead of in the stage it falls in. */
export async function timeAgentStartupWait<T>(
  id: string,
  name: AgentStartupWait,
  work: () => Promise<T>,
): Promise<T> {
  const wait: Startup["waits"][number] = { name, from: monotonicNow() };
  startups.get(sessionOf(id))?.waits.push(wait);
  try {
    return await work();
  } finally {
    wait.to = monotonicNow();
  }
}

/** How much of the time between two points at least one of the waits took. */
function waitedBetween(waits: Startup["waits"], start: number, end: number): number {
  let sum = 0;
  let counted = start;
  for (const { from, to = end } of [...waits].sort((a, b) => a.from - b.from)) {
    const until = Math.min(to, end);
    sum += Math.max(0, until - Math.max(from, counted));
    counted = Math.max(counted, until);
  }
  return sum;
}

function finish(sessionId: string, startup: Startup, outcome: AgentStartupOutcome) {
  startups.delete(sessionId);
  if (!startup.marks.has("launchRequested")) return;
  const now = monotonicNow();
  const stages: AgentStartupFields = {};
  const { marks, startedAt, waits } = startup;
  let previous = startup.startedAt;
  // The map keeps the order in which the points were passed.
  for (const [mark, at] of marks) {
    if (mark === "checkpointed") continue;
    const waited = waitedBetween(waits, previous, at);
    // A stage an adapter does not report is counted in the next one. One that never says its
    // session is ready opens it on the way to the prompt.
    const stage = mark === "promptSent" && !marks.has("sessionReady") ? "sessionMs" : STAGES[mark];
    stages[stage] = Math.round(Math.max(0, at - previous - waited));
    previous = at;
  }
  for (const name of new Set(waits.map((wait) => wait.name))) {
    const own = waits.filter((wait) => wait.name === name);
    stages[name] = Math.round(waitedBetween(own, startedAt, now));
  }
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
