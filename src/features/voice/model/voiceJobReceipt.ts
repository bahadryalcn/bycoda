import { t } from "../../../shared/i18n";
export type VoiceJobHold =
  | "report"
  | "hours"
  | "budget"
  | "paused"
  | "noExecution"
  | "disabled"
  | "limits"
  | "noModel"
  | "dependency"
  | "permission";
type ReceiptJob = { id: string; title: string; status: string };
/** A proposal without a matching acceptance receipt. */
type UnresolvedJob = {
  title: string;
  reason: "refused" | "unconfirmed" | "mismatch" | "dependency";
};

const NEXT: Record<VoiceJobHold, string> = {
  report:
    "Jobs wait because the assistant is in report mode; the owner can switch to Jobs mode in Room settings.",
  hours:
    "Jobs wait because it is outside the assistant's working hours; they start when hours open.",
  budget:
    "Jobs wait because the assistant's budget is used up; the owner can raise it in Room settings.",
  paused: "Jobs wait because the assistant is paused; the owner can resume it in the Room.",
  noExecution:
    "Jobs wait because no execution model is selected; the owner can pick one in Room settings.",
  disabled:
    "Jobs wait because the assistant is turned off; the owner can turn it on in Room settings.",
  limits:
    "Jobs wait because every model in the pool is at its limit; they start after the limit resets.",
  noModel:
    "Jobs wait because no model in the pool can run them; the owner can add one in Room settings.",
  permission:
    "Jobs wait because the assistant's permission level does not allow changing this project; the owner can raise it in Room settings.",
  dependency:
    "A job waits for the job it was told to follow; it starts when that job is done, and stays queued if that job failed or was cancelled.",
};
const QUEUED = "Jobs are queued and start as soon as the assistant picks them up.";
/** Statuses that are not a start: they must not be described as queued. */
const NEXT_STATUS: Record<string, string> = {
  failed: "A job failed; open the Room to see why.",
  cancelled: "A job was cancelled; open the Room to see why.",
  paused: "A job is paused; the owner can resume it in the Room.",
};
const UNRESOLVED: Record<UnresolvedJob["reason"], string> = {
  refused: "this dispatch was refused before the job was sent",
  unconfirmed: "whether it was saved is unconfirmed; check the Room before proposing it again",
  mismatch: "a different job already holds its request key; open the Room to check it",
  dependency: "the job it waits for has no confirmed receipt",
};
const STARTED = ["planning", "running", "stalled", "waiting", "done"];

/** Tool result for confirmed jobs and proposals still missing a matching receipt. */
export async function voiceJobReceipt(
  jobs: readonly ReceiptJob[],
  request: (input: {
    op: "snapshot";
    limit: number;
  }) => Promise<{ snapshot?: { jobHolds?: Record<string, VoiceJobHold> } }>,
  unresolved: readonly UnresolvedJob[] = [],
) {
  // A failed read only loses the reason; the jobs are already accepted.
  const holds = jobs.length
    ? await request({ op: "snapshot", limit: 100 }).then(
        (response) => response.snapshot?.jobHolds,
        () => undefined,
      )
    : undefined;
  const rows = jobs.map((job) => {
    const started = STARTED.includes(job.status)
      ? true
      : job.status === "queued"
        ? false
        : undefined;
    const holdReason = started === false ? holds?.[job.id] : undefined;
    return {
      id: job.id,
      title: job.title,
      status: job.status,
      ...(started === undefined ? {} : { started }),
      ...(holdReason ? { holdReason } : {}),
    };
  });
  const waiting = rows.filter((row) => !row.started);
  const reasons = waiting.map(
    (row) => (row.holdReason ? NEXT[row.holdReason] : NEXT_STATUS[row.status]) ?? QUEUED,
  );
  const started = !waiting.length ? "Jobs started." : [...new Set(reasons)].join(" ");
  if (!unresolved.length) return { status: "accepted", jobs: rows, next: started };
  const missing = unresolved
    .map((job) => `${JSON.stringify(job.title)}: ${UNRESOLVED[job.reason]}`)
    .join("; ");
  const status = rows.length
    ? "partial"
    : unresolved.some(({ reason }) => reason === "unconfirmed")
      ? "uncertain"
      : "refused";
  return {
    status,
    jobs: rows,
    unresolved: unresolved.map(({ title, reason }) => ({ title, reason })),
    next: `${rows.length ? `${started} ` : ""}Unresolved proposals: ${missing}.`,
  };
}

type AcceptedJob = {
  kind?: string;
  status: string;
  quickResult?: { noteId?: string; automationId?: string };
};

/** Spoken summary after the owner starts jobs from the review. */
export function voiceJobsAcceptedSpeech(jobs: readonly AcceptedJob[]) {
  const project = jobs.filter((job) => job.kind !== "quick").length;
  const done = (key: "noteId" | "automationId") =>
    jobs.filter((job) => job.kind === "quick" && job.status === "done" && job.quickResult?.[key])
      .length;
  const slots = { p0: done("noteId"), p1: done("automationId"), p2: project };
  return project === 1
    ? t("{p0} personal notes saved. {p1} automations created. 1 project job accepted.", slots)
    : t("{p0} personal notes saved. {p1} automations created. {p2} project jobs accepted.", slots);
}
