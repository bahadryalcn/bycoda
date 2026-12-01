// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import { newSession } from "../../../features/sessions/model/session";
import { useBranchSession } from "./useBranchSession";

let close: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

it("opens the window's own tab for a source that a handoff names by its Host id", async () => {
  const source = newSession("claude", "/shop");
  rememberRemoteSession(source.id, "host-chat");
  rememberRemoteSession("closed-tab", "host-closed");
  const openSession = vi.fn();
  let api!: ReturnType<typeof useBranchSession>;
  function Probe() {
    api = useBranchSession({
      sessionsRef: { current: [source] },
      setSessions: vi.fn(),
      setActiveTabId: vi.fn(),
      setProjectTerminalFocused: vi.fn(),
      setComposerFocused: vi.fn(),
      appendTab: vi.fn(),
      openSession,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  close = () => act(async () => root.unmount());

  api.onOpenBranchSource("host-chat");
  api.onOpenBranchSource("host-closed");
  api.onOpenBranchSource("host-only");
  expect(openSession.mock.calls).toEqual([[source.id], ["closed-tab"], ["host-only"]]);
});
