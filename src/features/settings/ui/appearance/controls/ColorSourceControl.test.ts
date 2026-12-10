// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ColorSourceControl, type ColorSourceControlProps } from "./ColorSourceControl";

type Source = "auto" | "theme" | "custom";

const pickerChange = vi.hoisted(() => ({ current: null as ((hex: string) => void) | null }));
vi.mock("../../../../../shared/ui/ColorPickerPopover", () => ({
  ColorPickerPopover: ({ onChange }: { onChange: (hex: string) => void }) => {
    pickerChange.current = onChange;
    return createElement("div", { "data-testid": "picker" });
  },
}));
vi.mock("../../../../../shared/ui/Popover", () => ({
  Popover: ({ children, onDismiss }: { children: unknown; onDismiss: () => void }) =>
    createElement(
      "div",
      { "data-testid": "popover" },
      children as never,
      createElement("button", { type: "button", "data-testid": "dismiss", onClick: onDismiss }),
    ),
}));

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);

function render(props: Partial<ColorSourceControlProps<Source>> = {}) {
  act(() =>
    root.render(
      createElement(ColorSourceControl<Source>, {
        label: "Working color",
        value: "auto",
        options: [
          { value: "auto", label: "Automatic" },
          { value: "theme", label: "Theme" },
          { value: "custom", label: "Custom" },
        ],
        onChange: () => {},
        customColor: "#112233",
        customLabel: "Custom color",
        onCustomColorChange: () => {},
        ...props,
      }),
    ),
  );
}

const swatch = () => container.querySelector<HTMLButtonElement>('[aria-label="Custom color"]');
const option = (name: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find(
    (element) => element.textContent === name,
  )!;

afterEach(() => {
  act(() => root.render(null));
  pickerChange.current = null;
});

it("shows the swatch only for the custom source, in the displayed ink", () => {
  render();
  expect(swatch()).toBeNull();
  render({ value: "custom", displayColor: "#445566" });
  const dot = swatch()!.querySelector<HTMLElement>("span[style]")!;
  expect(dot.style.getPropertyValue("--surface-user-color")).toBe("#445566");
  render({ value: "custom" });
  expect(
    swatch()!
      .querySelector<HTMLElement>("span[style]")!
      .style.getPropertyValue("--surface-user-color"),
  ).toBe("#112233");
});

it("opens the picker when the custom source is chosen and stores each change", () => {
  const onChange = vi.fn();
  const onCustomColorChange = vi.fn();
  render({ onChange, onCustomColorChange });
  act(() => option("Custom").click());
  expect(onChange).toHaveBeenCalledWith("custom");
  render({ value: "custom", onChange, onCustomColorChange });
  expect(container.querySelector('[data-testid="picker"]')).not.toBeNull();
  act(() => pickerChange.current!("#abcdef"));
  expect(onCustomColorChange).toHaveBeenCalledWith("#abcdef");
});

it("previews while the picker is open and stores the last colour once on close", () => {
  const onCustomColorChange = vi.fn();
  const onCustomColorPreview = vi.fn();
  render({ value: "custom", onCustomColorChange, onCustomColorPreview });
  act(() => swatch()!.click());
  act(() => pickerChange.current!("#000001"));
  act(() => pickerChange.current!("#000002"));
  expect(onCustomColorPreview).toHaveBeenLastCalledWith("#000002");
  expect(onCustomColorChange).not.toHaveBeenCalled();
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="dismiss"]')!.click());
  expect(onCustomColorChange).toHaveBeenCalledOnce();
  expect(onCustomColorChange).toHaveBeenCalledWith("#000002");
  expect(container.querySelector('[data-testid="picker"]')).toBeNull();
});

it("stores a previewed colour when the control unmounts with the picker open", () => {
  const onCustomColorChange = vi.fn();
  render({ value: "custom", onCustomColorChange, onCustomColorPreview: () => {} });
  act(() => swatch()!.click());
  act(() => pickerChange.current!("#000003"));
  act(() => root.render(null));
  expect(onCustomColorChange).toHaveBeenCalledWith("#000003");
});
