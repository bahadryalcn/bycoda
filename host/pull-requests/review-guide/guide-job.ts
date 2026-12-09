import { randomUUID } from "node:crypto";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import {
  REVIEW_GUIDE_NOTICE_PREFIX,
  ReviewGuideSchema,
  pullRequestError,
  type PullRequestRef,
  type ReviewGuideResult,
  type ReviewGuideSettings,
} from "../../../src/shared/model/host-contracts/pull-requests";
import { failureFields } from "../../diagnostics/failure-fields";
import { createLogger } from "../../diagnostics/logger";
import type { PullRequestService } from "../pull-request-service";
import type { GithubRemotes } from "../pull-request-git";
import { pullRequestKey, pullRequestUrl } from "../pull-request-ref";
import type { GuideCheckout, GuideCheckoutInput } from "./guide-checkout";
import { normalizeGuideStops, parseGuideJson } from "./guide-normalize";
import { buildGuidePrompt } from "./guide-prompt";
import { GUIDE_HARNESSES } from "./guide-run";
import type { GuideSettingsView, ReviewGuideStore } from "./guide-store";

const log = createLogger("host.pull-requests.guide");

const SHA = /^[0-9a-f]{40}$/;
const DETAIL_CHARS = 2_000;
const SUMMARY_CHARS = 500;

export type ReviewGuideJobPorts = {
  store: ReviewGuideStore;
  pullRequests: Pick<PullRequestService, "detail" | "activity" | "changed" | "notice">;
  projectCwd(projectId: string): Promise<string>;
  /** The checkout's github.com repositories and the remote names behind them. */
  remotes(cwd: string): Promise<GithubRemotes>;
  checkout(input: GuideCheckoutInput): Promise<GuideCheckout>;
  /** Removes what runs of a stopped Host left behind; done once before the first checkout. */
  sweep?(): Promise<unknown>;
  generate(input: {
    checkout: string;
    projectCwd: string;
    prompt: string;
    settings: ReviewGuideSettings;
    signal: AbortSignal;
  }): Promise<{ output: string; model: { harness: string; model: string } }>;
  /** Wall clock for saved times. */
  now?: () => number;
  newRunId?: () => string;
};

type Run = {
  runId: string;
  ref: PullRequestRef;
  headSha: string;
  startedAt: number;
  controller: AbortController;
  /** Projects told when the run ends. */
  projects: Set<string>;
  done: Promise<void>;
};
type Failure = { headSha: string; failedAt: number; detail: string };

/** GitHub treats owner and repository names case-insensitively. */
const runKey = (ref: PullRequestRef) => pullRequestKey({ ...ref, repo: ref.repo.toLowerCase() });

function errorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  return truncateGraphemes(text || "The review guide failed.", DETAIL_CHARS);
}

/**
 * Review guide runs, one per pull request. A write for the head a run already writes joins it;
 * a write for a newer head replaces the run. Run state lives in memory (a Host restart drops
 * it and the next start sweeps its checkout); the finished guide is saved per pull request.
 */
export class ReviewGuideJobs {
  private readonly runs = new Map<string, Run>();
  private readonly failures = new Map<string, Failure>();
  /** One start at a time per pull request, so two writes never start two runs. */
  private readonly starts = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  private readonly newRunId: () => string;
  private swept: Promise<void> | undefined;
  private closing = false;

  constructor(private readonly ports: ReviewGuideJobPorts) {
    // oxlint-disable-next-line no-restricted-properties -- timestamp: saved guide and run times
    this.now = ports.now ?? (() => Date.now());
    this.newRunId = ports.newRunId ?? (() => randomUUID().replaceAll("-", "").slice(0, 16));
  }

  /** Sweeps leftovers of runs a stopped Host left behind, once. */
  start(): void {
    this.swept ??= Promise.resolve(this.ports.sweep?.())
      .then((removed) => {
        if (typeof removed === "number" && removed > 0)
          log.info("Removed leftover review guide checkouts", { count: removed });
      })
      .catch((error: unknown) =>
        log.warn("Could not sweep review guide checkouts", failureFields(error)),
      );
  }

  /** Settles once the start sweep is over; it never rejects. */
  private async ready(): Promise<void> {
    this.start();
    await this.swept;
  }

  /** Stops every run and waits until their checkouts are removed. */
  async close(): Promise<void> {
    this.closing = true;
    const runs = [...this.runs.values()];
    for (const run of runs) run.controller.abort(new Error("bycoda Host is stopping."));
    await Promise.allSettled(runs.map((run) => run.done));
  }

  async get(projectId: string, ref: PullRequestRef): Promise<ReviewGuideResult> {
    const detail = await this.ports.pullRequests.detail(projectId, ref);
    return await this.result(ref, detail.headSha);
  }

  /**
   * Starts a guide for the current head or joins the run writing it. Refuses when guides are
   * off, when the project is not a checkout of the pull request's repository, and when the head
   * is not `expectedHeadSha`. A head that moves while the run fetches fails the run.
   */
  async write(
    projectId: string,
    ref: PullRequestRef,
    expectedHeadSha?: string,
  ): Promise<ReviewGuideResult> {
    const key = runKey(ref);
    const previous = this.starts.get(key) ?? Promise.resolve();
    const started = previous
      .catch(() => undefined)
      .then(() => this.startRun(projectId, ref, expectedHeadSha));
    this.starts.set(key, started);
    try {
      return await started;
    } finally {
      if (this.starts.get(key) === started) this.starts.delete(key);
    }
  }

  async settings(projectId: string): Promise<GuideSettingsView> {
    return await this.ports.store.settings(projectId);
  }

  async setSettings(
    projectId: string,
    scope: "global" | "project",
    settings: ReviewGuideSettings | null,
  ): Promise<GuideSettingsView> {
    const harness = settings?.model?.harness;
    if (harness !== undefined && !(GUIDE_HARNESSES as readonly string[]).includes(harness))
      throw new Error("Review guides run on Claude or Codex.");
    return await this.ports.store.setSettings(projectId, scope, settings);
  }

  private async startRun(
    projectId: string,
    ref: PullRequestRef,
    expectedHeadSha: string | undefined,
  ): Promise<ReviewGuideResult> {
    if (this.closing) throw pullRequestError("UNSUPPORTED", "bycoda Host is stopping.");
    const settings = await this.ports.store.effective(projectId);
    if (!settings.enabled)
      throw pullRequestError(
        "UNSUPPORTED",
        "Review guides are off for this project. Turn them on in Settings first.",
      );
    const detail = await this.ports.pullRequests.detail(projectId, ref, true);
    const headSha = detail.headSha.toLowerCase();
    if (!SHA.test(headSha)) throw pullRequestError("FAILED", "GitHub reported no head commit.");
    if (expectedHeadSha && expectedHeadSha.toLowerCase() !== headSha)
      throw pullRequestError(
        "HEAD_MOVED",
        "The pull request has new commits. Read it again before writing its guide.",
      );
    const key = runKey(ref);
    const running = this.runs.get(key);
    if (running?.headSha === headSha) {
      running.projects.add(projectId);
      return await this.result(ref, headSha);
    }
    const projectCwd = await this.ports.projectCwd(projectId);
    const remotes = await this.ports.remotes(projectCwd);
    const repo = ref.repo.toLowerCase();
    const remote =
      remotes.upstream?.toLowerCase() === repo
        ? (remotes.upstreamRemote ?? "upstream")
        : remotes.origin?.toLowerCase() === repo
          ? (remotes.originRemote ?? "origin")
          : undefined;
    if (!remote)
      throw pullRequestError(
        "UNSUPPORTED",
        `This project is not a checkout of ${ref.repo}, so it cannot write this guide.`,
      );
    // A newer head replaces the run for the old one; its result would be stale on arrival.
    running?.controller.abort(new Error("The pull request got new commits."));
    const run: Run = {
      runId: this.newRunId(),
      ref,
      headSha,
      startedAt: this.now(),
      controller: new AbortController(),
      projects: new Set([projectId, ...(running?.projects ?? [])]),
      done: Promise.resolve(),
    };
    this.runs.set(key, run);
    this.failures.delete(key);
    run.done = this.execute(run, {
      projectId,
      projectCwd,
      remote,
      settings,
      title: detail.title,
      body: detail.body,
      baseBranch: detail.baseBranch,
      headBranch: detail.headBranch,
      url: detail.url,
    }).catch((error: unknown) => log.warn("Review guide run failed", failureFields(error)));
    return await this.result(ref, headSha);
  }

  private async execute(
    run: Run,
    context: {
      projectId: string;
      projectCwd: string;
      remote: string;
      settings: ReviewGuideSettings;
      title: string;
      body: string;
      baseBranch: string;
      headBranch: string;
      url: string;
    },
  ): Promise<void> {
    const key = runKey(run.ref);
    const signal = run.controller.signal;
    let checkout: GuideCheckout | undefined;
    let failure: string | undefined;
    try {
      await this.ready();
      signal.throwIfAborted();
      checkout = await this.ports.checkout({
        cwd: context.projectCwd,
        remote: context.remote,
        number: run.ref.number,
        baseBranch: context.baseBranch,
        headSha: run.headSha,
        runId: run.runId,
        signal,
      });
      const diff = await checkout.diff();
      if (!diff.files.length)
        throw pullRequestError("FAILED", "The pull request changes no files.");
      const patch = await checkout.patch();
      // Settled threads only add context; the guide is written without them when unreadable.
      const threads = await this.ports.pullRequests
        .activity(context.projectId, run.ref)
        .then((activity) => activity.reviewThreads)
        .catch(() => []);
      const prompt = buildGuidePrompt({
        ref: run.ref,
        title: context.title,
        body: context.body,
        baseBranch: context.baseBranch,
        headBranch: context.headBranch,
        baseSha: checkout.baseSha,
        headSha: run.headSha,
        files: diff.files,
        patch,
        threads,
        ...(context.settings.instructions ? { instructions: context.settings.instructions } : {}),
      });
      const answer = await this.ports.generate({
        checkout: checkout.dir,
        projectCwd: context.projectCwd,
        prompt,
        settings: context.settings,
        signal,
      });
      signal.throwIfAborted();
      const guide = ReviewGuideSchema.parse({
        headSha: run.headSha,
        generatedAt: this.now(),
        model: answer.model,
        stops: normalizeGuideStops(parseGuideJson(answer.output), diff),
      });
      await this.ports.store.write(run.ref, guide);
    } catch (error) {
      failure = errorText(error);
    } finally {
      await checkout?.dispose();
    }
    // A replaced or stopped run ends silently: its successor or the restart owns the state.
    if (this.runs.get(key) !== run) return;
    this.runs.delete(key);
    if (this.closing) return;
    if (failure !== undefined)
      this.failures.set(key, { headSha: run.headSha, failedAt: this.now(), detail: failure });
    this.announce(run, context.url, failure);
  }

  /** Tells the run's projects through the refresh stream: the guide part changed, plus a notice. */
  private announce(run: Run, url: string, failure: string | undefined): void {
    this.ports.pullRequests.changed(run.ref, run.projects, "guide", ["guide"]);
    const name = `${run.ref.repo}#${run.ref.number}`;
    const summary = truncateGraphemes(
      failure === undefined
        ? `Review guide ready for ${name}.`
        : `Review guide failed for ${name}: ${failure}`,
      SUMMARY_CHARS,
    );
    for (const projectId of run.projects)
      this.ports.pullRequests.notice(projectId, {
        version: 1,
        linkId: `${REVIEW_GUIDE_NOTICE_PREFIX}${run.runId}`,
        ref: run.ref,
        url: url || pullRequestUrl(run.ref),
        outcome: failure === undefined ? "completed" : "failed",
        summary,
        headSha: run.headSha,
        events: [],
      });
  }

  private async result(ref: PullRequestRef, currentHeadSha: string): Promise<ReviewGuideResult> {
    const key = runKey(ref);
    const { guide, stale } = await this.ports.store.read(ref, currentHeadSha);
    const running = this.runs.get(key);
    const failed = this.failures.get(key);
    return {
      guide,
      currentHeadSha,
      stale,
      run: running
        ? { state: "running", headSha: running.headSha, startedAt: running.startedAt }
        : failed
          ? { state: "failed", ...failed }
          : null,
    };
  }
}

/** The Host's review guide runs, or the refusal every caller gives when guides cannot run. */
export function requireReviewGuides(service: { reviewGuides?: ReviewGuideJobs }): ReviewGuideJobs {
  if (!service.reviewGuides)
    throw pullRequestError("UNSUPPORTED", "Review guides are not available on this Host.");
  return service.reviewGuides;
}
