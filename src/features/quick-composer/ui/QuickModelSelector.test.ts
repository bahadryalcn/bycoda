// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuickModelSelector } from "./QuickModelSelector";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  saveLastModelSettings,
  defaultModelSettings,
  resolveModel,
  type AgentModel,
} from "../../sessions/model/models";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
}));

const claude: AgentModel = {
  id: "test-claude",
  name: "Test Claude",
  harness: "claude",
  settings: [
    {
      id: "effort",
      label: "Effort",
      kind: "select",
      value: "low",
      options: [
        { label: "Low", value: "low" },
        { label: "High", value: "high" },
      ],
    },
    {
      id: "fast",
      label: "Fast",
      kind: "toggle",
      value: "false",
      options: [
        { label: "Off", value: "false" },
        { label: "On", value: "true" },
      ],
    },
  ],
};
const grok: AgentModel = {
  id: "test-grok",
  name: "Test Grok",
  harness: "grok",
};
let container: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
const onSettingsChange = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetHarnessModelOverlays();
  setHarnessModels("claude", [claude]);
  setHarnessModels("grok", [grok]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(QuickModelSelector, {
        model: claude,
        values: { effort: "low" },
        availableHarnesses: ["claude", "grok"],
        onChange,
        onSettingsChange,
        onClose,
      }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("browses one provider at a time and selects a model without closing settings", () => {
  const tabs = container.querySelectorAll('[role="tab"]');
  expect(tabs).toHaveLength(3); // Favorites and the two available providers.
  expect(container.querySelector('[role="listbox"]')?.textContent).toContain("Test Claude");
  act(() =>
    container.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Grok Build"]')!.click(),
  );
  expect(container.querySelector('[role="listbox"]')?.textContent).toContain("Test Grok");
  expect(container.querySelector('[role="listbox"]')?.textContent).not.toContain("Test Claude");
  act(() => container.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  // The catalog adds the settings Bycoda manages for the provider.
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining(grok));
  expect(onClose).not.toHaveBeenCalled();
});

it("updates effort inline and closes with Escape", () => {
  const reasoning = container.querySelector<HTMLElement>('[aria-label="Reasoning"]')!;
  act(() =>
    [...reasoning.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((level) => level.getAttribute("aria-label") === "High")!
      .click(),
  );
  expect(onSettingsChange).toHaveBeenCalledWith({
    ...defaultModelSettings(resolveModel("claude", claude.id)),
    effort: "high",
    fast: "false",
  });
  act(() =>
    reasoning.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

// #1248: Escape that dismisses an IME candidate must not close the selector.
it("ignores Escape during IME composition", () => {
  const reasoning = container.querySelector<HTMLSelectElement>('[aria-label="Reasoning"]')!;
  act(() => {
    reasoning.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }),
    );
    reasoning.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
});

it("shows saved favorites across provider tabs", () => {
  act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label^="Add "][aria-label$=" to favorites"]')!
      .click(),
  );
  act(() =>
    container.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Favorites"]')!.click(),
  );
  expect(container.querySelector('[role="listbox"]')?.textContent).toContain("Test Claude");
  act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label^="Remove "][aria-label$=" from favorites"]')!
      .click(),
  );
  expect(container.querySelector('[role="listbox"]')?.textContent).toContain("No favorite models");
});

const speed = () =>
  container.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Speed"]')!;
const chosenSpeed = () => speed().querySelector('[aria-checked="true"]')?.textContent;

it("turns fast mode on from the Standard / Fast choice", () => {
  expect(chosenSpeed()).toBe("Standard");
  act(() => speed().querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]!.click());
  expect(onSettingsChange).toHaveBeenCalledWith({
    ...defaultModelSettings(resolveModel("claude", claude.id)),
    effort: "low",
    fast: "true",
  });
});

it("resets reasoning and fast mode to saved user defaults", () => {
  saveLastModelSettings({ effort: "high", fast: "false" });
  act(() =>
    root.render(
      createElement(QuickModelSelector, {
        model: claude,
        values: { effort: "low", fast: "true", context: "256k" },
        availableHarnesses: ["claude", "grok"],
        onChange,
        onSettingsChange,
        onClose,
      }),
    ),
  );
  expect(chosenSpeed()).toBe("Fast");
  act(() =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Reset to saved defaults")!
      .click(),
  );
  expect(onSettingsChange).toHaveBeenCalledWith({
    effort: "high",
    fast: "false",
    context: "256k",
    crossAdvisor: JSON.stringify({
      harness: "claude",
      model: "test-claude",
      providerAccountId: "default",
    }),
    crossSubagents: "auto",
  });
});

it("keeps permissions outside the model picker and focuses model search", () => {
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Search models"]'));
  expect(container.querySelector('[aria-label="Permissions"]')).toBeNull();
});
it("does not commit a model while its search input is composing", () => {
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
  act(() =>
    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(onChange).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  act(() =>
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  expect(onChange).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});
