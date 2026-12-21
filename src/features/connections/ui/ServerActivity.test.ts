// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ServerActivity } from "./ServerActivity";
import { bookmarkServerActivity } from "../model/serverInventory";
vi.mock("../model/serverInventory", () => ({ bookmarkServerActivity: vi.fn() }));
it("labels terminal launches and bookmarks only the chosen event", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div"),
    root = createRoot(node);
  try {
    await act(async () =>
      root.render(
        createElement(ServerActivity, {
          expanded: true,
          server: {
            id: "a",
            name: "Build",
            kind: "ssh",
            metadata: {
              tags: [],
              favorite: false,
              activity: [
                { kind: "terminal-opened", id: "launch", at: Date.now(), bookmarked: false },
              ],
            },
          },
        }),
      ),
    );
    const timeline = node.querySelector('[aria-label="Connection activity"]')!;
    expect(timeline.textContent).toContain("Terminal opened");
    await act(async () =>
      timeline.querySelector<HTMLButtonElement>('[aria-label="Bookmark"]')!.click(),
    );
    expect(bookmarkServerActivity).toHaveBeenCalledWith("a", "launch", true);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
