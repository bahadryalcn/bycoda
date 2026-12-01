import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { z } from "zod";
import { t } from "../../../shared/i18n";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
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
import {
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";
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
type Placement = {
  /** A drawing for one card of the suggestion list `batch`. */
  look?: { batch: number; index: number };
  /** The project whose background the studio was opened for. */
  project?: string;
};

export type AppearanceJobView = Omit<HostJob, "status" | "error"> &
  Placement &
  AppearanceJobContent & {
    phase: "running" | "cancelling" | "saving" | "done" | "failed" | "cancelled";
    /** Why it failed, or why a cancel could not be confirmed. */
    detail?: string;
    cancelFailed?: boolean;
    /** The Host holds the result, so a retry reads it again instead of paying for a new one. */
    hostDone?: boolean;
    /** The Host has answered for this job. Before that, its absence proves nothing. */
    confirmed: boolean;
    startError?: string;
    /** Started in this window. Its result is placed at once; a recovered one waits for Open. */
    request?: AppearanceJobRequest;
  };

const KEY = "generationJobs";
const EMPTY: AppearanceJobView[] = [];
const FINISHED_LIMIT = 12;
const RUNNING_POLL_MS = 2_000;
const RECOVERY_POLL_MS = 15_000;

/** A removed job must not come back through a list that was already on its way. */
const dismissed = new Set<string>();
let recovered = false;
let poll: ReturnType<typeof startForegroundPolling> | undefined;

export function isActiveJob(job: AppearanceJobView): boolean {
  return job.phase === "running" || job.phase === "cancelling" || job.phase === "saving";
}

/** Still waiting for the Host; a job that is being saved is not. */
function isPending(job: AppearanceJobView): boolean {
  return job.phase === "running" || job.phase === "cancelling";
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
      return change(jobs).filter((job) => isActiveJob(job) || finished++ < FINISHED_LIMIT);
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

async function call<T>(
  schema: { parse: (value: unknown) => T },
  method: string,
  params: object,
  userInitiated = true,
): Promise<T> {
  const machine = (await invoke<RemoteMachine[]>("remote_machines"))?.find(isLocalSyncMachine);
  if (!machine) throw new Error(t("Local host unavailable"));
  return schema.parse(
    await remoteRequest(machine.id, method, params, false, userInitiated, machine.environmentId),
  );
}

/**
 * Starts one generation and returns its id. The start is sent once. When its reply is lost, the
 * Host's job list decides whether it runs; it is never sent again.
 */
export function startAppearanceJob(
  request: AppearanceJobRequest,
  placement: Placement = {},
): string {
  const jobId = crypto.randomUUID();
  write((jobs) => [
    {
      jobId,
      kind: request.kind,
      name: request.name,
      prompt: request.prompt,
      ...(request.kind === "image" ? { imageProvider: request.imageProvider ?? "codex" } : {}),
      startedAt: Date.now(),
      ...placement,
      phase: "running",
      confirmed: false,
      request,
    },
    ...jobs,
  ]);
  void call(AppearanceJobSchema, "appearance.jobs.start", { ...request, jobId }).then(
    merge,
    (error: unknown) => {
      update(jobId, {
        startError: themeSuggestionFailureDetail(error) || t("Local host unavailable"),
      });
      poll?.refresh();
    },
  );
  return jobId;
}

function merge(host: HostJob) {
  if (dismissed.has(host.jobId)) return;
  const { status, error, ...job } = host;
  const known = find(host.jobId);
  if (!known) {
    write((jobs) => [
      ...jobs,
      { ...job, phase: status, detail: error, confirmed: true, hostDone: status === "done" },
    ]);
    return;
  }
  if (!isPending(known)) return;
  if (status === "running") {
    if (!known.confirmed || known.startError)
      update(host.jobId, { confirmed: true, startError: undefined });
  } else if (status === "done" && known.request) {
    void loadAppearanceResult(host.jobId, true).catch(console.error);
  } else {
    update(host.jobId, {
      phase: status,
      detail: error,
      confirmed: true,
      cancelFailed: false,
      hostDone: status === "done",
    });
  }
}

/** A job the Host does not list: it never started, or the Host restarted and lost it. */
async function settleMissing({ jobId }: AppearanceJobView) {
  const job = find(jobId);
  if (!job || !isPending(job)) return;
  if (job.phase === "cancelling") {
    update(jobId, { phase: "cancelled" });
    return;
  }
  if (!job.startError) {
    update(jobId, {
      phase: "failed",
      detail: t("bycoda Host restarted before this finished. Generate it again."),
    });
    return;
  }
  // The start may still be on its way. The cancel stops it from running unseen after this failure.
  try {
    await call(AppearanceJobCancelResultSchema, "appearance.jobs.cancel", { jobId }, false);
  } catch {
    return; // The next poll tries again.
  }
  const current = find(jobId);
  if (current && isPending(current)) update(jobId, { phase: "failed", detail: current.startError });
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
    return; // Offline: every job keeps its last known state until the Host answers.
  }
  recovered = true;
  listed.forEach(merge);
  const ids = new Set(listed.map((job) => job.jobId));
  for (const job of before) if (!ids.has(job.jobId)) await settleMissing(job);
  syncPolling();
}

function syncPolling() {
  const period = readAppearanceJobs().some(isPending)
    ? RUNNING_POLL_MS
    : recovered
      ? 0
      : RECOVERY_POLL_MS;
  if (!period) {
    poll?.stop();
    poll = undefined;
  } else if (poll) poll.setPeriod(period, true);
  else poll = startForegroundPolling(refresh, period, { urgent: true });
}

/** Finds the jobs that outlived a reload. Polls on until the Host has answered once. */
export function recoverAppearanceJobs() {
  if (!recovered) syncPolling();
}

const loading = new Map<string, Promise<AppearanceJobContent>>();

/** Reads a finished job's result once and keeps it on the job. `place` also shows it. */
export function loadAppearanceResult(jobId: string, place = false): Promise<AppearanceJobContent> {
  const job = find(jobId);
  if (job && (job.draft || job.image || job.suggestions)) return Promise.resolve(job);
  const current = loading.get(jobId);
  if (current) return current;
  const work = (async () => {
    if (!job) throw new Error(t("This result is no longer available. Generate it again."));
    update(jobId, { phase: "saving", confirmed: true, hostDone: true, detail: undefined });
    try {
      const result = await call(AppearanceJobResultSchema, "appearance.jobs.result", { jobId });
      const content = await convertJobResult(job, result);
      update(jobId, { ...content, phase: "done" });
      if (place) placeJobContent(job, content, readAppearanceJobs());
      return content;
    } catch (error) {
      update(jobId, { phase: "failed", detail: themeSuggestionFailureDetail(error) });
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
    if (status === null || status === "cancelled") update(jobId, { phase: "cancelled" });
    // It finished first; the list brings its real state.
    else update(jobId, { phase: "running", confirmed: true });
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
  dismissed.add(jobId);
  write((jobs) => jobs.filter((entry) => entry.jobId !== jobId));
  try {
    await call(AppearanceJobDismissResultSchema, "appearance.jobs.dismiss", { jobId });
  } catch (error) {
    // The Host forgets settled jobs by itself; until then a reload can list this one again.
    console.warn("Could not dismiss the generation on the Host", error);
  }
}

/** Reads a finished result again, or starts a new job. `false` when its settings were lost. */
export function retryAppearanceJob(job: AppearanceJobView): boolean {
  if (job.hostDone) {
    void loadAppearanceResult(job.jobId, !!job.request).catch(console.error);
    return true;
  }
  if (!job.request) return false;
  void dismissAppearanceJob(job.jobId).catch(console.error);
  startAppearanceJob(job.request, { look: job.look, project: job.project });
  return true;
}

const seenJobs = createStoredSetting<string>({
  key: "bycoda.appearanceJobsSeen.v1",
  fallback: "",
  parse: (raw) => raw,
  serialize: (value) => value,
  event: "bycoda:appearancejobsseen",
  storageEvents: true,
});

/** Finished jobs need no more attention once the owner has seen the studio or dismissed them. */
export function markAppearanceJobsSeen() {
  const seen = seenJobs.load().split(" ").filter(Boolean);
  const fresh = readAppearanceJobs()
    .filter((job) => !isActiveJob(job) && !seen.includes(job.jobId))
    .map((job) => job.jobId);
  if (fresh.length) seenJobs.save([...fresh, ...seen].slice(0, 48).join(" "));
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
  dismissed.clear();
  loading.clear();
}
