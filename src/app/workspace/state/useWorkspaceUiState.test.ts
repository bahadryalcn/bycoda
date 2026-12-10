// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveLastSessionsOpen } from "../../../features/settings/model/appearance";
import { useComposerRailState } from "./useWorkspaceUiState";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("useComposerRailState", () => {
  it("keeps lastSessionsOpen false in a detached window even when persisted true", () => {
    saveLastSessionsOpen(true);
    let captured: boolean | undefined;
    function Probe() {
      const state = useComposerRailState({
        windowTransfer: {
          tabs: [],
          activeTabId: "tab-1",
          sessions: [],
          projectCwd: "/project",
          dirtyFileIds: [],
        },
        resumed: null,
      });
      captured = state.lastSessionsOpen;
      return null;
    }
    act(() => root.render(createElement(Probe)));
    expect(captured).toBe(false);
  });

  it("restores persisted lastSessionsOpen in a main window", () => {
    saveLastSessionsOpen(true);
    let captured: boolean | undefined;
    function Probe() {
      const state = useComposerRailState({
        windowTransfer: null,
        resumed: null,
      });
      captured = state.lastSessionsOpen;
      return null;
    }
    act(() => root.render(createElement(Probe)));
    expect(captured).toBe(true);
  });
});
