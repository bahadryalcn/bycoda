// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadAutoFetch, saveAutoFetch, subscribeAutoFetch } from "../model/autoFetch";
import { saveGitPanelSection, saveGitPanelSectionOpen } from "../model/panelSections";

const stashes = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("../hooks/useGitResource", () => ({
  useGitResource: () => ({ data: stashes.current, error: null }),
}));
vi.mock("../../connections/public/remoteCapabilities", () => ({
  GIT_ACTIONS: "git.actions",
  useRemoteSupports: () => true,
}));
vi.mock("../hooks/usePrStatus", () => ({
  usePrStatus: (_cwd: string, branch: string | undefined) => ({
    pr:
      branch && !["outdated-host", "no-pr"].includes(branch)
        ? { state: "open", url: "https://github.com/o/r/pull/7", number: 7, title: "PR" }
        : null,
    unsupported: branch === "outdated-host",
  }),
}));
vi.mock("./GitPullRequestSection", () => ({
  GitPullRequestSection: (props: { onFocus?: () => void }) =>
    createElement("section", { "data-section": "pullRequest", onClick: props.onFocus }),
}));
vi.mock("./GitStashSection", () => ({
  GitStashSection: () => createElement("section", { "data-section": "stashes" }),
}));
vi.mock("./GitHistoryGraph", () => ({
  loadGraphPanelHeight: () => 240,
  saveGraphPanelHeight: () => {},
  GraphResizeSash: () => createElement("hr"),
  GitHistoryGraph: (props: { expanded: boolean; onToggleExpanded: () => void }) =>
    createElement("button", { "aria-expanded": props.expanded, onClick: props.onToggleExpanded }),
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

function Panel({ branch = "feat/x", remote = "origin" }: { branch?: string; remote?: string }) {
  const preferences = usePanelPreferencesMenu({
    autoFetch: false,
    canFetch: true,
    onToggleAutoFetch: toggleAutoFetch,
  });
  return createElement(
    "div",
    { onContextMenu: preferences.onContextMenu },
    preferences.menu,
    createElement("header", null, "api"),
    createElement("textarea"),
    createElement(GitPanelSections, {
      cwd: "/repo",
      index: { branch, remote, upstream: null, ahead: 0, aheadOfDefault: 0 },
      enabled: true,
      hasChanges: true,
      onOpenCommit: vi.fn(),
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
  for (const section of ["stashes", "pullRequest", "graph"] as const)
    saveGitPanelSection(section, true);
  saveGitPanelSectionOpen("graph", true);
  toggleAutoFetch.mockClear();
  stashes.current = [{ sha: "a", index: 0, message: "WIP", timestamp: 0 }];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows the pull request, graph and stashes in place, and hides them from the context menu", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect(sections()).toEqual(["pullRequest", "graph", "stashes"]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(sections()).toEqual(["pullRequest", "stashes"]);
  expect(JSON.parse(localStorage.getItem("bycoda.gitPanelSections")!).graph).toBe(false);
  await rightClick(host.querySelector("header")!);
  await pick("Pull request");
  await rightClick(host.querySelector("header")!);
  await pick("Stashes");
  expect(sections()).toEqual([]);
  await rightClick(host.querySelector("header")!);
  await pick("Graph");
  expect(sections()).toEqual(["graph"]);
});

it("leaves out a section with nothing to show", async () => {
  stashes.current = [];
  await act(async () => root.render(createElement(Panel, { branch: "no-pr" })));
  expect(sections()).toEqual(["graph"]);
  await act(async () => root.render(createElement(Panel, { remote: "" })));
  expect(sections()).toEqual(["graph"]);
});

it("remembers a collapsed graph after the panel is opened again", async () => {
  const graph = () => host.querySelector<HTMLButtonElement>('[data-section="graph"] button')!;
  await act(async () => root.render(createElement(Panel)));
  expect(graph().getAttribute("aria-expanded")).toBe("true");
  await act(async () => graph().click());
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(createElement(Panel)));
  expect(graph().getAttribute("aria-expanded")).toBe("false");
});

it("opens the pull request in the app panel", async () => {
  const open = vi.fn();
  await act(async () =>
    root.render(
      createElement(PullRequestOpenContext.Provider, { value: open }, createElement(Panel)),
    ),
  );
  await act(async () => host.querySelector<HTMLElement>('[data-section="pullRequest"]')!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("https://github.com/o/r/pull/7");
});

it("puts one update hint in place when the Host lacks the pull request service", async () => {
  await act(async () => root.render(createElement(Panel, { branch: "outdated-host" })));
  expect(host.querySelectorAll("[data-git-pr-unsupported]")).toHaveLength(1);
  expect(host.textContent).toContain("Update bycoda to see pull requests.");
});

it("offers Auto Fetch beside the section choices and leaves text fields alone", async () => {
  await act(async () => root.render(createElement(Panel)));
  expect((await rightClick(host.querySelector("textarea")!)).defaultPrevented).toBe(false);
  await rightClick(host.querySelector("header")!);
  await pick("Auto Fetch");
  expect(toggleAutoFetch).toHaveBeenCalledTimes(1);
});
