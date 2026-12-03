// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

import { ComposerNoticeStack } from "./ComposerNoticeStack";
import { ComposerNotices } from "./ComposerNotices";
import { recheckSessionFolderState } from "./recheckSessionFolderState";

vi.mock("./recheckSessionFolderState", () => ({
  recheckSessionFolderState: vi.fn(),
}));

it("caps stacked notices and scrolls them without unmounting any", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        ComposerNoticeStack,
        null,
        createElement("div", { role: "alert", key: "a" }, "one"),
        createElement("div", { role: "status", key: "b" }, "two"),
      ),
    ),
  );
  const stack = container.querySelector<HTMLElement>("[data-composer-notices]");
  expect(stack?.className).toContain("max-h-[max(4rem,min(40cqb,14rem))]");
  expect(stack?.className).toContain("overflow-y-auto");
  expect(stack?.querySelectorAll("[role=alert], [role=status]")).toHaveLength(2);
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("collapses an idle activity-dock-root to zero height and only reserves 2rem when a dock is visible", () => {
  const chatControlsCss = readFileSync(
    resolve(process.cwd(), "src/features/sessions/ui/chat-controls.css"),
    "utf8",
  );
  expect(chatControlsCss).toMatch(
    /\[data-composer-notices\] > \.activity-dock-root\s*\{[^}]*min-block-size:\s*0;/,
  );
  expect(chatControlsCss).toMatch(
    /\[data-composer-notices\] > \.activity-dock-root:has\(\[data-activity-dock\]\)\s*\{[^}]*min-block-size:\s*2rem;/,
  );
});

it("rechecks a blocked folder change with backoff and clears it when reconciled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const recheck = vi.mocked(recheckSessionFolderState);
  recheck.mockResolvedValueOnce("Still pending").mockResolvedValueOnce(null);
  const onRecovered = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(ComposerNotices, {
          guard: (run) => run(),
          sessionFolderError: "Still pending",
          sessionFolderMutationBlocked: true,
          onSessionFolderRecovered: onRecovered,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(recheck).toHaveBeenCalledOnce();
    expect(onRecovered).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(recheck).toHaveBeenCalledTimes(2);
    expect(onRecovered).toHaveBeenCalledExactlyOnceWith(null);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
