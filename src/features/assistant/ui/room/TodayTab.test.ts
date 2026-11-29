// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TodayTab } from "./TodayTab";
import type { AssistantSnapshot } from "../../../../shared/model/host-contracts/assistant";

const room = vi.hoisted(() => ({
  setView: vi.fn(),
  canSeeProject: () => true,
}));
const board = vi.hoisted(() => vi.fn());
vi.mock("./assistantRoomContext", () => ({ useAssistantRoom: () => room }));
vi.mock("./TodayNotes", () => ({ TodayNotes: () => null }));
vi.mock("../../../tasks/public/workBoard", () => ({ openWorkBoardAt: board }));

it.each(["Working", "Done today", "Waiting for you"])(
  "opens the assistant's work on the Work board from %s",
  async (caption) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          createElement(TodayTab, {
            snapshot: { jobs: [], activity: [] } as unknown as AssistantSnapshot,
          }),
        ),
      );
      const tile = [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes(caption),
      )!;
      await act(async () => tile.click());
      expect(board).toHaveBeenCalledExactlyOnceWith({ source: "assistant" });
      expect(room.setView).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);
