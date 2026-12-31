// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { InterfaceRowStripingGroup } from "./InterfaceRowStripingGroup";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import type { AppearanceSettings } from "../../useAppearanceSettings";

vi.mock("../../../../../shared/ui/settings", () => ({
  Group: ({
    title,
    info,
    modified,
    onReset,
    children,
  }: {
    title: string;
    info?: React.ReactNode;
    modified?: boolean;
    onReset?: () => void;
    children: React.ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-group": title,
        "data-group-info": typeof info === "string" ? info : undefined,
        "data-modified": modified || undefined,
      },
      modified && onReset
        ? createElement("button", { "data-group-reset": "", onClick: onReset }, "reset")
        : null,
      children,
    ),
  Row: ({
    children,
    label,
    info,
    dependsOn,
    modified,
  }: {
    children: React.ReactNode;
    label: string;
    info?: React.ReactNode;
    dependsOn?: boolean;
    modified?: boolean;
  }) =>
    createElement(
      "div",
      {
        "data-row": label,
        "data-row-info": typeof info === "string" ? info : undefined,
        "data-disabled": dependsOn === false || undefined,
        "data-modified": modified || undefined,
      },
      children,
    ),
  Segmented: ({
    label,
    options,
    onChange,
  }: {
    label: string;
    options: { value: string }[];
    onChange: (value: string) => void;
  }) =>
    createElement(
      "div",
      { "aria-label": label },
      options.map((option) =>
        createElement(
          "button",
          { key: option.value, onClick: () => onChange(option.value) },
          option.value,
        ),
      ),
    ),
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  vi.clearAllMocks();
});

const render = (overrides: Partial<AppearanceSettings> = {}) =>
  act(() =>
    root.render(
      createElement(InterfaceRowStripingGroup, {
        appearance: {
          preferences: APPEARANCE_DEFAULTS,
          ...overrides,
        } as unknown as AppearanceSettings,
      }),
    ),
  );

it("toggles projects, groups, sessions and session folders independently", () => {
  const onPreferences = vi.fn();
  render({ onPreferences });

  const cases = [
    ["Projects", "stripedProjects"],
    ["Groups", "stripedGroups"],
    ["Sessions", "stripedSessions"],
    ["Session folders", "stripedSessionFolders"],
  ] as const;

  for (const [label, key] of cases) {
    const toggle = host.querySelector(
      `[role="switch"][aria-label="${label}"]`,
    ) as HTMLButtonElement;
    act(() => toggle.click());
    expect(onPreferences).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: true }));
  }
});

it("disables Stripe tone when all striping toggles are off and enables + resets when active", () => {
  const onPreferences = vi.fn();
  render({ onPreferences });
  expect(host.querySelector('[data-row="Stripe tone"]')?.getAttribute("data-disabled")).toBe(
    "true",
  );
  expect(host.querySelector("[data-group-reset]")).toBeNull();

  render({
    onPreferences,
    preferences: { ...APPEARANCE_DEFAULTS, stripedSessions: true, rowStripeTone: "medium" },
  });
  expect(host.querySelector('[data-row="Stripe tone"]')?.getAttribute("data-disabled")).toBeNull();

  const accentBtn = host.querySelector(
    '[aria-label="Stripe tone"] button:last-child',
  ) as HTMLButtonElement;
  act(() => accentBtn.click());
  expect(onPreferences).toHaveBeenCalledWith(expect.objectContaining({ rowStripeTone: "accent" }));

  const resetBtn = host.querySelector("[data-group-reset]") as HTMLButtonElement;
  act(() => resetBtn.click());
  expect(onPreferences).toHaveBeenCalledWith(
    expect.objectContaining({
      stripedProjects: false,
      stripedGroups: false,
      stripedSessions: false,
      stripedSessionFolders: false,
      rowStripeTone: "subtle",
    }),
  );
});

it("places the alternating-stripes explanation once on the Group instead of five rows", () => {
  render({ onPreferences: vi.fn() });
  const group = host.querySelector('[data-group="Alternating row stripes"]')!;
  expect(group.getAttribute("data-group-info")).toBeTruthy();
  const rowInfos = [...host.querySelectorAll("[data-row-info]")];
  expect(rowInfos).toHaveLength(0);
});
