import { describe, expect, it } from "vitest";
import type {
  PullRequestWakeNotification,
  WatchEvent,
} from "../../../shared/model/host-contracts/pull-requests";
import { formatNumber, t } from "../../../shared/i18n";
import { watchSummaryText, watchWakeFailed } from "./watchSummary";

const summaryText = (notification: Parameters<typeof watchSummaryText>[0]) =>
  watchSummaryText(notification, t, formatNumber);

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
    expect(summaryText(wake([{ kind: "checks-passed", count: 22, required: false }]))).toBe(
      "#1937: checks passed",
    );
    expect(
      summaryText(
        wake([{ kind: "checks-failed", failed: [{ name: "web-tests" }, { name: "lint" }] }]),
      ),
    ).toBe("#1937: checks failed · web-tests, lint");
  });

  it("says when the wake ended the watch", () => {
    expect(summaryText(wake([{ kind: "merged" }], "merged"))).toBe(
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
    expect(summaryText(wake([{ kind: "remarks", items: [item] }]))).toBe("#1937: @octo approved");
    expect(
      summaryText(
        wake([{ kind: "remarks", items: [item, { ...item, id: "c2", kind: "issue-comment" }] }]),
      ),
    ).toBe("#1937: 2 new comments");
  });

  it("joins several events and falls back when there are none", () => {
    expect(summaryText(wake([{ kind: "conflicting" }, { kind: "needs-rebase" }]))).toBe(
      "#1937: merge conflicts; needs rebase",
    );
    expect(summaryText(wake([]))).toBe("#1937: updated");
  });
});

describe("watchWakeFailed", () => {
  it("marks only failed outcomes", () => {
    expect(watchWakeFailed({ outcome: "failed" })).toBe(true);
    expect(watchWakeFailed({ outcome: "completed" })).toBe(false);
    expect(watchWakeFailed({ outcome: "updated" })).toBe(false);
  });
});
