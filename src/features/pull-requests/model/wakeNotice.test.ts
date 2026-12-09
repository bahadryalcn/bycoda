import { describe, expect, it } from "vitest";
import type { PullRequestRefreshSnapshot } from "../../../shared/model/host-contracts/pull-requests";
import { WAKE_NOTICE_BURST, noticesToNotify, wakeNoticeText } from "./wakeNotice";

type Notice = PullRequestRefreshSnapshot["notices"][number];

function notice(seq: number, linkId: string, sessionId?: string): Notice {
  return {
    seq,
    at: seq,
    ...(sessionId ? { sessionId } : {}),
    notification: {
      version: 1,
      linkId,
      ref: { host: "github.com", repo: "acme/app", number: seq },
      url: `https://github.com/acme/app/pull/${seq}`,
      outcome: "failed",
      summary: `#${seq}: failed · lint`,
      events: [{ kind: "checks-failed", failed: [{ name: "lint" }] }],
    },
  };
}

describe("noticesToNotify", () => {
  it("skips the focused session and keeps the newest notice per link in order", () => {
    const picked = noticesToNotify(
      [notice(3, "a", "s1"), notice(1, "a", "s1"), notice(2, "b", "focused"), notice(4, "c")],
      "focused",
    );
    expect(picked.map((row) => row.seq)).toEqual([3, 4]);
  });

  it("caps a burst to the newest notices", () => {
    const many = Array.from({ length: 6 }, (_, index) => notice(index + 1, `link-${index}`));
    const picked = noticesToNotify(many, null);
    expect(picked).toHaveLength(WAKE_NOTICE_BURST);
    expect(picked.map((row) => row.seq)).toEqual([4, 5, 6]);
  });
});

describe("wakeNoticeText", () => {
  it("names the pull request and summarizes its events", () => {
    expect(wakeNoticeText(notice(7, "a"))).toEqual({
      title: "acme/app #7",
      body: "#7: checks failed · lint",
    });
  });

  it("names a finished review guide run instead of an empty update", () => {
    const ready = notice(8, "review-guide:run-1");
    ready.notification = { ...ready.notification, outcome: "completed", events: [] };
    expect(wakeNoticeText(ready).body).toBe("Review guide ready");
    const failed = notice(9, "review-guide:run-2");
    failed.notification = { ...failed.notification, events: [] };
    expect(wakeNoticeText(failed).body).toBe("Could not write the review guide");
  });
});
