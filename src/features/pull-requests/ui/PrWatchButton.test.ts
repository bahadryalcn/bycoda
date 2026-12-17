// @vitest-environment happy-dom
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, createElement, Fragment, Profiler } from "react";
import { localHostChanged } from "../../connections/model/localHostState";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";
import { createAppQueryClient } from "../../../shared/lib/queryClient";

const { hostFeatureRequest } = vi.hoisted(() => ({ hostFeatureRequest: vi.fn() }));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(() => Promise.reject(new Error("No Host in this test"))),
}));

import {
  pullRequestLinksQuery,
  resetSessionLinksRefusalsForTests,
} from "../model/pullRequestQueries";
import { PrWatchButton } from "./PrWatchButton";
import { PrWatchingNotice } from "./PrWatchingNotice";

const ref = { host: "github.com" as const, repo: "acme/app", number: 1937 };
let links: SessionPullRequestLink[] = [];
const userLink = (): SessionPullRequestLink => ({
  id: "link-1",
  sessionId: "session-1",
  projectId: "project-1",
  ref,
  url: "https://github.com/acme/app/pull/1937",
  source: "user",
  linkedAt: 1,
});

/** A Host that keeps the session's links and starts a watch the way `watchSet` does. */
function answerHost() {
  hostFeatureRequest.mockImplementation(
    async (_cwd: string, _capability: string, method: string, params: Record<string, unknown>) => {
      if (method === "pullRequests.links") return { links };
      if (method === "pullRequests.watchSet") {
        links = links.map((link) =>
          link.id === params.linkId
            ? {
                ...link,
                watch: {
                  startedAt: 2,
                  startedBy: "user",
                  until: "checks",
                  baseline: "all",
                  headSha: null,
                  checksPending: false,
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
                },
              }
            : link,
        );
        return { link: links[0] };
      }
      throw new Error(`Unexpected ${method}`);
    },
  );
}

let container: HTMLDivElement;
let root: Root;
const client = createAppQueryClient();

async function render(open = true) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          Fragment,
          null,
          createElement(PrWatchButton, {
            cwd: "/repo",
            sessionId: "session-1",
            pullRequest: ref,
            open,
          }),
          createElement(PrWatchingNotice, { cwd: "/repo", sessionId: "session-1", onOpen() {} }),
        ),
      ),
    ),
  );
}

const watchButton = () =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Watch");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Complete query notifications inside `act`.
  notifyManager.setScheduler(queueMicrotask);
  client.clear();
  resetSessionLinksRefusalsForTests();
  links = [userLink()];
  answerHost();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

describe("PrWatchButton", () => {
  it("keeps a stable watch button when unrelated Host rows change", async () => {
    const renderCount = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            Profiler,
            { id: "watch", onRender: renderCount },
            createElement(PrWatchButton, {
              cwd: "/repo",
              sessionId: "session-1",
              pullRequest: ref,
              open: true,
            }),
          ),
        ),
      ),
    );
    expect(watchButton()).toBeDefined();
    renderCount.mockClear();
    await act(async () => {
      localHostChanged();
    });
    expect(renderCount).not.toHaveBeenCalled();
  });

  it("never offers a cached project-wide link to an unbound remote tab", async () => {
    const cwd = "remote://box/work";
    localStorage.setItem("bycoda.remote-tabs.v2", "{}");
    onTestFinished(() => localStorage.removeItem("bycoda.remote-tabs.v2"));
    client.setQueryData(pullRequestLinksQuery(cwd).queryKey, [userLink()]);
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrWatchButton, { cwd, sessionId: "unbound", pullRequest: ref, open: true }),
        ),
      ),
    );
    expect(watchButton()).toBeUndefined();
    expect(hostFeatureRequest).not.toHaveBeenCalled();
  });

  it("switches watch reads when the open tab becomes bound to a Host session", async () => {
    await render();
    try {
      await act(async () => {
        localStorage.setItem(
          "bycoda.remote-tabs.v2",
          JSON.stringify({ "session-1": "bound-chat" }),
        );
        window.dispatchEvent(new Event("storage"));
      });
      expect(hostFeatureRequest).toHaveBeenCalledWith(
        "/repo",
        "pullRequests.service.v1",
        "pullRequests.links",
        { sessionId: "bound-chat" },
      );
    } finally {
      localStorage.removeItem("bycoda.remote-tabs.v2");
    }
  });
  it("starts the Host's default watch and the composer line follows", async () => {
    await render();
    expect(container.querySelector("[data-pr-watching]")).toBeNull();
    await act(async () => watchButton()!.click());
    expect(hostFeatureRequest).toHaveBeenCalledWith(
      "/repo",
      "pullRequests.service.v1",
      "pullRequests.watchSet",
      { linkId: "link-1", watching: true },
    );
    await act(async () => {});
    expect(container.textContent).toContain("Waiting · Watching pull request #1937");
    expect(watchButton()).toBeUndefined();
  });

  it("offers nothing for an ended, unlinked or already watched pull request", async () => {
    await render(false);
    expect(watchButton()).toBeUndefined();
    links = [{ ...userLink(), ref: { ...ref, number: 8 } }];
    client.clear();
    await render();
    expect(watchButton()).toBeUndefined();
  });

  it("does not repeat pullRequests.links across remounts after SESSION_PROJECT_MISMATCH until binding changes", async () => {
    hostFeatureRequest.mockImplementation(async (_cwd, _cap, method, params) => {
      if (method === "pullRequests.links" && params?.sessionId === "session-1") {
        throw new Error("Host rejected request: Session belongs to another project.");
      }
      if (method === "pullRequests.links") return { links };
      return {};
    });
    await render();
    const initialCalls = hostFeatureRequest.mock.calls.filter(
      ([, , method, params]) =>
        method === "pullRequests.links" && params?.sessionId === "session-1",
    );
    expect(initialCalls).toHaveLength(1);

    // Unmount and remount (matching turnOpen toggling in SessionPane): zero repeat RPCs.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    const afterRemountCalls = hostFeatureRequest.mock.calls.filter(
      ([, , method, params]) =>
        method === "pullRequests.links" && params?.sessionId === "session-1",
    );
    expect(afterRemountCalls).toHaveLength(1);

    // Once the tab binds to a new Host session, links read resumes for the new identity.
    try {
      await act(async () => {
        localStorage.setItem(
          "bycoda.remote-tabs.v2",
          JSON.stringify({ "session-1": "bound-chat" }),
        );
        window.dispatchEvent(new Event("storage"));
      });
      expect(hostFeatureRequest).toHaveBeenCalledWith(
        "/repo",
        "pullRequests.service.v1",
        "pullRequests.links",
        { sessionId: "bound-chat" },
      );
    } finally {
      localStorage.removeItem("bycoda.remote-tabs.v2");
    }
  });
});
