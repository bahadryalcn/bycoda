// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Session } from "../../../features/sessions/model/session";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import { useTitleTabActions, type TitleTabActionsDeps } from "./useTitleTabActions";

const confirm = vi.hoisted(() => ({ confirmSessionDelete: vi.fn() }));
vi.mock("../../../features/sessions/model/confirmSessionDelete", () => confirm);

function mount(deps: TitleTabActionsDeps) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let actions!: ReturnType<typeof useTitleTabActions>;
  function Probe() {
    actions = useTitleTabActions(deps);
    return null;
  }
  act(() => root.render(createElement(Probe)));
  return { actions: () => actions, unmount: () => act(() => root.unmount()) };
}

it("asks before deleting the only conversation of a tab", async () => {
  const onDeleteHistorySession = vi.fn();
  const tab = { id: "tab", layout: { type: "leaf", id: "one" } } as unknown as WorkspaceTab;
  const { actions, unmount } = mount({
    tabsRef: { current: [tab] },
    sessionsRef: { current: [{ id: "one", title: "Fix bug" } as Session] },
    onArchiveHistorySessions: vi.fn(),
    onDeleteHistorySession,
    onDeleteHistorySessions: vi.fn(),
  });
  try {
    confirm.confirmSessionDelete.mockResolvedValueOnce(false);
    await act(async () => actions().onDeleteTitleTab("tab"));
    expect(confirm.confirmSessionDelete).toHaveBeenCalledWith({ count: 1, title: "Fix bug" });
    expect(onDeleteHistorySession).not.toHaveBeenCalled();

    confirm.confirmSessionDelete.mockResolvedValueOnce(true);
    await act(async () => actions().onDeleteTitleTab("tab"));
    expect(onDeleteHistorySession).toHaveBeenCalledWith("one");
  } finally {
    unmount();
    vi.unstubAllGlobals();
  }
});

it("reports a failed delete instead of leaving an unhandled rejection", async () => {
  const failure = new Error("Host offline");
  const onDeleteHistorySession = vi.fn().mockRejectedValue(failure);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const tab = { id: "tab", layout: { type: "leaf", id: "one" } } as unknown as WorkspaceTab;
  const { actions, unmount } = mount({
    tabsRef: { current: [tab] },
    sessionsRef: { current: [{ id: "one", title: "Fix bug" } as Session] },
    onArchiveHistorySessions: vi.fn(),
    onDeleteHistorySession,
    onDeleteHistorySessions: vi.fn(),
  });
  try {
    confirm.confirmSessionDelete.mockResolvedValueOnce(true);
    await act(async () => actions().onDeleteTitleTab("tab"));
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith("Deleting the conversation failed", failure),
    );
  } finally {
    unmount();
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});
