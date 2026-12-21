import { queryOptions, skipToken } from "@tanstack/react-query";
import { errorText } from "../../../shared/lib/errors";
import { pathKey } from "../../../shared/lib/paths";
import { hostSupports } from "../../connections/public/hostFeatureClient";
import {
  localHostIdentity,
  localHostProject,
  localHostSessionRow,
  sameLocalHostFolder,
} from "../../connections/public/localHost";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import { parseRemotePath, subscribeRemoteProjects } from "../../connections/public/remoteProjects";
import {
  hostSessionBinding,
  subscribeHostSessionBindings,
} from "../../connections/public/sessionExecutionBinding";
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

// A missed stream event can otherwise leave every 60 s fallback poll looking at
// the last expired 30 s snapshot. Recheck previews within the Host's fresh window.
function previewInterval({
  state,
}: {
  state: { status: string; data?: { stale?: boolean } | null };
}) {
  return state.status === "success" && state.data?.stale ? HOST_CACHED_MS / 2 : false;
}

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
    refetchInterval: previewInterval,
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
    refetchInterval: previewInterval,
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

const SESSION_NOT_FOUND_REFUSAL = /Host rejected request: Session not found on this machine/;
const SESSION_PROJECT_MISMATCH_REFUSAL =
  /Host rejected request: Session belongs to another project\./;

export type SessionLinksRefusalKind = "not-found" | "mismatch";

export function classifySessionLinksRefusal(error: unknown): SessionLinksRefusalKind | undefined {
  const message = errorText(error);
  if (SESSION_PROJECT_MISMATCH_REFUSAL.test(message)) return "mismatch";
  if (SESSION_NOT_FOUND_REFUSAL.test(message)) return "not-found";
  return undefined;
}

export function isDefinitiveLinksRefusal(error: unknown): boolean {
  return classifySessionLinksRefusal(error) !== undefined;
}

type RefusedSessionLinksEntry = {
  kind: SessionLinksRefusalKind;
  cwd: string;
  cwdKey: string;
  remoteEnvironmentId: string | undefined;
  localProjectId: string | undefined;
  sessionId: string;
  error: unknown;
};

const MAX_REFUSED_SESSION_LINKS = 512;
const refusedSessionLinks = new Map<string, RefusedSessionLinksEntry>();

function sessionLinksRefusalKey(cwd: string, sessionId: string): string {
  return `${pathKey(cwd)}\n${sessionId}`;
}

function recordSessionLinksRefusal(
  cwd: string,
  sessionId: string,
  kind: SessionLinksRefusalKind,
  error: unknown,
): void {
  observeRefusalInvalidations();
  const key = sessionLinksRefusalKey(cwd, sessionId);
  if (refusedSessionLinks.size >= MAX_REFUSED_SESSION_LINKS && !refusedSessionLinks.has(key)) {
    const oldest = refusedSessionLinks.keys().next().value;
    if (oldest !== undefined) refusedSessionLinks.delete(oldest);
  }
  const remote = parseRemotePath(cwd);
  refusedSessionLinks.set(key, {
    kind,
    cwd,
    cwdKey: pathKey(cwd),
    remoteEnvironmentId: remote?.environmentId,
    localProjectId: remote ? undefined : localHostProject(cwd)?.id,
    sessionId,
    error,
  });
}

function getLatchedSessionLinksRefusal(
  cwd: string,
  sessionId: string,
): RefusedSessionLinksEntry | undefined {
  return refusedSessionLinks.get(sessionLinksRefusalKey(cwd, sessionId));
}

/**
 * Clears latched definitive `pullRequests.links` refusals when host, project, or session
 * identity changes so valid mappings recover on the next read.
 */
export function clearSessionLinksRefusals(filter?: {
  cwd?: string;
  environmentId?: string;
  remoteOnly?: boolean;
  localOnly?: boolean;
  sessionId?: string;
}): void {
  if (!filter) {
    refusedSessionLinks.clear();
    return;
  }
  const targetCwdKey = filter.cwd ? pathKey(filter.cwd) : undefined;
  for (const [key, entry] of refusedSessionLinks) {
    if (targetCwdKey !== undefined && entry.cwdKey !== targetCwdKey) continue;
    if (filter.environmentId !== undefined && entry.remoteEnvironmentId !== filter.environmentId)
      continue;
    if (filter.remoteOnly && !entry.remoteEnvironmentId) continue;
    if (filter.localOnly && entry.remoteEnvironmentId) continue;
    if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId) continue;
    refusedSessionLinks.delete(key);
  }
}

export function resetSessionLinksRefusalsForTests(): void {
  refusedSessionLinks.clear();
  lastLocalLinksIdentity = localLinksIdentityKey();
}

function localLinksIdentityKey(): string {
  const identity = localHostIdentity();
  return identity ? `${identity.machineId}\n${identity.environmentId}` : "";
}

let lastLocalLinksIdentity = "";

function reconcileLocalSessionLinksRefusals(): void {
  const nextIdentity = localLinksIdentityKey();
  if (nextIdentity !== lastLocalLinksIdentity) {
    lastLocalLinksIdentity = nextIdentity;
    clearSessionLinksRefusals({ localOnly: true });
    return;
  }
  for (const [key, entry] of refusedSessionLinks) {
    if (entry.remoteEnvironmentId) continue;
    const currentProjectId = localHostProject(entry.cwd)?.id;
    if (currentProjectId !== entry.localProjectId) {
      refusedSessionLinks.delete(key);
      continue;
    }
    const row = localHostSessionRow(entry.sessionId);
    if (entry.kind === "not-found") {
      if (row || hostSessionBinding({ id: entry.sessionId, cwd: entry.cwd })?.created) {
        refusedSessionLinks.delete(key);
      }
      continue;
    }
    if (row && currentProjectId && sameLocalHostFolder(row.projectId, currentProjectId)) {
      refusedSessionLinks.delete(key);
    }
  }
}

let observingRefusals = false;
function observeRefusalInvalidations() {
  if (observingRefusals) return;
  observingRefusals = true;
  lastLocalLinksIdentity = localLinksIdentityKey();
  subscribeHostSessionBindings(reconcileLocalSessionLinksRefusals);
  subscribeRemoteRecovered((environmentId) => {
    if (environmentId) clearSessionLinksRefusals({ environmentId });
    else clearSessionLinksRefusals();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("bycoda:remote-machines", () => clearSessionLinksRefusals());
    subscribeRemoteProjects(() => clearSessionLinksRefusals({ remoteOnly: true }));
  }
}

/**
 * True when a cached `pullRequests.links` query for `(cwd, sessionId)` currently has a latched
 * definitive refusal, so focus/mount/reconnect/poll observers skip repeating the rejected RPC.
 */
export function isSessionLinksQueryRefused(query: { queryKey: readonly unknown[] }): boolean {
  const key = query.queryKey;
  if (
    !Array.isArray(key) ||
    key[0] !== PULL_REQUEST_QUERY_ROOT ||
    key[2] !== "links" ||
    typeof key[1] !== "string" ||
    typeof key[3] !== "string" ||
    key[3] === "*"
  )
    return false;
  return getLatchedSessionLinksRefusal(key[1], key[3]) !== undefined;
}

/** One session's links, or every link of the project without `sessionId`. */
export function pullRequestLinksQuery(cwd: string | undefined, sessionId?: string, enabled = true) {
  const checkout = enabled ? projectCheckout(cwd) : undefined;
  return queryOptions({
    queryKey: [PULL_REQUEST_QUERY_ROOT, cwd ?? "", "links", sessionId ?? "*"] as const,
    queryFn: checkout
      ? async () => {
          if (sessionId) {
            const latched = getLatchedSessionLinksRefusal(checkout, sessionId);
            if (latched) throw latched.error;
          }
          try {
            return (
              await pullRequestRequest(
                checkout,
                "pullRequests.links",
                sessionId ? { sessionId } : {},
              )
            ).links;
          } catch (error) {
            if (sessionId) {
              const kind = classifySessionLinksRefusal(error);
              if (kind) recordSessionLinksRefusal(checkout, sessionId, kind, error);
            }
            throw error;
          }
        }
      : skipToken,
    staleTime: HOST_CACHED_MS,
    retry: (failureCount, error) => failureCount < 3 && !isDefinitiveLinksRefusal(error),
    refetchOnWindowFocus: (query) => !isSessionLinksQueryRefused(query),
    refetchOnReconnect: (query) => !isSessionLinksQueryRefused(query),
    refetchOnMount: (query) => !isSessionLinksQueryRefused(query),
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
