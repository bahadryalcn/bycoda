import { describe, expect, it, vi } from "vitest";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import {
  describePullRequestTool,
  isPullRequestTool,
  parsePullRequestTarget,
  PULL_REQUEST_READ_TOOLS,
  PULL_REQUEST_TOOLS,
  PullRequestTools,
} from "./pull-request-tools";
import { createWatch } from "./pull-request-service";

const principal: RuntimeLogPrincipal = {
  projectId: "project",
  sessionId: "caller",
  provider: "codex",
  kind: "session" as const,
};
const ref = { host: "github.com" as const, repo: "acme/app", number: 12 };
const url = "https://github.com/acme/app/pull/12";

function setup(state: "open" | "merged" = "open") {
  const watched = {
    id: "l1",
    sessionId: "caller",
    projectId: "project",
    ref,
    url,
    source: "agent" as const,
    linkedAt: 1,
    watch: createWatch({ startedAt: 1, startedBy: "agent", until: "merged" }),
  };
  const service = {
    sessionTarget: vi.fn(async () => ref),
    snapshots: vi.fn(async () => ({ snapshots: [{ ref, state }] })),
    linkSet: vi.fn(async () => ({ link: { ...watched, watch: undefined } })),
    watchSet: vi.fn(async () => ({ link: watched })),
    listLinks: vi.fn(async () => ({
      links: [watched, { ...watched, id: "l2", watch: undefined, source: "user" as const }],
    })),
    links: {
      get: vi.fn(async (id: string) =>
        id === "l1" ? watched : id === "other" ? { ...watched, sessionId: "x" } : undefined,
      ),
      find: vi.fn(async () => watched),
    },
  };
  const watches = { assertCanWatch: vi.fn(async () => undefined) };
  const tools = new PullRequestTools(service as never, watches);
  const call = (
    action: Parameters<PullRequestTools["call"]>[0],
    input: Record<string, unknown> = {},
    authorized = () => true,
  ) => tools.call(action, input, principal, authorized);
  return { service, watches, call };
}

describe("pull request tool input", () => {
  it("accepts a number, a github pull request URL, or neither", () => {
    expect(parsePullRequestTarget({})).toEqual({});
    expect(parsePullRequestTarget({ number: 12 })).toEqual({ number: 12 });
    expect(parsePullRequestTarget({ url, number: 12 })).toEqual({ url, number: 12 });
  });

  it("rejects bad numbers, foreign or long URLs and a number that disagrees", () => {
    for (const number of [0, -1, 1.5, "12", 1_000_000_000])
      expect(() => parsePullRequestTarget({ number })).toThrow("number must be");
    expect(() => parsePullRequestTarget({ url: "https://example.com/pull/1" })).toThrow(
      "github.com pull request link",
    );
    expect(() => parsePullRequestTarget({ url: "" })).toThrow("at most 500");
    expect(() => parsePullRequestTarget({ url, number: 13 })).toThrow("does not match");
  });
});

describe("pull request tools", () => {
  it("registers every pull request tool, six of them reads, each described", () => {
    expect(Object.keys(PULL_REQUEST_TOOLS)).toEqual([
      "pullRequests.watch",
      "pullRequests.unwatch",
      "pullRequests.watches",
      "pullRequests.linked",
      "pullRequests.list",
      "pullRequests.read",
      "pullRequests.checks.logs",
      "pullRequests.guide.read",
      "pullRequests.link",
      "pullRequests.unlink",
      "pullRequests.checks.rerun",
      "pullRequests.create",
      "pullRequests.update",
      "pullRequests.respond",
      "pullRequests.review",
      "pullRequests.merge",
      "pullRequests.guide.write",
    ]);
    expect(PULL_REQUEST_READ_TOOLS).toEqual([
      "pullRequests.watches",
      "pullRequests.linked",
      "pullRequests.list",
      "pullRequests.read",
      "pullRequests.checks.logs",
      "pullRequests.guide.read",
    ]);
    for (const action of Object.keys(PULL_REQUEST_TOOLS))
      expect(describePullRequestTool(action), action).toBeTruthy();
    expect(isPullRequestTool("pullRequests.linked")).toBe(true);
    expect(isPullRequestTool("epics.create")).toBe(false);
    expect(describePullRequestTool("pullRequests.watch")).toContain("until");
    expect(describePullRequestTool("epics.create")).toBeUndefined();
  });

  it("links and watches as the agent, with until", async () => {
    const { service, watches, call } = setup();
    const result = await call("pullRequests.watch", { number: 12, until: "merged" });
    expect(watches.assertCanWatch).toHaveBeenCalledWith("caller");
    expect(service.sessionTarget).toHaveBeenCalledWith("project", "caller", { number: 12 });
    expect(service.linkSet).toHaveBeenCalledWith("project", "caller", ref, "agent");
    expect(service.watchSet).toHaveBeenCalledWith("project", {
      linkId: "l1",
      watching: true,
      startedBy: "agent",
      until: "merged",
    });
    expect(result).toEqual({ watchId: "l1", number: 12, url, state: "open", until: "merged" });
    await expect(call("pullRequests.watch", { until: "forever" })).rejects.toThrow("until must");
  });

  it("refuses an ended pull request and a session that cannot watch", async () => {
    await expect(setup("merged").call("pullRequests.watch", {})).rejects.toThrow("already merged");
    const { watches, service, call } = setup();
    watches.assertCanWatch.mockRejectedValueOnce(new Error("Report the pull request URL"));
    await expect(call("pullRequests.watch", {})).rejects.toThrow("Report the pull request URL");
    expect(service.linkSet).not.toHaveBeenCalled();
  });

  it("unwatches only the caller's watch, by id or by target", async () => {
    const { service, call } = setup();
    expect(await call("pullRequests.unwatch", { watchId: "l1" })).toEqual({ removed: true });
    expect(service.watchSet).toHaveBeenCalledWith("project", { linkId: "l1", watching: false });
    expect(await call("pullRequests.unwatch", { watchId: "other" })).toEqual({ removed: false });
    expect(await call("pullRequests.unwatch", { watchId: "missing" })).toEqual({
      removed: false,
    });
    expect(await call("pullRequests.unwatch", { number: 12 })).toEqual({ removed: true });
    await expect(call("pullRequests.unwatch", { watchId: "../x" })).rejects.toThrow("watchId");
  });

  it("lists watches and links of the caller's session", async () => {
    const { service, call } = setup();
    const watches = (await call("pullRequests.watches")) as { watches: unknown[] };
    expect(service.listLinks).toHaveBeenCalledWith("project", "caller");
    expect(watches.watches).toEqual([
      expect.objectContaining({ watchId: "l1", until: "merged", holding: true }),
    ]);
    const linked = (await call("pullRequests.linked")) as { pullRequests: unknown[] };
    expect(linked.pullRequests).toEqual([
      expect.objectContaining({ linkId: "l1", watching: true, source: "agent" }),
      expect.objectContaining({ linkId: "l2", watching: false, source: "user" }),
    ]);
  });

  it("refuses every action once the session authority is revoked", async () => {
    const { service, call } = setup();
    const revoked = () => false;
    await expect(call("pullRequests.watch", {}, revoked)).rejects.toThrow("authority revoked");
    await expect(call("pullRequests.unwatch", { watchId: "l1" }, revoked)).rejects.toThrow(
      "authority revoked",
    );
    expect(service.watchSet).not.toHaveBeenCalled();
  });
});
