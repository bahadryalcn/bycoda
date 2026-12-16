import {
  featureHost,
  hostFeatureRequest,
  hostSupports,
} from "../../connections/public/hostFeatureClient";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  PULL_REQUEST_LIMITS,
  PULL_REQUESTS_METHOD_POLICY,
  PULL_REQUESTS_SERVICE_CAPABILITY,
  PULL_REQUESTS_STREAM_CAPABILITY,
  type PullRequestRef,
  type PullRequestSnapshot,
  type PullRequestsMethod,
  type PullRequestsParams,
  type PullRequestsResult,
} from "../../../shared/model/host-contracts/pull-requests";

/** `Omit` per union member, so a method whose params are a union keeps each shape's own keys. */
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Params without `projectId`: the client resolves the project from the checkout. */
export type PullRequestParams<M extends PullRequestsMethod> = M extends PullRequestsMethod
  ? OmitEach<PullRequestsParams<M>, "projectId">
  : never;

/**
 * One `pullRequests.*` request to the Host that owns `cwd`. The method's capability comes from
 * the shared policy, so a Host without the service (or without write or guide support) answers
 * with the connections layer's "Update bycoda Host" message before anything is sent.
 */
export function pullRequestRequest<M extends PullRequestsMethod>(
  cwd: string,
  method: M,
  params: PullRequestParams<M>,
): Promise<PullRequestsResult<M>> {
  return hostFeatureRequest<PullRequestsResult<M>>(
    cwd,
    PULL_REQUESTS_METHOD_POLICY[method].capability,
    method,
    params as Record<string, unknown>,
  );
}

/**
 * A checkout a Host project can answer for, or undefined: none, or a projectless chat (`~`),
 * which no Host project owns.
 */
export function projectCheckout(cwd: string | undefined): string | undefined {
  return cwd && cwd !== "~" ? cwd : undefined;
}

/** What a capability probe says: still asking, served, or an outdated Host without it. */
export type HostSupport = "pending" | "supported" | "unsupported";

/**
 * A capability probe's answer as a support state. A probe that failed (no Host reachable now)
 * counts as supported, so the reads behind it run and report their own failure.
 */
export function hostSupport(probe: { data?: boolean; isError: boolean }): HostSupport {
  if (probe.data === false) return "unsupported";
  return probe.data === true || probe.isError ? "supported" : "pending";
}

/**
 * Whether the checkout's Host serves pull requests at all; an unreachable Host counts as
 * serving them, so the read that follows reports why it failed.
 */
export function pullRequestsServed(cwd: string): Promise<boolean> {
  return hostSupports(cwd, PULL_REQUESTS_SERVICE_CAPABILITY).catch(() => true);
}

/** The open or latest pull request of the checkout's branch (fork upstream first), or null. */
export async function readPullRequestForBranch(cwd: string): Promise<PullRequestSnapshot | null> {
  const hostPath = parseRemotePath(cwd)?.hostPath ?? cwd;
  return (await pullRequestRequest(cwd, "pullRequests.forBranch", { cwd: hostPath })).snapshot;
}

/** Lower-cased like the Host's own comparison, so `Owner/Repo` and `owner/repo` are one key. */
export function pullRequestRefKey(ref: PullRequestRef): string {
  return `${ref.host}/${ref.repo.toLowerCase()}#${ref.number}`;
}

export type PullRequestHostRoute = {
  machineId: string;
  environmentId: string;
  projectId: string;
  /** The Host advertises the refresh stream, so a WebSocket subscription may carry it. */
  stream: boolean;
};

/** The machine and project behind `cwd`; fails when the Host lacks the service. */
export async function pullRequestHostRoute(cwd: string): Promise<PullRequestHostRoute> {
  const { machine, projectId } = await featureHost(cwd, PULL_REQUESTS_SERVICE_CAPABILITY);
  const stream = await featureHost(cwd, PULL_REQUESTS_STREAM_CAPABILITY).then(
    () => true,
    () => false,
  );
  return { machineId: machine.id, environmentId: machine.environmentId, projectId, stream };
}

type SnapshotWaiter = {
  ref: PullRequestRef;
  resolve: (snapshot: PullRequestSnapshot) => void;
  reject: (error: unknown) => void;
};
type SnapshotRequest = (
  cwd: string,
  refs: PullRequestRef[],
) => Promise<PullRequestsResult<"pullRequests.snapshot">>;

/**
 * Batches the snapshot reads one render starts (one chip per linked pull request) into
 * `pullRequests.snapshot` calls of at most 50 refs per project checkout.
 */
export function createSnapshotBatcher(
  request: SnapshotRequest,
  schedule: (flush: () => void) => void = queueMicrotask,
) {
  const pending = new Map<string, Map<string, SnapshotWaiter[]>>();

  async function flushCwd(cwd: string, waiters: Map<string, SnapshotWaiter[]>) {
    const keys = [...waiters.keys()];
    for (let start = 0; start < keys.length; start += PULL_REQUEST_LIMITS.snapshotRefs) {
      const chunk = keys.slice(start, start + PULL_REQUEST_LIMITS.snapshotRefs);
      const refs = chunk.map((key) => waiters.get(key)![0]!.ref);
      try {
        const { snapshots } = await request(cwd, refs);
        chunk.forEach((key, index) => {
          const result = snapshots[index];
          for (const waiter of waiters.get(key)!) {
            if (!result) waiter.reject(new Error("The Host returned no pull request."));
            else if ("error" in result) waiter.reject(new Error(result.error));
            else waiter.resolve(result);
          }
        });
      } catch (error) {
        for (const key of chunk) for (const waiter of waiters.get(key)!) waiter.reject(error);
      }
    }
  }

  function flush() {
    const batches = [...pending];
    pending.clear();
    // flushCwd settles every waiter itself; nothing is left to report here.
    for (const [cwd, waiters] of batches) void flushCwd(cwd, waiters).catch(() => {});
  }

  return (cwd: string, ref: PullRequestRef): Promise<PullRequestSnapshot> =>
    new Promise((resolve, reject) => {
      if (pending.size === 0) schedule(flush);
      const waiters = pending.get(cwd) ?? new Map<string, SnapshotWaiter[]>();
      pending.set(cwd, waiters);
      const key = pullRequestRefKey(ref);
      waiters.set(key, [...(waiters.get(key) ?? []), { ref, resolve, reject }]);
    });
}

export const loadPullRequestSnapshot = createSnapshotBatcher((cwd, refs) =>
  pullRequestRequest(cwd, "pullRequests.snapshot", { refs }),
);
