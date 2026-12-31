// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WorkingIndicatorGroup } from "./WorkingIndicatorGroup";

type Stored = { color: string; customColor: string | null; style: string; strength: number };
const DEFAULT: Stored = { color: "auto", customColor: null, style: "pulse", strength: 100 };
const store = vi.hoisted(() => ({
  value: null as unknown as Stored,
  listeners: new Set<() => void>(),
}));
vi.mock("../../../model/workingIndicator", () => ({
  WORKING_INDICATOR_DEFAULT: { color: "auto", customColor: null, style: "pulse", strength: 100 },
  WORKING_INDICATOR_STRENGTH_MIN: 20,
  WORKING_INDICATOR_STRENGTH_MAX: 100,
  isWorkingIndicatorStyle: (value: unknown) => typeof value === "string",
  loadWorkingIndicator: () => store.value,
  saveWorkingIndicator: (next: Stored) => {
    store.value = next;
    for (const listener of store.listeners) listener();
    return true;
  },
  subscribeWorkingIndicator: (listener: () => void) => {
    store.listeners.add(listener);
    return () => store.listeners.delete(listener);
  },
}));
vi.mock("../../../model/settings", () => ({
  WORKING_MASCOT_DEFAULT: "follow-crew",
  loadWorkingMascot: () => "follow-crew",
  saveWorkingMascot: vi.fn(),
  subscribeWorkingMascot: () => () => {},
}));
vi.mock("../../../../../shared/ui/WorkingIndicator", () => ({ WorkingIndicator: () => null }));
vi.mock("../../../../../shared/ui/Select", () => ({ Select: () => null }));
vi.mock("./ColorSourceControl", () => ({
  ColorSourceControl: ({ label, disabled }: { label: string; disabled?: boolean }) =>
    createElement("div", { "aria-label": label, "data-disabled": disabled || undefined }),
}));
vi.mock("../../../../../shared/ui/RadioGroup", () => ({
  RadioGroup: ({
    options,
    value,
    disabled,
    onValueChange,
  }: {
    options: { value: string; content?: React.ReactNode }[];
    value: string;
    disabled?: boolean;
    onValueChange: (value: string) => void;
  }) =>
    createElement(
      "div",
      { role: "radiogroup" },
      options.map((option) =>
        createElement(
          "button",
          {
            key: option.value,
            role: "radio",
            "data-value": option.value,
            "aria-checked": option.value === value,
            disabled,
            onClick: () => onValueChange(option.value),
          },
          option.content,
        ),
      ),
    ),
}));
vi.mock("../../../../../shared/ui/settings", () => ({
  Group: ({ children }: { children: React.ReactNode }) => createElement("section", null, children),
  Row: ({
    children,
    id,
    dependsOn,
  }: {
    children: React.ReactNode;
    id?: string;
    dependsOn?: boolean;
  }) =>
    createElement(
      "div",
      { "data-setting-id": id, "data-disabled": dependsOn === false || undefined },
      children,
    ),
  Slider: () => null,
  Toggle: ({
    label,
    on,
    onChange,
  }: {
    label: string;
    on: boolean;
    onChange: (on: boolean) => void;
  }) =>
    createElement("button", {
      role: "switch",
      "aria-label": label,
      "aria-checked": on,
      onClick: () => onChange(!on),
    }),
}));

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

const render = (value: Partial<Stored> = {}) => {
  store.value = { ...DEFAULT, ...value };
  act(() => root.render(createElement(WorkingIndicatorGroup)));
};
const toggle = () => host.querySelector('[role="switch"]') as HTMLButtonElement;
const picker = () => host.querySelector('[data-setting-id="working-indicator-style"]')!;
const click = (element: Element) => act(() => (element as HTMLButtonElement).click());

it("offers the six animations without Off in the picker", () => {
  render();
  const values = [...picker().querySelectorAll('[role="radio"]')].map((radio) =>
    radio.getAttribute("data-value"),
  );
  expect(values).toEqual(["pulse", "sweep", "glow", "ripple", "beacon", "steady"]);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});

it("turns the animation off and restores the one in use before, disabling color and strength rows", () => {
  render({ style: "ripple", color: "custom", customColor: "#112233", strength: 80 });
  const colorRow = () => host.querySelector('[data-setting-id="working-indicator-color"]')!;
  const strengthRow = () => host.querySelector('[data-setting-id="working-indicator-strength"]')!;
  expect(colorRow().getAttribute("data-disabled")).toBeNull();
  expect(strengthRow().getAttribute("data-disabled")).toBeNull();
  click(toggle());
  expect(store.value.style).toBe("off");
  expect(store.value.color).toBe("custom");
  expect(store.value.strength).toBe(80);
  expect(picker().getAttribute("data-disabled")).toBe("true");
  expect(colorRow().getAttribute("data-disabled")).toBe("true");
  expect(strengthRow().getAttribute("data-disabled")).toBe("true");
  expect(picker().querySelector('[aria-checked="true"]')!.getAttribute("data-value")).toBe(
    "ripple",
  );
  click(toggle());
  expect(store.value.style).toBe("ripple");
  expect(picker().getAttribute("data-disabled")).toBeNull();
  expect(colorRow().getAttribute("data-disabled")).toBeNull();
  expect(strengthRow().getAttribute("data-disabled")).toBeNull();
});

it("frames animation style preview boxes with a resting hairline border", () => {
  render();
  const previews = [...picker().querySelectorAll("[data-working-preview]")];
  expect(previews).toHaveLength(6);
  expect(previews.every((node) => node.getAttribute("data-surface-frame") === "pane")).toBe(true);
});

it("turns a stored Off back on with Pulse", () => {
  render({ style: "off" });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  click(toggle());
  expect(store.value.style).toBe("pulse");
});

it("saves a picked animation", () => {
  render();
  click(picker().querySelector('[data-value="beacon"]')!);
  expect(store.value.style).toBe("beacon");
});
