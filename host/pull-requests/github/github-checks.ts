import {
  pullRequestError,
  pullRequestErrorReason,
  type PullRequestCheck,
} from "../../../src/shared/model/host-contracts/pull-requests";
import type { CheckLog, ProviderCallOptions, RerunResult } from "../provider";
import { SLOW_DEADLINE_MS, type GithubHttp } from "./github-http";
import {
  isSha,
  parseAnnotations,
  parseJobSteps,
  parseRestCheckRuns,
  parseRestStatuses,
  repoParts,
  tailLog,
} from "./github-parse";

/** Job logs are read up to this size; a longer log keeps its tail. */
const LOG_BYTES = 16 * 1024 * 1024;
const CHECK_RUN_PAGES = 10;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Quota and sign-in problems stop a batch; anything else is a note about one check. */
const stopsBatch = (error: unknown) => {
  const reason = pullRequestErrorReason(errorText(error));
  return reason === "RATE_LIMITED" || reason === "UNAUTHENTICATED" || reason === null;
};
const noteOf = (name: string, error: unknown) =>
  `${name}: ${errorText(error).replace(/^PULL_REQUEST_[A-Z_]+: /, "")}`;

/** The database id of a check run (`check:<id>`), or undefined for a commit status. */
export function checkRunId(check: PullRequestCheck): number | undefined {
  const match = /^check:(\d+)$/.exec(check.id);
  const id = match ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** REST checks of a commit, job logs, annotations, reruns and workflow approval. */
export class GithubChecks {
  constructor(private readonly http: GithubHttp) {}

  /** Check runs (latest per name) and commit statuses of `sha`. */
  async list(
    repo: string,
    sha: string,
    required: ReadonlySet<string>,
    options: ProviderCallOptions = {},
  ): Promise<PullRequestCheck[]> {
    const { owner, name } = repoParts(repo);
    if (!isSha(sha)) throw pullRequestError("FAILED", "Not a commit SHA");
    const base = `/repos/${owner}/${name}/commits/${sha}`;
    const checkRuns = (async () => {
      const runs: unknown[] = [];
      for (let page = 1; page <= CHECK_RUN_PAGES; page += 1) {
        const body = await this.http.rest<{ total_count?: number; check_runs?: unknown[] }>(
          `${base}/check-runs`,
          { ...options, query: { filter: "latest", per_page: 100, page } },
        );
        const entries = Array.isArray(body?.check_runs) ? body.check_runs : [];
        runs.push(...entries);
        if (entries.length < 100 || runs.length >= (body?.total_count ?? 0)) break;
      }
      return runs;
    })();
    const statusPromise = this.http.rest<unknown>(`${base}/status`, {
      ...options,
      query: { per_page: 100 },
    });
    const [runs, statuses] = await Promise.all([checkRuns, statusPromise]);
    return [...parseRestCheckRuns(runs, required), ...parseRestStatuses(statuses, required)];
  }

  /** Log tail, steps and annotations of a check run. Logs exist only for Actions jobs. */
  async log(
    repo: string,
    check: PullRequestCheck,
    tailLines: number | undefined,
    options: ProviderCallOptions = {},
  ): Promise<CheckLog> {
    const { owner, name } = repoParts(repo);
    const id = checkRunId(check);
    if (!id)
      throw pullRequestError(
        "UNSUPPORTED",
        `${check.name} is a commit status; GitHub keeps no log for it.`,
      );
    const root = `/repos/${owner}/${name}`;
    const annotations = this.http
      .rest<unknown[]>(`${root}/check-runs/${id}/annotations`, {
        ...options,
        query: { per_page: 100 },
      })
      .then((entries) => parseAnnotations(Array.isArray(entries) ? entries : []));
    if (!check.jobId)
      return { log: "", truncated: false, steps: [], annotations: await annotations };
    const job = this.http.rest<unknown>(`${root}/actions/jobs/${check.jobId}`, options);
    const log = this.http
      .restTail(`${root}/actions/jobs/${check.jobId}/logs`, LOG_BYTES, {
        ...options,
        deadlineMs: SLOW_DEADLINE_MS,
      })
      .then(
        (tail) => tailLog(tail.text, tailLines, tail.truncated),
        (error: unknown) => {
          // A running job has no log file yet.
          const running = check.status === "pending" || check.status === "running";
          if (running && pullRequestErrorReason(errorText(error)) === "NOT_FOUND")
            return { log: "", truncated: false };
          throw error;
        },
      );
    const [steps, tail, notes] = await Promise.all([job.then(parseJobSteps), log, annotations]);
    return { log: tail.log, truncated: tail.truncated, steps, annotations: notes };
  }

  /**
   * Reruns checks: each named Actions job, or with `failedOnly` the failed jobs of every workflow
   * run that has a failed check. Checks outside Actions and refused reruns become notes.
   */
  async rerun(
    repo: string,
    checks: readonly PullRequestCheck[],
    failedOnly: boolean,
    options: ProviderCallOptions = {},
  ): Promise<RerunResult> {
    const { owner, name } = repoParts(repo);
    const root = `/repos/${owner}/${name}/actions`;
    const rerun: string[] = [];
    const notes: string[] = [];
    const post = async (path: string, names: string[]) => {
      try {
        await this.http.rest(path, { ...options, method: "POST" });
        rerun.push(...names);
      } catch (error) {
        if (stopsBatch(error)) throw error;
        notes.push(noteOf(names.join(", "), error));
      }
    };
    if (failedOnly) {
      const byRun = new Map<number, string[]>();
      for (const check of checks) {
        if (check.status !== "failure" && check.status !== "cancelled") continue;
        if (!check.runId) {
          notes.push(`${check.name}: not a GitHub Actions check; rerun it where it runs.`);
          continue;
        }
        byRun.set(check.runId, [...(byRun.get(check.runId) ?? []), check.name]);
      }
      for (const [runId, names] of byRun)
        await post(`${root}/runs/${runId}/rerun-failed-jobs`, names);
    } else {
      for (const check of checks) {
        if (!check.jobId)
          notes.push(`${check.name}: not a GitHub Actions job; rerun it where it runs.`);
        else await post(`${root}/jobs/${check.jobId}/rerun`, [check.name]);
      }
    }
    return { rerun: rerun.slice(0, 100), notes: notes.slice(0, 100) };
  }

  /** Approves every workflow run of `headSha` that waits for approval; returns how many. */
  async approveWorkflows(
    repo: string,
    headSha: string,
    options: ProviderCallOptions = {},
  ): Promise<number> {
    const { owner, name } = repoParts(repo);
    if (!isSha(headSha)) throw pullRequestError("FAILED", "Not a commit SHA");
    const root = `/repos/${owner}/${name}/actions/runs`;
    const body = await this.http.rest<{ workflow_runs?: unknown[] }>(root, {
      ...options,
      query: { head_sha: headSha, per_page: 100 },
    });
    const waiting = (Array.isArray(body?.workflow_runs) ? body.workflow_runs : [])
      .map((run) => run as { id?: unknown; status?: unknown; conclusion?: unknown })
      .filter((run) => run.status === "action_required" || run.conclusion === "action_required")
      .map((run) => run.id)
      .filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0);
    if (!waiting.length)
      throw pullRequestError("FAILED", "No workflow run of this head waits for approval.");
    for (const id of waiting)
      await this.http.rest(`${root}/${id}/approve`, { ...options, method: "POST" });
    return waiting.length;
  }
}
