import { queryOptions, skipToken } from "@tanstack/react-query";
import { hostSupports } from "../../connections/public/hostFeatureClient";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import {
  loadPullRequestSnapshot,
  projectCheckout,
  pullRequestRefKey,
  pullRequestRequest,
  readPullRequestForBranch,
} from "./pullRequestClient";

/**
 * Query keys: `["pullRequests", cwd, part, refKey, ...variant]`. The refresh stream invalidates
 * one part of one pull request with the first four entries, or everything of a checkout with
 * the first two.
 */
export const PULL_REQUEST_QUERY_ROOT = "pullRequests";

export type PullRequestQueryPart =
  | "snapshot"
  | "forBranch"
  | "detail"
  | "activity"
  | "threadComments"
  | "diff"
  | "checkLog"
  | "filesViewed"
  | "draft"
  | "links"
  | "guide";

export const pullRequestKeys = {
  checkout: (cwd: string) => [PULL_REQUEST_QUERY_ROOT, cwd] as const,
  part: (cwd: string, part: PullRequestQueryPart, ref?: PullRequestRef) =>
    ref
      ? ([PULL_REQUEST_QUERY_ROOT, cwd, part, pullRequestRefKey(ref)] as const)
      : ([PULL_REQUEST_QUERY_ROOT, cwd, part] as const),
};

/** Review draft saves; a poll leaves the draft alone while one runs. */
export const REVIEW_DRAFT_SAVE_KEY = [PULL_REQUEST_QUERY_ROOT, "draftSave"] as const;

/** The Host caches GitHub and the stream says when a part changed, so reads stay fresh longer. */
const HOST_CACHED_MS = 30_000;

type Target = { cwd: string | undefined; ref: PullRequestRef | undefined; enabled?: boolean };

/**
 * Whether the checkout's Host advertises `capability` (the pull request service, its writes);
 * an outdated Host answers false. One probe per checkout and capability, kept for a minute.
 */
export function pullRequestCapabilityQuery(
  cwd: string | undefined,
  capability: string,
  enabled = true,
) {
  const checkout = enabled ? projectCheckout(cwd) : undefined;
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, cwd ?? "", "capability", capability] as const,
    queryFn: checkout ? () => hostSupports(checkout, capability) : skipToken,
    staleTime: 60_000,
  });
}

function ready(target: Target): target is { cwd: string; ref: PullRequestRef } {
  return target.enabled !== false && !!projectCheckout(target.cwd) && !!target.ref;
}

function refKey(ref: PullRequestRef | undefined) {
  return ref ? pullRequestRefKey(ref) : "";
}

export function pullRequestSnapshotQuery(target: Target) {
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, target.cwd ?? "", "snapshot", refKey(target.ref)] as const,
    queryFn: ready(target) ? () => loadPullRequestSnapshot(target.cwd, target.ref) : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

/**
 * The open or latest pull request of the checkout's branch. `branch` (the branch the caller
 * shows) keys the answer, so a late read started before a switch never answers the new branch.
 */
export function pullRequestForBranchQuery(cwd: string | undefined, enabled = true, branch = "") {
  const checkout = enabled ? projectCheckout(cwd) : undefined;
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, cwd ?? "", "forBranch", branch] as const,
    queryFn: checkout ? () => readPullRequestForBranch(checkout) : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

export function pullRequestDetailQuery(target: Target) {
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, target.cwd ?? "", "detail", refKey(target.ref)] as const,
    queryFn: ready(target)
      ? () => pullRequestRequest(target.cwd, "pullRequests.detail", { ref: target.ref })
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

export function pullRequestActivityQuery(target: Target) {
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, target.cwd ?? "", "activity", refKey(target.ref)] as const,
    queryFn: ready(target)
      ? () => pullRequestRequest(target.cwd, "pullRequests.activity", { ref: target.ref })
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

/** Further comments of one review thread, page by page. */
export function pullRequestThreadCommentsQuery(
  target: Target & { threadId: string | undefined; cursor: string | undefined },
) {
  const { threadId, cursor } = target;
  return queryOptions({
    queryKey: [
      PULL_REQUEST_QUERY_ROOT,
      target.cwd ?? "",
      "threadComments",
      refKey(target.ref),
      threadId ?? "",
      cursor ?? "",
    ] as const,
    queryFn:
      ready(target) && threadId && cursor
        ? () =>
            pullRequestRequest(target.cwd, "pullRequests.threadComments", {
              ref: target.ref,
              threadId,
              cursor,
            })
        : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

/** The whole pull request, or one of its commits when `commit` is set. */
export function pullRequestDiffQuery(target: Target & { commit?: string; fullContext?: boolean }) {
  const { commit, fullContext } = target;
  return queryOptions({
    queryKey: [
      PULL_REQUEST_QUERY_ROOT,
      target.cwd ?? "",
      "diff",
      refKey(target.ref),
      commit ?? "all",
      fullContext === true,
    ] as const,
    queryFn: ready(target)
      ? () =>
          pullRequestRequest(target.cwd, "pullRequests.diff", {
            ref: target.ref,
            ...(commit ? { commit } : {}),
            ...(fullContext ? { fullContext: true } : {}),
          })
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

/**
 * One check's log. `revision` (the check's state and times) only keys the answer, so a rerun
 * never shows the previous run's log while its own loads.
 */
export function pullRequestCheckLogQuery(
  target: Target & { checkId: string | undefined; tailLines?: number; revision?: string },
) {
  const { checkId, tailLines, revision } = target;
  return queryOptions({
    queryKey: [
      PULL_REQUEST_QUERY_ROOT,
      target.cwd ?? "",
      "checkLog",
      refKey(target.ref),
      checkId ?? "",
      tailLines ?? 0,
      revision ?? "",
    ] as const,
    queryFn:
      ready(target) && checkId
        ? () =>
            pullRequestRequest(target.cwd, "pullRequests.checkLog", {
              ref: target.ref,
              checkId,
              ...(tailLines ? { tailLines } : {}),
            })
        : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

export function pullRequestFilesViewedQuery(target: Target) {
  return queryOptions({
    queryKey: [
      PULL_REQUEST_QUERY_ROOT,
      target.cwd ?? "",
      "filesViewed",
      refKey(target.ref),
    ] as const,
    queryFn: ready(target)
      ? () => pullRequestRequest(target.cwd, "pullRequests.filesViewed", { ref: target.ref })
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

/** The stored review draft; another client (mobile) may change it, so it ages like reads. */
export function pullRequestReviewDraftQuery(target: Target) {
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, target.cwd ?? "", "draft", refKey(target.ref)] as const,
    queryFn: ready(target)
      ? async () =>
          (
            await pullRequestRequest(target.cwd, "pullRequests.review.draft.get", {
              ref: target.ref,
            })
          ).draft
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}

const DEFINITIVE_LINKS_REFUSAL =
  /Host rejected request: (?:Session not found on this machine|Session belongs to another project\.)/;

function isDefinitiveLinksRefusal(error: unknown): boolean {
  const message =
    typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
  return DEFINITIVE_LINKS_REFUSAL.test(message);
}

/** One session's links, or every link of the project without `sessionId`. */
export function pullRequestLinksQuery(cwd: string | undefined, sessionId?: string, enabled = true) {
  const checkout = enabled ? projectCheckout(cwd) : undefined;
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, cwd ?? "", "links", sessionId ?? "*"] as const,
    queryFn: checkout
      ? async () =>
          (await pullRequestRequest(checkout, "pullRequests.links", sessionId ? { sessionId } : {}))
            .links
      : skipToken,
    staleTime: HOST_CACHED_MS,
    retry: (failureCount, error) => failureCount < 3 && !isDefinitiveLinksRefusal(error),
  });
}

/** The review guide; the stream's `guide` part says when a run finished. */
export function pullRequestGuideQuery(target: Target) {
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, target.cwd ?? "", "guide", refKey(target.ref)] as const,
    queryFn: ready(target)
      ? () => pullRequestRequest(target.cwd, "pullRequests.guide.get", { ref: target.ref })
      : skipToken,
    staleTime: HOST_CACHED_MS,
  });
}
