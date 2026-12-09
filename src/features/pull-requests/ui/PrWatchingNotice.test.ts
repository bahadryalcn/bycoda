// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PullRequestWatch,
  SessionPullRequestLink,
} from "../../../shared/model/host-contracts/pull-requests";

const setWatching = vi.fn();
let links: SessionPullRequestLink[] = [];

vi.mock("../hooks/useSessionPullRequests", () => ({
  useSessionPullRequests: () => ({
    links: { data: links },
    watchError: null,
    setWatching,
  }),
}));

import { PrWatchingNotice } from "./PrWatchingNotice";

function link(
  id: string,
  number: number,
  watch?: Partial<PullRequestWatch>,
): SessionPullRequestLink {
  return {
    id,
    sessionId: "session-1",
    projectId: "project-1",
    ref: { host: "github.com", repo: "acme/app", number },
    url: `https://github.com/acme/app/pull/${number}`,
    source: "agent",
    linkedAt: 1,
    ...(watch
      ? {
          watch: {
            startedAt: 1,
            startedBy: "agent",
            until: "checks",
            baseline: "done",
            headSha: null,
            checksPending: true,
            toldFailed: [],
            toldPassed: [],
            owedChecks: [],
            approvalAnnounced: false,
            approvalHolds: [],
            remarksThrough: "",
            remarkIds: [],
            conflictTold: false,
            behindTold: false,
            mergeQueueRemovalId: null,
            commentWakes: 0,
            readFailures: 0,
            ...watch,
          },
        }
      : {}),
  };
}

let container: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();

function render() {
  act(() =>
    root.render(
      createElement(QueryClientProvider, {
        client: new QueryClient(),
        children: createElement(PrWatchingNotice, {
          cwd: "/repo",
          sessionId: "session-1",
          onOpen,
        }),
      }),
    ),
  );
}

function button(name: string) {
  return [...container.querySelectorAll("button")].find((node) => node.textContent === name);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  links = [];
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("PrWatchingNotice", () => {
  it("shows nothing when no watch holds the session", () => {
    links = [link("a", 7), link("b", 8, { checksPending: false })];
    render();
    expect(container.querySelector("[data-pr-watching]")).toBeNull();
  });

  it("names the one held pull request and stops or opens it", () => {
    links = [link("a", 1937, {}), link("b", 8)];
    render();
    expect(container.textContent).toContain("Waiting · Watching pull request #1937");
    act(() => button("Stop")!.click());
    expect(setWatching).toHaveBeenCalledWith("a", false);
    act(() => button("Details")!.click());
    expect(onOpen).toHaveBeenCalledWith("https://github.com/acme/app/pull/1937");
  });

  it("counts several held pull requests", () => {
    links = [link("a", 1, {}), link("b", 2, { until: "merged", checksPending: false })];
    render();
    expect(container.textContent).toContain("Waiting · Watching 2 pull requests");
    expect(container.querySelector("[data-pr-watching]")?.getAttribute("data-pr-watching")).toBe(
      "2",
    );
    expect(container.textContent).toContain(
      "Waits for checks and merges. Check results, reviews and comments wake the agent sooner.",
    );
  });

  it("says what the wait ends on: the checks or the merge", () => {
    links = [link("a", 1, {})];
    render();
    expect(container.textContent).toContain(
      "Waits for the checks to finish, then the agent continues.",
    );
    links = [link("a", 1, { until: "merged", checksPending: false })];
    render();
    expect(container.textContent).toContain(
      "Waits for the merge. Check results, reviews and comments wake the agent sooner.",
    );
    links = [link("a", 1, {}), link("b", 2, {})];
    render();
    expect(container.textContent).toContain(
      "Waits for their checks to finish, then the agent continues.",
    );
  });
});
