// @vitest-environment happy-dom
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";
import { createAppQueryClient } from "../../../shared/lib/queryClient";

const { hostFeatureRequest } = vi.hoisted(() => ({ hostFeatureRequest: vi.fn() }));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(() => Promise.reject(new Error("No Host in this test"))),
}));
vi.mock("../../connections/public/connections", () => ({ remoteSessionFor: () => undefined }));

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
});
