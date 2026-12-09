import { describe, expect, it } from "vitest";
import { sessionForPullRequest } from "./useLinkedWorkItemPanels";

const pullRequest = { repo: "acme/app", number: 7 };
const sessions = [
  { id: "plain" },
  {
    id: "agent-linked",
    pullRequests: [
      {
        linkId: "link-1",
        repo: "Acme/App",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        source: "agent" as const,
        watching: true,
        holding: false,
      },
    ],
  },
  {
    id: "user-linked",
    linkedWorkItem: {
      kind: "pr" as const,
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
    },
  },
];

describe("sessionForPullRequest", () => {
  it("opens beside the active session, whatever it links", () => {
    expect(sessionForPullRequest(sessions, pullRequest, "plain")).toBe("plain");
  });

  it("without an active session, picks the first listed session that links it", () => {
    expect(sessionForPullRequest(sessions, pullRequest, undefined)).toBe("agent-linked");
    expect(sessionForPullRequest(sessions.slice(2), pullRequest, undefined)).toBe("user-linked");
  });

  it("finds none when no session links it", () => {
    expect(sessionForPullRequest(sessions, { repo: "acme/app", number: 8 }, undefined)).toBe(
      undefined,
    );
    expect(
      sessionForPullRequest(
        [{ id: "issue", linkedWorkItem: { kind: "issue", repo: "acme/app", number: 7, url: "u" } }],
        pullRequest,
        undefined,
      ),
    ).toBe(undefined);
  });
});
