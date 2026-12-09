import { describe, expect, it } from "vitest";
import { sessionForPullRequest, sessionForPullRequestGuide } from "./useLinkedWorkItemPanels";

const pullRequest = { repo: "acme/app", number: 7 };
const sessions = [
  { id: "plain", cwd: "/repo" },
  { id: "agent-linked", cwd: "/repo" },
  {
    id: "user-linked",
    cwd: "/repo",
    linkedWorkItem: {
      kind: "pr" as const,
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
    },
  },
];
/** The project's cached links: the agent linked the pull request to its own session. */
const links = [
  { sessionId: "agent-linked", ref: { repo: "Acme/App", number: 7 } },
  { sessionId: "plain", ref: { repo: "acme/app", number: 8 } },
];

describe("sessionForPullRequest", () => {
  it("opens beside the active session, whatever it links", () => {
    expect(sessionForPullRequest(sessions, pullRequest, "plain", links)).toBe("plain");
  });

  it("without an active session, picks the first listed session that links it", () => {
    expect(sessionForPullRequest(sessions, pullRequest, undefined, links)).toBe("agent-linked");
    expect(sessionForPullRequest(sessions.slice(2), pullRequest, undefined, links)).toBe(
      "user-linked",
    );
    // Without cached links only the row's own work item counts.
    expect(sessionForPullRequest(sessions, pullRequest, undefined)).toBe("user-linked");
  });

  it("finds none when no session links it", () => {
    expect(sessionForPullRequest(sessions, { repo: "acme/app", number: 9 }, undefined, links)).toBe(
      undefined,
    );
    expect(
      sessionForPullRequest(
        [
          {
            id: "issue",
            linkedWorkItem: { kind: "issue", repo: "acme/app", number: 7, url: "u" },
          },
        ],
        pullRequest,
        undefined,
      ),
    ).toBe(undefined);
  });
});

describe("sessionForPullRequestGuide", () => {
  const project = [
    { id: "old", cwd: "/repo", lastActivityAt: 10 },
    { id: "new", cwd: "/repo", createdAt: 30 },
    { id: "other", cwd: "/elsewhere", lastActivityAt: 99 },
  ];

  it("opens beside a session that links the pull request first", () => {
    expect(
      sessionForPullRequestGuide(
        [...project, { id: "agent-linked", cwd: "/repo" }],
        pullRequest,
        "/repo",
        "old",
        links,
      ),
    ).toBe("agent-linked");
  });

  it("then the active session of the project, then the project's newest session", () => {
    expect(sessionForPullRequestGuide(project, pullRequest, "/repo", "old")).toBe("old");
    // The active session belongs to another project: a guide does not open there.
    expect(sessionForPullRequestGuide(project, pullRequest, "/repo", "other")).toBe("new");
    expect(sessionForPullRequestGuide(project, pullRequest, "/none", undefined)).toBe(undefined);
  });
});
