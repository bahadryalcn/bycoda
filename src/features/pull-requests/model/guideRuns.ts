import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import { t } from "../../../shared/i18n";
import type {
  PullRequestRef,
  ReviewGuideResult,
} from "../../../shared/model/host-contracts/pull-requests";
import { toast } from "../../../shared/ui/ToastRegion";
import { pullRequestRefKey } from "./pullRequestClient";
import { pullRequestGuideQuery } from "./pullRequestQueries";
import { pullRequestRefresh } from "./refreshStream";

export type GuideRunOutcome =
  | { state: "running" }
  | { state: "ready" }
  | { state: "failed"; detail?: string };

/**
 * Where a run the owner started stands. A run that is neither running nor failed and left no
 * guide was lost (the Host restarted), which the owner hears as a failure.
 */
export function guideRunOutcome(result: ReviewGuideResult): GuideRunOutcome {
  if (result.run?.state === "running") return { state: "running" };
  if (result.run?.state === "failed") return { state: "failed", detail: result.run.detail };
  return result.guide ? { state: "ready" } : { state: "failed" };
}

/** A guide run ends within the Host's 15-minute limit; past this the watch gives up quietly. */
export const GUIDE_RUN_WATCH_MS = 20 * 60_000;

const watches = new Map<string, () => void>();

function announce(ref: PullRequestRef, outcome: GuideRunOutcome) {
  const name = `${ref.repo}#${ref.number}`;
  if (outcome.state === "ready")
    toast.show({ tone: "success", title: t("Review guide ready"), message: name });
  else if (outcome.state === "failed")
    toast.show({
      tone: "danger",
      title: t("Could not write the review guide"),
      message: name,
      ...(outcome.detail ? { detail: outcome.detail } : {}),
    });
}

/**
 * Tells the owner when a guide run they started ends, even after they left the pull request.
 * The watch keeps the project's refresh stream open and the guide read active, so the stream's
 * `guide` change refetches it; there is no polling. A second start of the same pull request
 * replaces the watch.
 */
export function watchGuideRun(client: QueryClient, cwd: string, ref: PullRequestRef): void {
  const key = `${cwd}\n${pullRequestRefKey(ref)}`;
  watches.get(key)?.();
  const release = pullRequestRefresh().retain(cwd, ref);
  const observer = new QueryObserver(client, pullRequestGuideQuery({ cwd, ref }));
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    unsubscribe();
    release();
    if (watches.get(key) === end) watches.delete(key);
  };
  const timer = setTimeout(end, GUIDE_RUN_WATCH_MS);
  const unsubscribe = observer.subscribe((result) => {
    if (!result.data || result.isFetching) return;
    const outcome = guideRunOutcome(result.data);
    if (outcome.state === "running") return;
    end();
    announce(ref, outcome);
  });
  watches.set(key, end);
}

export function resetGuideRunsForTests(): void {
  // Each end removes its own entry; deleting the visited entry keeps Map iteration valid.
  for (const end of watches.values()) end();
  watches.clear();
}
