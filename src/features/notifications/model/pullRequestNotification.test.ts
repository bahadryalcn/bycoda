import { describe, expect, it } from "vitest";
import {
  pullRequestFromClick,
  pullRequestGuideTarget,
  pullRequestWakeTarget,
} from "./pullRequestNotification";

const URL = "https://github.com/acme/app/pull/7";

describe("pull request notification targets", () => {
  it("round-trips a wake's conversation and a guide's checkout with the pull request", () => {
    const wake = pullRequestWakeTarget("session:1", URL);
    const guide = pullRequestGuideTarget("C:\\work\\app", URL);
    // macOS splits banner identifiers at "/", so neither target may hold one.
    expect(wake).not.toContain("/");
    expect(guide).not.toContain("/");
    expect(guide.startsWith("background:pull-requests:")).toBe(true);
    expect(pullRequestFromClick(wake)).toEqual({ kind: "wake", sessionId: "session:1", url: URL });
    expect(pullRequestFromClick(guide)).toEqual({ kind: "guide", cwd: "C:\\work\\app", url: URL });
  });

  it("ignores other targets and malformed ones", () => {
    for (const target of [
      "session-1",
      "background:pull-requests",
      "background:tasks",
      "reminder:s:1",
      "pull-request:only-session",
      "pull-request:a:b:c",
      "pull-request:%E0%A4%A:x",
    ])
      expect(pullRequestFromClick(target)).toBeNull();
  });
});
