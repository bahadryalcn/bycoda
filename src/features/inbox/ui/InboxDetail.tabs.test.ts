// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { InboxDetail as RawInboxDetail } from "./InboxDetail";
import type { InboxItem } from "../model/githubTasks";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";

const mocks = vi.hoisted(() => ({
  pullRequest: null as null | {
    cwd: string;
    ref: { host: "github.com"; repo: string; number: number };
  },
}));
vi.mock("./useInboxDetailData", () => ({
  useInboxDetailData: () => ({
    isPr: true,
    loading: true,
    diffLoading: true,
    threadLoading: true,
    details: null,
    prDiff: null,
    thread: null,
    setThread: vi.fn(),
    pullRequest: mocks.pullRequest,
  }),
}));
// The Host's pull request detail never answers here; the tabs do not wait for it.
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest: () => new Promise(() => {}),
  hostSupports: () => new Promise(() => {}),
  featureHost: () => new Promise(() => {}),
}));
vi.mock("../hooks/useGithubPrChecks", () => ({
  useGithubPrChecks: () => ({
    checks: { headOid: "head", checks: [] },
    loading: false,
    refreshing: false,
    error: null,
    stale: false,
    provider: "github",
    refresh: () => {},
  }),
}));
vi.mock("./InboxPrChecks", async (original) => ({
  ...(await original<object>()),
  InboxPrChecks: () => createElement("div", null, "Checks content"),
}));

const InboxDetail = withQueryClient(RawInboxDetail);
let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  mocks.pullRequest = null;
  vi.unstubAllGlobals();
});

async function renderTabs() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(InboxDetail, {
        item: {
          provider: "github",
          kind: "pr",
          repo: "org/repo",
          number: 1,
          title: "PR",
          url: "https://github.com/org/repo/pull/1",
          state: "open",
          updatedAt: "2026-10-21T00:00:00Z",
          projectPath: "/repo",
          labels: [],
          assignees: [],
          draft: false,
        } as InboxItem,
        cwd: "/repo",
        projects: [],
        revision: 0,
        relatedSessions: [],
      }),
    ),
  );
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
}

async function expectRovingFocus(tabs: HTMLButtonElement[]) {
  const last = tabs.length - 1;
  tabs[0].focus();
  const press = async (key: string, index: number) => {
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      ),
    );
    const current = tabs[index];
    expect(document.activeElement).toBe(current);
    expect(current.getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([current]);
    const panel = document.getElementById(current.getAttribute("aria-controls")!)!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(current.id);
  };
  for (let index = 1; index <= last; index += 1) await press("ArrowRight", index);
  await press("ArrowRight", 0);
  await press("ArrowLeft", last);
  await press("Home", 0);
  await press("End", last);
}

it("navigates a read-only pull request's Summary, Code and Checks with roving focus", async () => {
  const tabs = await renderTabs();
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Summary", "Code", expect.any(String)]);
  expect(tabs[2].getAttribute("aria-label")).toMatch(/^Checks/);
  await expectRovingFocus(tabs);
});

it("navigates a Host pull request's Summary, Guide, Timeline and Code with roving focus", async () => {
  mocks.pullRequest = { cwd: "/repo", ref: { host: "github.com", repo: "org/repo", number: 1 } };
  const tabs = await renderTabs();
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Summary", "Guide", "Timeline", "Code"]);
  await expectRovingFocus(tabs);
});
