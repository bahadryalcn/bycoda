import { describe, expect, it } from "vitest";
import {
  REMOTE_INBOX_PROJECT_LIMIT,
  inboxReplyTarget,
  inboxOperationWrites,
  nativeInboxCommand,
  parseRemoteInboxOperation,
  safeInboxError,
} from "./remoteInbox";

const projects = [
  { id: "project-1", cwd: "/project" },
  { id: "project-2", cwd: "/other" },
];
const item = {
  provider: "github",
  kind: "issue",
  number: 7,
  repo: "owner/repo",
  projectPath: "/project",
};
describe("pure remote provider inbox contract", () => {
  it("bounds the list to the first projects and reports every omitted one, in order", () => {
    const many = Array.from({ length: REMOTE_INBOX_PROJECT_LIMIT + 3 }, (_, index) => ({
      id: `p${index}`,
      cwd: `/repo-${index}`,
    }));
    const operation = parseRemoteInboxOperation({ action: "list" }, many);
    expect(operation.action === "list" && operation.projects).toHaveLength(
      REMOTE_INBOX_PROJECT_LIMIT,
    );
    expect(operation.action === "list" && operation.omittedProjects).toEqual([
      { id: "p40", path: "/repo-40" },
      { id: "p41", path: "/repo-41" },
      { id: "p42", path: "/repo-42" },
    ]);
  });

  it("omits the field when every project fits, and scoping by project reaches an omitted one", () => {
    const operation = parseRemoteInboxOperation({ action: "list" }, projects);
    expect(operation).not.toHaveProperty("omittedProjects");
    const scoped = parseRemoteInboxOperation({ action: "list", projectId: "project-2" }, projects);
    expect(scoped.action === "list" && scoped.projects).toEqual([{ path: "/other" }]);
  });

  it.each(["merge", "squash", "rebase"])("binds %s to the exact reviewed SHA", (prAction) => {
    const input = { action: "pr-action", item: { ...item, kind: "pr" }, prAction };
    expect(() => parseRemoteInboxOperation(input, projects)).toThrow(/head|expectedHeadOid/);
    const reviewed = "a".repeat(40);
    const operation = parseRemoteInboxOperation({ ...input, expectedHeadOid: reviewed }, projects);
    if (operation.action !== "pr-action") throw new Error("Wrong fixture");
    expect(nativeInboxCommand(operation).args.expectedHeadOid).toBe(reviewed);
    expect(nativeInboxCommand(operation).args.expectedHeadOid).not.toBe("b".repeat(40));
    expect(() =>
      parseRemoteInboxOperation({ ...input, expectedHeadOid: "main" }, projects),
    ).toThrow();
  });
  const review = {
    action: "review",
    item: { ...item, kind: "pr" },
    commitId: "a".repeat(40),
    event: "REQUEST_CHANGES",
    body: "Şu noktaya bakalım.",
    comments: [
      { path: "src/auth.ts", line: 8, startLine: 6, side: "RIGHT", body: "Yetki kontrolü eksik." },
    ],
  };
  it("keeps inline review text and locations intact and routes it as one native write", () => {
    const operation = parseRemoteInboxOperation(review, projects);
    expect(inboxOperationWrites(operation)).toBe(true);
    const { action: _action, item: _item, ...payload } = review;
    expect(nativeInboxCommand(operation)).toEqual({
      command: "git_github_pr_review",
      args: {
        cwd: "/project",
        repo: "owner/repo",
        number: 7,
        review: payload,
      },
    });
    const context = parseRemoteInboxOperation(
      { action: "review-context", item: review.item },
      projects,
    );
    expect(inboxOperationWrites(context)).toBe(false);
    expect(nativeInboxCommand(context)).toEqual({
      command: "git_github_pr_review_context",
      args: { cwd: "/project", repo: "owner/repo", number: 7 },
    });
  });
  it("rejects unsupported targets, invalid commits, paths, ranges and oversized review payloads", () => {
    for (const patch of [
      { item },
      { item: { ...review.item, provider: "gitlab" } },
      { commitId: "HEAD" },
      { event: "PENDING" },
      { body: " " },
      { comments: Array(51).fill(review.comments[0]) },
      {
        body: "a".repeat(30000),
        comments: [{ ...review.comments[0], body: "a".repeat(30000) }, review.comments[0]],
      },
    ])
      expect(() => parseRemoteInboxOperation({ ...review, ...patch }, projects)).toThrow();
    for (const patch of [
      { path: "../secret" },
      { path: "/src/a.ts" },
      { path: "C:\\secret" },
      { line: 0 },
      { line: 1.5 },
      { side: "BOTH" },
      { startLine: 8 },
      { body: " " },
    ])
      expect(() =>
        parseRemoteInboxOperation(
          { ...review, comments: [{ ...review.comments[0], ...patch }] },
          projects,
        ),
      ).toThrow();
  });
  it("uses registered host paths and refuses another project rather than silently redirecting", () => {
    const operation = parseRemoteInboxOperation(
      { action: "details", item, projectId: "project-1", cwd: "/attacker" },
      projects,
    );
    expect(operation).toMatchObject({ cwd: "/project" });
    expect(() =>
      parseRemoteInboxOperation({ action: "details", item, projectId: "project-2" }, projects),
    ).toThrow("another project");
    expect(() =>
      parseRemoteInboxOperation(
        { action: "details", item: { ...item, projectPath: "/Project" } },
        projects,
      ),
    ).toThrow("another project");
  });
  it("accepts a known, deduplicated provider filter for discovery", () => {
    const list = (providers: unknown) =>
      parseRemoteInboxOperation(
        { action: "list", projectId: "project-1", query: { providers } },
        projects,
      );
    expect(list(["jira", "jira"])).toMatchObject({ query: { providers: ["jira"] } });
    expect(list(undefined)).not.toHaveProperty("query.providers");
    for (const invalid of [
      [],
      ["shell"],
      "jira",
      ["jira", "github", "linear", "gitlab", "azuredevops", "x"],
    ])
      expect(() => list(invalid)).toThrow("provider filter");
  });
  it("only accepts finite inbox operations and matching provider item kinds", () => {
    for (const action of ["shell", "jira_set_config", "gitlab_set_config", "invoke"])
      expect(() => parseRemoteInboxOperation({ action }, projects)).toThrow("Unsupported");
    expect(() =>
      parseRemoteInboxOperation(
        { action: "details", item: { ...item, provider: "linear", id: "id-1" } },
        projects,
      ),
    ).toThrow("kind");
  });
  it("maps threaded comments only for providers with existing native support", () => {
    const operation = parseRemoteInboxOperation(
      {
        action: "comment",
        item: { ...item, kind: "pr" },
        body: "Reply",
        inReplyTo: "review-thread-1",
      },
      projects,
    );
    if (operation.action !== "comment") throw new Error("Wrong fixture");
    expect(nativeInboxCommand(operation)).toEqual({
      command: "git_github_work_item_comment",
      args: {
        cwd: "/project",
        repo: "owner/repo",
        kind: "pr",
        number: 7,
        body: "Reply",
        inReplyTo: "review-thread-1",
      },
    });
    expect(() =>
      parseRemoteInboxOperation(
        { action: "comment", item, body: "Reply", inReplyTo: "comment-1" },
        projects,
      ),
    ).toThrow("review thread");
    expect(() =>
      parseRemoteInboxOperation(
        {
          action: "comment",
          item: { ...item, provider: "gitlab" },
          body: "Reply",
          inReplyTo: "comment-1",
        },
        projects,
      ),
    ).toThrow("without threaded replies");
  });
  it("uses GitHub review thread IDs and Linear comment IDs, hiding unsupported reply targets", () => {
    const comment = { id: "comment-1", threadId: "review-thread-1" };
    expect(inboxReplyTarget("github", comment)).toBe("review-thread-1");
    expect(inboxReplyTarget("linear", comment)).toBe("comment-1");
    expect(inboxReplyTarget("github", { id: "issue-comment", threadId: "" })).toBeUndefined();
    expect(inboxReplyTarget("gitlab", comment)).toBeUndefined();
  });
  it("limits state operations to existing GitHub pull-request actions", () => {
    expect(() =>
      parseRemoteInboxOperation({ action: "pr-action", item, prAction: "close" }, projects),
    ).toThrow("Only GitHub");
    const operation = parseRemoteInboxOperation(
      { action: "pr-action", item: { ...item, kind: "pr" }, prAction: "ready" },
      projects,
    );
    if (operation.action !== "pr-action") throw new Error("Wrong fixture");
    expect(nativeInboxCommand(operation).command).toBe("git_github_pr_action");
    expect(() =>
      parseRemoteInboxOperation(
        { action: "pr-action", item: { ...item, kind: "pr" }, prAction: "delete" },
        projects,
      ),
    ).toThrow("Unsupported");
  });
  it("allows comment-only PR reviews with empty body when inline comments exist, while rejecting empty REQUEST_CHANGES", () => {
    const commentOnly = parseRemoteInboxOperation(
      { ...review, event: "COMMENT", body: "   " },
      projects,
    );
    expect(commentOnly).toMatchObject({ action: "review", event: "COMMENT", body: "   " });
    expect(() =>
      parseRemoteInboxOperation(
        { ...review, event: "COMMENT", body: "   ", comments: [] },
        projects,
      ),
    ).toThrow("review body");
    expect(() =>
      parseRemoteInboxOperation({ ...review, event: "REQUEST_CHANGES", body: "   " }, projects),
    ).toThrow("review body");
    const approveEmpty = parseRemoteInboxOperation(
      { ...review, event: "APPROVE", body: "", comments: [] },
      projects,
    );
    expect(approveEmpty).toMatchObject({ action: "review", event: "APPROVE", body: "" });
  });
  it("validates record-bundle as a scoped read without requiring a single native command", () => {
    const pr = { ...item, kind: "pr" as const };
    const bundle = parseRemoteInboxOperation(
      { action: "record-bundle", item: pr, projectId: "project-1", includeChecks: true },
      projects,
    );
    expect(bundle).toEqual({
      action: "record-bundle",
      item: pr,
      cwd: "/project",
      includeChecks: true,
    });
    expect(inboxOperationWrites(bundle)).toBe(false);
    if (bundle.action === "providers" || bundle.action === "list") throw new Error("Wrong fixture");
    expect(() => nativeInboxCommand(bundle)).toThrow("expand");
    const linearBundle = parseRemoteInboxOperation(
      {
        action: "record-bundle",
        item: {
          provider: "linear",
          kind: "linear",
          number: 4,
          repo: "",
          projectPath: "",
          id: "lin-4",
        },
      },
      projects,
    );
    expect(linearBundle).toMatchObject({ action: "record-bundle", cwd: "/project" });
    expect(() =>
      parseRemoteInboxOperation(
        { action: "record-bundle", item: pr, includeChecks: "yes" },
        projects,
      ),
    ).toThrow("bundle checks");
    expect(() =>
      parseRemoteInboxOperation(
        { action: "record-bundle", item: pr, projectId: "project-2" },
        projects,
      ),
    ).toThrow("another project");
  });
  it("redacts bearer, key-value, query and userinfo credentials in provider errors", () => {
    expect(
      safeInboxError(
        "Bearer secret-token token=secret-token https://host?access_token=secret-token https://user:secret-token@host",
      ),
    ).not.toContain("secret-token");
  });
});
