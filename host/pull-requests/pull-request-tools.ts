import type { PullRequestWatch } from "../../src/shared/model/host-contracts/pull-requests";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import { MAX_WATCHING_LINKS_PER_SESSION } from "./pull-request-links";
import type { PullRequestService } from "./pull-request-service";
import { TARGET_SCHEMA, parsePullRequestTarget, toolObject } from "./pull-request-tool-input";
import {
  PULL_REQUEST_READ_TOOL_SCHEMAS,
  PullRequestToolReads,
  describePullRequestReadTool,
  isPullRequestReadTool,
} from "./pull-request-tool-reads";
import {
  PULL_REQUEST_WRITE_TOOL_SCHEMAS,
  PullRequestToolWrites,
  describePullRequestWriteTool,
  isPullRequestWriteTool,
  type PullRequestWritePorts,
} from "./pull-request-tool-writes";
import { watchHolds } from "./watch-evaluate";
import type { PullRequestWatchEngine } from "./watch-engine";

export { parsePullRequestTarget } from "./pull-request-tool-input";
export type { PullRequestWritePorts } from "./pull-request-tool-writes";

const WATCH_ID = /^[A-Za-z0-9-]{1,64}$/;

export const PULL_REQUEST_TOOLS = {
  "pullRequests.watch": toolObject(
    { ...TARGET_SCHEMA, until: { type: "string", enum: ["checks", "merged"] } },
    [],
  ),
  "pullRequests.unwatch": toolObject(
    {
      watchId: { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9-]+$" },
      ...TARGET_SCHEMA,
    },
    [],
  ),
  "pullRequests.watches": toolObject({}, []),
  "pullRequests.linked": toolObject({}, []),
  ...PULL_REQUEST_READ_TOOL_SCHEMAS,
  ...PULL_REQUEST_WRITE_TOOL_SCHEMAS,
};
export type PullRequestTool = keyof typeof PULL_REQUEST_TOOLS;
export const isPullRequestTool = (action: string): action is PullRequestTool =>
  Object.hasOwn(PULL_REQUEST_TOOLS, action);
/** Tools that only read. */
export const PULL_REQUEST_READ_TOOLS = [
  "pullRequests.watches",
  "pullRequests.linked",
  ...(Object.keys(
    PULL_REQUEST_READ_TOOL_SCHEMAS,
  ) as (keyof typeof PULL_REQUEST_READ_TOOL_SCHEMAS)[]),
] as const;

export const describePullRequestTool = (action: string): string | undefined => {
  if (action === "pullRequests.watch")
    return `Watch a GitHub pull request for this session and link it to the session. Pass url or number, or neither for the pull request of this session's branch. until "checks" (default) keeps the session waiting while checks run; "merged" until the pull request ends. Bycoda sends one message into this session when required checks fail, pass or finish, checks wait for approval or never start, the branch conflicts or falls behind, it leaves the merge queue, someone comments or reviews, or it is merged or closed. Your own merge or close sends nothing. End your turn after watching instead of polling. Watching again returns the same watch and can change until; at most ${MAX_WATCHING_LINKS_PER_SESSION} per session. Not for delegated sessions: report the URL to your parent instead.`;
  if (action === "pullRequests.unwatch")
    return "Stop watching one of this session's pull requests by watchId, or by url or number. The link stays. Returns removed=false when nothing of this session was watched.";
  if (action === "pullRequests.watches")
    return "List this session's pull request watches: watchId, state, checks summary, until, whether the watch holds the session, and lastError of the last read.";
  if (action === "pullRequests.linked")
    return "List the pull requests linked to this session (by the owner, an agent or created here) with state, checks summary and whether each is watched.";
  return describePullRequestReadTool(action) ?? describePullRequestWriteTool(action);
};

function parseUntil(value: unknown): PullRequestWatch["until"] | undefined {
  if (value === undefined) return undefined;
  if (value !== "checks" && value !== "merged")
    throw new Error('until must be "checks" or "merged".');
  return value;
}

type Service = Pick<
  PullRequestService,
  "sessionTarget" | "snapshots" | "linkSet" | "watchSet" | "listLinks" | "links"
> &
  ConstructorParameters<typeof PullRequestToolReads>[0] &
  ConstructorParameters<typeof PullRequestToolWrites>[0];

/** The agent's pull request tools. Writes re-check the session's authority before acting. */
export class PullRequestTools {
  private readonly reads: PullRequestToolReads;
  private readonly writes: PullRequestToolWrites;

  constructor(
    private readonly service: Service,
    private readonly watches: Pick<PullRequestWatchEngine, "assertCanWatch">,
  ) {
    this.reads = new PullRequestToolReads(service);
    this.writes = new PullRequestToolWrites(service);
  }

  async call(
    action: PullRequestTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    authorized: () => boolean | Promise<boolean>,
    ports?: PullRequestWritePorts,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    const { projectId, sessionId } = principal;
    if (isPullRequestReadTool(action)) return await this.reads.call(action, input, principal);
    if (isPullRequestWriteTool(action))
      return await this.writes.call(action, input, principal, check, ports);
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
