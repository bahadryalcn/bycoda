// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SprintBoardController } from "../model/sprintClient";
import { SprintHostBar } from "./SprintHostBar";
import { button } from "./tasksViewTestKit";

it("offers to synchronize the sprint machines now when a sync failed", async () => {
  const refresh = vi.fn(async () => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(SprintHostBar, {
        board: { syncErrors: ["MacBook: offline"], refresh, loading: false },
        error: null,
      } as unknown as { board: SprintBoardController; error: null }),
    ),
  );
  await act(async () => button(container, "Sync now")!.click());
  expect(refresh).toHaveBeenCalledWith(true);
  act(() => root.unmount());
  container.remove();
});
