// @vitest-environment happy-dom
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InboxPrChecks as RawInboxPrChecks, PrChecksTab } from "./InboxPrChecks";
import { Tabs } from "../../../shared/ui/Tabs";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";
import {
  InboxDetail as RawInboxDetail,
  LinkedWorkItemPanel as RawLinkedWorkItemPanel,
} from "./InboxView";
import type { GithubPrChecksView } from "../hooks/useGithubPrChecks";
import type { GithubPrCheck, GithubPrChecksOverall } from "../model/githubPrChecks";

const { openUrl, invoke, hostFeatureRequest, checkLog } = vi.hoisted(() => ({
  openUrl: vi.fn(),
  invoke: vi.fn(),
  hostFeatureRequest: vi.fn(),
  /** Answers `pullRequests.checkLog` for the GitHub check drawer. */
  checkLog: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
// GitHub pull requests are read through the Host's pull request service.
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
    setTitle: async () => {},
  }),
}));

const InboxDetail = withQueryClient(RawInboxDetail);
const LinkedWorkItemPanel = withQueryClient(RawLinkedWorkItemPanel);
/** The checks list's own client, so a test can stand in for the Host's refresh stream. */
const checksClient = createAppQueryClient();
function InboxPrChecks(props: ComponentProps<typeof RawInboxPrChecks>) {
  return createElement(
    QueryClientProvider,
    { client: checksClient },
    createElement(RawInboxPrChecks, props),
  );
}

type HostCheckLog = {
  log: string;
  truncated: boolean;
  steps: { name: string; status: string; startedAt?: string; completedAt?: string }[];
  annotations: { path: string; line: number; level: string; message: string }[];
};
const hostLog = (overrides: Partial<HostCheckLog> = {}): HostCheckLog => ({
  log: "",
  truncated: false,
  steps: [],
  annotations: [],
  ...overrides,
});
/** A GitHub Actions job as the Host reports it: its check id and a readable log. */
const actionsJob = (overrides: Partial<GithubPrCheck> = {}) =>
  check({
    url: "https://github.com/acme/web/actions/runs/9/job/123",
    checkId: "check:123",
    hasLog: true,
    ...overrides,
  });
const checkLogCalls = () =>
  hostFeatureRequest.mock.calls.filter(([, , method]) => method === "pullRequests.checkLog");

function view(overrides: Partial<GithubPrChecksView> = {}): GithubPrChecksView {
  return {
    checks: null,
    loading: false,
    refreshing: false,
    error: null,
    stale: false,
    refresh: () => {},
    ...overrides,
  };
}

function check(overrides: Partial<GithubPrCheck> = {}): GithubPrCheck {
  return {
    name: "ci/build",
    workflow: "Build",
    state: "pass",
    url: null,
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockReset();
  openUrl.mockReset();
  checkLog.mockReset();
  hostFeatureRequest
    .mockReset()
    .mockImplementation((_cwd: string, _capability: string, method: string, params: unknown) =>
      method === "pullRequests.checkLog"
        ? checkLog(params)
        : Promise.reject(new Error(`Unexpected ${method}`)),
    );
  checksClient.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (element: React.ReactElement) => {
  act(() => root.render(element));
  return container;
};

const buttonByLabel = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const rowToggle = (name: string) =>
  Array.from(container.querySelectorAll("summary")).find(
    (summary) => summary.querySelector("[data-check-name]")?.textContent === name,
  );
const rowOpen = (name: string) => rowToggle(name)?.parentElement?.hasAttribute("open");
const stepsDetails = () =>
  Array.from(container.querySelectorAll("details")).find((details) =>
    details.querySelector(":scope > summary")?.textContent?.includes("View run steps"),
  )!;

it("keeps expanded details on the same check when checks share a URL", async () => {
  checkLog.mockResolvedValue(hostLog());
  const first = actionsJob({
    name: "build",
    url: "https://github.com/acme/web/actions/runs/1/job/2",
    checkId: "check:2",
  });
  const second = { ...first, name: "lint", checkId: "check:3" };
  const show = async (checks: GithubPrCheck[]) => {
    await act(async () =>
      root.render(
        createElement(InboxPrChecks, {
          cwd: "/tmp/web",
          repo: "acme/web",
          number: 7,
          onRefresh() {},
          view: view({ checks: { headOid: "abc", checks } }),
        }),
      ),
    );
  };
  await show([first, second]);
  await act(async () => rowToggle("build")!.click());
  await show([second, first]);
  expect(rowOpen("build")).toBe(true);
  expect(rowOpen("lint")).toBe(false);
});

it("folds passed checks behind one toggle without hiding cancelled or unknown outcomes", async () => {
  render(
    createElement(InboxPrChecks, {
      view: view({
        checks: {
          headOid: "abc",
          checks: [
            check({ name: "Tests", state: "fail" }),
            check({ name: "Build", state: "pending" }),
            check({ name: "Deploy", state: "cancel" }),
            check({ name: "External scan", state: "unknown" }),
            check({ name: "Lint", state: "pass" }),
            check({ name: "Publish", state: "skipping" }),
          ],
        },
      }),
      onRefresh: () => {},
    }),
  );
  expect(container.querySelector('button[aria-label^="Filter checks"]')).toBeNull();
  const visibleNames = () =>
    Array.from(container.querySelectorAll("li:not([hidden]) [data-check-name]"))
      .filter((el) => !el.closest("[hidden], details:not([open])"))
      .map((el) => el.textContent);
  expect(visibleNames()).toEqual(["Tests", "Build", "Deploy", "External scan"]);
  const others = () =>
    Array.from(container.querySelectorAll<HTMLElement>("details > summary")).find((summary) =>
      /passed/i.test(summary.textContent ?? ""),
    )!;
  await act(async () => others().click());
  expect(visibleNames()).toEqual(["Tests", "Build", "Deploy", "External scan", "Lint", "Publish"]);
  await act(async () => others().click());
  expect(visibleNames()).toEqual(["Tests", "Build", "Deploy", "External scan"]);
});

it("shows annotation source from the checked commit and links to that same revision", async () => {
  const headOid = "a".repeat(40);
  checkLog.mockResolvedValue(
    hostLog({
      annotations: [
        {
          path: "src/preview test.ts",
          line: 2,
          level: "failure",
          message: "Assertion failed\nExpected: 200\nReceived: 500",
        },
      ],
    }),
  );
  invoke.mockImplementation(async (command) => {
    if (command === "git_commit_file_diff")
      return {
        current: "const status = response.status;\nexpect(status).toBe(200);\nfinish();",
        original: "",
        binary: false,
        tooLarge: false,
      };
    throw new Error("Unexpected command");
  });
  render(
    createElement(InboxPrChecks, {
      cwd: "/tmp/web",
      repo: "acme/web",
      number: 7,
      onRefresh: () => {},
      view: view({
        checks: { headOid, checks: [actionsJob({ name: "Tests", state: "fail" })] },
      }),
    }),
  );
  await act(async () => {});
  expect(invoke).toHaveBeenCalledWith("git_commit_file_diff", {
    cwd: "/tmp/web",
    sha: headOid,
    relative: "src/preview test.ts",
    // Annotation paths are repository-relative, also for a project at a repository subfolder.
    repoRelative: true,
  });
  expect(container.textContent).toContain("expect(status).toBe(200);");
  expect(container.textContent).toContain("Received: 500");
  await act(async () => buttonByLabel("View src/preview test.ts:2 on GitHub")?.click());
  expect(openUrl).toHaveBeenCalledWith(
    `https://github.com/acme/web/blob/${headOid}/src/preview%20test.ts#L2`,
  );
});

it("opens the only failed Actions job and shows its failed step and error", async () => {
  checkLog.mockResolvedValueOnce(
    hostLog({
      steps: [
        { name: "Install", status: "success" },
        {
          name: "Run tests",
          status: "failure",
          startedAt: "2030-01-01T10:00:00Z",
          completedAt: "2030-01-01T10:00:12Z",
        },
      ],
      annotations: [
        {
          path: "src/app.test.ts",
          line: 42,
          message: "Expected 2, received 1",
          level: "failure",
        },
      ],
    }),
  );
  render(
    createElement(InboxPrChecks, {
      cwd: "/tmp/web",
      repo: "acme/web",
      number: 7,
      view: view({
        checks: { headOid: "abc", checks: [actionsJob({ name: "Windows", state: "fail" })] },
      }),
      onRefresh: () => {},
    }),
  );
  await act(async () => {});
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/tmp/web",
    "pullRequests.service.v1",
    "pullRequests.checkLog",
    { ref: { host: "github.com", repo: "acme/web", number: 7 }, checkId: "check:123" },
  );
  expect(container.textContent).toContain("1 failed");
  expect(container.textContent).toContain("Failed at Run tests");
  expect(container.textContent).toContain("Expected 2, received 1");
  expect(container.textContent).toContain("src/app.test.ts:42");
  expect(container.textContent).toContain("12s");
  const toggle = rowToggle("Windows");
  expect(rowOpen("Windows")).toBe(true);
  act(() => toggle?.click());
  expect(rowOpen("Windows")).toBe(false);
  expect(container.textContent).not.toContain("src/app.test.ts:42");
  expect(container.textContent).toContain("Expected 2, received 1");
  expect(container.textContent).toContain("Failed at Run tests");
});

it("keeps expanded evidence while the Host refreshes a pending job and shows new steps", async () => {
  const details = hostLog({
    steps: [{ name: "Install", status: "success" }],
    annotations: Array.from({ length: 6 }, (_, index) => ({
      path: "src/app.ts",
      line: 1,
      message: `Annotation ${index + 1}`,
      level: "failure",
    })),
  });
  let finishRefresh!: (value: HostCheckLog) => void;
  const refreshed = new Promise<HostCheckLog>((resolve) => {
    finishRefresh = resolve;
  });
  checkLog.mockResolvedValueOnce(details).mockReturnValue(refreshed);
  invoke.mockImplementation((command) => {
    if (command === "git_commit_file_diff")
      return Promise.resolve({
        current: "source preview",
        original: "",
        binary: false,
        tooLarge: false,
      });
    throw new Error(`Unexpected command: ${command}`);
  });
  const job = actionsJob({ name: "Windows", state: "pending" });
  const show = () =>
    render(
      createElement(InboxPrChecks, {
        cwd: "/tmp/web",
        repo: "acme/web",
        number: 7,
        onRefresh() {},
        view: view({
          checks: { headOid: "a".repeat(40), checks: [{ ...job }] },
        }),
      }),
    );
  show();
  await act(async () => rowToggle("Windows")!.click());
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Show 1 more annotation"))!
      .click(),
  );
  const steps = stepsDetails();
  steps.open = true;
  expect(container.textContent).toContain("Annotation 6");
  // The Host's refresh stream reports a changed check: the log read runs again.
  await act(async () => void checksClient.invalidateQueries({ queryKey: ["pullRequests"] }));
  show();
  expect(checkLogCalls()).toHaveLength(2);
  expect(container.textContent).toContain("Annotation 6");
  expect(container.textContent).toContain("source preview");
  expect(container.textContent).not.toContain("Loading steps");
  expect(stepsDetails().open).toBe(true);
  await act(async () =>
    finishRefresh({
      ...details,
      steps: [...details.steps, { name: "Run tests", status: "running" }],
    }),
  );
  expect(container.textContent).toContain("Run tests");
  expect(container.textContent).toContain("Annotation 6");
  expect(stepsDetails().open).toBe(true);
  expect(invoke.mock.calls.filter(([command]) => command === "git_commit_file_diff")).toHaveLength(
    1,
  );
});

it("clears the old failed step when a collapsed job is refreshed", async () => {
  checkLog.mockResolvedValue(hostLog({ steps: [{ name: "Old failure", status: "failure" }] }));
  const job = actionsJob({ name: "Windows", state: "fail" });
  const props = { cwd: "/tmp/web", repo: "acme/web", number: 7, onRefresh: () => {} };
  render(
    createElement(InboxPrChecks, {
      ...props,
      view: view({ checks: { headOid: "abc", checks: [job] } }),
    }),
  );
  await act(async () => {});
  act(() => rowToggle("Windows")!.click());
  expect(container.textContent).toContain("Failed at Old failure");
  render(
    createElement(InboxPrChecks, {
      ...props,
      view: view({
        checks: { headOid: "abc", checks: [{ ...job, state: "pending" }] },
      }),
    }),
  );
  expect(container.textContent).not.toContain("Old failure");
  expect(rowOpen("Windows")).toBe(false);
});

it("opens a job that fails during polling and lets the user retry unavailable details", async () => {
  const job = actionsJob({ name: "Linux", state: "pending", checkId: "check:124" });
  const props = { cwd: "/tmp/web", repo: "acme/web", number: 7, onRefresh: () => {} };
  render(
    createElement(InboxPrChecks, {
      ...props,
      view: view({ checks: { headOid: "abc", checks: [job] } }),
    }),
  );
  await act(async () => {});
  expect(checkLogCalls()).toHaveLength(0);
  checkLog.mockRejectedValueOnce(new Error("Request timed out"));
  render(
    createElement(InboxPrChecks, {
      ...props,
      view: view({
        checks: { headOid: "abc", checks: [{ ...job, state: "fail" }] },
      }),
    }),
  );
  await act(async () => {});
  expect(rowOpen("Linux")).toBe(true);
  expect(container.textContent).toContain("Could not load job details.");
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  checkLog.mockResolvedValueOnce(hostLog({ steps: [{ name: "Build", status: "failure" }] }));
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === "Retry details")
      ?.click(),
  );
  expect(container.textContent).toContain("Failed at Build");
  expect(container.textContent).toContain("No error annotations reported.");
  expect(container.textContent).not.toContain("Request timed out");
});

it("renders grouped rows with workflow, status, duration and an opener link", async () => {
  const body = render(
    createElement(InboxPrChecks, {
      view: view({
        checks: {
          headOid: "abc123",
          checks: [
            check({
              name: "skip job",
              state: "skipping",
              workflow: "Lint",
            }),
            check({
              name: "test job",
              state: "pass",
              url: "https://github.com/acme/web/actions/runs/9",
              startedAt: "2030-01-01T10:00:00Z",
              completedAt: "2030-01-01T10:01:05Z",
            }),
            check({ name: "failed job", state: "fail", workflow: "" }),
          ],
        },
      }),
      onRefresh: () => {},
    }),
  );

  const text = body.textContent ?? "";
  expect(text.indexOf("failed job")).toBeLessThan(text.indexOf("test job"));
  expect(text.indexOf("test job")).toBeLessThan(text.indexOf("skip job"));
  expect(text).toContain("Build · Passed · 1m 05s");
  expect(text).toContain("Failed");
  expect(text).toContain("Skipped");

  const failedRow = buttonByLabel("failed job · Failed");
  expect(failedRow).toBeNull();
  const linkedRow = buttonByLabel("test job · Passed, took 1m 05s, Build");
  expect(linkedRow).not.toBeNull();
  await act(async () => {
    linkedRow?.click();
  });
  expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/web/actions/runs/9");
});

it("keeps rows without a valid HTTP(S) URL unlinked", async () => {
  render(
    createElement(InboxPrChecks, {
      view: view({
        checks: {
          headOid: "abc123",
          checks: [
            check({ name: "ftp job", url: "ftp://ci/run/1" }),
            check({ name: "no url job", url: null }),
          ],
        },
      }),
      onRefresh: () => {},
    }),
  );
  expect(container.querySelectorAll("li button")).toHaveLength(0);
  expect(buttonByLabel("Refresh checks")).not.toBeNull();
  expect(container.textContent).toContain("ftp job");
  expect(container.textContent).toContain("no url job");
  expect(openUrl).not.toHaveBeenCalled();
});

it("separates the initial loading state from the no-checks state", async () => {
  const loading = render(
    createElement(InboxPrChecks, {
      view: view({ loading: true }),
      onRefresh: () => {},
    }),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, LOADING_DELAY_MS + 50));
  });
  expect(loading.querySelector('[role="status"]')?.textContent).toContain("Loading checks");
  expect(loading.textContent).not.toContain("No checks reported");

  const empty = render(
    createElement(InboxPrChecks, {
      view: view({ checks: { headOid: "abc", checks: [] } }),
      onRefresh: () => {},
    }),
  );
  expect(empty.querySelector('[role="status"]')).toBeNull();
  expect(empty.textContent).toContain("No checks reported");
});

it("offers a retry after a load error and refreshes on demand", async () => {
  const onRefresh = vi.fn();
  const failed = render(
    createElement(InboxPrChecks, {
      view: view({ error: "rate limited" }),
      onRefresh,
    }),
  );
  expect(failed.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load the checks.",
  );
  const retry = buttonByLabel("Retry loading checks");
  expect(retry).not.toBeNull();
  await act(async () => {
    retry?.click();
  });
  expect(onRefresh).toHaveBeenCalledTimes(1);
  retry!.focus();
  render(
    createElement(InboxPrChecks, {
      view: view({ loading: true, error: "rate limited" }),
      onRefresh,
    }),
  );
  expect(retry!.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);
  expect(retry!.getAttribute("aria-busy")).toBe("true");
  await act(async () => retry!.click());
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

it("marks kept results as out of date after a failed refresh", () => {
  const kept = render(
    createElement(InboxPrChecks, {
      view: view({
        error: "rate limited",
        stale: true,
        refreshing: false,
        checks: { headOid: "abc", checks: [check()] },
      }),
      onRefresh: () => {},
    }),
  );
  expect(kept.querySelector('[role="alert"]')?.textContent).not.toContain("rate limited");
  expect(kept.querySelector('[role="alert"]')?.textContent).toContain("out of date");
  expect(kept.textContent).toContain("ci/build");
});

it("names the per-state counts on the tab for color-blind-safe reading", async () => {
  const fail: GithubPrChecksOverall = {
    kind: "fail",
    failed: 2,
    description: "2 failed, 1 passed",
  };
  // The Checks tab belongs to the PR detail's Tabs; Checks is selected when `selected`.
  const renderTab = (overall: GithubPrChecksOverall, selected: boolean) =>
    render(
      createElement(
        Tabs,
        { value: selected ? "checks" : "summary", onValueChange: () => {}, panels: "none" },
        createElement(PrChecksTab, { overall }),
      ),
    );
  const tab = renderTab(fail, false);
  const button = tab.querySelector<HTMLButtonElement>('button[role="tab"]');
  expect(button?.getAttribute("aria-label")).toBe("Checks: 2 failed, 1 passed");
  expect(button?.getAttribute("title")).toBeNull();
  expect(button?.textContent).toContain("Checks");
  expect(button?.textContent).toContain("2");

  const neutral = renderTab({ kind: "neutral", description: "3 skipped" }, true);
  expect(neutral.querySelector('button[role="tab"]')?.getAttribute("aria-label")).toBe(
    "Checks: 3 skipped",
  );
  expect(neutral.querySelector('button[role="tab"]')?.getAttribute("aria-selected")).toBe("true");

  const loading = renderTab({ kind: "loading", description: "Loading checks" }, false);
  expect(loading.querySelector('button[role="tab"]')?.getAttribute("aria-label")).toBe(
    "Checks: Loading checks",
  );
});

it("keeps rows compact enough for a 360 px panel", () => {
  const rows = render(
    createElement(InboxPrChecks, {
      view: view({
        checks: {
          headOid: "abc",
          checks: [
            check({
              name: "a very long check name that must truncate instead of pushing the row wide",
              workflow: "A long workflow name here too",
              url: "https://github.com/acme/web/actions/runs/9",
            }),
          ],
        },
      }),
      onRefresh: () => {},
    }),
  );
  const row = rows.querySelector("li button");
  expect(row?.className).toContain("min-w-0");
  const name = row?.querySelector("[data-truncate]");
  expect(name?.className).toContain("min-w-0");
  // The name column follows the checks list's width, so status badges share one column.
  expect(name?.closest("[data-check-name]")?.parentElement?.parentElement?.className).toContain(
    "100cqw",
  );
  expect(row?.textContent).not.toContain(
    "pushes the row wide", // nothing renders untruncated even for long names
  );
});

const prItem = {
  kind: "pr" as const,
  number: 157,
  title: "Ship the checks tab",
  url: "https://github.com/acme/web/pull/157",
  state: "open",
  updatedAt: "2026-09-11T08:00:00Z",
  labels: [],
  assignees: [],
  draft: false,
  repo: "acme/web",
};

const detailAnswer = fixturePullRequestDetail({
  repo: "acme/web",
  number: 157,
  title: "Ship the checks tab",
  headSha: "a".repeat(40),
  author: "octocat",
  headBranch: "checks-tab",
  checks: [
    {
      id: "check-9",
      name: "build",
      workflow: "CI",
      required: true,
      status: "success",
      url: "https://github.com/acme/web/actions/runs/9",
      startedAt: "2026-09-11T08:00:00Z",
      completedAt: "2026-09-11T08:01:00Z",
    },
  ],
});

function mockBackend() {
  invoke.mockImplementation((command: string) => {
    if (command === "git_github_work_item") {
      return Promise.resolve(prItem);
    }
    return Promise.reject(new Error("No native bridge"));
  });
  hostFeatureRequest.mockImplementation((_cwd: string, _capability: string, method: string) =>
    method === "pullRequests.detail"
      ? Promise.resolve(detailAnswer)
      : Promise.reject(new Error("Not in this fixture")),
  );
}
const detailCalls = () =>
  hostFeatureRequest.mock.calls.filter(([, , method]) => method === "pullRequests.detail");
const detailRead = [
  "/tmp/web",
  "pullRequests.service.v1",
  "pullRequests.detail",
  { ref: { host: "github.com", repo: "acme/web", number: 157 } },
];

const flush = () => act(async () => {});

describe("Checks in a GitHub pull request's Summary", () => {
  beforeEach(() => {
    invoke.mockReset();
    openUrl.mockReset();
    hostFeatureRequest.mockReset();
  });

  it("shows the checks in Summary on open in the inbox, with the pill at the tab row end", async () => {
    mockBackend();
    render(
      createElement(InboxDetail, {
        item: { ...prItem, projectPath: "/tmp/web", provider: "github" },
        cwd: "/tmp/web",
        projects: [],
        revision: 0,
        relatedSessions: [],
        onDiscuss: () => {},
        onStart: () => {},
      }),
    );
    await flush();
    expect(hostFeatureRequest).toHaveBeenCalledWith(...detailRead);
    const summaryTab = container.querySelector<HTMLButtonElement>(
      'button[role="tab"][aria-selected="true"]',
    );
    expect(summaryTab?.textContent).toContain("Summary");
    expect(container.querySelector('button[role="tab"][aria-label^="Checks"]')).toBeNull();

    const pill = buttonByLabel("1 of 1 checks passed");
    expect(pill?.textContent).toContain("1/1");
    await act(async () => {
      pill?.click();
    });
    expect(
      container.querySelector('button[role="tab"][aria-selected="true"]')?.textContent,
    ).toContain("Summary");
    expect(container.querySelector("[data-pr-summary-checks]")?.textContent).toContain("build");
    expect(container.textContent).toContain("CI · Passed · 1m 00s");
    const row = buttonByLabel("build · Passed, took 1m 00s, CI");
    await act(async () => {
      row?.click();
    });
    expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/web/actions/runs/9");

    // The detail and the checks share one Host read; an inbox revision change does not repeat
    // it, because the Host's refresh stream reports what changed.
    expect(detailCalls()).toHaveLength(1);
    render(
      createElement(InboxDetail, {
        item: { ...prItem, projectPath: "/tmp/web", provider: "github" },
        cwd: "/tmp/web",
        projects: [],
        revision: 1,
        relatedSessions: [],
        onDiscuss: () => {},
        onStart: () => {},
      }),
    );
    await flush();
    expect(detailCalls()).toHaveLength(1);
    expect(invoke.mock.calls.some(([command]) => command === "git_github_pr_checks")).toBe(false);
  });

  it("shows checks in the linked side panel where revision stays 0", async () => {
    mockBackend();
    await RawLinkedWorkItemPanel.preload();
    render(
      createElement(LinkedWorkItemPanel, {
        target: {
          kind: "pr",
          repo: "acme/web",
          number: 157,
          url: "https://github.com/acme/web/pull/157",
        },
        cwd: "/tmp/web",
        recents: [],
        onClose: () => {},
      }),
    );
    await flush();
    await flush();
    expect(hostFeatureRequest).toHaveBeenCalledWith(...detailRead);
    expect(buttonByLabel("1 of 1 checks passed")).not.toBeNull();
    expect(container.querySelector("[data-pr-summary-checks]")?.textContent).toContain("build");
  });
});

it("an allowed failure stays failed and the synthetic pipeline SHA shows separately", () => {
  const markup = render(
    createElement(InboxPrChecks, {
      cwd: "/repo",
      repo: "g/r",
      onRefresh() {},
      view: view({
        provider: "gitlab",
        checks: {
          provider: "gitlab",
          instance: "https://git.example",
          headOid: "source-head",
          pipelineOid: "merge-result",
          checks: [
            check({
              provider: "gitlab",
              instance: "https://git.example",
              state: "fail",
              allowFailure: true,
              url: "https://git.example/job/1",
            }),
          ],
        },
      }),
    }),
  );
  expect(markup.textContent).toContain("Optional checks failed");
  expect(markup.textContent).toContain("Failure allowed");
  expect(markup.textContent).toContain("Pipeline commit merge-r, source commit source-");
  expect(markup.textContent?.split("source-")).toHaveLength(2);
  expect(markup.textContent).not.toContain("merge-result");
  expect(markup.textContent).not.toContain("source-head");
  expect(markup.textContent).not.toContain("Checks passed");
  expect(markup.querySelector('[aria-label="Open ci/build check"]')).not.toBeNull();
});

it.each(["gitlab", "azuredevops"] as const)(
  "does not offer a GitHub source link for %s annotations",
  async (provider) => {
    const { CheckEvidence } = await import("./CheckEvidence");
    render(
      createElement(CheckEvidence, {
        provider,
        cwd: "",
        repo: "acme/web",
        headOid: "a".repeat(40),
        annotations: [{ path: "src/file.ts", line: 1, level: "failure", message: "failed" }],
      }),
    );
    expect(buttonByLabel("View src/file.ts:1 on GitHub")).toBeNull();
  },
);

it("keeps the provider identity when rendering external check evidence", async () => {
  invoke.mockResolvedValue({
    steps: [],
    annotations: [{ path: "src/file.ts", line: 1, level: "failure", message: "failed" }],
  });
  render(
    createElement(InboxPrChecks, {
      cwd: "/repo",
      repo: "acme/web",
      onRefresh: () => {},
      view: view({
        provider: "gitlab",
        checks: {
          headOid: "a".repeat(40),
          checks: [
            check({
              provider: "gitlab",
              instance: "https://gitlab.example",
              detailsRef: { project: "1", jobId: "2" },
              state: "fail",
            }),
          ],
        },
      }),
    }),
  );
  await act(async () => {});
  expect(container.textContent).toContain("failed");
  expect(buttonByLabel("View src/file.ts:1 on GitHub")).toBeNull();
});
