import {
  PULL_REQUESTS_METHOD_POLICY,
  PULL_REQUESTS_RPC,
  pullRequestErrorReason,
  type PullRequestErrorReason,
  type PullRequestsMethod,
  type PullRequestsParams,
} from "../../src/shared/model/host-contracts/pull-requests";
import {
  assertDomainAuthority,
  HostDomainAuthorizationError,
  HostDomainOutcomeError,
  type HostDomainContext,
} from "../domains/context";
import { parsePullRequestUrl } from "../pull-requests/pull-request-ref";
import type { PullRequestService } from "../pull-requests/pull-request-service";
import { requireReviewGuides } from "../pull-requests/review-guide/guide-job";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

const ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** Mobile's original trio: owner HTTP only, unchanged on the wire. */
const LEGACY_METHODS = ["pullRequests.link", "pullRequests.unlink", "pullRequests.linked"];

/** Every service method, the review guide ones included. */
export const PULL_REQUESTS_SERVICE_METHODS = Object.keys(PULL_REQUESTS_RPC) as PullRequestsMethod[];

/** Owner HTTP routes of this file: the trio plus every service method. */
export const PULL_REQUESTS_OWNER_METHODS = [...LEGACY_METHODS, ...PULL_REQUESTS_SERVICE_METHODS];

/** Refusals GitHub or the Host made before anything changed. */
const NOT_SENT: ReadonlySet<PullRequestErrorReason> = new Set([
  "UNAUTHENTICATED",
  "MISSING_CLI",
  "FORBIDDEN",
  "NOT_FOUND",
  "RATE_LIMITED",
  "HEAD_MOVED",
  "UNSUPPORTED",
]);

function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !ID.test(value)) throw new Error(`${name} is required.`);
  return value;
}

/** The legacy `link` target, with the messages installed mobile builds show. */
function legacyTarget(params: Record<string, unknown>): { number?: number; url?: string } {
  const parsed: { number?: number; url?: string } = {};
  if (params.number !== undefined) {
    if (
      typeof params.number !== "number" ||
      !Number.isSafeInteger(params.number) ||
      params.number < 1 ||
      params.number > 999_999_999
    )
      throw new Error("number must be a positive integer.");
    parsed.number = params.number;
  }
  if (params.url !== undefined) {
    if (typeof params.url !== "string" || !params.url || params.url.length > 500)
      throw new Error("url must be a string of at most 500 characters.");
    const link = parsePullRequestUrl(params.url);
    if (!link) throw new Error("url must be a github.com pull request link.");
    if (parsed.number !== undefined && parsed.number !== link.number)
      throw new Error("number does not match url.");
    parsed.url = params.url;
  }
  return parsed;
}

type Params<M extends PullRequestsMethod> = PullRequestsParams<M>;

/** Runs one service method on params already checked against its schema. */
async function call(
  service: PullRequestService,
  method: PullRequestsMethod,
  raw: unknown,
): Promise<unknown> {
  const params = PULL_REQUESTS_RPC[method].params.parse(raw) as Params<typeof method>;
  const projectId = params.projectId;
  await service.assertProject(projectId);
  switch (method) {
    case "pullRequests.snapshot": {
      const p = params as Params<typeof method>;
      return await service.snapshots(projectId, p.refs, p.fresh === true);
    }
    case "pullRequests.forBranch":
      return await service.forBranch(projectId, (params as Params<typeof method>).cwd);
    case "pullRequests.detail": {
      const p = params as Params<typeof method>;
      return await service.detail(projectId, p.ref, p.fresh === true);
    }
    case "pullRequests.activity": {
      const p = params as Params<typeof method>;
      return await service.activity(projectId, p.ref, p.fresh === true);
    }
    case "pullRequests.threadComments": {
      const p = params as Params<typeof method>;
      return await service.threadComments(projectId, p.ref, p.threadId, p.cursor);
    }
    case "pullRequests.diff": {
      const p = params as Params<typeof method>;
      return await service.diff(projectId, p.ref, {
        ...(p.commit ? { commit: p.commit } : {}),
        ...(p.fullContext ? { fullContext: true } : {}),
      });
    }
    case "pullRequests.checkLog": {
      const p = params as Params<typeof method>;
      return await service.checkLog(projectId, p.ref, p.checkId, p.tailLines);
    }
    case "pullRequests.checksRerun": {
      const p = params as Params<typeof method>;
      return await service.checksRerun(
        projectId,
        p.ref,
        "checkIds" in p ? { checkIds: p.checkIds } : { failed: true },
      );
    }
    case "pullRequests.filesViewed":
      return await service.filesViewed(projectId, (params as Params<typeof method>).ref);
    case "pullRequests.setFilesViewed": {
      const p = params as Params<typeof method>;
      return await service.setFilesViewed(projectId, p.ref, p.files);
    }
    case "pullRequests.action": {
      const p = params as Params<typeof method>;
      return await service.action(projectId, p.ref, p.action, {
        expectedHeadSha: p.expectedHeadSha,
        ...(p.method ? { method: p.method } : {}),
      });
    }
    case "pullRequests.comment": {
      const p = params as Params<typeof method>;
      return await service.comment(projectId, p.ref, p.body, p.threadId);
    }
    case "pullRequests.resolveThread": {
      const p = params as Params<typeof method>;
      return await service.resolveThread(projectId, p.ref, p.threadId, p.resolved);
    }
    case "pullRequests.reaction": {
      const p = params as Params<typeof method>;
      return await service.reaction(projectId, p.ref, p.subjectId, p.content, p.op);
    }
    case "pullRequests.reviewers":
      return await service.reviewers(projectId, params as Params<typeof method>);
    case "pullRequests.labels":
      return await service.labels(projectId, params as Params<typeof method>);
    case "pullRequests.review.draft.get":
      return await service.draft((params as Params<typeof method>).ref);
    case "pullRequests.review.draft.set": {
      const p = params as Params<typeof method>;
      return await service.setDraft(projectId, {
        ref: p.ref,
        headSha: p.headSha,
        body: p.body,
        comments: p.comments,
        ...(p.verdict ? { verdict: p.verdict } : {}),
      });
    }
    case "pullRequests.review.draft.discard":
      return await service.discardDraft(projectId, (params as Params<typeof method>).ref);
    case "pullRequests.review.submit": {
      const p = params as Params<typeof method>;
      return await service.submitReview(projectId, p.ref, {
        expectedHeadSha: p.expectedHeadSha,
        verdict: p.verdict,
        body: p.body,
        ...(p.comments ? { comments: p.comments } : {}),
      });
    }
    case "pullRequests.links":
      return await service.listLinks(projectId, (params as Params<typeof method>).sessionId);
    case "pullRequests.linkSet": {
      const p = params as Params<typeof method>;
      return await service.linkSet(projectId, p.sessionId, p.ref);
    }
    case "pullRequests.linkRemove": {
      const p = params as Params<typeof method>;
      return await service.linkRemove(projectId, p.sessionId, p.ref);
    }
    case "pullRequests.watchSet": {
      const p = params as Params<typeof method>;
      return await service.watchSet(projectId, {
        linkId: p.linkId,
        watching: p.watching,
        ...(p.until ? { until: p.until } : {}),
      });
    }
    case "pullRequests.quota":
      return service.quota();
    case "pullRequests.guide.get":
      return await requireReviewGuides(service).get(
        projectId,
        (params as Params<typeof method>).ref,
      );
    case "pullRequests.guide.write": {
      const p = params as Params<typeof method>;
      return await requireReviewGuides(service).write(projectId, p.ref, p.expectedHeadSha);
    }
    case "pullRequests.guide.settings.get":
      return await requireReviewGuides(service).settings(projectId);
    case "pullRequests.guide.settings.set": {
      const p = params as Params<typeof method>;
      return await requireReviewGuides(service).setSettings(projectId, p.scope, p.settings);
    }
    default:
      throw new Error("Unsupported host method");
  }
}

/**
 * The owner HTTP route. The legacy trio keeps its exact params, results and messages, now
 * backed by the link store: a link is a user link that watches until checks finish.
 */
export async function handlePullRequestsRpc(
  dependencies: Pick<ServerBindings, "pullRequests" | "engine">,
  request: OwnerRpcRequest,
): Promise<void> {
  const method = String(request.input.method);
  const service = dependencies.pullRequests;
  if (!LEGACY_METHODS.includes(method)) {
    await assertDomainAuthority(request.domainContext);
    request.result = await call(service, method as PullRequestsMethod, request.params);
    return;
  }
  const { params } = request;
  const sessionId = id(params.sessionId, "sessionId");
  const projectId = id(params.projectId, "projectId");
  switch (method) {
    case "pullRequests.link": {
      const target = legacyTarget(params);
      const session = await dependencies.engine.store.session(sessionId);
      if (session.projectId !== projectId) throw new Error("Session belongs to another project.");
      request.result = await service.legacyLink(projectId, sessionId, target);
      break;
    }
    case "pullRequests.unlink": {
      const watchId = id(params.watchId, "watchId");
      const session = await dependencies.engine.store.session(sessionId);
      if (session.projectId !== projectId) throw new Error("Session belongs to another project.");
      request.result = await service.legacyUnlink(projectId, sessionId, watchId);
      break;
    }
    case "pullRequests.linked": {
      const session = await dependencies.engine.store.session(sessionId);
      if (session.projectId !== projectId) throw new Error("Session belongs to another project.");
      request.result = await service.legacyLinked(projectId, sessionId);
      break;
    }
  }
}

/**
 * The same methods on the WebSocket. The socket hides plain errors behind a generic message,
 * so pull request errors travel as outcome errors that keep their `PULL_REQUEST_<REASON>:` text.
 */
export function pullRequestsSocketOperations(
  service: PullRequestService,
): Record<
  string,
  (params: Record<string, unknown>, context: HostDomainContext) => Promise<unknown>
> {
  return Object.fromEntries(
    PULL_REQUESTS_SERVICE_METHODS.map((method) => [
      method,
      async (params: Record<string, unknown>, context: HostDomainContext) => {
        await assertDomainAuthority(context);
        let result: unknown;
        try {
          result = await call(service, method, params);
        } catch (error) {
          if (error instanceof HostDomainAuthorizationError || !(error instanceof Error))
            throw error;
          const reason = pullRequestErrorReason(error.message);
          const definite =
            PULL_REQUESTS_METHOD_POLICY[method].query || (reason !== null && NOT_SENT.has(reason));
          throw new HostDomainOutcomeError(error.message, definite ? "not-sent" : "unknown", {
            cause: error,
          });
        }
        await assertDomainAuthority(context);
        return result;
      },
    ]),
  );
}
