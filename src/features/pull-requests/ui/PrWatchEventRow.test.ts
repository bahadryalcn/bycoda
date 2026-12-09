// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestWakeNotification } from "../../../shared/model/host-contracts/pull-requests";
import { PrWatchEventRow } from "./PrWatchEventRow";

function wake(number: number, change: Partial<PullRequestWakeNotification> = {}) {
  return {
    version: 1,
    linkId: `link-${number}`,
    ref: { host: "github.com", repo: "acme/app", number },
    url: `https://github.com/acme/app/pull/${number}`,
    outcome: "completed",
    summary: "",
    events: [{ kind: "checks-passed", count: 22, required: false }],
    ...change,
  } satisfies PullRequestWakeNotification;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("PrWatchEventRow", () => {
  it("shows the summary, opens the pull request and keeps the agent text folded", () => {
    const onOpen = vi.fn();
    const failed = wake(1938, {
      outcome: "failed",
      events: [{ kind: "checks-failed", failed: [{ name: "web-tests" }, { name: "lint" }] }],
    });
    act(() =>
      root.render(
        createElement(PrWatchEventRow, {
          notifications: [wake(1937), failed],
          text: "Update on pull request #1937",
          at: Date.UTC(2026, 0, 1, 14, 52),
          onOpen,
        }),
      ),
    );
    const summaries = container.querySelectorAll("[data-pr-watch-summary]");
    expect([...summaries].map((node) => node.textContent)).toEqual([
      "#1937: checks passed",
      "#1938: checks failed · web-tests, lint",
    ]);
    expect(container.querySelector("time")).not.toBeNull();

    const open = container.querySelectorAll<HTMLButtonElement>("[data-pr-watch-open]");
    expect(open[1]!.getAttribute("aria-label")).toBe("Open pull request #1938 in acme/app");
    act(() => open[1]!.click());
    expect(onOpen).toHaveBeenCalledWith(failed);

    // Only the first row folds out the agent's message, and it starts folded.
    const folds = container.querySelectorAll("details");
    expect(folds).toHaveLength(1);
    expect(folds[0]!.open).toBe(false);
    expect(folds[0]!.textContent).toContain("Update on pull request #1937");
  });
});
