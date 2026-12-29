// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FontPicker } from "./FontPicker";

const state = vi.hoisted(() => ({ locale: "en", close: vi.fn() }));
vi.mock("../../../../../shared/i18n", () => ({
  useLocale: () => state.locale,
  t: (key: string) => `${state.locale}:${key}`,
  useT: () => (key: string) => `${state.locale}:${key}`,
}));
vi.mock("../../../model/installedFonts", () => ({
  useInstalledFonts: () => ({
    status: "ready",
    all: ["Cascadia Code", "Segoe UI"],
    monospace: ["Cascadia Code"],
  }),
}));
vi.mock("../../../../../shared/ui/SearchableSelect", () => ({
  SearchableSelect: ({
    options,
    footer,
  }: {
    options: { value: string; label: string; group?: string }[];
    footer?: (menu: { close: () => void }) => unknown;
  }) =>
    createElement(
      "div",
      null,
      JSON.stringify(options),
      typeof footer === "function" ? (footer({ close: state.close }) as React.ReactNode) : null,
    ),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  state.locale = "en";
  state.close.mockReset();
});

const rows = () =>
  JSON.parse(host.firstElementChild!.firstChild!.textContent!) as {
    value: string;
    group?: string;
  }[];

it("offers the system default, built-in fonts, then installed fonts, in the current language", () => {
  const render = () =>
    root.render(
      createElement(FontPicker, { label: "Interface font", value: "System", onChange: vi.fn() }),
    );
  act(render);
  expect(rows().map((row) => row.value)).toEqual([
    "System",
    "Inter",
    "Geist",
    "DM Sans",
    "Plus Jakarta Sans",
    "Cascadia Code",
    "Segoe UI",
  ]);
  expect(host.textContent).toContain("en:System default");
  expect(host.textContent).toContain("en:Built-in");
  state.locale = "tr";
  act(render);
  expect(host.textContent).toContain("tr:System default");
  expect(host.textContent).toContain("tr:Built-in");
  expect(host.textContent).toContain("tr:Installed");
});

it("lists only fixed-pitch fonts for code and keeps a saved font that is not installed", () => {
  act(() =>
    root.render(
      createElement(FontPicker, {
        label: "Code font",
        value: "Berkeley Mono",
        monospace: true,
        onChange: vi.fn(),
      }),
    ),
  );
  expect(rows()).toEqual([
    expect.objectContaining({ value: "System" }),
    expect.objectContaining({ value: "JetBrains Mono", group: "en:Built-in" }),
    expect.objectContaining({ value: "Geist Mono", group: "en:Built-in" }),
    expect.objectContaining({ value: "Fira Code", group: "en:Built-in" }),
    expect.objectContaining({ value: "Source Code Pro", group: "en:Built-in" }),
    expect.objectContaining({ value: "Cascadia Code", group: "en:Installed" }),
    expect.objectContaining({ value: "Berkeley Mono", group: "en:Custom" }),
  ]);
  // Disabled with a reason: it stays focusable so keyboard users reach the explanation.
  expect(host.querySelector("button")!.getAttribute("aria-disabled")).toBe("true");
});

it("replaces the system default with the leading choice", () => {
  act(() =>
    root.render(
      createElement(FontPicker, {
        label: "Terminal font",
        value: "__same",
        monospace: true,
        leading: { value: "__same", label: "Same as code font" },
        onChange: vi.fn(),
      }),
    ),
  );
  expect(rows().map((row) => row.value)).toEqual([
    "__same",
    "JetBrains Mono",
    "Geist Mono",
    "Fira Code",
    "Source Code Pro",
    "Cascadia Code",
  ]);
});

it("ignores IME composition Enter and keyCode 229 in the custom font input, then applies on ordinary Enter", () => {
  const onChange = vi.fn();
  act(() => {
    root.render(createElement(FontPicker, { label: "Interface font", value: "System", onChange }));
  });
  const input = host.querySelector<HTMLInputElement>("input")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, "Noto Sans CJK");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const composingEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    input.dispatchEvent(composingEnter);
  });
  expect(composingEnter.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(state.close).not.toHaveBeenCalled();

  const keyCode229 = new KeyboardEvent("keydown", {
    key: "Enter",
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    input.dispatchEvent(keyCode229);
  });
  expect(keyCode229.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(state.close).not.toHaveBeenCalled();

  const plainEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    input.dispatchEvent(plainEnter);
  });
  expect(plainEnter.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenCalledExactlyOnceWith("Noto Sans CJK");
  expect(state.close).toHaveBeenCalledOnce();
});
