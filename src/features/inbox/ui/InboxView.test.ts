// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { QueryClientProvider } from "@tanstack/react-query";
import { clearInboxCache, type InboxItem } from "../model/githubTasks";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import { pullRequestKeys } from "../../pull-requests/public/panel";
import { PULL_REQUESTS_SERVICE_CAPABILITY } from "../../../shared/model/host-contracts/pull-requests";
import type { LinkedWorkItem } from "../../sessions/model/session";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";
import {
  InboxDetail as RawInboxDetail,
  inboxStatusMark,
  inboxShowsFullFileDiff,
  LinkedWorkItemPanel as RawLinkedWorkItemPanel,
} from "./InboxView";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), isTauri: () => false }));
// Static layout fixtures supply groups without subscribing to the client-only lock store.
vi.mock("../../group-lock/hooks/useGroupLock", async (original) => ({
  ...(await original<object>()),
  useGroupLock: () => ({ groups: [] }),
}));

const InboxDetail = withQueryClient(RawInboxDetail);
const LinkedWorkItemPanel = withQueryClient(RawLinkedWorkItemPanel);

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    kind: "issue",
    title: "A long inbox issue",
    url: "https://github.com/acme/web/issues/157",
    state: "open",
    updatedAt: "2026-09-11T08:00:00Z",
    labels: [],
    assignees: [],
    draft: false,
    repo: "acme/web",
    number: 157,
    projectPath: "/tmp/web",
    provider: "github",
    ...overrides,
  };
}

function renderDetail(inboxItem: InboxItem, relatedSessions: SessionSummary[] = []) {
  return renderToStaticMarkup(
    createElement(InboxDetail, {
      item: inboxItem,
      cwd: "/tmp/web",
      projects: [],
      revision: 0,
      relatedSessions,
      onDiscuss: () => {},
      onStart: () => {},
    }),
  );
}

/** A GitHub pull request whose detail the Host already answered (seeded into the query cache). */
function renderHostDetail(
  input: Partial<Parameters<typeof fixturePullRequestDetail>[0]>,
  mode: "inbox" | "panel" = "inbox",
  viewer: { canMerge?: boolean } = {},
) {
  const client = createAppQueryClient();
  const ref = { host: "github.com", repo: "acme/web", number: 157 } as const;
  const detail = fixturePullRequestDetail({
    repo: "acme/web",
    number: 157,
    title: "Ship the new inbox",
    headSha: "a".repeat(40),
    headBranch: "feature/inbox-branch-copy",
    ...input,
  });
  // The Host already answered the pull request service probe, so GitHub checks read its detail.
  client.setQueryData(
    [...pullRequestKeys.checkout("/tmp/web"), "capability", PULL_REQUESTS_SERVICE_CAPABILITY],
    true,
  );
  client.setQueryData(pullRequestKeys.part("/tmp/web", "detail", ref), {
    ...detail,
    viewer: { ...detail.viewer, canMerge: !!viewer.canMerge, canUpdate: !!viewer.canMerge },
    capabilities: {
      ...detail.capabilities,
      merge: true,
      draft: true,
      close: true,
    },
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(RawInboxDetail, {
        item: item({ kind: "pr", repo: "acme/web", number: 157 }),
        cwd: "/tmp/web",
        projects: [],
        revision: 0,
        relatedSessions: [],
        mode,
        onDiscuss: () => {},
        onStart: () => {},
      }),
    ),
  );
}

describe("InboxDetail layout", () => {
  it("groups GitHub labels below people and timestamps in the pinned header", () => {
    const root = document.createElement("div");
    root.innerHTML = renderDetail(item({ labels: [{ name: "merchant", color: "" }] }));
    const labels = root.querySelector('[aria-label="Labels"]');
    const header = labels?.closest("[data-inbox-detail-header]");
    const serverHeader = header?.textContent ?? "";
    expect(serverHeader).toContain("Unassigned");
    expect(serverHeader).toContain("Updated ");
    expect(serverHeader).toContain("merchant");
    expect(serverHeader.indexOf("Updated ")).toBeLessThan(serverHeader.indexOf("merchant"));
  });

  it("aligns Jira actions with the working-folder picker", () => {
    const root = document.createElement("div");
    root.innerHTML = renderDetail(item({ provider: "jira", projectPath: "" }));
    const actions = root.querySelector("[data-inbox-detail-actions]");
    const buttons = Array.from(actions?.querySelectorAll("button") ?? []);
    for (const label of ["Send to agent", "Ask", "Open in Jira"]) {
      const button = buttons.find((candidate) => candidate.textContent?.includes(label));
      expect(button?.getAttribute("data-button-size")).toBe("md");
      expect(button?.getAttribute("data-button-variant")).toBe(
        label === "Send to agent" ? "primary" : "secondary",
      );
    }
    const send = buttons.find((button) => button.textContent?.includes("Send to agent"));
    const launchGroup = send?.closest('[data-inbox-actions="agent"]')?.firstElementChild;
    expect(launchGroup?.contains(send!)).toBe(true);
    expect(launchGroup?.querySelector('[aria-label^="Choose project:"]')).toBeTruthy();
  });

  it("marks issues closed as completed with the success check and a Completed label", () => {
    const completed = inboxStatusMark(item({ state: "closed", stateReason: "completed" }));
    expect(completed.Icon.displayName).toBe("CheckCircle");
    expect(completed.tone).toBe("success");
    expect(completed.label).toBe("Completed");

    const notPlanned = inboxStatusMark(item({ state: "closed", stateReason: "not_planned" }));
    expect(notPlanned.Icon.displayName).toBe("CircleX");
    expect(notPlanned.tone).toBe("neutral");
  });

  it("renders a linked item as a standalone, closable side panel", () => {
    const target: LinkedWorkItem = {
      kind: "issue",
      repo: "acme/web",
      number: 157,
      url: "https://github.com/acme/web/issues/157",
    };
    const markup = renderToStaticMarkup(
      createElement(LinkedWorkItemPanel, {
        target,
        cwd: "/tmp/web",
        recents: [],
        onClose: () => {},
      }),
    );

    expect(markup).toContain("data-linked-work-item-panel");
    expect(markup).toContain('aria-label="Linked issue #157"');
    expect(markup).toContain('aria-label="Resize linked issue panel"');
    expect(markup).toContain('aria-label="Close issue panel"');
    expect(markup).not.toContain("data-app-inbox");
    expect(markup).not.toContain("bg-background-base");
    expect(markup).not.toContain("backdrop-blur");
  });

  it("shows only the last update in the detail meta line", () => {
    const markup = renderDetail({
      ...item({ kind: "pr", projectPath: "" }),
      createdAt: "2026-09-01T08:00:00Z",
    });
    expect(markup).not.toContain("Created ");
    expect(markup).toContain("Updated ");
  });

  it("keeps issue identity and actions outside the body scroller", () => {
    const markup = renderDetail(item({ projectPath: "/tmp/local-project" }));
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);
    const body = markup.slice(scrollIndex);
    const identityIndex = header.indexOf("data-inbox-detail-identity");
    const identityTag = header.slice(identityIndex, header.indexOf(">", identityIndex));

    expect(headerIndex).toBeGreaterThan(-1);
    expect(scrollIndex).toBeGreaterThan(headerIndex);
    expect(header).toContain(">A long inbox issue</h2>");
    expect(header).toContain("Send to agent");
    expect(header).toContain("Ask");
    expect(header).toContain("Open on GitHub");
    expect(header).toContain("Unassigned");
    expect(identityTag).toContain("flex-wrap");
    expect(header).not.toContain("data-inbox-detail-fixed-header");
    expect(identityTag).not.toContain('data-surface-edge="bottom"');
    expect(header).not.toContain("local-project");
    expect(header).not.toContain("overflow-y-auto");
    expect(header).not.toContain("bg-background-base");
    expect(body).toContain("overflow-y-auto");
    expect(body).not.toContain("Unassigned");
  });

  it("keeps pull request tabs in the pinned header", () => {
    const markup = renderDetail(item({ kind: "pr" }));
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);

    expect(header).toContain('aria-label="Pull request sections"');
    expect(header).toContain("Summary");
    expect(header).toContain("Code");
  });

  it("folds a GitHub pull request's checks into Summary with a pill at the tab row end", () => {
    const markup = renderHostDetail({
      checks: [
        { name: "build", status: "success" },
        { name: "web-tests", status: "running" },
      ],
    });
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);
    const tabs = [...header.matchAll(/data-tab-part="label">([^<]*)</g)].map((match) => match[1]);

    expect(tabs).toEqual(["Summary", "Guide", "Timeline", "Code"]);
    expect(header).not.toContain('aria-label="Checks:');
    expect(header).toContain('aria-label="1 of 2 checks running"');
    expect(header).toContain("1 of 2 running");
    // Summary is the first selected tab and holds the checks.
    const selected = header.indexOf('aria-selected="true"');
    expect(selected).toBeGreaterThan(-1);
    expect(selected).toBeLessThan(header.indexOf(">Summary<"));
    expect(header.indexOf('aria-selected="true"', selected + 1)).toBe(-1);
    expect(markup.slice(scrollIndex)).toContain("data-pr-summary-checks");
    expect(markup.slice(scrollIndex)).toContain("web-tests");
  });

  it("hides Issue checks and shows GitLab and Azure PR checks", () => {
    expect(renderDetail(item())).not.toContain('aria-label="Checks:');
    for (const provider of ["gitlab", "azuredevops"] as const) {
      expect(
        renderDetail(
          item({ kind: "pr", provider, repo: "acme/platform", url: "https://host.example/pr/12" }),
        ),
      ).toContain('aria-label="Checks: Loading checks"');
    }
  });

  it("keeps the checks in the Summary of linked pull requests in panel mode", () => {
    const markup = renderHostDetail({ checks: [{ name: "build", status: "success" }] }, "panel");
    expect(markup).not.toContain('aria-label="Checks:');
    expect(markup).toContain('aria-label="1 of 1 checks passed"');
    expect(markup).toContain("data-pr-summary-checks");
  });

  it("offers one merge control for an open pull request", () => {
    const markup = renderHostDetail({}, "inbox", { canMerge: true });

    expect(markup).toContain('data-pr-merge-control="merge"');
    expect(markup).toContain("Merge pull request");
    expect(markup).toContain('aria-label="Pull request actions"');
    expect(markup).not.toContain('aria-label="Merge options"');
  });

  it("adapts the merge control to draft, closed and merged pull requests", () => {
    const draft = renderHostDetail({ isDraft: true }, "inbox", { canMerge: true });
    expect(draft).toContain('data-pr-merge-control="ready"');
    expect(draft).toContain("Ready for review");

    const closed = renderHostDetail({ state: "closed" }, "inbox", { canMerge: true });
    expect(closed).toContain('data-pr-merge-control="reopen"');
    expect(closed).toContain("Reopen pull request");

    const merged = renderHostDetail({ state: "merged" }, "inbox", { canMerge: true });
    expect(merged).toContain('data-pr-merge-control="merged"');
    expect(merged).not.toContain("Reopen pull request");
    expect(merged).not.toContain('aria-label="Pull request actions"');
  });

  it("does not show GitHub lifecycle actions for GitLab merge requests", () => {
    const markup = renderDetail(
      item({
        kind: "pr",
        provider: "gitlab",
        repo: "acme/platform",
        url: "https://gitlab.example.com/acme/platform/-/merge_requests/12",
      }),
    );

    expect(markup).not.toContain('aria-label="Pull request actions"');
    expect(markup).not.toContain("data-pr-merge-control");
  });

  it("pins a Host pull request's header and tabs above the panel scroller", () => {
    const markup = renderHostDetail({}, "panel");
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);

    expect(headerIndex).toBeGreaterThan(-1);
    expect(scrollIndex).toBeGreaterThan(headerIndex);
    expect(header).toContain("data-pr-header");
    expect(header).toContain("acme/web");
    expect(header).toContain("#157");
    expect(header).toContain('aria-label="Open on GitHub"');
    expect(header).toContain("Ship the new inbox");
    expect(header).toContain("main ← feature/inbox-branch-copy");
    expect(header).toContain('aria-label="Copy command"');
    // The close button of the linked panel sits at the top end.
    expect(header).toContain("pe-8");
    expect(markup.match(/data-inbox-detail-scroll/g)).toHaveLength(1);
  });

  it("pins the linked-item identity above the panel scroller", () => {
    const markup = renderToStaticMarkup(
      createElement(InboxDetail, {
        // Without a checkout the Host cannot read it: the read-only layout keeps its identity row.
        item: item({ kind: "pr", projectPath: "" }),
        cwd: "/tmp/web",
        projects: [],
        revision: 0,
        mode: "panel",
        relatedSessions: [
          {
            id: "session-1",
            cwd: "/tmp/web",
            harness: "codex",
            model: "gpt-5",
            runtimeMode: "supervised",
            title: "Review Bycoda Pull Request",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }),
    );
    const fixedIndex = markup.indexOf("data-inbox-detail-fixed-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const fixedHeader = markup.slice(fixedIndex, scrollIndex);
    const reviewIndex = markup.lastIndexOf("Review on GitHub");
    const reviewButton = markup.slice(markup.lastIndexOf("<button", reviewIndex), reviewIndex);

    expect(fixedIndex).toBeGreaterThan(-1);
    expect(scrollIndex).toBeGreaterThan(fixedIndex);
    expect(scrollIndex).toBeGreaterThan(-1);
    expect(headerIndex).toBeGreaterThan(scrollIndex);
    expect(markup.match(/data-inbox-detail-scroll/g)).toHaveLength(1);
    expect(fixedHeader).toContain("Pull request");
    expect(fixedHeader).toContain("#157");
    expect(fixedHeader).toContain("Review on GitHub");
    expect(reviewIndex).toBeLessThan(scrollIndex);
    expect(markup.match(/aria-label="Review on GitHub"/g)).toHaveLength(1);
    expect(markup.slice(scrollIndex)).not.toContain("Review on GitHub");
    expect(fixedHeader).toContain("h-9");
    expect(fixedHeader).toContain("px-4");
    expect(fixedHeader).not.toContain("h-10");
    expect(fixedHeader).not.toContain("px-5");
    expect(fixedHeader).toContain('data-surface-edge="bottom"');
    expect(fixedHeader).not.toContain("A long inbox issue");
    expect(markup).toContain('data-size="page"');
    expect(markup).not.toContain("Related thread");
    expect(fixedHeader).not.toContain("Review Bycoda Pull Request");
    // The PR watch panel may offer linked threads as repair targets inside the scroller.
    expect(reviewButton).toContain('data-button-variant="ghost"');
    expect(fixedHeader).toContain("pe-10");
  });

  it("offers full-file diffs only for GitHub pull requests", () => {
    expect(inboxShowsFullFileDiff(item({ kind: "pr" }))).toBe(true);
    expect(
      inboxShowsFullFileDiff(
        item({
          kind: "pr",
          provider: "gitlab",
          repo: "acme/platform",
          url: "https://gitlab.example.com/acme/platform/-/merge_requests/12",
        }),
      ),
    ).toBe(false);
    expect(inboxShowsFullFileDiff(item({ kind: "issue" }))).toBe(false);
  });

  it("keeps the Linear project picker beside the pinned send action", () => {
    const markup = renderDetail(
      item({
        provider: "linear",
        kind: "linear",
        id: "linear-157",
        identifier: "ENG-157",
        teamName: "Engineering",
      }),
    );
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);

    expect(header).toContain("Send to agent");
    expect(header).toContain("Choose project");
    expect(header).not.toContain("overflow-y-auto");
  });

  it("shows why a remote GitLab item needs attention and asks for a workspace", () => {
    const markup = renderDetail(
      item({
        provider: "gitlab",
        repo: "acme/platform",
        projectPath: "",
        url: "https://gitlab.example.com/acme/platform/-/issues/157",
        attentionReason: "mentioned",
      }),
    );
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);

    expect(header).toContain("Mentioned you");
    expect(header).toContain("Choose project");
    expect(header).toContain("Open on GitLab");
  });

  it("keeps related threads in the pinned header", () => {
    const markup = renderDetail(item(), [
      {
        id: "session-1",
        cwd: "/tmp/web",
        harness: "codex",
        model: "gpt-5",
        runtimeMode: "supervised",
        title: "Review Bycoda Pull Request",
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    const headerIndex = markup.indexOf("data-inbox-detail-header");
    const scrollIndex = markup.indexOf("data-inbox-detail-scroll");
    const header = markup.slice(headerIndex, scrollIndex);
    const body = markup.slice(scrollIndex);

    expect(header).toContain("Related thread");
    expect(header).toContain("Review Bycoda Pull Request");
    expect(body).not.toContain("Review Bycoda Pull Request");
  });
});

describe("InboxDetail PR branch row", () => {
  beforeEach(() => {
    resetRetainedState();
    vi.mocked(invoke).mockReset();
    clearInboxCache();
  });

  it("offers the checkout command beside the branches", () => {
    // A GitHub pull request's detail comes from the Host's pull request service.
    const markup = renderHostDetail({});

    expect(markup).toContain("main ← feature/inbox-branch-copy");
    expect(markup).toContain('aria-label="Copy command"');
  });

  it("has nothing to copy before the pull request is read", () => {
    const markup = renderDetail(item({ kind: "pr", repo: "acme/web", number: 999 }));

    expect(markup).not.toContain('aria-label="Copy command"');
    expect(markup).not.toContain("Copy branch name");
  });
});
