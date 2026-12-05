// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalProjectScopeBar } from "./GlobalProjectScopeBar";
import { useSessionJumpHints } from "./useSessionJumpHints";

vi.mock("../../features/projects/ui/useSessionProjectAppearance", () => ({
  SessionProjectIcon: ({ cwd }: { cwd: string }) =>
    createElement("span", { "data-project-icon": cwd }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("GlobalProjectScopeBar", () => {
  const projects = [
    { key: "/workspace/alpha", cwd: "/workspace/alpha", label: "alpha" },
    { key: "/workspace/beta", cwd: "/workspace/beta", label: "beta" },
  ];

  it("toggles project scopes, clears back to All projects, and exposes hidden active reveal", async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(GlobalProjectScopeBar, {
          projects,
          hasProjectless: true,
          scopedProjects: ["/workspace/alpha"],
          hiddenActiveProject: { key: "/workspace/beta", label: "beta" },
          onChange,
        }),
      ),
    );
    const bar = container.querySelector("[data-global-project-scope]")!;
    expect(bar.textContent).toContain("alpha");
    expect(bar.textContent).toContain("Include beta");

    const buttons = Array.from(bar.querySelectorAll("button"));
    const includeButton = buttons.find((button) => button.textContent?.includes("Include beta"))!;
    await act(async () => includeButton.click());
    expect(onChange).toHaveBeenCalledWith(["/workspace/alpha", "/workspace/beta"]);

    const clearButton = buttons.find(
      (button) => button.getAttribute("aria-label") === "All projects",
    )!;
    await act(async () => clearButton.click());
    expect(onChange).toHaveBeenCalledWith([]);
  });
});

describe("useSessionJumpHints", () => {
  it("reveals hints while Alt is held and jumps on Alt+1..9 without firing for Ctrl/Cmd", async () => {
    const onJump = vi.fn();
    function Probe({ enabled }: { enabled: boolean }) {
      const visible = useSessionJumpHints(enabled, onJump);
      return createElement("div", { "data-hints": visible ? "on" : "off" });
    }
    await act(async () => root.render(createElement(Probe, { enabled: true })));
    expect(container.querySelector("[data-hints]")?.getAttribute("data-hints")).toBe("off");

    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true })),
    );
    expect(container.querySelector("[data-hints]")?.getAttribute("data-hints")).toBe("on");

    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "3", code: "Digit3", altKey: true, cancelable: true }),
      ),
    );
    expect(onJump).toHaveBeenCalledWith(2);
    expect(container.querySelector("[data-hints]")?.getAttribute("data-hints")).toBe("off");

    // Cmd/Ctrl+2 stays reserved for workspace tabs and must not trigger jump hints.
    onJump.mockClear();
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "2", code: "Digit2", ctrlKey: true, altKey: true }),
      ),
    );
    expect(onJump).not.toHaveBeenCalled();
  });
});
