// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { leafIds, newTab, splitPane } from "../../../features/workspace/model/layout";
import { useClearTabSession, type ClearTabSessionDeps } from "./useClearTabSession";

const unsent = vi.hoisted(() => ({
  ask: undefined as (() => boolean) | undefined,
}));
vi.mock("../helpers/unsentClose", () => ({
  // The owner answers later: the test calls what would run then.
  closeUnlessUnsent: (_ids: string[], close: () => boolean) => {
    unsent.ask = close;
  },
}));
vi.mock("../helpers/tabHelpers", () => ({ isBlankWorkspaceTab: () => false }));
vi.mock("../helpers/appHelpers", () => ({ confirmDiscardUnsaved: vi.fn() }));

let root: Root;
let deps: ClearTabSessionDeps;
let clear: (id: string) => void;
function Harness() {
  clear = useClearTabSession(deps).onClearTabSession;
  return null;
}
const render = () => act(async () => root.render(createElement(Harness)));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const session = newSession("codex", "/shop");
  deps = {
    tabs: [{ ...newTab(session.id), id: "tab" }],
    tabWorkspace: () => undefined,
    windowTransferPendingRef: { current: false },
    movingTabIds: { current: new Set() },
    sessionsRef: { current: [session] },
    dirtyFilesRef: { current: new Set() },
    rememberRemoteSession: vi.fn(),
    rememberRemotePendingWorktree: vi.fn(),
    refreshHistory: vi.fn(async () => undefined),
    sidebarCwd: "/shop",
    setSessions: vi.fn(),
    setDirtyFiles: vi.fn(),
    setTabs: (update) => {
      deps.tabs = typeof update === "function" ? update(deps.tabs) : update;
    },
    setComposerFocused: vi.fn(),
  };
  root = createRoot(document.createElement("div"));
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("replaces the conversation once the owner has answered", () => {
  const [old] = leafIds(deps.tabs[0].layout);
  clear("tab");
  expect(leafIds(deps.tabs[0].layout)).toEqual([old]);
  expect(unsent.ask!()).toBe(true);
  expect(leafIds(deps.tabs[0].layout)).not.toContain(old);
  expect(deps.rememberRemoteSession).toHaveBeenCalledExactlyOnceWith(old);
});

it("closes nothing when the tab changed, moved or got unsaved files during the question", async () => {
  const [tab] = deps.tabs;
  const [pane] = leafIds(tab.layout);
  clear("tab");
  deps.movingTabIds.current.add("tab");
  expect(unsent.ask!()).toBe(false);
  deps.movingTabIds.current.clear();

  const file = { id: "new", path: "/shop/new", cwd: "/shop" };
  deps.tabs = [{ ...tab, editorPanes: [{ id: "editor", files: [file], activeFileId: "new" }] }];
  deps.dirtyFilesRef.current.add("new");
  await render();
  expect(unsent.ask!()).toBe(false);

  deps.tabs = [{ ...tab, layout: splitPane(tab.layout, pane, "right", "second") }];
  await render();
  expect(unsent.ask!()).toBe(false);
  expect(deps.rememberRemoteSession).not.toHaveBeenCalled();
});
