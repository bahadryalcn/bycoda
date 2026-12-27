// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { SCHEME_CHANGE_EVENT } from "../../settings/model/appearance";
import { createTerminalTheme, mayChangePalette, terminalColors } from "./terminalTheme";

function record(attributeName: string, oldValue: string | null, current: string) {
  const target = document.createElement("div");
  target.setAttribute("style", current);
  return { attributeName, oldValue, target } as unknown as MutationRecord;
}

it("ignores a panel drag that only resizes an ancestor", () => {
  expect(
    mayChangePalette(
      record(
        "style",
        "grid-template-rows: minmax(0, 1fr) 280px; --tint: red;",
        "grid-template-rows: minmax(0, 1fr) 312px; --tint: red;",
      ),
    ),
  ).toBe(false);
  expect(mayChangePalette(record("style", "", "cursor: row-resize; user-select: none;"))).toBe(
    false,
  );
});

it("re-probes when a color, a custom property or a class changes", () => {
  expect(mayChangePalette(record("style", "height: 10px", "height: 10px; opacity: 0.5"))).toBe(
    true,
  );
  expect(mayChangePalette(record("style", "--tint: red", "--tint: blue"))).toBe(true);
  expect(mayChangePalette(record("class", "dark", ""))).toBe(true);
});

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
