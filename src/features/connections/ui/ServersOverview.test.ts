// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ServersOverview } from "./ServersOverview";
it("selects the same filter from tiles and segments and clears a selected tile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div"),
    root = createRoot(node),
    onChange = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ServersOverview, {
          counts: { online: 2, unreachable: 1, ssh: 1, running: undefined },
          filter: "online",
          onChange,
        }),
      ),
    );
    expect(node.textContent).toContain("Unavailable");
    const buttons = node.querySelectorAll("button");
    await act(async () => buttons[1].click());
    expect(onChange).toHaveBeenCalledWith("all");
    await act(async () => buttons[3].click());
    expect(onChange).toHaveBeenLastCalledWith("running");
    expect(node.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      "Online",
    );
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
