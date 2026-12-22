import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { z } from "zod";
import { t } from "../../../shared/i18n";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import {
  AppearanceJobCancelResultSchema,
  AppearanceJobDismissResultSchema,
  AppearanceJobListResultSchema,
  AppearanceJobResultSchema,
  AppearanceJobSchema,
  type AppearanceJobStartParamsSchema,
} from "../../../shared/model/host-contracts/appearance";
import type { RemoteMachine } from "../../connections";
import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { classifyRemoteError } from "../../connections/public/remoteFailure";
import {
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";
import type { ThemeBackgroundMode } from "../model/themeSuggestionFields";
import { themeSuggestionFailureDetail } from "../ui/appearance/controls/themeSuggestionRequest";
import {
  convertJobResult,
  placeJobContent,
  type AppearanceJobContent,
} from "./deliverAppearanceJob";

/**
 * The one client view of the generations the Host owns. The studio, the Appearance button and the
 * toast all read it. The Host keeps each job through a closed screen, a reload or a reconnect.
 */

type HostJob = z.infer<typeof AppearanceJobSchema>;
export type AppearanceJobRequest = Omit<z.infer<typeof AppearanceJobStartParamsSchema>, "jobId">;
/** Where a job belongs in this window; the Host does not know it. */
export type AppearanceJobPlacement = {
  /** A drawing for one look of the conversation. */
  look?: { index: number };
  /** The look this theme job changes. */
  revisionOf?: { index: number };
  /** Automatic post-backdrop verification pass that replaces `index` in place. */
  refineOf?: { index: number };
  /** What the owner asked for, when it is not the job's own description. */
  message?: string;
  /** The project whose background the studio was opened for. */
  project?: string;
  /** Upfront background strategy requested for a theme generation job. */
  backgroundMode?: ThemeBackgroundMode;
};

export type AppearanceJobView = Omit<HostJob, "status" | "error"> &
  AppearanceJobPlacement &
  AppearanceJobContent & {
    phase: "running" | "cancelling" | "saving" | "done" | "failed" | "cancelled";
    /** Why it failed, or why a cancel could not be confirmed. */
    detail?: string;
    /** The Host has not been able to save the result yet, so a Host restart would lose it. */
    unsaved?: boolean;
    cancelFailed?: boolean;
    /** The Host holds the result, so a retry reads it again instead of paying for a new one. */
    hostDone?: boolean;
    /** The Host has answered for this job. Before that, its absence proves nothing. */
    confirmed: boolean;
    /** Why the start has no answer. The Host may still have started the job. */
    startError?: string;
    /** The Host does not answer, so nothing here says that the job runs. */
    waiting?: boolean;
    /** Shown as failed after a long wait, but the Host may still hold this job. */
    unresolved?: boolean;
    /** Started in this window. Its result is placed at once; a recovered one waits for Open. */
    request?: AppearanceJobRequest;
  };

const KEY = "generationJobs";
const EMPTY: AppearanceJobView[] = [];
const FINISHED_LIMIT = 48;
const RUNNING_POLL_MS = 2_000;
const RECOVERY_POLL_MS = 15_000;
/** How long the Host may stay silent before a job stops looking like it runs. */
const UNANSWERED_MS = 30_000;
/** The Host has answered for a job, so what was assumed without an answer no longer holds. */
const ANSWERED = {
  confirmed: true,
  startError: undefined,
  waiting: undefined,
  unresolved: undefined,
} as const;

function storedIds(key: string, event: string) {
  return createStoredSetting<string>({
    key,
    event,
    fallback: "",
    parse: (raw) => raw,
    serialize: (value) => value,
    storageEvents: true,
  });
}
const ids = (value: string) => value.split(" ").filter(Boolean);

/**
 * A removed job must not come back through a list that was already on its way. The other windows
 * need to know too, or they would report a failure when the Host no longer lists it.
 */
const dismissed = new Set<string>();
const dismissedJobs = storedIds(
  "bycoda.appearanceJobsDismissed.v1",
  "bycoda:appearancejobsdismissed",
);
const isDismissed = (jobId: string) =>
  dismissed.has(jobId) || ids(dismissedJobs.load()).includes(jobId);

let recovered = false;
/** When the Host's silence began; null while it answers. */
let unansweredSince: number | null = null;
let poll: ReturnType<typeof startForegroundPolling> | undefined;

export function isActiveJob(job: AppearanceJobView): boolean {
  return job.phase === "running" || job.phase === "cancelling" || job.phase === "saving";
}

/** Still waiting for the Host's answer; a job that is being saved is not. */
function isPending(job: AppearanceJobView): boolean {
  return job.phase === "running" || job.phase === "cancelling" || !!job.unresolved;
}

function hasContent(job: AppearanceJobView): boolean {
  return !!(job.draft || job.image || job.suggestions);
}

export function readAppearanceJobs(): AppearanceJobView[] {
  return readGeneratorValue(KEY, EMPTY);
}

export function useAppearanceJobs(): AppearanceJobView[] {
  return useGeneratorState(KEY, EMPTY)[0];
}

function find(jobId: string) {
  return readAppearanceJobs().find((job) => job.jobId === jobId);
}

function write(change: (jobs: AppearanceJobView[]) => AppearanceJobView[]) {
  writeGeneratorValue(
    KEY,
    (jobs) => {
      let finished = 0;
      // A result nobody has opened is never dropped to make room.
      return change(jobs).filter(
        (job) =>
          isActiveJob(job) ||
          job.unresolved ||
          (job.hostDone && !hasContent(job)) ||
          finished++ < FINISHED_LIMIT,
      );
    },
    EMPTY,
  );
  syncPolling();
}

function update(jobId: string, patch: Partial<AppearanceJobView>) {
  write((jobs) => {
    const job = jobs.find((entry) => entry.jobId === jobId);
    if (!job) return jobs;
    const next = { ...job, ...patch };
    // The job that settled last comes first, so its outcome is the one on screen.
    if (isActiveJob(job) && !isActiveJob(next))
      return [next, ...jobs.filter((entry) => entry !== job)];
    return jobs.map((entry) => (entry === job ? next : entry));
  });
}

async function localMachine(): Promise<RemoteMachine> {
  const machine = (await invoke<RemoteMachine[]>("remote_machines"))?.find(isLocalSyncMachine);
  if (!machine) throw new Error(t("Local host unavailable"));
  return machine;
}

async function call<T>(
  schema: { parse: (value: unknown) => T },
  method: string,
  params: object,
  userInitiated = true,
  target?: RemoteMachine,
): Promise<T> {
  const { id, environmentId } = target ?? (await localMachine());
  return schema.parse(await remoteRequest(id, method, params, false, userInitiated, environmentId));
}

/** Sends a start once. Only a start that certainly never ran fails at once. */
async function sendStart(jobId: string, request: AppearanceJobRequest) {
  const reason = (error: unknown) =>
    themeSuggestionFailureDetail(error) || t("Local host unavailable");
  const fail = (error: unknown) => {
    const job = find(jobId);
    if (!job || !isPending(job)) return;
    if (job.phase === "cancelling") update(jobId, { ...ANSWERED, phase: "cancelled" });
    else update(jobId, { ...ANSWERED, phase: "failed", detail: reason(error) });
  };
  let machine: RemoteMachine;
  try {
    machine = await localMachine();
  } catch (error) {
    fail(error); // Nothing was sent.
    return;
  }
  const params = { ...request, jobId };
  try {
    merge(await call(AppearanceJobSchema, "appearance.jobs.start", params, true, machine));
  } catch (error) {
    // The Host does not know the method, or this app refused to send the request.
    if (["outdated", "unsupported", "disabled"].includes(classifyRemoteError(error).kind)) {
      fail(error);
      return;
    }
    const job = find(jobId);
    if (job && isPending(job) && !job.confirmed)
      update(jobId, { startError: reason(error), waiting: true });
    poll?.refresh();
  }
}

/**
 * Starts one generation and returns its id. The start is sent once. When its reply is lost, the
 * Host's job list decides whether it runs; it is never sent again.
 */
export function startAppearanceJob(
  request: AppearanceJobRequest,
  placement: AppearanceJobPlacement = {},
): string {
  const jobId = crypto.randomUUID();
  write((jobs) => [
    {
      jobId,
      kind: request.kind,
      name: request.name,
      prompt: request.prompt,
      ...(request.kind === "image" ? { imageProvider: request.imageProvider ?? "codex" } : {}),
      ...(request.review ? { revision: true } : {}),
      ...(request.review?.auto ? { autoRefine: true } : {}),
      startedAt: Date.now(),
      ...placement,
      phase: "running",
      confirmed: false,
      request,
    },
    ...jobs,
  ]);
  void sendStart(jobId, request).catch(console.error);
  return jobId;
}

/** Why a job ended, in the owner's words where the Host only names the reason. */
function hostDetail({ interrupted, damaged, error }: HostJob) {
  if (damaged)
    return t(
      "This generation's saved files are damaged. Other generations are not affected. Generating it again can cost money again.",
    );
  return interrupted
    ? t(
        "bycoda Host stopped before this finished. It does not start again by itself. A new try is a separate run and can cost money again.",
      )
    : error;
}

function merge(host: HostJob) {
  if (isDismissed(host.jobId)) {
    // An earlier dismiss did not arrive, or came before the job had settled on the Host.
    if (host.status !== "running") void dismissOnHost(host.jobId, false).catch(console.error);
    return;
  }
  const { status, error, ...job } = host;
  const detail = status === "done" ? undefined : hostDetail(host);
  const unsaved = status === "done" && !!error;
  const known = find(host.jobId);
  if (!known) {
    write((jobs) => [
      ...jobs,
      { ...job, phase: status, detail, unsaved, confirmed: true, hostDone: status === "done" },
    ]);
    return;
  }
  if (!isPending(known)) {
    // The Host keeps trying to save it, and the warning ends once it has.
    if (status === "done" && !!known.unsaved !== unsaved) update(host.jobId, { unsaved });
    return;
  }
  // Its real outcome is news, even if the owner has already seen the assumed failure.
  if (known.unresolved)
    seenJobs.save(
      ids(seenJobs.load())
        .filter((id) => id !== host.jobId)
        .join(" "),
    );
  if (status === "running") {
    if (known.unresolved) update(host.jobId, { ...ANSWERED, phase: "running", detail: undefined });
    else if (!known.confirmed || known.startError || known.waiting) update(host.jobId, ANSWERED);
  } else if (status === "done" && known.request) {
    update(host.jobId, { unsaved });
    void loadAppearanceResult(host.jobId, true).catch(console.error);
  } else {
    update(host.jobId, {
      ...ANSWERED,
      phase: status,
      detail,
      unsaved,
      interrupted: host.interrupted,
      damaged: host.damaged,
      cancelFailed: false,
      hostDone: status === "done",
    });
  }
}

/**
 * A job the Host does not list: it never started, another window removed it, or the Host no
 * longer has it. The Host may have restarted, but that is not the only reason.
 */
async function settleMissing({ jobId }: AppearanceJobView) {
  const job = find(jobId);
  if (!job || !isPending(job)) return;
  if (isDismissed(jobId)) {
    dropDismissed();
    return;
  }
  if (job.phase === "cancelling") {
    update(jobId, { ...ANSWERED, phase: "cancelled" });
    return;
  }
  if (!job.startError) {
    update(jobId, {
      ...ANSWERED,
      phase: "failed",
      detail: t("This generation is no longer on bycoda Host. Generate it again."),
    });
    return;
  }
  // The start may still be on its way. The cancel stops it from running unseen after this failure.
  let status: string | null;
  try {
    ({ status } = await call(
      AppearanceJobCancelResultSchema,
      "appearance.jobs.cancel",
      { jobId },
      false,
    ));
  } catch {
    return; // The next poll tries again.
  }
  // It started after the list was read and has already finished; the next list brings its result.
  if (status === "done" || status === "failed") return;
  const current = find(jobId);
  if (current && isPending(current))
    update(jobId, { ...ANSWERED, phase: "failed", detail: current.startError ?? current.detail });
}

/** The Host has been silent for a while. No job may look like it runs, and none is forgotten. */
function markUnanswered() {
  for (const job of readAppearanceJobs()) {
    if (job.phase === "running" && !job.confirmed && job.startError)
      update(job.jobId, {
        phase: "failed",
        detail: job.startError,
        waiting: undefined,
        unresolved: true,
      });
    else if ((job.phase === "running" || job.phase === "cancelling") && !job.waiting)
      update(job.jobId, { waiting: true });
  }
}

async function refresh() {
  // Only jobs known before the read can be missing from its answer.
  const before = readAppearanceJobs().filter(
    (job) => isPending(job) && (job.confirmed || job.startError),
  );
  let listed: HostJob[];
  try {
    listed = (await call(AppearanceJobListResultSchema, "appearance.jobs.list", {}, false)).jobs;
  } catch {
    // Offline: no job is started again or given up until the Host answers.
    unansweredSince ??= monotonicNow();
    if (elapsedSince(unansweredSince) >= UNANSWERED_MS) markUnanswered();
    return;
  }
  // Polling goes on while the Host still lists a dismissed job, which has to be dismissed again,
  // or has a result that it could not save yet.
  recovered = !listed.some(
    (job) => isDismissed(job.jobId) || (job.status === "done" && !!job.error),
  );
  unansweredSince = null;
  listed.forEach(merge);
  const known = new Set(listed.map((job) => job.jobId));
  for (const job of before) if (!known.has(job.jobId)) await settleMissing(job);
  // A start without an answer keeps waiting for its own.
  for (const job of readAppearanceJobs())
    if (job.waiting && !job.startError) update(job.jobId, { waiting: undefined });
  syncPolling();
}

function syncPolling() {
  const pending = readAppearanceJobs().filter(isPending);
  const period = pending.some(isActiveJob)
    ? RUNNING_POLL_MS
    : pending.length || !recovered
      ? RECOVERY_POLL_MS
      : 0;
  if (!period) {
    poll?.stop();
    poll = undefined;
    unansweredSince = null;
  } else if (poll) poll.setPeriod(period, true);
  else poll = startForegroundPolling(refresh, period, { urgent: true });
}

/** Takes away what another window removed, except a result this window is reading right now. */
function dropDismissed() {
  const removed = (job: AppearanceJobView) => job.phase !== "saving" && isDismissed(job.jobId);
  if (readAppearanceJobs().some(removed)) write((jobs) => jobs.filter((job) => !removed(job)));
}

/**
 * Finds the jobs that outlived a reload and follows removals in other windows. Polls on until the
 * Host has answered once. Returns its cleanup.
 */
export function recoverAppearanceJobs() {
  if (!recovered) syncPolling();
  return dismissedJobs.subscribe(dropDismissed);
}

/**
 * What a failed read means for the job. Reading again can only work while the Host has the result;
 * without an answer, assume it does.
 */
async function readFailure(jobId: string): Promise<Partial<AppearanceJobView>> {
  try {
    const { jobs } = await call(AppearanceJobListResultSchema, "appearance.jobs.list", {}, false);
    const job = jobs.find((entry) => entry.jobId === jobId);
    if (job?.damaged)
      return { hostDone: false, damaged: true, unsaved: false, detail: hostDetail(job) };
    return { hostDone: job?.status === "done" };
  } catch {
    return { hostDone: true };
  }
}

const loading = new Map<string, Promise<AppearanceJobContent>>();

/** Reads a finished job's result once and keeps it on the job. `place` also shows it. */
export function loadAppearanceResult(jobId: string, place = false): Promise<AppearanceJobContent> {
  const job = find(jobId);
  if (job && hasContent(job)) return Promise.resolve(job);
  const current = loading.get(jobId);
  if (current) return current;
  const work = (async () => {
    if (!job) throw new Error(t("This result is no longer available. Generate it again."));
    update(jobId, { ...ANSWERED, phase: "saving", hostDone: true, detail: undefined });
    try {
      const result = await call(AppearanceJobResultSchema, "appearance.jobs.result", { jobId });
      const content = await convertJobResult(job, result);
      update(jobId, { ...content, phase: "done" });
      if (place) placeJobContent(job, content, readAppearanceJobs(), startAppearanceJob);
      return content;
    } catch (error) {
      // Once the Host has dropped it, Retry has to generate again instead of reading forever.
      const failure = await readFailure(jobId);
      update(jobId, { phase: "failed", detail: themeSuggestionFailureDetail(error), ...failure });
      dropDismissed();
      throw error;
    } finally {
      loading.delete(jobId);
    }
  })();
  loading.set(jobId, work);
  return work;
}

export async function cancelAppearanceJob(jobId: string) {
  if (find(jobId)?.phase !== "running") return;
  update(jobId, { phase: "cancelling", cancelFailed: false, detail: undefined });
  try {
    const { status } = await call(AppearanceJobCancelResultSchema, "appearance.jobs.cancel", {
      jobId,
    });
    if (find(jobId)?.phase !== "cancelling") return;
    // `null`: the start had not arrived, and the Host now refuses it.
    if (status === null || status === "cancelled")
      update(jobId, { ...ANSWERED, phase: "cancelled" });
    // It finished first; the list brings its real state.
    else update(jobId, { ...ANSWERED, phase: "running" });
  } catch (error) {
    if (find(jobId)?.phase === "cancelling")
      update(jobId, {
        phase: "running",
        cancelFailed: true,
        detail: themeSuggestionFailureDetail(error),
      });
  }
}

/** Removes a settled job here and on the Host. An open draft made from it stays. */
export async function dismissAppearanceJob(jobId: string) {
  const job = find(jobId);
  if (!job || isActiveJob(job)) return;
  if (job.unresolved) {
    // Only the notice goes. If the Host has the job after all, its next answer shows it again.
    recovered = false;
    write((jobs) => jobs.filter((entry) => entry.jobId !== jobId));
    return;
  }
  dismissed.add(jobId);
  dismissedJobs.save([jobId, ...ids(dismissedJobs.load())].slice(0, 200).join(" "));
  write((jobs) => jobs.filter((entry) => entry.jobId !== jobId));
  await dismissOnHost(jobId);
}

const dismissing = new Set<string>();

/**
 * The Host keeps a result until it is dismissed, and kept results count towards its limit. If this
 * fails, polling goes on until a list without the job shows that the Host has let go of it.
 */
async function dismissOnHost(jobId: string, userInitiated = true) {
  if (dismissing.has(jobId)) return;
  dismissing.add(jobId);
  let removed = false;
  try {
    ({ dismissed: removed } = await call(
      AppearanceJobDismissResultSchema,
      "appearance.jobs.dismiss",
      { jobId },
      userInitiated,
    ));
  } catch (error) {
    console.warn("Could not dismiss the generation on the Host", error);
  } finally {
    dismissing.delete(jobId);
  }
  if (removed) return;
  recovered = false;
  syncPolling();
}

/**
 * Reads a finished result again, or starts a new job. `false` when its settings were lost. While
 * the first start may still run, it only asks the Host again, so the work is never paid twice.
 * `choice` replaces the model and account, so a failed sign-in can be retried with another one.
 */
export function retryAppearanceJob(
  job: AppearanceJobView,
  choice: Partial<AppearanceJobRequest> = {},
): boolean {
  if (job.unresolved) {
    poll?.refresh();
    return true;
  }
  if (job.hostDone) {
    void loadAppearanceResult(job.jobId, !!job.request).catch(console.error);
    return true;
  }
  if (!job.request) return false;
  void dismissAppearanceJob(job.jobId).catch(console.error);
  startAppearanceJob(
    { ...job.request, ...choice },
    {
      look: job.look,
      message: job.message,
      project: job.project,
      revisionOf: job.revisionOf,
      refineOf: job.refineOf,
      backgroundMode: job.backgroundMode,
    },
  );
  return true;
}

const seenJobs = storedIds("bycoda.appearanceJobsSeen.v1", "bycoda:appearancejobsseen");

/** Finished jobs need no more attention once the owner has seen the studio or dismissed them. */
export function markAppearanceJobsSeen() {
  const seen = ids(seenJobs.load());
  const fresh = readAppearanceJobs()
    .filter((job) => !isActiveJob(job) && !seen.includes(job.jobId))
    .map((job) => job.jobId);
  if (fresh.length) seenJobs.save([...fresh, ...seen].slice(0, 200).join(" "));
}

/** What still needs attention: the running jobs and the newest finished one not seen yet. */
export function useAppearanceJobStatus() {
  const jobs = useAppearanceJobs();
  const seen = useSyncExternalStore(seenJobs.subscribe, seenJobs.load, () => "").split(" ");
  const unseen = jobs.filter(
    (job) => (job.phase === "done" || job.phase === "failed") && !seen.includes(job.jobId),
  );
  return {
    running: jobs.filter(isActiveJob),
    finished: unseen.find((job) => job.phase === "failed") ?? unseen[0],
  };
}

/** Test helper: stop polling and forget what a fresh app start would not know. */
export function resetAppearanceJobs() {
  poll?.stop();
  poll = undefined;
  recovered = false;
  unansweredSince = null;
  dismissed.clear();
  dismissing.clear();
  loading.clear();
}
