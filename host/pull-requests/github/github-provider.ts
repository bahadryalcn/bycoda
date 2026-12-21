import { truncateCodeUnits } from "../../../src/shared/lib/text/truncate";
import {
  pullRequestError,
  pullRequestErrorReason,
  type FilesViewed,
  type MergeMethod,
  type PrComment,
  type PullRequestAction,
  type PullRequestActivity,
  type PullRequestCapabilities,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestDiff,
  type PullRequestRef,
  type PullRequestSnapshot,
  type ReactionContent,
  type ReviewDraftComment,
  type ReviewVerdict,
} from "../../../src/shared/model/host-contracts/pull-requests";
import type { GhRuntime } from "../../git/gh-runtime";
import type {
  CheckLog,
  CreatePullRequestInput,
  Label,
  ListPullRequestsInput,
  ProviderCallOptions,
  PullRequestFingerprint,
  PullRequestListItem,
  PullRequestProvider,
  RefError,
  RerunResult,
  ReviewerCandidate,
  ThreadComments,
} from "../provider";
import { GithubChecks } from "./github-checks";
import {
  DIFF_MEDIA,
  GithubHttp,
  SLOW_DEADLINE_MS,
  graphqlError,
  type GraphqlError,
} from "./github-http";
import {
  capPatch,
  checksFromContexts,
  contextsConnection,
  isSha,
  parseActivity,
  parseComment,
  parseDetail,
  parseFilesViewed,
  parseFingerprint,
  parseRestFiles,
  parseSearch,
  parseSnapshot,
  patchFromFiles,
  refLabel,
  repoParts,
  type ActivityPages,
} from "./github-parse";
import {
  ACTIVITY_PAGES,
  ADD_COMMENT,
  ADD_REACTION,
  ADD_THREAD_REPLY,
  BATCH_SIZE,
  BRANCH_PULL_REQUEST,
  CHECK_CONTEXTS,
  CLOSE_PULL_REQUEST,
  CONTEXT_PAGES,
  CONVERT_TO_DRAFT,
  DISABLE_AUTO_MERGE,
  ENABLE_AUTO_MERGE,
  FILE_PAGES,
  FILES_VIEWED,
  LABEL_CANDIDATES,
  MARK_READY,
  MERGE_PULL_REQUEST,
  PULL_REQUEST_ACTIVITY,
  PULL_REQUEST_CORE,
  PULL_REQUEST_HEAD,
  PULL_REQUEST_SUBJECT,
  REMOVE_REACTION,
  REOPEN_PULL_REQUEST,
  RESOLVE_THREAD,
  REVIEWER_CANDIDATES,
  SEARCH_PULL_REQUESTS,
  THREAD_COMMENTS,
  UNRESOLVE_THREAD,
  UPDATE_BRANCH,
  batchVariables,
  filesViewedMutation,
  fingerprintBatchQuery,
  snapshotBatchQuery,
} from "./github-queries";
import { GithubQuota } from "./github-quota";
import { GithubToken } from "./github-token";

/** Everything github.com offers for a pull request. */
export const GITHUB_CAPABILITIES: PullRequestCapabilities = {
  comment: true,
  review: true,
  merge: true,
  autoMerge: true,
  draft: true,
  close: true,
  updateBranch: true,
  reviewers: true,
  labels: true,
  reactions: true,
  resolveThreads: true,
  filesViewed: true,
  rerunChecks: true,
  checkLogs: true,
  approveWorkflows: true,
};

const REST_FILE_PAGES = 30;
const FILES_VIEWED_BATCH = 25;
const USER_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const TEAM_SLUG = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const HEAD_MOVED =
  /head (?:branch )?(?:was )?modified|expected head|expectedHeadOid|head sha|not the head|commit_id/i;
const METHOD_ENUM = { merge: "MERGE", squash: "SQUASH", rebase: "REBASE" } as const;
const EVENT = {
  comment: "COMMENT",
  approve: "APPROVE",
  "request-changes": "REQUEST_CHANGES",
} as const;
/** Actions that must act on exactly the head the owner saw. */
const HEAD_BOUND = new Set<PullRequestAction>([
  "merge",
  "enable-auto-merge",
  "update-branch",
  "approve-workflows",
]);

type Pr = { owner: string; name: string; number: number };
type Head = { id: string; headSha: string; defaultMethod?: MergeMethod };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const refError = (ref: PullRequestRef, error: unknown): RefError => ({
  ref,
  error: truncateCodeUnits(errorText(error), 2_000),
});
const chunks = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, i * size + size),
  );
const notFound = (ref: PullRequestRef) =>
  pullRequestError("NOT_FOUND", `Pull request ${refLabel(ref)} was not found`);

/** A failed head-bound write whose GitHub message says the head moved becomes `HEAD_MOVED`. */
function headMovedOr(error: unknown): unknown {
  const text = errorText(error);
  if (pullRequestErrorReason(text) === "FAILED" && HEAD_MOVED.test(text))
    return pullRequestError("HEAD_MOVED", "The pull request has new commits; read it again first.");
  return error;
}

export type GithubProviderDeps = {
  gh?: Pick<GhRuntime, "token">;
  http?: GithubHttp;
  /** Wall clock for `observedAt`. */
  now?: () => number;
};

/** github.com pull requests over the REST and GraphQL APIs with gh's sign-in token. */
export class GithubProvider implements PullRequestProvider {
  readonly capabilities = GITHUB_CAPABILITIES;
  private readonly http: GithubHttp;
  private readonly checksApi: GithubChecks;
  private readonly now: () => number;

  constructor(deps: GithubProviderDeps) {
    this.now = deps.now ?? (() => Date.now());
    if (deps.http) this.http = deps.http;
    else if (deps.gh)
      this.http = new GithubHttp({
        token: new GithubToken(deps.gh),
        quota: new GithubQuota(this.now),
        now: this.now,
      });
    else throw new Error("GithubProvider needs gh or http");
    this.checksApi = new GithubChecks(this.http);
  }

  private pr(ref: PullRequestRef): Pr {
    return { ...repoParts(ref.repo), number: ref.number };
  }

  // --- Reads -------------------------------------------------------------------------------

  async snapshots(
    refs: readonly PullRequestRef[],
    options: ProviderCallOptions = {},
  ): Promise<(PullRequestSnapshot | RefError)[]> {
    const batches = await Promise.all(
      chunks(refs, BATCH_SIZE).map(async (batch) => {
        const valid: { ref: PullRequestRef; pr: Pr; index: number }[] = [];
        const slots: (PullRequestSnapshot | RefError | undefined)[] = batch.map(() => undefined);
        batch.forEach((ref, index) => {
          try {
            valid.push({ ref, pr: this.pr(ref), index });
          } catch (error) {
            slots[index] = refError(ref, error);
          }
        });
        if (valid.length) {
          try {
            const { data, errors } = await this.http.graphqlPartial<Record<string, unknown>>(
              snapshotBatchQuery(valid.length),
              batchVariables(valid.map((entry) => entry.pr)),
              options,
            );
            const observedAt = this.now();
            // Paginate check contexts across PRs concurrently; GithubHttp's gate caps outbound calls.
            await Promise.all(
              valid.map(async (entry, i) => {
                try {
                  const node = record(record(data?.[`p${i}`]).pullRequest);
                  const own = errors.filter((error) => error.path?.[0] === `p${i}`);
                  if (!node.url) throw own.length ? graphqlError(own) : notFound(entry.ref);
                  const checks = await this.allContexts(entry.pr, node, options);
                  slots[entry.index] = parseSnapshot(entry.ref, node, checks, observedAt);
                } catch (error) {
                  if (options.signal?.aborted) throw error;
                  slots[entry.index] = refError(entry.ref, error);
                }
              }),
            );
          } catch (error) {
            if (options.signal?.aborted) throw error;
            for (const entry of valid) slots[entry.index] ??= refError(entry.ref, error);
          }
        }
        return slots.map((slot, index) => slot ?? refError(batch[index]!, notFound(batch[index]!)));
      }),
    );
    return batches.flat();
  }

  async forBranch(
    repo: string,
    branch: string,
    options: ProviderCallOptions & { headOwner?: string } = {},
  ): Promise<PullRequestSnapshot | null> {
    const { owner, name } = repoParts(repo);
    if (!branch.trim()) return null;
    const data = await this.http.graphql<unknown>(
      BRANCH_PULL_REQUEST,
      { owner, name, branch },
      options,
    );
    const nodes =
      (record(record(record(data).repository).pullRequests).nodes as unknown[] | undefined) ?? [];
    const candidates = nodes
      .map(record)
      .filter(
        (node) =>
          typeof node.number === "number" &&
          (!options.headOwner ||
            String(record(node.headRepositoryOwner).login ?? "").toLowerCase() ===
              options.headOwner.toLowerCase()),
      );
    const chosen = candidates.find((node) => node.state === "OPEN") ?? candidates[0];
    if (!chosen) return null;
    const ref: PullRequestRef = {
      host: "github.com",
      repo: `${owner}/${name}`,
      number: chosen.number as number,
    };
    if (typeof chosen.url === "string" && "commits" in chosen) {
      const contexts = contextsConnection(chosen);
      if (contexts.nodes.length === 0 && !contexts.hasNextPage)
        return parseSnapshot(ref, chosen, [], this.now());
    }
    const [result] = await this.snapshots([ref], options);
    if (!result || "error" in result) throw new Error(result?.error ?? errorText(notFound(ref)));
    return result;
  }

  async detail(ref: PullRequestRef, options: ProviderCallOptions = {}): Promise<PullRequestDetail> {
    const pr = this.pr(ref);
    const { data, errors } = await this.http.graphqlPartial<Record<string, unknown>>(
      PULL_REQUEST_CORE,
      { ...pr, headRef: `refs/pull/${pr.number}/head` },
      options,
    );
    // `behindBy` is optional: a deleted base branch or an unresolvable compare must not fail the read.
    const fatal = errors.filter((error) => !error.path?.includes("baseRef"));
    const node = record(record(data?.repository).pullRequest);
    if (fatal.length) throw graphqlError(fatal);
    if (!node.url) throw notFound(ref);
    const checks = await this.allContexts(pr, node, options);
    return parseDetail(ref, data, checks, this.now(), this.capabilities);
  }

  async checks(
    ref: PullRequestRef,
    headSha: string,
    required: ReadonlySet<string>,
    options: ProviderCallOptions = {},
  ): Promise<PullRequestCheck[]> {
    return await this.checksApi.list(ref.repo, headSha, required, options);
  }

  /** The first contexts page of `node` plus up to nine more. */
  private async allContexts(
    pr: Pr,
    node: unknown,
    options: ProviderCallOptions,
  ): Promise<PullRequestCheck[]> {
    let page = contextsConnection(node);
    const nodes = [...page.nodes];
    for (let read = 1; read < CONTEXT_PAGES && page.hasNextPage && page.endCursor; read += 1) {
      const data = await this.http.graphql<unknown>(
        CHECK_CONTEXTS,
        { ...pr, after: page.endCursor },
        options,
      );
      page = contextsConnection(record(record(data).repository).pullRequest);
      nodes.push(...page.nodes);
    }
    return checksFromContexts(nodes);
  }

  async activity(
    ref: PullRequestRef,
    options: ProviderCallOptions = {},
  ): Promise<PullRequestActivity> {
    const pr = this.pr(ref);
    const pages: ActivityPages = {
      commits: undefined,
      comments: [],
      reviews: [],
      threads: [],
      commentTotal: 0,
      reviewTotal: 0,
      truncated: false,
    };
    const vars: Record<string, unknown> = {
      ...pr,
      head: true,
      withComments: true,
      commentsBefore: null,
      withReviews: true,
      reviewsBefore: null,
      withThreads: true,
      threadsBefore: null,
    };
    // shortcut: the newest ACTIVITY_PAGES × 50 threads are read, and a reply in an older thread
    // past that cap never reaches a watch; upgrade with a per-thread fingerprint read when
    // pull requests with more threads need watching.
    for (let read = 0; read < ACTIVITY_PAGES; read += 1) {
      const data = await this.http.graphql<unknown>(PULL_REQUEST_ACTIVITY, vars, options);
      const node = record(record(record(data).repository).pullRequest);
      if (!Object.keys(node).length) throw notFound(ref);
      if (vars.head) pages.commits = node.commits;
      const comments = record(node.comments);
      if (vars.withComments) {
        pages.comments.unshift(...((comments.nodes as unknown[] | undefined) ?? []));
        pages.commentTotal = typeof comments.totalCount === "number" ? comments.totalCount : 0;
        const info = record(comments.pageInfo);
        vars.withComments = info.hasPreviousPage === true && typeof info.startCursor === "string";
        vars.commentsBefore = info.startCursor ?? null;
      }
      const reviews = record(node.reviews);
      if (vars.withReviews) {
        pages.reviews.unshift(...((reviews.nodes as unknown[] | undefined) ?? []));
        pages.reviewTotal = typeof reviews.totalCount === "number" ? reviews.totalCount : 0;
        const info = record(reviews.pageInfo);
        vars.withReviews = info.hasPreviousPage === true && typeof info.startCursor === "string";
        vars.reviewsBefore = info.startCursor ?? null;
      }
      const threads = record(node.reviewThreads);
      if (vars.withThreads) {
        pages.threads.unshift(...((threads.nodes as unknown[] | undefined) ?? []));
        const info = record(threads.pageInfo);
        vars.withThreads = info.hasPreviousPage === true && typeof info.startCursor === "string";
        vars.threadsBefore = info.startCursor ?? null;
      }
      vars.head = false;
      if (!vars.withComments && !vars.withReviews && !vars.withThreads) break;
    }
    pages.truncated =
      vars.withComments === true || vars.withReviews === true || vars.withThreads === true;
    return parseActivity(pages);
  }

  async threadComments(
    ref: PullRequestRef,
    threadId: string,
    cursor: string,
    options: ProviderCallOptions = {},
  ): Promise<ThreadComments> {
    this.pr(ref);
    const data = await this.http.graphql<unknown>(
      THREAD_COMMENTS,
      { threadId, before: cursor },
      options,
    );
    const thread = record(record(data).node);
    const owner = record(thread.pullRequest);
    if (
      owner.number !== ref.number ||
      String(record(owner.repository).nameWithOwner ?? "").toLowerCase() !== ref.repo.toLowerCase()
    )
      throw pullRequestError("NOT_FOUND", `That review thread is not on ${refLabel(ref)}`);
    const connection = record(thread.comments);
    const info = record(connection.pageInfo);
    const comments = ((connection.nodes as unknown[] | undefined) ?? [])
      .map((node) => parseComment(node, "review-comment"))
      .filter((comment): comment is PrComment => comment !== null)
      .slice(-100);
    // The cursor pages backwards: it names comments still earlier than these.
    const next =
      info.hasPreviousPage === true && typeof info.startCursor === "string"
        ? info.startCursor
        : undefined;
    return next && next.length <= 500 ? { comments, nextCursor: next } : { comments };
  }

  async fingerprints(
    refs: readonly PullRequestRef[],
    options: ProviderCallOptions = {},
  ): Promise<(PullRequestFingerprint | RefError)[]> {
    const results: (PullRequestFingerprint | RefError)[] = [];
    for (const batch of chunks(refs, BATCH_SIZE)) {
      const valid: { ref: PullRequestRef; pr: Pr; index: number }[] = [];
      const slots: (PullRequestFingerprint | RefError | undefined)[] = batch.map(() => undefined);
      batch.forEach((ref, index) => {
        try {
          valid.push({ ref, pr: this.pr(ref), index });
        } catch (error) {
          slots[index] = refError(ref, error);
        }
      });
      if (valid.length) {
        let data: Record<string, unknown> | null = null;
        let errors: GraphqlError[] = [];
        try {
          ({ data, errors } = await this.http.graphqlPartial<Record<string, unknown>>(
            fingerprintBatchQuery(valid.length),
            batchVariables(valid.map((entry) => entry.pr)),
            options,
          ));
        } catch (error) {
          if (options.signal?.aborted) throw error;
          for (const entry of valid) slots[entry.index] = refError(entry.ref, error);
        }
        if (data || errors.length)
          for (const [i, entry] of valid.entries()) {
            const own = errors.filter((error) => error.path?.[0] === `p${i}`);
            const node = record(data?.[`p${i}`]).pullRequest;
            try {
              if (!node) throw own.length ? graphqlError(own) : notFound(entry.ref);
              slots[entry.index] = parseFingerprint(entry.ref, node);
            } catch (error) {
              slots[entry.index] = refError(entry.ref, error);
            }
          }
      }
      results.push(
        ...slots.map((slot, index) => slot ?? refError(batch[index]!, notFound(batch[index]!))),
      );
    }
    return results;
  }

  // --- Diffs -------------------------------------------------------------------------------

  async diff(
    ref: PullRequestRef,
    target: { commit?: string } = {},
    options: ProviderCallOptions = {},
  ): Promise<PullRequestDiff> {
    const { owner, name, number } = this.pr(ref);
    const root = `/repos/${owner}/${name}`;
    if (target.commit !== undefined) {
      if (!isSha(target.commit)) throw pullRequestError("FAILED", "Not a commit SHA");
      const sha = target.commit.toLowerCase();
      const commitPath = `${root}/commits/${sha}`;
      const commitRead = (async () => {
        const entries: unknown[] = [];
        let parent = "";
        for (let page = 1; page <= REST_FILE_PAGES; page += 1) {
          const body = record(
            await this.http.rest<unknown>(commitPath, {
              ...options,
              query: { per_page: 100, page },
            }),
          );
          if (page === 1)
            parent = String(record((body.parents as unknown[] | undefined)?.[0]).sha ?? "");
          const files = (body.files as unknown[] | undefined) ?? [];
          entries.push(...files);
          if (files.length < 100) break;
        }
        return { entries, parent };
      })();
      const [{ entries, parent }, raw] = await Promise.all([
        commitRead,
        this.rawPatch(commitPath, options),
      ]);
      const patch = this.finishPatch(raw, entries);
      return {
        headSha: sha,
        baseSha: parent,
        commit: sha,
        files: parseRestFiles(entries),
        ...patch,
      };
    }
    const pullPromise = this.http.rest<unknown>(`${root}/pulls/${number}`, options);
    const filesPromise = this.pullFiles(root, number, options);
    const headAndCompare = pullPromise.then(async (rawPull) => {
      const pull = record(rawPull);
      const headSha = String(record(pull.head).sha ?? "");
      const baseSha = String(record(pull.base).sha ?? "");
      if (!isSha(headSha) || !isSha(baseSha))
        throw pullRequestError("FAILED", "GitHub sent no head or base commit");
      // Pinned to the two SHAs, so the patch matches the files even if a push lands meanwhile.
      const raw = await this.rawPatch(`${root}/compare/${baseSha}...${headSha}`, options);
      return { headSha, baseSha, raw };
    });
    const [{ headSha, baseSha, raw }, entries] = await Promise.all([headAndCompare, filesPromise]);
    const patch = this.finishPatch(raw, entries);
    return { headSha, baseSha, files: parseRestFiles(entries), ...patch };
  }

  async compareDiff(
    ref: PullRequestRef,
    base: string,
    head: string,
    options: ProviderCallOptions = {},
  ): Promise<PullRequestDiff> {
    const { owner, name } = this.pr(ref);
    if (!isSha(base) || !isSha(head)) throw pullRequestError("FAILED", "Not a commit SHA");
    const path = `/repos/${owner}/${name}/compare/${base}...${head}`;
    const [rawCompare, raw] = await Promise.all([
      this.http.rest<unknown>(path, options),
      this.rawPatch(path, options),
    ]);
    const entries = (record(rawCompare).files as unknown[] | undefined) ?? [];
    const patch = this.finishPatch(raw, entries);
    return { headSha: head, baseSha: base, files: parseRestFiles(entries), ...patch };
  }

  private async pullFiles(
    root: string,
    number: number,
    options: ProviderCallOptions,
  ): Promise<unknown[]> {
    const entries: unknown[] = [];
    for (let page = 1; page <= REST_FILE_PAGES; page += 1) {
      const files = await this.http.rest<unknown[]>(`${root}/pulls/${number}/files`, {
        ...options,
        query: { per_page: 100, page },
      });
      const list = Array.isArray(files) ? files : [];
      entries.push(...list);
      if (list.length < 100) break;
    }
    return entries;
  }

  /** Fetches diff text of `path`; a refused (too large) diff marks fallback to file patches. */
  private async rawPatch(
    path: string,
    options: ProviderCallOptions,
  ): Promise<{ kind: "text"; text: string } | { kind: "fallback" }> {
    try {
      const text = await this.http.restText(path, {
        ...options,
        accept: DIFF_MEDIA,
        deadlineMs: SLOW_DEADLINE_MS,
      });
      return { kind: "text", text };
    } catch (error) {
      const reason = pullRequestErrorReason(errorText(error));
      if (reason !== "FAILED" && reason !== "NOT_FOUND") throw error;
      return { kind: "fallback" };
    }
  }

  private finishPatch(
    raw: { kind: "text"; text: string } | { kind: "fallback" },
    entries: readonly unknown[],
  ): { patch: string; truncated: boolean } {
    return capPatch(raw.kind === "text" ? raw.text : patchFromFiles(entries));
  }

  // --- Files viewed ------------------------------------------------------------------------

  async filesViewed(ref: PullRequestRef, options: ProviderCallOptions = {}): Promise<FilesViewed> {
    const pr = this.pr(ref);
    const nodes: unknown[] = [];
    let headSha = "";
    let after: string | null = null;
    let more = false;
    for (let page = 0; page < FILE_PAGES; page += 1) {
      const data = await this.http.graphql<unknown>(FILES_VIEWED, { ...pr, after }, options);
      const node = record(record(record(data).repository).pullRequest);
      if (!Object.keys(node).length) throw notFound(ref);
      if (page === 0) headSha = String(node.headRefOid ?? "");
      const files = record(node.files);
      nodes.push(...((files.nodes as unknown[] | undefined) ?? []));
      const info = record(files.pageInfo);
      more = info.hasNextPage === true && typeof info.endCursor === "string";
      if (!more) break;
      after = info.endCursor as string;
    }
    return parseFilesViewed(headSha, nodes, more);
  }

  async setFilesViewed(
    ref: PullRequestRef,
    files: readonly { path: string; viewed: boolean }[],
    options: ProviderCallOptions = {},
  ): Promise<FilesViewed> {
    const head = await this.head(ref, options);
    for (const batch of chunks(files, FILES_VIEWED_BATCH)) {
      const variables: Record<string, unknown> = { pullRequestId: head.id };
      batch.forEach((file, i) => {
        variables[`f${i}`] = file.path;
      });
      await this.http.graphql(filesViewedMutation(batch), variables, options);
    }
    return await this.filesViewed(ref, options);
  }

  // --- Checks ------------------------------------------------------------------------------

  async checkLog(
    ref: PullRequestRef,
    check: PullRequestCheck,
    tailLines?: number,
    options: ProviderCallOptions = {},
  ): Promise<CheckLog> {
    return await this.checksApi.log(ref.repo, check, tailLines, options);
  }

  async rerunChecks(
    ref: PullRequestRef,
    checks: readonly PullRequestCheck[],
    failedOnly: boolean,
    options: ProviderCallOptions = {},
  ): Promise<RerunResult> {
    return await this.checksApi.rerun(ref.repo, checks, failedOnly, options);
  }

  // --- Writes ------------------------------------------------------------------------------

  /** Node id and the current head, read fresh before a write. */
  private async head(ref: PullRequestRef, options: ProviderCallOptions): Promise<Head> {
    const data = await this.http.graphql<unknown>(PULL_REQUEST_HEAD, { ...this.pr(ref) }, options);
    const repository = record(record(data).repository);
    const node = record(repository.pullRequest);
    if (typeof node.id !== "string") throw notFound(ref);
    const method = String(repository.viewerDefaultMergeMethod ?? "").toLowerCase();
    return {
      id: node.id,
      headSha: String(node.headRefOid ?? ""),
      ...(method === "merge" || method === "squash" || method === "rebase"
        ? { defaultMethod: method }
        : {}),
    };
  }

  private async freshHead(
    ref: PullRequestRef,
    expected: string,
    options: ProviderCallOptions,
  ): Promise<Head> {
    if (!isSha(expected))
      throw pullRequestError("FAILED", "expectedHeadSha must be a 40-character commit SHA");
    const head = await this.head(ref, options);
    if (head.headSha.toLowerCase() !== expected.toLowerCase())
      throw pullRequestError(
        "HEAD_MOVED",
        `${refLabel(ref)} moved to ${head.headSha.substring(0, 7)}; read it again before this change.`,
      );
    return head;
  }

  async action(
    ref: PullRequestRef,
    action: PullRequestAction,
    input: { expectedHeadSha: string; method?: MergeMethod },
    options: ProviderCallOptions = {},
  ): Promise<void> {
    const head = HEAD_BOUND.has(action)
      ? await this.freshHead(ref, input.expectedHeadSha, options)
      : await this.head(ref, options);
    const id = { pullRequestId: head.id };
    const bound = { ...id, expectedHeadOid: head.headSha };
    const mergeMethod = METHOD_ENUM[input.method ?? head.defaultMethod ?? "merge"];
    try {
      switch (action) {
        case "merge":
          await this.http.graphql(MERGE_PULL_REQUEST, { ...bound, mergeMethod }, options);
          return;
        case "enable-auto-merge":
          await this.http.graphql(ENABLE_AUTO_MERGE, { ...bound, mergeMethod }, options);
          return;
        case "disable-auto-merge":
          await this.http.graphql(DISABLE_AUTO_MERGE, id, options);
          return;
        case "ready":
          await this.http.graphql(MARK_READY, id, options);
          return;
        case "draft":
          await this.http.graphql(CONVERT_TO_DRAFT, id, options);
          return;
        case "close":
          await this.http.graphql(CLOSE_PULL_REQUEST, id, options);
          return;
        case "reopen":
          await this.http.graphql(REOPEN_PULL_REQUEST, id, options);
          return;
        case "update-branch":
          await this.http.graphql(UPDATE_BRANCH, bound, options);
          return;
        case "approve-workflows":
          await this.checksApi.approveWorkflows(ref.repo, head.headSha, options);
          return;
      }
    } catch (error) {
      throw HEAD_BOUND.has(action) ? headMovedOr(error) : error;
    }
  }

  /** Checks that a client-given node hangs on this pull request; returns the pull request id. */
  private async subjectOf(
    ref: PullRequestRef,
    subjectId: string,
    kinds: readonly string[],
    options: ProviderCallOptions,
  ): Promise<string> {
    const data = record(
      await this.http.graphql<unknown>(
        PULL_REQUEST_SUBJECT,
        { ...this.pr(ref), subjectId },
        options,
      ),
    );
    const prId = record(record(data.repository).pullRequest).id;
    const node = record(data.node);
    const typename = String(node.__typename ?? "");
    const owner =
      typename === "PullRequest"
        ? node.id
        : (record(node.issueCommentPullRequest).id ??
          record(node.reviewCommentPullRequest).id ??
          record(node.reviewPullRequest).id ??
          record(node.threadPullRequest).id);
    if (typeof prId !== "string" || owner !== prId || !kinds.includes(typename))
      throw pullRequestError("NOT_FOUND", `That item is not on ${refLabel(ref)}`);
    return prId;
  }

  async comment(
    ref: PullRequestRef,
    body: string,
    threadId?: string,
    options: ProviderCallOptions = {},
  ): Promise<PrComment> {
    let comment: PrComment | null;
    if (threadId) {
      await this.subjectOf(ref, threadId, ["PullRequestReviewThread"], options);
      const data = await this.http.graphql<unknown>(ADD_THREAD_REPLY, { threadId, body }, options);
      comment = parseComment(
        record(record(data).addPullRequestReviewThreadReply).comment,
        "review-comment",
      );
    } else {
      const head = await this.head(ref, options);
      const data = await this.http.graphql<unknown>(
        ADD_COMMENT,
        { subjectId: head.id, body },
        options,
      );
      comment = parseComment(
        record(record(record(data).addComment).commentEdge).node,
        "issue-comment",
      );
    }
    if (!comment) throw pullRequestError("FAILED", "GitHub did not return the new comment");
    return comment;
  }

  async resolveThread(
    ref: PullRequestRef,
    threadId: string,
    resolved: boolean,
    options: ProviderCallOptions = {},
  ): Promise<{ threadId: string; isResolved: boolean }> {
    await this.subjectOf(ref, threadId, ["PullRequestReviewThread"], options);
    const data = record(
      await this.http.graphql<unknown>(
        resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD,
        { threadId },
        options,
      ),
    );
    const thread = record(
      record(data[resolved ? "resolveReviewThread" : "unresolveReviewThread"]).thread,
    );
    return {
      threadId,
      isResolved: typeof thread.isResolved === "boolean" ? thread.isResolved : resolved,
    };
  }

  async reaction(
    ref: PullRequestRef,
    subjectId: string,
    content: ReactionContent,
    op: "add" | "remove",
    options: ProviderCallOptions = {},
  ): Promise<{ subjectId: string; content: ReactionContent; reacted: boolean }> {
    await this.subjectOf(
      ref,
      subjectId,
      ["PullRequest", "IssueComment", "PullRequestReviewComment", "PullRequestReview"],
      options,
    );
    await this.http.graphql(
      op === "add" ? ADD_REACTION : REMOVE_REACTION,
      { subjectId, content },
      options,
    );
    return { subjectId, content, reacted: op === "add" };
  }

  async reviewerCandidates(
    ref: PullRequestRef,
    query?: string,
    options: ProviderCallOptions = {},
  ): Promise<ReviewerCandidate[]> {
    const data = await this.http.graphql<unknown>(
      REVIEWER_CANDIDATES,
      { ...this.pr(ref), query: query?.trim() || null },
      options,
    );
    const repository = record(record(data).repository);
    const author = String(record(record(repository.pullRequest).author).login ?? "").toLowerCase();
    return ((record(repository.assignableUsers).nodes as unknown[] | undefined) ?? [])
      .map(record)
      .filter((user) => typeof user.login === "string" && USER_LOGIN.test(user.login))
      .filter((user) => (user.login as string).toLowerCase() !== author)
      .map((user) => {
        const avatarUrl =
          typeof user.avatarUrl === "string" && user.avatarUrl.length <= 2_000
            ? user.avatarUrl
            : undefined;
        const candidate: ReviewerCandidate = { login: user.login as string, kind: "user" };
        return avatarUrl ? { ...candidate, avatarUrl } : candidate;
      })
      .slice(0, 500);
  }

  async setReviewers(
    ref: PullRequestRef,
    op: "add" | "remove",
    values: readonly string[],
    options: ProviderCallOptions = {},
  ): Promise<void> {
    const { owner, name, number } = this.pr(ref);
    const reviewers: string[] = [];
    const teams: string[] = [];
    for (const value of values) {
      if (TEAM_SLUG.test(value)) teams.push(value.substring(value.indexOf("/") + 1));
      else if (USER_LOGIN.test(value)) reviewers.push(value);
      else
        throw pullRequestError(
          "FAILED",
          `Not a GitHub user or team: ${truncateCodeUnits(value, 100)}`,
        );
    }
    await this.http.rest(`/repos/${owner}/${name}/pulls/${number}/requested_reviewers`, {
      ...options,
      method: op === "add" ? "POST" : "DELETE",
      body: { reviewers, team_reviewers: teams },
    });
  }

  async labelCandidates(
    ref: PullRequestRef,
    query?: string,
    options: ProviderCallOptions = {},
  ): Promise<Label[]> {
    const { owner, name } = this.pr(ref);
    const data = await this.http.graphql<unknown>(
      LABEL_CANDIDATES,
      { owner, name, query: query?.trim() || null },
      options,
    );
    return labelsOf(
      (record(record(record(data).repository).labels).nodes as unknown[] | undefined) ?? [],
    );
  }

  async setLabels(
    ref: PullRequestRef,
    op: "add" | "remove",
    values: readonly string[],
    options: ProviderCallOptions = {},
  ): Promise<Label[]> {
    const { owner, name, number } = this.pr(ref);
    const root = `/repos/${owner}/${name}/issues/${number}/labels`;
    if (op === "add")
      return labelsOf(
        await this.http.rest<unknown[]>(root, {
          ...options,
          method: "POST",
          body: { labels: values },
        }),
      );
    const removed = new Set(values.map((label) => label.toLowerCase()));
    const responses = await Promise.all(
      values.map(async (label) => {
        try {
          return await this.http.rest<unknown[]>(`${root}/${encodeURIComponent(label)}`, {
            ...options,
            method: "DELETE",
          });
        } catch (error) {
          // The label is already gone.
          if (pullRequestErrorReason(errorText(error)) !== "NOT_FOUND") throw error;
          return undefined;
        }
      }),
    );
    const remaining = responses.filter((entry): entry is unknown[] => entry !== undefined).at(-1);
    if (remaining !== undefined) {
      const labels = labelsOf(remaining);
      return values.length > 1
        ? labels.filter((label) => !removed.has(label.name.toLowerCase()))
        : labels;
    }
    return labelsOf(
      await this.http.rest<unknown[]>(root, { ...options, query: { per_page: 100 } }),
    );
  }

  async submitReview(
    ref: PullRequestRef,
    review: {
      expectedHeadSha: string;
      verdict: ReviewVerdict;
      body: string;
      comments?: readonly ReviewDraftComment[];
    },
    options: ProviderCallOptions = {},
  ): Promise<{ reviewId: string; url?: string }> {
    const { owner, name, number } = this.pr(ref);
    const head = await this.freshHead(ref, review.expectedHeadSha, options);
    const comments = (review.comments ?? []).map((comment) => {
      const side = comment.side === "old" ? "LEFT" : "RIGHT";
      return {
        path: comment.path,
        body: comment.body,
        line: comment.line,
        side,
        ...(comment.startLine && comment.startLine < comment.line
          ? { start_line: comment.startLine, start_side: side }
          : {}),
      };
    });
    try {
      const created = record(
        await this.http.rest<unknown>(`/repos/${owner}/${name}/pulls/${number}/reviews`, {
          ...options,
          method: "POST",
          body: {
            commit_id: head.headSha,
            event: EVENT[review.verdict],
            ...(review.body ? { body: review.body } : {}),
            ...(comments.length ? { comments } : {}),
          },
        }),
      );
      const id =
        typeof created.id === "number" || typeof created.id === "string" ? String(created.id) : "";
      if (!id) throw pullRequestError("FAILED", "GitHub did not return the review");
      const url =
        typeof created.html_url === "string" && created.html_url.length <= 2_000
          ? created.html_url
          : undefined;
      return url ? { reviewId: id, url } : { reviewId: id };
    } catch (error) {
      throw headMovedOr(error);
    }
  }

  async createPullRequest(
    input: CreatePullRequestInput,
    options: ProviderCallOptions = {},
  ): Promise<{ ref: PullRequestRef; url: string; labelError?: string }> {
    const { owner, name } = repoParts(input.repo);
    const created = record(
      await this.http.rest<unknown>(`/repos/${owner}/${name}/pulls`, {
        ...options,
        method: "POST",
        body: {
          title: input.title,
          body: input.body,
          base: input.base,
          head: input.head,
          draft: input.draft === true,
        },
      }),
    );
    const number = created.number;
    const url = created.html_url;
    if (typeof number !== "number" || typeof url !== "string")
      throw pullRequestError("FAILED", "GitHub did not return the new pull request");
    const ref: PullRequestRef = { host: "github.com", repo: `${owner}/${name}`, number };
    if (!input.labels?.length) return { ref, url };
    try {
      await this.setLabels(ref, "add", input.labels, options);
      return { ref, url };
    } catch (error) {
      // The pull request exists; a label failure must not hide that.
      return { ref, url, labelError: truncateCodeUnits(errorText(error), 2_000) };
    }
  }

  async listPullRequests(
    input: ListPullRequestsInput,
    options: ProviderCallOptions = {},
  ): Promise<{ items: PullRequestListItem[]; total: number; nextCursor?: string }> {
    const { owner, name } = repoParts(input.repo);
    const terms = [`repo:${owner}/${name}`, "is:pr"];
    if (input.state === "open") terms.push("is:open");
    else if (input.state === "closed") terms.push("is:closed", "is:unmerged");
    else if (input.state === "merged") terms.push("is:merged");
    if (input.involvement) terms.push(`${INVOLVEMENT_QUALIFIERS[input.involvement]}:@me`);
    if (input.query?.trim()) terms.push(input.query.trim());
    terms.push("sort:updated-desc");
    const data = await this.http.graphql<unknown>(
      SEARCH_PULL_REQUESTS,
      {
        q: terms.join(" "),
        first: Math.min(Math.max(1, Math.floor(input.first)), 100),
        after: input.after ?? null,
      },
      options,
    );
    return parseSearch(record(data).search);
  }

  async editPullRequest(
    ref: PullRequestRef,
    input: { title?: string; body?: string },
    options: ProviderCallOptions = {},
  ): Promise<void> {
    const { owner, name, number } = this.pr(ref);
    await this.http.rest(`/repos/${owner}/${name}/pulls/${number}`, {
      ...options,
      method: "PATCH",
      body: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
      },
    });
  }

  quota() {
    return this.http.quota.snapshot();
  }
}

const INVOLVEMENT_QUALIFIERS: Record<NonNullable<ListPullRequestsInput["involvement"]>, string> = {
  author: "author",
  assignee: "assignee",
  "review-requested": "review-requested",
  mentioned: "mentions",
  involved: "involves",
};

function labelsOf(entries: unknown): Label[] {
  return (Array.isArray(entries) ? entries : [])
    .map(record)
    .filter(
      (label) =>
        typeof label.name === "string" && label.name.length > 0 && label.name.length <= 200,
    )
    .map((label) => ({
      name: label.name as string,
      color: typeof label.color === "string" ? truncateCodeUnits(label.color, 20) : "",
    }))
    .slice(0, 100);
}
