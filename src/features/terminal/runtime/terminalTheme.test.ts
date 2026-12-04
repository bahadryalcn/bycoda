// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { SCHEME_CHANGE_EVENT } from "../../settings/model/appearance";
import { createTerminalTheme, terminalColors } from "./terminalTheme";

afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.body.replaceChildren();
});

it("probes colors again only when a palette input changed", () => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  const scope = document.createElement("div");
  document.body.append(scope);
  const probes = vi.spyOn(scope, "appendChild");
  const theme = createTerminalTheme({
    term: { options: {} } as unknown as Terminal,
    outer: scope,
    canRender: () => true,
    onSearchDecorations: () => undefined,
  });
  const change = () => window.dispatchEvent(new CustomEvent(SCHEME_CHANGE_EVENT));
  try {
    change();
    expect(probes).toHaveBeenCalled();
    probes.mockClear();
    change();
    expect(probes).not.toHaveBeenCalled();
    scope.style.setProperty("--terminal-text", "rgb(1, 2, 3)");
    change();
    expect(probes).toHaveBeenCalled();
  } finally {
    theme.dispose();
    vi.restoreAllMocks();
  }
});

it("keeps the cursor visible when the pointer-mode focus ring is transparent", () => {
  // arc.css draws no focus ring until keyboard input; the cursor must not inherit that.
  document.documentElement.style.setProperty("--ui-focus-ring-color", "transparent");
  document.documentElement.style.setProperty("--terminal-text", "rgb(20, 30, 40)");
  const scope = document.createElement("div");
  document.body.append(scope);

  const { theme } = terminalColors(false, scope);

  expect(theme.cursor).toBe("rgb(20, 30, 40)");
  expect(theme.cursor).toBe(theme.foreground);
});
