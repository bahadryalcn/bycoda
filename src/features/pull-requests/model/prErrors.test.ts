import { describe, expect, it } from "vitest";
import { parsePullRequestFailure, pullRequestErrorMessage } from "./prErrors";

const translate = (message: string, values?: Record<string, unknown>) =>
  values ? message.replace("{p0}", String(values.p0)) : message;

describe("parsePullRequestFailure", () => {
  it("finds the reason after a transport prefix", () => {
    expect(
      parsePullRequestFailure(new Error("Host request failed: PULL_REQUEST_NOT_FOUND: no #7")),
    ).toEqual({ reason: "NOT_FOUND", detail: "no #7" });
  });

  it("reads the retry time of a rate limit", () => {
    expect(
      parsePullRequestFailure(
        "PULL_REQUEST_RATE_LIMITED: GitHub is limiting requests; retry at 2026-12-09T10:30:00.000Z",
      ),
    ).toMatchObject({ reason: "RATE_LIMITED", retryAt: Date.parse("2026-12-09T10:30:00.000Z") });
  });

  it("keeps other messages whole", () => {
    expect(parsePullRequestFailure(new Error("PULL_REQUEST_BOGUS: x"))).toEqual({
      reason: null,
      detail: "PULL_REQUEST_BOGUS: x",
    });
    expect(parsePullRequestFailure("Update bycoda Host").reason).toBeNull();
  });
});

describe("pullRequestErrorMessage", () => {
  it("turns each reason into app copy", () => {
    expect(pullRequestErrorMessage("PULL_REQUEST_HEAD_MOVED: moved", translate)).toBe(
      "New commits arrived. Review the latest changes, then try again.",
    );
    expect(
      pullRequestErrorMessage(
        "PULL_REQUEST_RATE_LIMITED: retry at 2026-12-09T10:30:00.000Z",
        translate,
        () => "10:30",
      ),
    ).toBe("GitHub is limiting requests. Try again at 10:30.");
    expect(
      pullRequestErrorMessage("PULL_REQUEST_RATE_LIMITED: retry at an unknown time", translate),
    ).toBe("GitHub is limiting requests. Try again later.");
    expect(
      pullRequestErrorMessage("PULL_REQUEST_FAILED: Base branch was modified", translate),
    ).toBe("GitHub could not complete the request: Base branch was modified");
    expect(pullRequestErrorMessage(new Error("offline"), translate)).toBe("offline");
  });
});
