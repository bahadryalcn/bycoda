import type { PullRequestWatch } from "../../src/shared/model/host-contracts/pull-requests";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import { MAX_WATCHING_LINKS_PER_SESSION } from "./pull-request-links";
import { parsePullRequestUrl } from "./pull-request-ref";
import type { PullRequestService } from "./pull-request-service";
import { watchHolds } from "./watch-evaluate";
import type { PullRequestWatchEngine } from "./watch-engine";

const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const target = {
  number: { type: "integer", minimum: 1, maximum: 999999999 },
  url: { type: "string", minLength: 1, maxLength: 500 },
};
const WATCH_ID = /^[A-Za-z0-9-]{1,64}$/;

export const PULL_REQUEST_TOOLS = {
  "pullRequests.watch": object(
    { ...target, until: { type: "string", enum: ["checks", "merged"] } },
    [],
  ),
  "pullRequests.unwatch": object(
    {
      watchId: { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9-]+$" },
      ...target,
    },
    [],
  ),
  "pullRequests.watches": object({}, []),
  "pullRequests.linked": object({}, []),
};
export type PullRequestTool = keyof typeof PULL_REQUEST_TOOLS;
export const isPullRequestTool = (action: string): action is PullRequestTool =>
  Object.hasOwn(PULL_REQUEST_TOOLS, action);
/** Tools that only read. */
export const PULL_REQUEST_READ_TOOLS = ["pullRequests.watches", "pullRequests.linked"] as const;

export const describePullRequestTool = (action: string): string | undefined => {
  if (action === "pullRequests.watch")
    return `Watch a GitHub pull request for this session and link it to the session. Pass url or number, or neither for the pull request of this session's branch. until "checks" (default) keeps the session waiting while checks run; "merged" until the pull request ends. Bycoda sends one message into this session when required checks fail, pass or finish, checks wait for approval or never start, the branch conflicts or falls behind, it leaves the merge queue, someone comments or reviews, or it is merged or closed. Your own merge or close sends nothing. End your turn after watching instead of polling. Watching again returns the same watch and can change until; at most ${MAX_WATCHING_LINKS_PER_SESSION} per session. Not for delegated sessions: report the URL to your parent instead.`;
  if (action === "pullRequests.unwatch")
    return "Stop watching one of this session's pull requests by watchId, or by url or number. The link stays. Returns removed=false when nothing of this session was watched.";
  if (action === "pullRequests.watches")
    return "List this session's pull request watches: watchId, state, checks summary, until, whether the watch holds the session, and lastError of the last read.";
  if (action === "pullRequests.linked")
    return "List the pull requests linked to this session (by the owner, an agent or created here) with state, checks summary and whether each is watched.";
  return undefined;
};

type WatchInput = { number?: number; url?: string };

/** Validates the target input; the schema above is advisory, this is the enforced check. */
export function parsePullRequestTarget(input: Record<string, unknown>): WatchInput {
  const parsed: WatchInput = {};
  if (input.number !== undefined) {
    if (
      typeof input.number !== "number" ||
      !Number.isSafeInteger(input.number) ||
      input.number < 1 ||
      input.number > 999999999
    )
      throw new Error("number must be a positive integer.");
    parsed.number = input.number;
  }
  if (input.url !== undefined) {
    if (typeof input.url !== "string" || !input.url || input.url.length > 500)
      throw new Error("url must be a string of at most 500 characters.");
    const link = parsePullRequestUrl(input.url);
    if (!link) throw new Error("url must be a github.com pull request link.");
    if (parsed.number !== undefined && parsed.number !== link.number)
      throw new Error("number does not match url.");
    parsed.url = input.url;
  }
  return parsed;
}

function parseUntil(value: unknown): PullRequestWatch["until"] | undefined {
  if (value === undefined) return undefined;
  if (value !== "checks" && value !== "merged")
    throw new Error('until must be "checks" or "merged".');
  return value;
}

type Service = Pick<
  PullRequestService,
  "sessionTarget" | "snapshots" | "linkSet" | "watchSet" | "listLinks" | "links"
>;

/** The agent's watch and link tools. Writes re-check the session's authority before acting. */
export class PullRequestTools {
  constructor(
    private readonly service: Service,
    private readonly watches: Pick<PullRequestWatchEngine, "assertCanWatch">,
  ) {}

  async call(
    action: PullRequestTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    const { projectId, sessionId } = principal;
    if (action === "pullRequests.watch") {
      const parsed = parsePullRequestTarget(input);
      const until = parseUntil(input.until);
      await this.watches.assertCanWatch(sessionId);
      const ref = await this.service.sessionTarget(projectId, sessionId, parsed);
      const [read] = (await this.service.snapshots(projectId, [ref])).snapshots;
      if (!read) throw new Error("The pull request could not be read.");
      if ("error" in read) throw new Error(read.error);
      if (read.state !== "open") throw new Error(`This pull request is already ${read.state}.`);
      await check();
      const { link } = await this.service.linkSet(projectId, sessionId, read.ref, "agent");
      const watched = await this.service.watchSet(projectId, {
        linkId: link.id,
        watching: true,
        startedBy: "agent",
        ...(until ? { until } : {}),
      });
      return {
        watchId: watched.link.id,
        number: read.ref.number,
        url: watched.link.url,
        state: read.state,
        until: watched.link.watch?.until ?? until ?? "checks",
      };
    }
    if (action === "pullRequests.unwatch") {
      const watchId = input.watchId;
      if (watchId !== undefined && (typeof watchId !== "string" || !WATCH_ID.test(watchId)))
        throw new Error("watchId must be a watch id from pullRequests.watches.");
      let link;
      if (typeof watchId === "string") link = await this.service.links.get(watchId);
      else {
        const parsed = parsePullRequestTarget(input);
        const ref = await this.service.sessionTarget(projectId, sessionId, parsed);
        link = await this.service.links.find(sessionId, ref);
      }
      if (!link || link.sessionId !== sessionId || !link.watch) return { removed: false };
      await check();
      await this.service.watchSet(projectId, { linkId: link.id, watching: false });
      return { removed: true };
    }
    const { links } = await this.service.listLinks(projectId, sessionId);
    if (action === "pullRequests.watches")
      return {
        watches: links
          .filter((link) => link.watch)
          .map((link) => ({
            watchId: link.id,
            number: link.ref.number,
            repo: link.ref.repo,
            url: link.url,
            state: link.snapshot?.state ?? "unknown",
            ...(link.snapshot ? { checks: link.snapshot.checks } : {}),
            until: link.watch!.until,
            holding: watchHolds(link.watch!),
            startedBy: link.watch!.startedBy,
            ...(link.watch!.lastError ? { lastError: link.watch!.lastError } : {}),
          })),
      };
    if (action === "pullRequests.linked")
      return {
        pullRequests: links.map((link) => ({
          linkId: link.id,
          number: link.ref.number,
          repo: link.ref.repo,
          url: link.url,
          source: link.source,
          state: link.snapshot?.state ?? "unknown",
          ...(link.snapshot
            ? { isDraft: link.snapshot.isDraft, checks: link.snapshot.checks }
            : {}),
          watching: !!link.watch,
          ...(link.watch ? { until: link.watch.until } : {}),
          ...(link.endedWatch ? { endedWatch: link.endedWatch } : {}),
        })),
      };
    throw new Error("Unknown pull request action");
  }
}
