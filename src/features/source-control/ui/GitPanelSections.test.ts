// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadAutoFetch, saveAutoFetch, subscribeAutoFetch } from "../model/autoFetch";
import { saveGitPanelSection, type SectionRepositoryChoice } from "../model/panelSections";

vi.mock("../../../shared/ui/SearchableSelect", () => ({
  SearchableSelect: (props: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  }) =>
    createElement(
      "select",
      {
        value: props.value,
        onChange: (event: { target: { value: string } }) => props.onChange(event.target.value),
      },
      props.options.map((option) =>
        createElement("option", { key: option.value, value: option.value }, option.label),
      ),
    ),
}));

const diffIndex = vi.hoisted(() => ({
  current: { repository: true, files: [] } as Record<string, unknown>,
}));
vi.mock("../hooks/useDiffIndex", () => ({
  useDiffIndex: () => ({ index: diffIndex.current }),
}));
vi.mock("../hooks/usePrStatus", () => ({
  usePrStatus: (_cwd: string, branch: string | undefined) => ({
    pr:
      branch && branch !== "outdated-host"
        ? { state: "open", url: "https://github.com/o/r/pull/7", number: 7, title: "PR" }
        : null,
    // A branch on a Host without the pull request service.
    unsupported: branch === "outdated-host",
  }),
}));
vi.mock("./GitPullRequestSection", () => ({
  GitPullRequestSection: (props: { onFocus?: () => void }) =>
    createElement("section", {
      "data-section": "pullRequest",
      "data-opens-panel": props.onFocus ? "" : undefined,
      onClick: props.onFocus,
    }),
}));

vi.mock("./GitStashSection", () => ({
  GitStashSection: () => createElement("section", { "data-section": "stashes" }),
}));
vi.mock("./GitHistoryGraph", () => ({
  GRAPH_PANEL_DEFAULT: 240,
  GRAPH_PANEL_MIN: 120,
  loadGraphPanelHeight: () => 240,
  saveGraphPanelHeight: vi.fn(),
  GraphResizeSash: () => null,
  GitHistoryGraph: (props: { expanded: boolean; onToggleExpanded: () => void }) =>
    createElement(
      "button",
      { "data-section": "graph", "aria-expanded": props.expanded, onClick: props.onToggleExpanded },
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

const sections = () =>
  [...host.querySelectorAll("[data-section]")].map((node) => node.getAttribute("data-section"));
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

it("hides and restores a section from the panel's context menu and remembers the choice", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect(sections()).toEqual(["stashes", "graph"]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(sections()).toEqual(["stashes"]);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem("bycoda.gitPanelSections")!)).toEqual({
    stashes: true,
    pullRequest: true,
    graph: false,
  });
  await rightClick(host.querySelector("header")!);
  await pick("Stashes");
  expect(sections()).toEqual([]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(sections()).toEqual(["graph"]);
});

it("lets the pull request section be hidden like the others and shows a header even without an open PR", async () => {
  const onCreatePr = vi.fn();
  await act(async () =>
    root.render(
      createElement(Panel, {
        pullRequestBranch: "outdated-no-pr",
        hasRemote: false,
        canCreatePr: true,
        onCreatePr,
      }),
    ),
  );
  // Always visible when enabled, matching Stashes and Graph.
  expect(host.querySelector("[data-git-pull-request-empty]")).not.toBeNull();
  const createButton = host.querySelector<HTMLButtonElement>('button[aria-label="Create PR"]')!;
  expect(createButton).not.toBeNull();
  await act(async () => createButton.click());
  expect(onCreatePr).toHaveBeenCalledOnce();
  // Expanding the collapsed header explains why no PR is shown.
  const toggle = host.querySelector<HTMLButtonElement>(
    "[data-git-pull-request-empty] button[aria-expanded]",
  )!;
  await act(async () => toggle.click());
  expect(host.textContent).toContain("No remote");

  await rightClick(host.querySelector("header")!);
  await pick("Pull request");
  expect(JSON.parse(localStorage.getItem("bycoda.gitPanelSections")!)).toMatchObject({
    pullRequest: false,
  });
  expect(host.querySelector("[data-git-pull-request]")).toBeNull();
});

it("shows the chosen overview repository's open pull request from its own branch", async () => {
  const repositories = { value: "", onChange: vi.fn(), options: [{ value: "", label: "Auto" }] };
  diffIndex.current = { repository: true, files: [], branch: "feat/x", remote: "origin/feat/x" };
  await act(async () => root.render(createElement(Panel, { repositories })));
  expect(sections()).toEqual(["stashes", "pullRequest", "graph"]);
  diffIndex.current = { repository: true, files: [], branch: "feat/x", remote: null };
  await act(async () => root.render(createElement(Panel, { repositories: { ...repositories } })));
  expect(sections()).toEqual(["stashes", "graph"]);
});

it("opens the pull request in the app's panel where the shell provides one", async () => {
  const repositories = { value: "", onChange: vi.fn(), options: [{ value: "", label: "Auto" }] };
  diffIndex.current = { repository: true, files: [], branch: "feat/x", remote: "origin/feat/x" };
  await act(async () => root.render(createElement(Panel, { repositories })));
  const section = () => host.querySelector<HTMLElement>('[data-section="pullRequest"]')!;
  expect(section().hasAttribute("data-opens-panel")).toBe(false);
  const open = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        PullRequestOpenContext.Provider,
        { value: open },
        createElement(Panel, { repositories }),
      ),
    ),
  );
  await act(async () => section().click());
  expect(open).toHaveBeenCalledExactlyOnceWith("https://github.com/o/r/pull/7");
});

it("puts one update hint where the pull request was when the Host lacks the service", async () => {
  const repositories = { value: "", onChange: vi.fn(), options: [{ value: "", label: "Auto" }] };
  diffIndex.current = { repository: true, files: [], branch: "outdated-host", remote: "origin" };
  await act(async () => root.render(createElement(Panel, { repositories })));
  expect(sections()).toEqual(["stashes", "graph"]);
  expect(host.querySelectorAll("[data-git-pr-unsupported]")).toHaveLength(1);
  expect(host.textContent).toContain("Update bycoda Host to see pull requests.");
});

it("offers Auto Fetch beside the section choices", async () => {
  await act(async () => root.render(createElement(Panel)));
  await rightClick(host.querySelector("header")!);
  await pick("Auto Fetch");
  expect(toggleAutoFetch).toHaveBeenCalledTimes(1);
});

it("leaves text fields and rows with their own menus alone", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect((await rightClick(host.querySelector("textarea")!)).defaultPrevented).toBe(false);
  const claimed = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  claimed.preventDefault();
  await act(async () => host.querySelector("header")!.dispatchEvent(claimed));
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("offers a standalone repository selector only when Stashes is shown without Graph", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect(host.querySelector("select")).toBeNull();
  const onChange = vi.fn();
  const repositories = {
    value: "",
    onChange,
    options: [
      { value: "", label: "Auto · api" },
      { value: "/mobile", label: "mobile" },
    ],
  };
  await act(async () => root.render(createElement(Panel, { repositories })));
  expect(host.querySelector("select")).toBeNull();
  await act(async () => saveGitPanelSection("graph", false));
  const select = host.querySelector("select")!;
  expect(select).not.toBeNull();
  await act(async () => {
    select.value = "/mobile";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith("/mobile");
  await act(async () => {
    saveGitPanelSection("stashes", false);
    root.render(createElement(Panel, { repositories }));
  });
  expect(host.querySelector("select")).toBeNull();
});
