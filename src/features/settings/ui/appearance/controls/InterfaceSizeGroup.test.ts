// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { InterfaceLayoutGroup } from "./InterfaceLayoutGroup";
import { InterfaceSizeGroup } from "./InterfaceSizeGroup";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import type { AppearanceSettings } from "../../useAppearanceSettings";

const state = vi.hoisted(() => ({
  update: vi.fn(),
  display: {
    density: "standard",
    showModel: true,
    showBranch: true,
    groupDelayMs: 700,
  },
}));
vi.mock("../../../../sessions/public/sessionListDisplay", () => ({
  DEFAULT_SESSION_LIST_DISPLAY: {
    density: "standard",
    showModel: true,
    showBranch: true,
    groupDelayMs: 700,
  },
  GROUP_DELAY_MIN_MS: 300,
  GROUP_DELAY_MAX_MS: 1500,
  useSessionListDisplay: () => state.display,
  updateSessionListDisplay: state.update,
}));
vi.mock("../appearanceResets", () => ({ resetGroupDelay: vi.fn() }));
vi.mock("../../../../../shared/ui/settings", () => ({
  Group: ({ children, title }: { children: React.ReactNode; title: string }) =>
    createElement("section", { "data-group": title }, children),
  Slider: ({ label }: { label: string }) => createElement("div", { "aria-label": label }),
  Row: ({
    children,
    feedback,
    id,
    label,
    dependsOn,
    disabledReason,
    modified,
  }: {
    children: React.ReactNode;
    feedback?: React.ReactNode;
    id?: string;
    label: string;
    dependsOn?: boolean;
    disabledReason?: string;
    modified?: boolean;
  }) =>
    createElement(
      "div",
      {
        "data-row": label,
        "data-setting-id": id,
        "data-disabled": dependsOn === false || undefined,
        "data-reason": disabledReason,
        "data-modified": modified || undefined,
      },
      children,
      feedback,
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
vi.mock("../../../../../shared/ui/Slider", () => ({
  Slider: ({
    label,
    value,
    marks,
    onValueChange,
    onValueCommit,
  }: {
    label: string;
    value: number;
    marks?: { value: number; label?: string }[];
    onValueChange: (value: number) => void;
    onValueCommit?: (value: number) => void;
  }) =>
    createElement(
      "div",
      {
        "aria-label": label,
        "data-value": value,
        "data-marks": marks?.map((mark) => mark.value).join(","),
      },
      createElement("button", { onClick: () => onValueChange(125) }, "drag"),
      createElement("button", { onClick: () => onValueCommit?.(125) }, "release"),
    ),
}));

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  state.display = {
    density: "standard",
    showModel: true,
    showBranch: true,
    groupDelayMs: 700,
  };
  vi.clearAllMocks();
});

// Both groups of the Interface tab that split the old "Size and density" card.
const render = (overrides: Partial<AppearanceSettings> = {}) => {
  const appearance = {
    uiScale: 1,
    preferences: APPEARANCE_DEFAULTS,
    collapsedProjectRailMode: "compact",
    ...overrides,
  } as unknown as AppearanceSettings;
  act(() =>
    root.render(
      createElement(
        "div",
        null,
        createElement(InterfaceSizeGroup, { appearance }),
        createElement(InterfaceLayoutGroup, { appearance }),
      ),
    ),
  );
};

const rowsOf = (group: string) =>
  [...host.querySelectorAll(`[data-group="${group}"] [data-row]`)].map((row) =>
    row.getAttribute("data-row"),
  );

it("keeps size controls in Size and sidebar rows in Sidebar", () => {
  render();
  expect(rowsOf("Size")).toEqual(["Interface scale", "Zoom with Ctrl+wheel", "Control density"]);
  expect(rowsOf("Sidebar")).toEqual([
    "Row density",
    "Show provider and model",
    "Show branch",
    "Collapsed project rail",
    "Drag delay to group sessions",
  ]);
  expect(
    host.querySelector('[data-row="Show provider and model"]')!.getAttribute("data-setting-id"),
  ).toBe("session-list-providers");
});

it("previews scale while dragging and saves on release", () => {
  const onUiScale = vi.fn();
  render({ onUiScale });
  const slider = host.querySelector('[aria-label="Interface scale"]')!;
  expect(slider.getAttribute("data-marks")).toBe("80,100,125,150");
  act(() => (slider.querySelectorAll("button")[0] as HTMLButtonElement).click());
  expect(slider.getAttribute("data-value")).toBe("125");
  expect(onUiScale).not.toHaveBeenCalled();
  act(() => (slider.querySelectorAll("button")[1] as HTMLButtonElement).click());
  expect(onUiScale).toHaveBeenCalledWith(125);
});

it("routes both density choices to their owners", () => {
  const onPreferences = vi.fn();
  render({ onPreferences });
  act(() =>
    (
      host.querySelector('[aria-label="Control density"] button:last-child') as HTMLButtonElement
    ).click(),
  );
  expect(onPreferences).toHaveBeenCalledWith(expect.objectContaining({ controlDensity: "touch" }));
  act(() =>
    (
      host.querySelector('[aria-label="Row density"] button:first-child') as HTMLButtonElement
    ).click(),
  );
  expect(state.update).toHaveBeenCalledWith({ density: "compact" });
});

it("renders Show provider and model and Show branch as dedicated rows without a second preview", () => {
  render();
  const densityRow = host.querySelector('[data-row="Row density"]')!;
  expect(densityRow.querySelector(".sidebar-row-preview")).toBeNull();
  const model = host.querySelector(
    '[role="switch"][aria-label="Show provider and model"]',
  ) as HTMLButtonElement;
  act(() => model.click());
  expect(state.update).toHaveBeenCalledWith({ showModel: false });
  const branch = host.querySelector(
    '[role="switch"][aria-label="Show branch"]',
  ) as HTMLButtonElement;
  act(() => branch.click());
  expect(state.update).toHaveBeenCalledWith({ showBranch: false });
});

it("marks Show branch dependent while rows are compact, and marks changed rows", () => {
  state.display = { ...state.display, density: "compact", showModel: false };
  render();
  const row = host.querySelector('[data-row="Row density"]')!;
  const providersRow = host.querySelector('[data-row="Show provider and model"]')!;
  const branchRow = host.querySelector('[data-row="Show branch"]')!;
  expect(row.getAttribute("data-modified")).toBe("true");
  expect(providersRow.getAttribute("data-modified")).toBe("true");
  expect(branchRow.getAttribute("data-disabled")).toBe("true");
});
