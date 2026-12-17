import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useContext, useSyncExternalStore } from "react";
import {
  localHostIdentity,
  localHostIndexed,
  localHostProject,
  localHostSessionRow,
  sameLocalHostFolder,
} from "../../connections/public/localHost";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  hostSessionBinding,
  subscribeHostSessionBindings,
} from "../../connections/public/sessionExecutionBinding";
import {
  useRemoteSessionBindings,
  type RemoteSessionBindings,
} from "../../connections/public/useRemoteSessionBinding";
import type {
  PullRequestWatch,
  SessionPullRequestLink,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestRequest } from "../model/pullRequestClient";
import {
  isSessionLinksQueryRefused,
  pullRequestKeys,
  pullRequestLinksQuery,
} from "../model/pullRequestQueries";
import {
  linkSummary,
  sessionSummaries,
  type SessionPullRequestSummary,
} from "../model/sessionBadge";
import { usePullRequestInterest } from "./usePullRequestInterest";

const NONE: readonly SessionPullRequestSummary[] = [];
const NO_SESSIONS: ReadonlyMap<string, readonly SessionPullRequestSummary[]> = new Map();

type WatchChange = {
  cwd: string;
  linkId: string;
  watching: boolean;
  until?: PullRequestWatch["until"];
};

/**
 * Starts or stops a link's watch (`until` defaults to the Host's `checks`), then marks every
 * links read of the checkout old so the composer line and badges follow without the stream.
 */
export async function setPullRequestWatch(client: QueryClient, change: WatchChange) {
  const result = await pullRequestRequest(change.cwd, "pullRequests.watchSet", {
    linkId: change.linkId,
    watching: change.watching,
    ...(change.until ? { until: change.until } : {}),
  });
  void client
    .invalidateQueries({
      queryKey: pullRequestKeys.part(change.cwd, "links"),
      predicate: (query) => !isSessionLinksQueryRefused(query),
    })
    .catch(() => {});
  return result;
}

/**
 * Resolves the Host session ID for `(cwd, shellId)` when the session is eligible to be read
 * under `cwd`, returning `undefined` when local or remote identity already proves the tab is
 * unsent/unbound or belongs to another project (preserving project auth without doomed RPCs).
 */
export function resolvePullRequestSessionId(
  cwd: string | undefined,
  shellId: string | undefined,
  bindings: RemoteSessionBindings,
): string | undefined {
  if (!cwd || !shellId) return undefined;
  const bound = bindings.sessionFor(shellId);
  const remote = parseRemotePath(cwd);
  if (remote) {
    if (bound) return bound;
    if (bindings.shellFor(shellId) || bindings.hasRemoteSession(cwd, shellId)) return shellId;
    return bindings.readable ? undefined : shellId;
  }
  const sessionId = bound ?? shellId;
  if (localHostIdentity()) {
    const row = localHostSessionRow(sessionId);
    const project = localHostProject(cwd);
    if (row && project && !sameLocalHostFolder(row.projectId, project.id)) return undefined;
    if (localHostIndexed() && !row && hostSessionBinding({ id: sessionId, cwd })?.created === false)
      return undefined;
  }
  return sessionId;
}

/**
 * A session's pull requests from its links read: compact summaries (badge, composer line) and,
 * when `links` is on, the full link records with watch state. Keeps the project's refresh
 * stream open so link changes and wake notices arrive.
 */
export function useSessionPullRequests(input: {
  cwd: string | undefined;
  sessionId: string | undefined;
  links?: boolean;
}) {
  const { cwd, sessionId: shellId, links = true } = input;
  const bindings = useRemoteSessionBindings();
  // A change anywhere in the Host index should only redraw this tab if its binding moved.
  const sessionId = useSyncExternalStore(
    subscribeHostSessionBindings,
    () => resolvePullRequestSessionId(cwd, shellId, bindings),
    () => undefined,
  );
  usePullRequestInterest(cwd, "project", !!sessionId);
  const client = useQueryClient();
  // Disabled observers still see cached data. An unresolved tab must not select the
  // project-wide "*" key and expose another session's watch controls.
  const query = useQuery(pullRequestLinksQuery(cwd, sessionId ?? "", links && !!sessionId));
  const summaries = query.data?.map(linkSummary) ?? NONE;
  const watch = useMutation({
    mutationFn: (change: WatchChange) => setPullRequestWatch(client, change),
  });

  return {
    summaries,
    /** The links whose watch keeps the session waiting (the composer's "Watching" line). */
    holding: summaries.filter((summary) => summary.holding),
    links: query,
    watchError: watch.error,
    watchPending: watch.isPending,
    setWatching: (linkId: string, watching: boolean, until?: PullRequestWatch["until"]) => {
      if (cwd) watch.mutate({ cwd, linkId, watching, ...(until ? { until } : {}) });
    },
  };
}

/** Stands in for the app's client where none is mounted; it never fetches. */
const DETACHED = new QueryClient();

/**
 * Link summaries of every session of a project, for the session list badges. All rows of a
 * project share one project-wide links read and its refresh stream; a project with nothing to
 * read (`enabled` false) opens neither, and neither does a list rendered outside the app's query
 * provider (a static preview), whose badges then show the number alone.
 */
export function useProjectPullRequestSummaries(
  cwd: string | undefined,
  enabled: boolean,
): ReadonlyMap<string, readonly SessionPullRequestSummary[]> {
  const client = useContext(QueryClientContext);
  const active = enabled && !!client;
  usePullRequestInterest(cwd, "project", active);
  const query = useQuery(
    { ...pullRequestLinksQuery(cwd, undefined, active), select: sessionSummaries },
    client ?? DETACHED,
  );
  return query.data ?? NO_SESSIONS;
}

/** Every link of `cwd` already in the cache (project-wide and per session), without a request. */
export function cachedPullRequestLinks(client: QueryClient, cwd: string): SessionPullRequestLink[] {
  const byId = new Map<string, SessionPullRequestLink>();
  for (const [, links] of client.getQueriesData<SessionPullRequestLink[]>({
    queryKey: pullRequestKeys.part(cwd, "links"),
  }))
    for (const link of links ?? []) byId.set(link.id, link);
  return [...byId.values()];
}
