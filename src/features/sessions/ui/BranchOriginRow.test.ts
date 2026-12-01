// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BranchOriginRow } from "./BranchOriginRow";
import { TranscriptBranchContext } from "./transcriptBranchContext";

afterEach(() => vi.unstubAllGlobals());

it("links a second opinion back to the reply it reviews", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const openSource = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const origin = {
    sessionId: "host-chat",
    blockId: "reply",
    title: "Shop search",
    kind: "secondOpinion" as const,
  };
  await act(async () =>
    root.render(
      createElement(
        TranscriptBranchContext.Provider,
        { value: { blockedReason: () => undefined, branch: vi.fn(), openSource } },
        createElement(BranchOriginRow, { origin }),
      ),
    ),
  );
  const link = container.querySelector("button")!;
  expect(link.textContent).toBe("Second opinion on Shop search");
  await act(async () => link.click());
  expect(openSource).toHaveBeenCalledExactlyOnceWith("host-chat", "reply");
  await act(async () => root.unmount());
});
