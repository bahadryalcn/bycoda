import { t } from "../../../../shared/i18n";
import type { SocialJob, SocialSnapshot } from "../../model/social";
import type { ActionGate } from "../common/DisabledReason";
import type { SocialShellState } from "../shell/screens";
import type { Problem } from "./contentRules";

export type PublishGate = ActionGate & {
  /** The answer that opens the gate, so the editor can lead the owner to it. */
  problem?: Problem;
  /** Everything else is ready: only the sending switch of this computer is off. */
  sendingOff?: true;
};

export type GateInput = {
  snapshot?: SocialSnapshot;
  projectId?: string;
  shell: SocialShellState;
  /** Set when the post cannot be changed here (for example it is already scheduled). */
  locked?: string;
  busy: boolean;
  busyReason?: string;
};

function closed(reason: string): ActionGate {
  return { disabled: true, disabledReason: reason };
}

/** Shared checks for every save: a reachable Host, not locked, loaded data, a project, not busy. */
function commonGate(input: GateInput): ActionGate | undefined {
  if (!input.shell.hostOnline || input.shell.unreachable)
    return closed(t("Bycoda cannot reach this computer. Your post stays here."));
  if (input.locked) return closed(input.locked);
  if (!input.snapshot) return closed(t("Loading accounts…"));
  if (!input.projectId) return closed(t("Choose a project first."));
  if (input.busy) return closed(input.busyReason ?? t("Publishing…"));
  return undefined;
}

/** Both flags let content out only together, so either one closes sending. */
export function sendingIsOff(snapshot: Pick<SocialSnapshot, "sendingEnabled" | "stopped">) {
  return !snapshot.sendingEnabled || !!snapshot.stopped;
}

/**
 * The one publish action. The first problem is the reason; a closed draft gate has the same one,
 * because the problems start with what a draft needs too. Sending comes last, so the owner turns
 * it on for a post that is ready.
 */
export function publishGate(input: GateInput & { problems: Problem[] }): PublishGate {
  const common = commonGate(input);
  if (common) return common;
  const [problem] = input.problems;
  if (problem) return { ...closed(problem.text), problem };
  if (sendingIsOff(input.snapshot!))
    return { ...closed(t("Sending is off on this computer.")), sendingOff: true };
  return { disabled: false };
}

/** Saving a draft sends nothing, so it needs content and an account but not sending or valid limits. */
export function draftGate(
  input: GateInput & { hasAccounts: boolean; hasContent: boolean; hasMissingAccounts?: boolean },
): ActionGate {
  const common = commonGate(input);
  if (common) return common;
  if (!input.hasAccounts) return closed(t("Choose at least one account."));
  if (input.hasMissingAccounts) return closed(t("A chosen account is no longer available."));
  if (!input.hasContent) return closed(t("Write the post or attach media."));
  return { disabled: false };
}

/** Job states that lock a saved post: queued or running, in review, or already sent. Failed and cancelled jobs do not. */
const LOCKING_JOB_STATUSES: ReadonlySet<SocialJob["status"]> = new Set([
  "queued",
  "running",
  "succeeded",
  "review",
]);

/**
 * Whether a saved post has a job that makes it read-only in the editor, for posts whose jobs are
 * not among the loaded ones too. `hostLock` is the Host's answer over all of the post's jobs.
 * Only an older Host omits it; its combined `hostState` then decides, which misses a post whose
 * failed or paused state outranks a queued or sent job.
 */
export function postHasLockingJob(
  campaignId: string,
  jobs: SocialJob[],
  hostState?: string,
  hostLock?: boolean,
): boolean {
  if (hostLock) return true;
  if (
    hostLock === undefined &&
    (hostState === "partial" || LOCKING_JOB_STATUSES.has(hostState as SocialJob["status"]))
  )
    return true;
  return jobs.some((job) => job.campaignId === campaignId && LOCKING_JOB_STATUSES.has(job.status));
}
