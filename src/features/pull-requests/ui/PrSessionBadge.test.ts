// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { formatNumber, t } from "../../../shared/i18n";
import type { ChecksSummary } from "../../../shared/model/host-contracts/pull-requests";
import type { SessionPullRequestSummary } from "../model/sessionBadge";
import { PrSessionBadge, prSessionBadgeLabel } from "./PrSessionBadge";

function checks(overrides: Partial<ChecksSummary>): ChecksSummary {
  return {
    state: "passing",
    total: 22,
    running: 0,
    passed: 22,
    failed: 0,
    awaitingApproval: 0,
    requiredTotal: 0,
    failing: [],
    ...overrides,
  };
}

function summary(overrides: Partial<SessionPullRequestSummary> = {}): SessionPullRequestSummary {
  return {
    linkId: "link-1",
    repo: "acme/app",
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    state: "open",
    checks: checks({}),
    source: "agent",
    watching: false,
    holding: false,
    ...overrides,
  };
}

function render(pullRequest?: SessionPullRequestSummary) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(PrSessionBadge, { number: 7, pullRequest })));
  const badge = host.querySelector("[data-pr-session-badge]")!;
  const result = {
    state: badge.getAttribute("data-pr-session-badge"),
    checks: badge.querySelector("[data-pr-checks]")?.getAttribute("data-pr-checks") ?? null,
    text: badge.textContent,
  };
  act(() => root.unmount());
  vi.unstubAllGlobals();
  return result;
}

describe("prSessionBadgeLabel", () => {
  it("says the state and the checks outcome", () => {
    expect(prSessionBadgeLabel(summary(), t, formatNumber)).toBe("Open, 22 of 22 checks passed");
    expect(
      prSessionBadgeLabel(
        summary({ checks: checks({ state: "failing", failed: 2 }) }),
        t,
        formatNumber,
      ),
    ).toBe("Open, 2 checks failed");
    expect(
      prSessionBadgeLabel(summary({ state: "merged", checks: undefined }), t, formatNumber),
    ).toBe("Merged");
    expect(
      prSessionBadgeLabel(summary({ isDraft: true, checks: undefined }), t, formatNumber),
    ).toBe("Draft");
  });

  it("says nothing before the Host has read the pull request", () => {
    expect(prSessionBadgeLabel(summary({ state: undefined }), t, formatNumber)).toBe("");
    expect(prSessionBadgeLabel(undefined, t, formatNumber)).toBe("");
  });

  it("marks stale cached summaries as out of date", () => {
    expect(prSessionBadgeLabel(summary({ stale: true }), t, formatNumber)).toBe(
      "Open, 22 of 22 checks passed, Out of date",
    );
  });
});

describe("PrSessionBadge", () => {
  it("shows the number with one checks glyph", () => {
    expect(render(summary())).toEqual({ state: "open", checks: "done", text: "#7" });
    expect(
      render(summary({ checks: checks({ state: "pending", running: 1, passed: 21 }) })).checks,
    ).toBe("running");
    expect(render(summary({ checks: checks({ state: "none", total: 0 }) })).checks).toBeNull();
  });

  it("shows the plain number until the Host has read it", () => {
    expect(render(undefined)).toEqual({ state: "", checks: null, text: "#7" });
  });
});
