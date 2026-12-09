import { describe, expect, it } from "vitest";
import type {
  PullRequestWakeNotification,
  WatchEvent,
} from "../../../shared/model/host-contracts/pull-requests";
import { watchSummaryText, watchWakeFailed } from "./watchSummary";

function wake(
  events: WatchEvent[],
  stopped?: PullRequestWakeNotification["stopped"],
): Pick<PullRequestWakeNotification, "ref" | "events" | "stopped"> {
  return {
    ref: { host: "github.com", repo: "acme/app", number: 1937 },
    events,
    ...(stopped ? { stopped } : {}),
  };
}

describe("watchSummaryText", () => {
  it("reads passed and failed checks with the failing names", () => {
    expect(watchSummaryText(wake([{ kind: "checks-passed", count: 22, required: false }]))).toBe(
      "#1937: checks passed",
    );
    expect(
      watchSummaryText(
        wake([{ kind: "checks-failed", failed: [{ name: "web-tests" }, { name: "lint" }] }]),
      ),
    ).toBe("#1937: failed · web-tests, lint");
  });

  it("says when the wake ended the watch", () => {
    expect(watchSummaryText(wake([{ kind: "merged" }], "merged"))).toBe(
      "#1937: merged, stopped watching",
    );
  });

  it("names one remark by its author and counts several", () => {
    const item = {
      id: "c1",
      kind: "review" as const,
      author: "octo",
      snippet: "",
      url: "https://github.com/acme/app/pull/1937#r1",
      reviewState: "approved" as const,
    };
    expect(watchSummaryText(wake([{ kind: "remarks", items: [item] }]))).toBe(
      "#1937: @octo approved",
    );
    expect(
      watchSummaryText(
        wake([{ kind: "remarks", items: [item, { ...item, id: "c2", kind: "issue-comment" }] }]),
      ),
    ).toBe("#1937: 2 new comments");
  });

  it("joins several events and falls back when there are none", () => {
    expect(watchSummaryText(wake([{ kind: "conflicting" }, { kind: "needs-rebase" }]))).toBe(
      "#1937: merge conflicts; needs rebase",
    );
    expect(watchSummaryText(wake([]))).toBe("#1937: updated");
  });
});

describe("watchWakeFailed", () => {
  it("marks only failed outcomes", () => {
    expect(watchWakeFailed({ outcome: "failed" })).toBe(true);
    expect(watchWakeFailed({ outcome: "completed" })).toBe(false);
    expect(watchWakeFailed({ outcome: "updated" })).toBe(false);
  });
});
