import { describe, expect, it, vi } from "vitest";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import { PullRequestToolWrites, type PullRequestWritePorts } from "./pull-request-tool-writes";

const principal: RuntimeLogPrincipal = {
  projectId: "project",
  sessionId: "caller",
  provider: "codex",
  kind: "session",
};
const ref = { host: "github.com" as const, repo: "acme/app", number: 12 };
const HEAD = "a".repeat(40);
const url = "https://github.com/acme/app/pull/12";

function setup(options: { headSha?: string; state?: string } = {}) {
  const detail = {
    ref,
    url,
    title: "Fix",
    state: options.state ?? "open",
    isDraft: false,
    headSha: options.headSha ?? HEAD,
    labels: [{ name: "bug", color: "" }],
    reviewers: [],
    checkRuns: [
      { id: "7", name: "lint", status: "failure", required: true },
      { id: "8", name: "e2e", status: "success", required: false },
    ],
    mergeMethods: ["squash", "merge"],
    autoMergeAllowed: true,
  };
  const link = { id: "l1", ref, url, source: "agent" };
  const service = {
    sessionTarget: vi.fn(async () => ref),
    detail: vi.fn(async () => detail),
    linkSet: vi.fn(async () => ({ link })),
    linkRemove: vi.fn(async () => ({ removed: true })),
    checksRerun: vi.fn(async () => ({ rerun: ["7"], notes: [] })),
    createTarget: vi.fn(async () => ({
      checkout: "/repo-wt",
      branch: "fix",
      repo: "acme/app",
      head: "fix",
      base: "main",
    })),
    create: vi.fn(async () => ({ link: { ...link, source: "created" } })),
    edit: vi.fn(async () => undefined),
    action: vi.fn(async () => ({ ...detail, state: "merged" })),
    labels: vi.fn(async () => ({ labels: [] })),
    reviewers: vi.fn(async () => {
      throw new Error("PULL_REQUEST_FORBIDDEN: no access");
    }),
    comment: vi.fn(async () => ({ comment: { id: "c1", url: `${url}#c1` } })),
    resolveThread: vi.fn(async () => ({ threadId: "T1", isResolved: true })),
    submitReview: vi.fn(async () => ({ reviewId: "r1" })),
  };
  const ports: PullRequestWritePorts & {
    push: ReturnType<typeof vi.fn>;
    approve: ReturnType<typeof vi.fn>;
  } = {
    delegated: false,
    projectCwd: "/repo",
    push: vi.fn(async () => undefined),
    approve: vi.fn(async () => ({ approved: true })),
  };
  const writes = new PullRequestToolWrites(service as never);
  let allowed = true;
  const check = vi.fn(async () => {
    if (!allowed) throw new Error("Session authority revoked.");
  });
  const call = (
    action: Parameters<PullRequestToolWrites["call"]>[0],
    input: Record<string, unknown> = {},
    withPorts: PullRequestWritePorts | null = ports,
  ) => writes.call(action, input, principal, check, withPorts ?? undefined);
  return {
    service,
    ports,
    call,
    revoke: () => {
      allowed = false;
    },
  };
}

describe("pull request write tools", () => {
  it("links as the agent and unlinks the caller's link", async () => {
    const { service, call } = setup();
    expect(await call("pullRequests.link", { number: 12 })).toMatchObject({
      linkId: "l1",
      number: 12,
      watching: false,
    });
    expect(service.linkSet).toHaveBeenCalledWith("project", "caller", ref, "agent");
    expect(await call("pullRequests.unlink", {})).toEqual({ removed: true });
  });

  it("reruns a named check or every failed one", async () => {
    const { service, call } = setup();
    await call("pullRequests.checks.rerun", { check: "lint" });
    expect(service.checksRerun).toHaveBeenCalledWith("project", ref, { checkIds: ["7"] });
    await call("pullRequests.checks.rerun", {});
    expect(service.checksRerun).toHaveBeenLastCalledWith("project", ref, { failed: true });
    await expect(call("pullRequests.checks.rerun", { check: "deploy" })).rejects.toThrow(
      "Checks: lint, e2e",
    );
  });

  it("pushes the current branch, then creates and links the pull request", async () => {
    const { service, ports, call } = setup();
    const result = await call("pullRequests.create", {
      title: "Fix",
      body: "Why",
      draft: true,
      labels: ["bug", "bug"],
    });
    expect(ports.push).toHaveBeenCalledWith("/repo-wt");
    expect(service.create).toHaveBeenCalledWith("project", "caller", {
      repo: "acme/app",
      title: "Fix",
      body: "Why",
      base: "main",
      head: "fix",
      draft: true,
      labels: ["bug"],
    });
    expect(result).toMatchObject({ linkId: "l1", pushed: true, base: "main" });
    expect(
      service.create.mock.invocationCallOrder[0]! > ports.push.mock.invocationCallOrder[0]!,
    ).toBe(true);
  });

  it("does not push a named other head and refuses bad branch names", async () => {
    const { ports, call } = setup();
    expect(
      await call("pullRequests.create", { title: "Fix", body: "", head: "release/1" }),
    ).toMatchObject({ pushed: false });
    expect(ports.push).not.toHaveBeenCalled();
    await expect(
      call("pullRequests.create", { title: "Fix", body: "", base: "--force" }),
    ).rejects.toThrow("base must be a branch");
    await expect(call("pullRequests.create", { title: " ", body: "" })).rejects.toThrow("title");
  });

  it("applies updates in order and names what applied before a failure", async () => {
    const { service, call } = setup();
    await expect(
      call("pullRequests.update", {
        title: "New",
        ready: false,
        addLabels: ["bug"],
        requestReviewers: ["octo"],
      }),
    ).rejects.toThrow("no access (already applied: title/body, draft, labels added)");
    expect(service.edit).toHaveBeenCalledWith("project", ref, { title: "New" });
    expect(service.action).toHaveBeenCalledWith("project", ref, "draft", {
      expectedHeadSha: HEAD,
      sessionId: "caller",
    });
    await expect(call("pullRequests.update", {})).rejects.toThrow("at least one change");
  });

  it("closes only after the owner allows it, before any change applies", async () => {
    const { service, ports, call } = setup();
    ports.approve.mockResolvedValueOnce({ approved: false });
    await expect(call("pullRequests.update", { title: "New", state: "closed" })).rejects.toThrow(
      "Owner declined",
    );
    expect(service.edit).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    await expect(call("pullRequests.update", { state: "closed" }, null)).rejects.toThrow(
      "owner's approval",
    );
    await call("pullRequests.update", { title: "New", state: "closed" });
    expect(ports.approve).toHaveBeenLastCalledWith({
      action: "pr-action",
      item: { provider: "github", kind: "pr", number: 12, repo: "acme/app" },
      prAction: "close",
      cwd: "/repo",
    });
    expect(service.action).toHaveBeenCalledWith("project", ref, "close", {
      expectedHeadSha: HEAD,
      sessionId: "caller",
    });
    // Reopening and other edits need no approval.
    ports.approve.mockClear();
    await call("pullRequests.update", { state: "open", ready: true });
    expect(ports.approve).not.toHaveBeenCalled();
  });

  it("comments, replies and resolves threads", async () => {
    const { service, call } = setup();
    expect(
      await call("pullRequests.respond", { body: "Done", reviewThreadId: "T1", resolved: true }),
    ).toEqual({ comment: { id: "c1", url: `${url}#c1` }, thread: { id: "T1", isResolved: true } });
    expect(service.comment).toHaveBeenCalledWith("project", ref, "Done", "T1");
    await expect(call("pullRequests.respond", { resolved: true })).rejects.toThrow(
      "needs reviewThreadId",
    );
    await expect(call("pullRequests.respond", {})).rejects.toThrow("Pass body");
  });

  it("reviews without asking, except an approval which the owner must allow", async () => {
    const { service, ports, call } = setup();
    await call("pullRequests.review", {
      verdict: "request-changes",
      expectedHeadSha: HEAD.toUpperCase(),
      body: "Please fix",
      comments: [{ path: "src/a.ts", line: 4, startLine: 2, side: "old", body: "here" }],
    });
    expect(ports.approve).not.toHaveBeenCalled();
    expect(service.submitReview).toHaveBeenCalledWith("project", ref, {
      expectedHeadSha: HEAD,
      verdict: "request-changes",
      body: "Please fix",
      comments: [{ id: "c1", path: "src/a.ts", side: "old", line: 4, startLine: 2, body: "here" }],
    });
    await call("pullRequests.review", { verdict: "approve", expectedHeadSha: HEAD });
    expect(ports.approve).toHaveBeenCalledWith({
      action: "review",
      item: { provider: "github", kind: "pr", number: 12, repo: "acme/app" },
      commitId: HEAD,
      event: "APPROVE",
      body: "",
      comments: [],
      cwd: "/repo",
    });
    ports.approve.mockResolvedValueOnce({ approved: false });
    await expect(
      call("pullRequests.review", { verdict: "approve", expectedHeadSha: HEAD }),
    ).rejects.toThrow("Owner declined");
    expect(service.submitReview).toHaveBeenCalledTimes(2);
  });

  it("validates review input before anything is sent", async () => {
    const { service, call } = setup();
    await expect(
      call("pullRequests.review", { verdict: "approve", expectedHeadSha: "abc" }),
    ).rejects.toThrow("expectedHeadSha");
    await expect(
      call("pullRequests.review", { verdict: "request-changes", expectedHeadSha: HEAD }),
    ).rejects.toThrow("needs a body");
    await expect(
      call("pullRequests.review", {
        verdict: "comment",
        expectedHeadSha: HEAD,
        comments: [{ path: "../etc", line: 1, body: "x" }],
      }),
    ).rejects.toThrow("relative path");
    await expect(
      call("pullRequests.review", { verdict: "approve", expectedHeadSha: HEAD }, null),
    ).rejects.toThrow("owner's approval");
    expect(service.submitReview).not.toHaveBeenCalled();
  });

  it("merges after owner approval with an explicit method and the reviewed head", async () => {
    const { service, ports, call } = setup();
    expect(await call("pullRequests.merge", { expectedHeadSha: HEAD })).toMatchObject({
      state: "merged",
      method: "squash",
    });
    expect(ports.approve).toHaveBeenCalledWith({
      action: "pr-action",
      item: { provider: "github", kind: "pr", number: 12, repo: "acme/app" },
      prAction: "squash",
      expectedHeadOid: HEAD,
      cwd: "/repo",
    });
    // The acting session goes along, so only its own watch stays quiet on the end.
    expect(service.action).toHaveBeenCalledWith("project", ref, "merge", {
      expectedHeadSha: HEAD,
      method: "squash",
      sessionId: "caller",
    });
    await call("pullRequests.merge", { expectedHeadSha: HEAD, method: "merge", auto: true });
    expect(service.action).toHaveBeenLastCalledWith("project", ref, "enable-auto-merge", {
      expectedHeadSha: HEAD,
      method: "merge",
      sessionId: "caller",
    });
  });

  it("refuses a merge from a delegated session, on a moved head, or when declined", async () => {
    const { service, ports, call } = setup();
    await expect(
      call("pullRequests.merge", { expectedHeadSha: HEAD }, { ...ports, delegated: true }),
    ).rejects.toThrow("Report the pull request URL to your parent");
    await expect(
      setup({ headSha: "b".repeat(40) }).call("pullRequests.merge", { expectedHeadSha: HEAD }),
    ).rejects.toThrow(/^PULL_REQUEST_HEAD_MOVED:/);
    await expect(
      call("pullRequests.merge", { expectedHeadSha: HEAD, method: "rebase" }),
    ).rejects.toThrow("allows: squash, merge");
    ports.approve.mockResolvedValueOnce({ approved: false });
    await expect(call("pullRequests.merge", { expectedHeadSha: HEAD })).rejects.toThrow(
      "Owner declined",
    );
    expect(service.action).not.toHaveBeenCalled();
  });

  it("stops before writing once the session authority is revoked", async () => {
    const { service, ports, revoke, call } = setup();
    revoke();
    await expect(call("pullRequests.create", { title: "T", body: "" })).rejects.toThrow(
      "authority revoked",
    );
    await expect(call("pullRequests.merge", { expectedHeadSha: HEAD })).rejects.toThrow(
      "authority revoked",
    );
    expect(ports.push).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
  });
});

describe("pullRequests.guide.write", () => {
  it("starts or joins the guide run after the authority check", async () => {
    const { service, call, revoke } = setup();
    const write = vi.fn(async () => ({ run: { state: "running" } }));
    Object.assign(service, { reviewGuides: { write } });
    expect(await call("pullRequests.guide.write", {})).toEqual({ run: { state: "running" } });
    expect(write).toHaveBeenLastCalledWith("project", ref, undefined);
    await call("pullRequests.guide.write", { expectedHeadSha: HEAD.toUpperCase() });
    expect(write).toHaveBeenLastCalledWith("project", ref, HEAD);
    await expect(call("pullRequests.guide.write", { expectedHeadSha: "abc" })).rejects.toThrow(
      "expectedHeadSha",
    );
    revoke();
    await expect(call("pullRequests.guide.write", {})).rejects.toThrow("authority revoked");
    expect(write).toHaveBeenCalledTimes(2);
  });
});
