// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { useTabActivation, type TabActivation } from "./useTabActivation";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps tabs array and split layout identity unchanged when activateTab changes nothing on the tab", async () => {
  const splitTab: WorkspaceTab = {
    ...newTab("s1"),
    layout: {
      type: "split",
      id: "split-1",
      dir: "right",
      sizes: [0.5, 0.5],
      children: [
        { type: "leaf", id: "s1", tabIds: ["s1", "s2"] },
        { type: "leaf", id: "s3" },
      ],
    },
    focusedId: "s1",
    diffFocused: false,
  };
  let tabs: WorkspaceTab[] = [splitTab, newTab("s4")];
  const initialTabs = tabs;
  const sessions: Session[] = [
    { ...newSession("codex", "/repo"), id: "s1" },
    { ...newSession("codex", "/repo"), id: "s2" },
    { ...newSession("codex", "/repo"), id: "s3" },
    { ...newSession("codex", "/repo"), id: "s4" },
  ];
  const tabsRef = { current: tabs };
  const sessionsRef = { current: sessions };
  const activeTabIdRef = { current: tabs[1].id };
  const projectCwdRef = { current: "/repo" };
  let api!: TabActivation;

  function Harness() {
    api = useTabActivation({
      projectCwdRef,
      setProjectCwd: vi.fn(),
      setRecents: vi.fn(),
      tabsRef,
      sessionsRef,
      activeTabIdRef,
      setActiveTabIdState: vi.fn(),
      setActiveTabId: vi.fn(),
      setTabs: (update) => {
        tabs = typeof update === "function" ? update(tabs) : update;
        tabsRef.current = tabs;
      },
      setComposerFocused: vi.fn(),
      projectOfTab: () => undefined,
    });
    return null;
  }

  await act(async () => root.render(createElement(Harness)));

  // Activating the split tab on its already-focused pane keeps tabs and layout intact.
  api.activateTab(splitTab.id);
  expect(tabs).toBe(initialTabs);
  expect(tabs[0]).toBe(splitTab);
  expect(tabs[0].layout).toBe(splitTab.layout);

  // Activating a different pane in the local tab group updates only when needed.
  api.activateTab(splitTab.id, "s2");
  expect(tabs).not.toBe(initialTabs);
  expect(tabs[0].focusedId).toBe("s2");
  expect(tabs[0].layout).not.toBe(splitTab.layout);
});
