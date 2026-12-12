// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadAutoFetch, saveAutoFetch, subscribeAutoFetch } from "../model/autoFetch";
import { saveGitPanelSection, type SectionRepositoryChoice } from "../model/panelSections";

const diffIndex = vi.hoisted(() => ({
  current: { repository: true, files: [] } as Record<string, unknown>,
}));
vi.mock("../hooks/useDiffIndex", () => ({
  useDiffIndex: () => ({ index: diffIndex.current }),
}));
vi.mock("../hooks/useGitResource", () => ({
  useGitResource: () => ({ data: [{ sha: "a", index: 0, message: "WIP", timestamp: 0 }] }),
}));
vi.mock("../../connections/public/remoteCapabilities", () => ({
  GIT_ACTIONS: "git.actions",
  useRemoteSupports: () => true,
}));
const reloadPr = vi.hoisted(() => vi.fn());
vi.mock("../hooks/usePrStatus", () => ({
  usePrStatus: (_cwd: string, branch: string | undefined) => ({
    pr:
      branch && !["outdated-host", "no-pr", "pending"].includes(branch)
        ? { state: "open", url: "https://github.com/o/r/pull/7", number: 7, title: "PR" }
        : null,
    loading: branch === "pending",
    error: null,
    reload: reloadPr,
    unsupported: branch === "outdated-host",
  }),
}));
vi.mock("./GitPullRequestSection", () => ({
  GitPullRequestSection: (props: { onFocus?: () => void }) =>
    createElement("section", {
      "data-pr-popover-body": "",
      "data-opens-panel": props.onFocus ? "" : undefined,
      onClick: props.onFocus,
    }),
}));
vi.mock("./GitStashSection", () => ({
  GitStashSection: () => createElement("section", { "data-stash-popover-body": "" }),
}));
vi.mock("./GitHistoryGraph", () => ({
  GitHistoryGraph: (props: { expanded: boolean; onToggleExpanded: () => void }) =>
    createElement(
      "button",
      {
        "data-graph-popover-body": "",
        "aria-expanded": props.expanded,
        onClick: props.onToggleExpanded,
      },
      "Graph",
    ),
}));

import { GitPanelSections, usePanelPreferencesMenu } from "./GitPanelSections";
import { PullRequestOpenContext } from "./PullRequestOpenContext";

let host: HTMLDivElement;
let root: Root;
const toggleAutoFetch = vi.fn();

it("shares a saved auto fetch preference with every subscribed panel", () => {
  const previous = loadAutoFetch();
  const first = vi.fn(() => loadAutoFetch());
  const second = vi.fn(() => loadAutoFetch());
  const unsubscribeFirst = subscribeAutoFetch(first);
  const unsubscribeSecond = subscribeAutoFetch(second);
  try {
    expect(saveAutoFetch(!previous)).toBe(true);
    expect(first).toHaveReturnedWith(!previous);
    expect(second).toHaveReturnedWith(!previous);
  } finally {
    unsubscribeFirst();
    unsubscribeSecond();
    saveAutoFetch(previous);
  }
});

function Panel({
  repositories,
  pullRequestBranch,
  hasRemote,
  canCreatePr,
  onCreatePr,
}: {
  repositories?: SectionRepositoryChoice;
  pullRequestBranch?: string;
  hasRemote?: boolean;
  canCreatePr?: boolean;
  onCreatePr?: () => void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const preferences = usePanelPreferencesMenu({
    autoFetch: false,
    canFetch: true,
    onToggleAutoFetch: toggleAutoFetch,
  });
  return createElement(
    "div",
    // oxlint-disable-next-line react-hooks-js/refs -- the test passes the pane ref object down; nothing reads .current during render
    { ref: pane, onContextMenu: preferences.onContextMenu },
    preferences.menu,
    createElement("header", null, "api"),
    createElement("textarea"),
    // oxlint-disable-next-line react-hooks-js/refs -- the test passes the pane ref object down; nothing reads .current during render
    createElement(GitPanelSections, {
      cwd: "/repo",
      enabled: true,
      hasChanges: false,
      onOpenCommit: vi.fn(),
      paneRef: pane,
      repositories,
      pullRequestBranch,
      hasRemote,
      canCreatePr,
      onCreatePr,
    }),
  );
}

const dockSections = () =>
  [...host.querySelectorAll("[data-section]")].map((node) => node.getAttribute("data-section"));
const dockButton = (section: string) =>
  host.querySelector<HTMLButtonElement>(`[data-section="${section}"]`)!;
const rightClick = async (target: Element) => {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => target.dispatchEvent(event));
  return event;
};
const pick = async (label: string) => {
  const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((row) =>
    row.textContent?.includes(label),
  );
  if (!item) throw new Error(`No menu item ${label}`);
  await act(async () => item.click());
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveGitPanelSection("stashes", true);
  saveGitPanelSection("graph", true);
  saveGitPanelSection("pullRequest", true);
  toggleAutoFetch.mockClear();
  diffIndex.current = { repository: true, files: [] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("hides and restores dock sections from the panel context menu and remembers the choice", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect(dockSections()).toEqual(["stashes", "pullRequest", "graph"]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(dockSections()).toEqual(["stashes", "pullRequest"]);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem("bycoda.gitPanelSections")!)).toEqual({
    stashes: true,
    pullRequest: true,
    graph: false,
  });
  await rightClick(host.querySelector("header")!);
  await pick("Stashes");
  expect(dockSections()).toEqual(["pullRequest"]);
  await rightClick(host.querySelector("header")!);
  await pick("Pull request");
  expect(dockSections()).toEqual([]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(dockSections()).toEqual(["graph"]);
});

it("keeps background PR loading out of the dock and shows the selected branch in the popup", async () => {
  await act(async () =>
    root.render(createElement(Panel, { pullRequestBranch: "pending", hasRemote: true })),
  );
  expect(dockButton("pullRequest").textContent).toBe("Pull request");
  await act(async () => dockButton("pullRequest").click());
  const body = document.querySelector("[data-git-pull-request-empty]")!;
  expect(body.textContent).toContain("pending");
  expect(body.textContent).not.toContain("No open pull request");
  expect(body.textContent).not.toContain("Create PR");
});

it("opens Stashes, Pull request (empty + Create PR) and Graph inside upward popovers", async () => {
  const onCreatePr = vi.fn();
  await act(async () =>
    root.render(
      createElement(Panel, {
        pullRequestBranch: "no-pr",
        hasRemote: true,
        canCreatePr: true,
        onCreatePr,
      }),
    ),
  );
  // Stashes popover
  await act(async () => dockButton("stashes").click());
  expect(document.querySelector("[data-stash-popover-body]")).not.toBeNull();

  // Pull request empty popover + Create PR
  await act(async () => dockButton("pullRequest").click());
  expect(document.querySelector("[data-stash-popover-body]")).toBeNull();
  expect(document.querySelector("[data-git-pull-request-empty]")).not.toBeNull();
  expect(document.body.textContent).toContain("No open pull request");
  const refresh = document.querySelector<HTMLButtonElement>(
    '[data-git-pull-request-empty] button[aria-label="Refresh"]',
  )!;
  await act(async () => refresh.click());
  expect(reloadPr).toHaveBeenCalledOnce();
  const createPr = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Create PR",
  )!;
  expect(createPr).toBeDefined();
  await act(async () => createPr.click());
  expect(onCreatePr).toHaveBeenCalledOnce();

  // Graph popover
  await act(async () => dockButton("graph").click());
  expect(document.querySelector("[data-graph-popover-body]")).not.toBeNull();
});

it("opens an open pull request in the app panel from the PR dock popover", async () => {
  const open = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        PullRequestOpenContext.Provider,
        { value: open },
        createElement(Panel, { pullRequestBranch: "feat/x", hasRemote: true }),
      ),
    ),
  );
  expect(dockButton("pullRequest").textContent).toContain("PR #7");
  await act(async () => dockButton("pullRequest").click());
  const body = document.querySelector<HTMLElement>("[data-pr-popover-body]")!;
  expect(body.hasAttribute("data-opens-panel")).toBe(true);
  await act(async () => body.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("https://github.com/o/r/pull/7");
});

it("puts one update hint above the dock when the Host lacks the pull request service", async () => {
  await act(async () =>
    root.render(createElement(Panel, { pullRequestBranch: "outdated-host", hasRemote: true })),
  );
  expect(host.querySelectorAll("[data-git-pr-unsupported]")).toHaveLength(1);
  expect(host.textContent).toContain("Update bycoda Host to see pull requests.");
});

it("offers Auto Fetch beside the section choices and leaves text fields alone", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect((await rightClick(host.querySelector("textarea")!)).defaultPrevented).toBe(false);
  await rightClick(host.querySelector("header")!);
  await pick("Auto Fetch");
  expect(toggleAutoFetch).toHaveBeenCalledTimes(1);
});
