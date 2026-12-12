/**
 * The local voice route's last step when a spoken turn runs out of tool calls: unfinished work the
 * owner asked for may be handed to durable work (Assistant jobs or a coding session) instead of
 * stopping and waiting for the owner to say "continue". Only positive evidence from the actual
 * result shapes counts as taken; anything unrecognized is uncertain and blocks any further effect.
 */
import { isTurkish } from "./voiceAssistantNotices";
import { isTrackedVoiceWork } from "./voiceWorkLedger";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Tools that can carry work on after the spoken turn ends. */
export const VOICE_HANDOFF_TOOL_NAMES = ["give_jobs", "submit_work", "app_tool_call"] as const;

/** A project job carries work on; a quick note or automation is a separate owner request. */
const projectJob = (job: unknown) =>
  record(job) &&
  (job.kind === "project" || job.kind === undefined) &&
  job.quickAction === undefined;

/**
 * Only a call that hands work to durable execution qualifies. Reads, views, desktop actions and
 * quick notes or automations never do, so the cap never creates one implicitly.
 */
export function isVoiceDurableHandoff(name: string, args: Record<string, unknown>) {
  if (name === "submit_work") return true;
  if (name === "give_jobs")
    return Array.isArray(args.jobs) && args.jobs.length > 0 && args.jobs.every(projectJob);
  if (name !== "app_tool_call" || args.family !== "workspace") return false;
  const input = record(args.input) ? args.input : {};
  return (
    args.action === "workspace.sessions.submit" ||
    (args.action === "workspace.sessions.create" && input.submit === true)
  );
}

/** Whether a call may change something: only then can it leave a possibly dispatched effect. */
export function voiceCallMayMutate(name: string, args: Record<string, unknown>) {
  return isTrackedVoiceWork(name, typeof args.action === "string" ? args.action : undefined);
}

/**
 * accepted: taken and not waiting; held: taken but waiting (review, hours, budget…) and not
 * started; partial: some of it taken, some not; failed: definitely not taken; uncertain: no
 * positive evidence either way, so it may have been dispatched.
 */
export type VoiceHandoffOutcome = "accepted" | "held" | "partial" | "failed" | "uncertain";

const FAILED = new Set(["refused", "rejected", "failed", "cancelled", "canceled", "error"]);
const STARTED_JOB = new Set(["planning", "running", "stalled", "waiting", "done"]);
const QUEUED_JOB = new Set(["queued"]);
const FAILED_JOB = new Set(["failed", "cancelled", "canceled"]);

/** Accepted job rows from voiceJobReceipt: each must carry an id and a known status. */
function jobsOutcome(jobs: unknown): VoiceHandoffOutcome {
  if (!Array.isArray(jobs) || !jobs.length) return "uncertain";
  let running = 0;
  let held = 0;
  let failed = 0;
  for (const job of jobs) {
    if (!record(job) || typeof job.id !== "string" || !job.id || typeof job.status !== "string")
      return "uncertain";
    if (FAILED_JOB.has(job.status)) failed++;
    else if (typeof job.holdReason === "string" || job.status === "paused") held++;
    else if (STARTED_JOB.has(job.status) || QUEUED_JOB.has(job.status)) running++;
    else return "uncertain";
  }
  if (failed) return failed === jobs.length ? "failed" : "partial";
  return held ? "held" : "accepted";
}

/** Classifies one handoff result from the shapes give_jobs, submit_work and workspace return. */
export function voiceHandoffOutcome(
  result: unknown,
  name?: string,
  args: Record<string, unknown> = {},
): VoiceHandoffOutcome {
  if (!record(result)) return "uncertain";
  const status = typeof result.status === "string" ? result.status : undefined;
  if (status === "uncertain" || status === "unknown") return "uncertain";
  if (status && FAILED.has(status)) return "failed";
  if (result.accepted === false) return "failed";
  // A repeated exact request: something already exists, but this call dispatched nothing new.
  if (status === "already_started") return "uncertain";
  if (status === "awaiting_review")
    return typeof result.reviewId === "string" ? "held" : "uncertain";
  if (status === "partial")
    return jobsOutcome(result.jobs) === "uncertain" ? "uncertain" : "partial";
  const action = name === "app_tool_call" ? args.action : undefined;
  if (name === "give_jobs" || (name === undefined && Array.isArray(result.jobs)))
    return status === "accepted" ? jobsOutcome(result.jobs) : "uncertain";
  if (name === "submit_work" || (name === undefined && status === undefined))
    return result.accepted === true && typeof result.error !== "string" ? "accepted" : "uncertain";
  if (status !== "accepted" || typeof result.error === "string") {
    // A created session that did not take the work: nothing was handed off.
    return status === "accepted" && result.submitted === false ? "failed" : "uncertain";
  }
  if (action === "workspace.sessions.create" || (name === undefined && "submitted" in result))
    return result.submitted === true && typeof result.sessionId === "string"
      ? "accepted"
      : result.submitted === false
        ? "failed"
        : "uncertain";
  if (action === "workspace.sessions.submit" || name === undefined)
    return typeof result.sessionId === "string" && result.accepted !== false
      ? "accepted"
      : "uncertain";
  return "uncertain";
}

/** Taken in whole or in part: work exists that keeps or waits to keep going. */
export function voiceHandoffTaken(result: unknown, name?: string, args?: Record<string, unknown>) {
  const outcome = voiceHandoffOutcome(result, name, args);
  return outcome === "accepted" || outcome === "held" || outcome === "partial";
}

/** Taken but not started: it waits for the owner or a condition. */
export function voiceHandoffHeld(result: unknown, name?: string, args?: Record<string, unknown>) {
  return voiceHandoffOutcome(result, name, args) === "held";
}

/** The least certain outcome wins; taken and failed handoffs together are partial. */
export function voiceHandoffWorst(
  outcomes: readonly VoiceHandoffOutcome[],
): VoiceHandoffOutcome | undefined {
  if (!outcomes.length) return undefined;
  if (outcomes.includes("uncertain")) return "uncertain";
  const taken = outcomes.filter((outcome) => outcome !== "failed");
  if (!taken.length) return "failed";
  if (taken.includes("partial") || taken.length < outcomes.length) return "partial";
  return taken.includes("held") ? "held" : "accepted";
}

/**
 * Spoken when the summary call after a handoff produced nothing usable. It states only what the
 * outcome shows: no promise of approval, start or completion that was not observed.
 */
export function voiceHandoffFallback(
  transcript: string,
  language: string | undefined,
  outcome: Exclude<VoiceHandoffOutcome, "failed">,
) {
  const tr = isTurkish(transcript, language);
  switch (outcome) {
    case "accepted":
      return tr
        ? "Bu tur için adım sınırına ulaştım; kalan kısmı takipli bir işe devrettim ve kabul edildi. Bittiğini henüz doğrulamadım; ilerlemesine istediğin zaman bakabilirsin."
        : "I reached this turn's step limit and handed the rest to tracked work, which accepted it. I haven't confirmed it finished; you can check its progress anytime.";
    case "held":
      return tr
        ? "Bu tur için adım sınırına ulaştım; kalan kısmı iş olarak devrettim ama henüz başlamadı, bekliyor. Nedenini Oda'da görebilirsin."
        : "I reached this turn's step limit and handed the rest over as work, but it hasn't started and is waiting. The Room shows why.";
    case "partial":
      return tr
        ? "Bu tur için adım sınırına ulaştım; kalan kısmın yalnızca bir bölümü devralındı, bir bölümü alınmadı. Tekrar istemeden önce Oda'ya bak."
        : "I reached this turn's step limit; only part of the rest was taken and part was not. Check the Room before asking for it again.";
    case "uncertain":
      return tr
        ? "Bu tur için adım sınırına ulaştım; kalan kısmı devretmeyi denedim ama alınıp alınmadığını doğrulayamadım. İki kez yapılmasın diye tekrar istemeden önce kontrol et."
        : "I reached this turn's step limit and tried to hand the rest over, but I couldn't confirm it was taken. Check before asking again so it isn't done twice.";
  }
}
