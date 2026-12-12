import { errorText } from "../../../shared/lib/errors";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import {
  pullRequestErrorMessage,
  pullRequestKeys,
  pullRequestRequest,
  usePullRequestActivity,
  usePullRequestDetail,
  usePullRequestDiff,
} from "../../pull-requests/public/panel";
import { usePullRequestSupport } from "../../pull-requests/public/snapshot";
import { useT } from "../../../shared/i18n";
import {
  detailsFromPullRequest,
  diffFromPullRequest,
  githubPullRequestRef,
  threadFromActivity,
} from "../model/pullRequestReads";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import {
  githubPrDiff,
  GITHUB_WORK_ITEM_FRESH_MS,
  githubWorkItemDetails,
  githubWorkItemThread,
  peekGithubPrDiff,
  peekGithubWorkItemDetails,
  peekGithubWorkItemThread,
  type GithubPrDiff,
  type GithubWorkItemDetails,
  type GithubWorkItemThread,
  type InboxItem,
} from "../model/githubTasks";
import {
  linearIssueDetails,
  linearIssueThread,
  peekLinearIssueDetails,
  peekLinearIssueThread,
  type LinearIssueThread,
} from "../model/linear";
import {
  jiraIssueDetails,
  jiraIssueThread,
  peekJiraIssueDetails,
  peekJiraIssueThread,
  type JiraIssueThread,
} from "../model/jira";
import {
  gitlabMrDiff,
  gitlabWorkItemDetails,
  gitlabWorkItemThread,
  peekGitlabMrDiff,
  peekGitlabWorkItemDetails,
  peekGitlabWorkItemThread,
  type GitlabWorkItemThread,
} from "../model/gitlab";
import {
  azureDevOpsMrDiff,
  azureDevOpsWorkItemDetails,
  azureDevOpsWorkItemThread,
  peekAzureDevOpsMrDiff,
  peekAzureDevOpsWorkItemDetails,
  peekAzureDevOpsWorkItemThread,
  type AzureDevOpsWorkItemThread,
} from "../model/azureDevOps";

type ThreadData =
  | GithubWorkItemThread
  | LinearIssueThread
  | JiraIssueThread
  | GitlabWorkItemThread
  | AzureDevOpsWorkItemThread;

type DetailReaders = {
  peekDetails: () => GithubWorkItemDetails | null;
  fetchDetails: (maxAgeMs: number | undefined) => Promise<GithubWorkItemDetails>;
  peekThread: () => ThreadData | null;
  /** Null when this item kind has no discussion thread to read. */
  fetchThread: ((maxAgeMs: number | undefined) => Promise<ThreadData>) | null;
};

/** Provider dispatch for the work item reads; one entry per provider/kind. */
function detailReaders(item: InboxItem): DetailReaders {
  const { repo, number, projectPath } = item;
  switch (item.provider) {
    case "linear": {
      const id = item.id ?? "";
      return {
        peekDetails: () => peekLinearIssueDetails(id),
        fetchDetails: (maxAgeMs) =>
          id
            ? linearIssueDetails(id, { maxAgeMs, updatedAt: item.updatedAt })
            : Promise.reject(new Error("Missing Linear issue")),
        peekThread: () => peekLinearIssueThread(id),
        fetchThread: (maxAgeMs) => linearIssueThread(id, { maxAgeMs, updatedAt: item.updatedAt }),
      };
    }
    case "jira": {
      const key = item.identifier ?? "";
      return {
        peekDetails: () => peekJiraIssueDetails(key),
        fetchDetails: (maxAgeMs) =>
          key
            ? jiraIssueDetails(key, { maxAgeMs, updatedAt: item.updatedAt })
            : Promise.reject(new Error("Missing Jira issue")),
        peekThread: () => peekJiraIssueThread(key),
        fetchThread: (maxAgeMs) => jiraIssueThread(key, { maxAgeMs, updatedAt: item.updatedAt }),
      };
    }
    case "gitlab":
      if (item.kind === "issue" || item.kind === "pr") {
        const kind = item.kind;
        return {
          peekDetails: () => peekGitlabWorkItemDetails(repo, kind, number),
          fetchDetails: (maxAgeMs) =>
            gitlabWorkItemDetails(repo, kind, number, { maxAgeMs, updatedAt: item.updatedAt }),
          peekThread: () => peekGitlabWorkItemThread(repo, kind, number),
          fetchThread: (maxAgeMs) =>
            gitlabWorkItemThread(repo, kind, number, { maxAgeMs, updatedAt: item.updatedAt }),
        };
      }
      break;
    case "azuredevops":
      if (item.kind === "issue" || item.kind === "pr") {
        const kind = item.kind;
        return {
          peekDetails: () => peekAzureDevOpsWorkItemDetails(repo, kind, number),
          fetchDetails: (maxAgeMs) =>
            azureDevOpsWorkItemDetails(repo, kind, number, {
              maxAgeMs,
              updatedAt: item.updatedAt,
            }),
          peekThread: () => peekAzureDevOpsWorkItemThread(repo, kind, number),
          fetchThread: (maxAgeMs) =>
            azureDevOpsWorkItemThread(repo, kind, number, { maxAgeMs, updatedAt: item.updatedAt }),
        };
      }
      break;
    case "github":
      if (item.kind === "issue" || item.kind === "pr") {
        const kind = item.kind;
        return {
          peekDetails: () => peekGithubWorkItemDetails(repo, kind, number, projectPath),
          fetchDetails: (maxAgeMs) =>
            githubWorkItemDetails(projectPath, repo, kind, number, { maxAgeMs }),
          peekThread: () => peekGithubWorkItemThread(repo, kind, number, projectPath),
          fetchThread: (maxAgeMs) =>
            githubWorkItemThread(projectPath, repo, kind, number, { maxAgeMs }),
        };
      }
      break;
  }
  return {
    peekDetails: () => null,
    fetchDetails: () => Promise.reject(new Error("Unknown inbox item")),
    peekThread: () => null,
    fetchThread: null,
  };
}

const errorMessage = (reason: unknown) => errorText(reason);

/**
 * Every read is a query keyed by the item identity, its list revision and the
 * reuse window, so a newer revision or another item starts a fresh read and an
 * older in-flight answer lands in a query nobody observes. The model's peek
 * cache seeds each query, which keeps a cached answer on screen (not loading)
 * while it revalidates; a failed revalidation reports its error next to that
 * answer. Queries are dropped when unobserved so a reopened panel re-seeds from
 * the freshest peek.
 *
 * GitHub pull requests are the exception: their detail, discussion and diff come
 * from the Host's pull request service (cached, kept current by its refresh
 * stream) and are mapped to the shapes the panel renders.
 */
export function useInboxDetailData(
  item: InboxItem,
  revision: number,
  tab: "summary" | "code" | "checks" | "guide" | "timeline",
  fullFile: boolean,
  panel = false,
) {
  const queryClient = useQueryClient();
  const initialUpdatedAt = useRef(item.updatedAt);
  // A newer list revision invalidates the panel's initially reusable detail cache.
  const maxAgeMs =
    panel && revision === 0 && item.updatedAt === initialUpdatedAt.current
      ? GITHUB_WORK_ITEM_FRESH_MS
      : undefined;
  const linear = item.provider === "linear";
  const jira = item.provider === "jira";
  const tracker = linear || jira;
  const jiraKey = jira ? (item.identifier ?? "") : "";
  const gitlab = item.provider === "gitlab";
  const azuredevops = item.provider === "azuredevops";
  const isPr = !tracker && item.kind === "pr";
  const githubKind =
    item.provider === "github" && (item.kind === "issue" || item.kind === "pr") ? item.kind : null;
  const gitlabKind = gitlab && (item.kind === "issue" || item.kind === "pr") ? item.kind : null;
  const azureDevOpsKind =
    azuredevops && (item.kind === "issue" || item.kind === "pr") ? item.kind : null;
  const t = useT();
  // Without a checkout the Host cannot tell which project asks, so the native read stays.
  const checkoutRef =
    item.provider === "github" && item.kind === "pr" && item.projectPath
      ? githubPullRequestRef(item.repo, item.number)
      : undefined;
  const hostSupport = usePullRequestSupport(item.projectPath, !!checkoutRef);
  // A Host without the pull request service leaves the item to the reads without a checkout.
  const hostRef = hostSupport === "unsupported" ? undefined : checkoutRef;
  const hostReady = !!hostRef && hostSupport === "supported";
  const hostCwd = hostRef ? item.projectPath : undefined;
  // The panel's Summary glances at the changed files; a Host pull request's header has its size.
  const diffWanted = tab === "code" || (panel && tab === "summary" && !hostRef);
  const hostDetail = usePullRequestDetail(hostCwd, hostRef, hostReady);
  const hostActivity = usePullRequestActivity(hostCwd, hostRef, hostReady);
  const hostDiff = usePullRequestDiff(hostCwd, hostRef, {
    fullContext: fullFile,
    enabled: hostReady && diffWanted,
  });
  const readers = detailReaders(item);
  const identity = [
    item.provider,
    item.kind,
    item.repo,
    item.number,
    item.projectPath,
    item.id ?? "",
    item.identifier ?? "",
    item.updatedAt,
    revision,
    maxAgeMs ?? null,
  ] as const;
  const common = {
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  } as const;

  const detailsQuery = useQuery<GithubWorkItemDetails>({
    ...common,
    queryKey: ["inbox", "detail", "details", ...identity],
    queryFn: () => readers.fetchDetails(maxAgeMs),
    initialData: () => (hostRef ? undefined : (readers.peekDetails() ?? undefined)),
    enabled: !hostRef,
  });
  const threadKey = ["inbox", "detail", "thread", ...identity] as const;
  const threadQuery = useQuery<ThreadData>({
    ...common,
    queryKey: threadKey,
    queryFn: () => readers.fetchThread!(maxAgeMs),
    initialData: () => (hostRef ? undefined : (readers.peekThread() ?? undefined)),
    enabled: readers.fetchThread != null && !hostRef,
  });
  const diffQuery = useQuery<GithubPrDiff>({
    ...common,
    queryKey: [
      "inbox",
      "detail",
      "diff",
      item.provider,
      item.repo,
      item.number,
      item.projectPath,
      fullFile,
      item.updatedAt,
      revision,
      maxAgeMs ?? null,
    ],
    queryFn: () =>
      gitlab
        ? gitlabMrDiff(item.repo, item.number, { maxAgeMs, updatedAt: item.updatedAt })
        : azuredevops
          ? azureDevOpsMrDiff(item.repo, item.number, { maxAgeMs, updatedAt: item.updatedAt })
          : githubPrDiff(item.projectPath, item.repo, item.number, {
              fullContext: fullFile,
              maxAgeMs,
            }),
    initialData: () =>
      hostRef
        ? undefined
        : ((gitlab
            ? peekGitlabMrDiff(item.repo, item.number)
            : azuredevops
              ? peekAzureDevOpsMrDiff(item.repo, item.number)
              : peekGithubPrDiff(item.repo, item.number, fullFile, item.projectPath)) ?? undefined),
    enabled: isPr && diffWanted && !hostRef,
  });

  const hostDetailData = hostDetail.data;
  const hostActivityData = hostActivity.data;
  const hostDiffData = hostDiff.data;
  const hostDetails = useMemo(
    () => (hostDetailData ? detailsFromPullRequest(hostDetailData) : null),
    [hostDetailData],
  );
  const hostRepo = hostRef?.repo ?? "";
  const hostThread = useMemo(
    () =>
      hostActivityData ? threadFromActivity(hostActivityData, hostRepo, hostDetailData) : null,
    [hostRepo, hostActivityData, hostDetailData],
  );
  const hostPrDiff = useMemo(
    () => (hostDiffData ? diffFromPullRequest(hostDiffData) : null),
    [hostDiffData],
  );

  /**
   * Replaces the shown thread, for example with a freshly forced read after posting. A Host-read
   * pull request instead reads its discussion again past the Host cache, so the stream and every
   * other reader see the same answer.
   */
  const setThread = useStableCallback((next: ThreadData) => {
    if (!hostRef || !hostCwd) {
      queryClient.setQueryData(threadKey, next);
      return;
    }
    const key = pullRequestKeys.part(hostCwd, "activity", hostRef);
    void pullRequestRequest(hostCwd, "pullRequests.activity", { ref: hostRef, fresh: true })
      .then(
        (activity) => {
          queryClient.setQueryData(key, activity);
        },
        () => queryClient.invalidateQueries({ queryKey: key }),
      )
      .catch(() => {});
  });

  if (hostRef)
    return {
      linear,
      jira,
      tracker,
      jiraKey,
      gitlab,
      azuredevops,
      isPr,
      githubKind,
      gitlabKind,
      azureDevOpsKind,
      details: hostDetails,
      loading: hostDetail.isPending,
      error: hostDetail.error ? pullRequestErrorMessage(hostDetail.error, t) : null,
      retrying: hostDetail.isFetching,
      retry: () => hostDetail.refetch(),
      prDiff: hostPrDiff,
      diffLoading: hostDiff.isPending,
      diffError: hostDiff.error ? pullRequestErrorMessage(hostDiff.error, t) : null,
      thread: hostThread,
      setThread,
      threadLoading: hostActivity.isPending,
      threadError: hostActivity.error ? pullRequestErrorMessage(hostActivity.error, t) : null,
      /** The Host's pull request behind this item; the panel then offers its full controls. */
      pullRequest: hostRef && hostCwd ? { cwd: hostCwd, ref: hostRef } : null,
    };

  return {
    linear,
    jira,
    tracker,
    jiraKey,
    gitlab,
    azuredevops,
    isPr,
    githubKind,
    gitlabKind,
    azureDevOpsKind,
    details: detailsQuery.data ?? null,
    loading: detailsQuery.isPending,
    error: detailsQuery.error ? errorMessage(detailsQuery.error) : null,
    retrying: detailsQuery.isFetching,
    retry: () => detailsQuery.refetch(),
    prDiff: isPr ? (diffQuery.data ?? null) : null,
    diffLoading: isPr && diffQuery.isPending,
    diffError: isPr && diffQuery.error ? errorMessage(diffQuery.error) : null,
    thread: threadQuery.data ?? null,
    setThread,
    threadLoading: threadQuery.isPending,
    threadError: threadQuery.error ? errorMessage(threadQuery.error) : null,
    pullRequest: null,
  };
}
