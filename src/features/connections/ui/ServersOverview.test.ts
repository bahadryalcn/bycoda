// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ServersOverview } from "./ServersOverview";
it("carries known counts in one filter and returns to all servers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div"),
    root = createRoot(node),
    onChange = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ServersOverview, {
          counts: { all: 3, online: 2, unreachable: 0, ssh: 1, running: undefined },
          filter: "online",
          onChange,
        }),
      ),
    );
    const radios = [...node.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios).toHaveLength(5);
    const option = (label: string) =>
      radios.find((radio) => radio.textContent?.startsWith(label)) as HTMLElement;
    expect(option("Online").getAttribute("aria-checked")).toBe("true");
    expect(option("Online").textContent).toContain("2");
    // Zero and unknown counts show no number, and the filter stays available.
    expect(option("Unreachable").textContent).not.toMatch(/\d/);
    expect(option("Forwards").textContent).not.toMatch(/\d/);
    await act(async () => option("Forwards").click());
    expect(onChange).toHaveBeenLastCalledWith("running");
    await act(async () => option("All").click());
    expect(onChange).toHaveBeenLastCalledWith("all");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
