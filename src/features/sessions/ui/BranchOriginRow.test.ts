// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ORIGIN_PLACE_NOTES, type OriginPlace } from "../model/originPlace";
import { BranchOriginRow } from "./BranchOriginRow";
import { TranscriptBranchContext } from "./transcriptBranchContext";

afterEach(() => vi.unstubAllGlobals());

it.each(Object.entries(ORIGIN_PLACE_NOTES) as [OriginPlace, string][])(
  "says when the files can differ from the source's: %s",
  async (place, note) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    const origin = { sessionId: "host-chat", blockId: "reply", title: "Shop search" };
    const render = (value: typeof origin & { place?: OriginPlace }) =>
      act(async () => root.render(createElement(BranchOriginRow, { origin: value })));
    await render({ ...origin, place });
    expect(container.querySelector("p")?.textContent).toBe(note);
    await render(origin);
    expect(container.textContent).toBe("Branched from Shop search");
    await act(async () => root.unmount());
  },
);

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
