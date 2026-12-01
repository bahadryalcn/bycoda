// @vitest-environment happy-dom
import { act, createElement, type CSSProperties, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as pickerData from "../model/modelPickerData";
import { setProjectProviderHidden } from "../model/projectProviders";

const availability = vi.hoisted(() => ({
  version: 0,
  grok: true,
  listeners: new Set<() => void>(),
}));
const refreshHarnessCatalogs = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => availability.version,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: (id: string) => id !== "grok" || availability.grok,
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: (listener: () => void) => {
    availability.listeners.add(listener);
    return () => availability.listeners.delete(listener);
  },
}));

vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs,
}));

vi.mock("../../../shared/ui/Popover", async () => ({
  ...(await vi.importActual<typeof import("../../../shared/ui/Popover")>(
    "../../../shared/ui/Popover",
  )),
  Popover: ({
    children,
    role,
    kind,
    className,
    tabIndex,
    onKeyDown,
    onFocus,
    ref,
    ...props
  }: {
    children: ReactNode;
    role?: string;
    kind?: string;
    className?: string;
    tabIndex?: number;
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
    onFocus?: React.FocusEventHandler<HTMLDivElement>;
    ref?: React.Ref<HTMLDivElement>;
    minHeight?: number;
    maxHeight?: number;
    style?: CSSProperties;
    anchor?: unknown;
    side?: string;
    "aria-label"?: string;
    "aria-activedescendant"?: string;
    "data-model-picker"?: boolean;
  }) =>
    createElement(
      "div",
      {
        role: role ?? (kind === "menu" ? "menu" : kind === "dialog" ? "dialog" : undefined),
        className,
        tabIndex,
        onKeyDown,
        onFocus,
        ref,
        style: props.style,
        "data-min-height": props.minHeight,
        "data-max-height": props.maxHeight,
        "data-anchor-element":
          props.anchor instanceof HTMLElement ||
          (typeof props.anchor === "object" &&
            props.anchor != null &&
            "current" in props.anchor &&
            props.anchor.current instanceof HTMLElement)
            ? "true"
            : "false",
        "data-side": props.side,
        "aria-label": props["aria-label"],
        "aria-activedescendant": props["aria-activedescendant"],
        "data-model-picker": props["data-model-picker"] ? "" : undefined,
      },
      children,
    ),
}));
import { ModelControlPills, ModelPicker, preloadModelPicker } from "./ModelPicker";
import { ModelSourceContext } from "./modelSource";
import { renameProviderAccount, saveProviderAccount } from "../../providers/model/providerAccounts";
import {
  resetHarnessModelOverlays,
  resetDisabledModels,
  saveModelEnabled,
  savePickerProviderVisible,
  saveRecentModelChoice,
  setHarnessModels,
} from "../model/models";
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  availability.grok = true;
  await preloadModelPicker();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetDisabledModels();
  resetHarnessModelOverlays();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetHarnessModelOverlays();
  container.remove();
  vi.unstubAllGlobals();
});

async function contextMenu(element: Element) {
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 120,
        clientY: 80,
      }),
    );
  });
}

async function keyDown(target: EventTarget, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

async function inputText(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("model picker", () => {
  it("refreshes Codex speed options on open even after the catalog loaded", async () => {
    const model = {
      id: "codex:gpt-6.2-sol",
      harness: "codex" as const,
      name: "GPT-6.2 Sol",
      settings: [
        {
          id: "serviceTier",
          label: "Service Tier",
          kind: "select" as const,
          value: "default",
          options: [
            { value: "default", label: "Standard" },
            { value: "priority", label: "Fast" },
          ],
        },
      ],
    };
    setHarnessModels("codex", [model]);
    refreshHarnessCatalogs.mockClear();
    const onSettingsChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "codex",
          model: model.id,
          values: { serviceTier: "default" },
          onChange: vi.fn(),
          onSettingsChange,
        }),
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    expect(refreshHarnessCatalogs).toHaveBeenCalledWith(["codex"], { force: true });

    await act(async () =>
      setHarnessModels("codex", [
        {
          ...model,
          settings: [
            {
              ...model.settings[0],
              options: [...model.settings[0].options, { value: "ultrafast", label: "Ultrafast" }],
            },
          ],
        },
      ]),
    );
    const ultrafast = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (option) => option.textContent === "Ultrafast",
    );
    expect(ultrafast).toBeDefined();
    await act(async () => ultrafast!.click());
    expect(onSettingsChange).toHaveBeenCalledWith({ serviceTier: "ultrafast" });
  });

  it("refreshes account labels and open account choices after account changes", async () => {
    renameProviderAccount("claude", "default", "personal");
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "claude",
          model: "claude:opus-5",
          values: {},
          hideSettings: true,
          accountChoices: true,
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector("[data-model-account]")).toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    const count = container.querySelectorAll('[role="option"]').length;
    await act(async () =>
      saveProviderAccount({ id: "live-work", provider: "claude", label: "work" }),
    );
    expect(container.querySelector("[data-model-account]")?.textContent).toBe("personal");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(count * 2);
    expect(
      container.querySelector('[role="option"][aria-label="Claude Opus 5, Claude Code, work"]'),
    ).not.toBeNull();
  });

  it.each(["global", "project", "availability"])(
    "refreshes provider tabs after %s store changes",
    async (store) => {
      await act(async () =>
        root.render(
          createElement(ModelPicker, {
            harness: "claude",
            model: "claude:opus-5",
            project: "G:/reactive-picker",
            values: {},
            hideSettings: true,
            allowedHarnesses: ["claude", "grok"],
            onChange: vi.fn(),
            onSettingsChange: vi.fn(),
          }),
        ),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
      );
      const grokTab = () => container.querySelector('[role="tab"][aria-label="Grok Build"]');
      expect(grokTab()).not.toBeNull();
      await act(async () => {
        if (store === "global") savePickerProviderVisible("grok", false);
        else if (store === "project") setProjectProviderHidden("G:/reactive-picker", "grok", true);
        else {
          availability.grok = false;
          availability.version++;
          for (const listener of availability.listeners) listener();
        }
      });
      expect(grokTab()).toBeNull();
    },
  );

  it("refreshes an open recent menu when a model is disabled", async () => {
    saveRecentModelChoice("claude", "claude:opus-5");
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "grok",
          model: "grok:grok-4.6",
          values: {},
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    await contextMenu(container.querySelector('button[aria-haspopup="dialog"]')!);
    expect(container.querySelectorAll('[role="menuitemradio"]')).toHaveLength(2);
    await act(async () => saveModelEnabled("claude:opus-5", false));
    expect(container.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1);
  });

  it("refreshes open delegation settings when enabled catalog models change", async () => {
    const models = [
      { id: "claude:opus-4-6", name: "Reactive Opus", harness: "claude" as const },
      { id: "claude:sonnet-5", name: "Reactive Sonnet", harness: "claude" as const },
    ];
    const source = {
      modelsFor: () => models,
      resolve: () => models[0],
      find: (id: string) => models.find((item) => item.id === id),
      available: () => true,
      probed: () => true,
      refresh: () => {},
    };
    const settings = vi.spyOn(pickerData, "menuSettings");
    try {
      await act(async () =>
        root.render(
          createElement(
            ModelSourceContext.Provider,
            { value: source },
            createElement(ModelPicker, {
              harness: "claude",
              model: models[0].id,
              values: {},
              allowedHarnesses: ["claude"],
              onChange: vi.fn(),
              onSettingsChange: vi.fn(),
            }),
          ),
        ),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
      );
      const options = () => JSON.stringify(settings.mock.results.at(-1)?.value);
      expect(options()).toContain("Reactive Sonnet");
      await act(async () => saveModelEnabled("claude:sonnet-5", false));
      expect(options()).not.toContain("Reactive Sonnet");
    } finally {
      settings.mockRestore();
    }
  });

  it("selects a model and its named account together and searches account names", async () => {
    renameProviderAccount("claude", "default", "personal");
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "work",
    });
    setHarnessModels("claude", [
      {
        id: "claude:opus-5.5",
        harness: "claude",
        name: "Opus 5.5",
        nativeId: "opus-5.5",
        settings: [],
      },
    ]);
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "claude",
          model: "claude:opus-5.5",
          values: {},
          hideSettings: true,
          accountChoices: true,
          accountId: "account-work",
          onChange,
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.textContent).toContain("Opus 5.5");
    expect(trigger.querySelector("[data-model-account]")?.textContent).toBe("work");
    await act(async () => trigger.click());
    const options = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Opus 5.5, Claude Code, personal",
      "Opus 5.5, Claude Code, work",
    ]);
    expect(options.map((item) => item.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    await inputText(container.querySelector<HTMLInputElement>("input")!, "personal");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
    await act(async () => container.querySelector<HTMLButtonElement>('[role="option"]')!.click());
    expect(onChange).toHaveBeenCalledWith("claude", "claude:opus-5.5", "default");
  });

  it("filters a host catalog and reacts when model settings change", async () => {
    const models = [
      { id: "claude:opus-4-6", name: "Opus", harness: "claude" as const },
      { id: "claude:sonnet-5", name: "Sonnet", harness: "claude" as const },
    ];
    const source = {
      modelsFor: () => models,
      resolve: () => models[0],
      find: (id: string) => models.find((model) => model.id === id),
      available: () => true,
      probed: () => true,
      refresh: () => {},
    };
    saveModelEnabled("claude:opus-4.6", false);
    await act(async () =>
      root.render(
        createElement(
          ModelSourceContext.Provider,
          { value: source },
          createElement(ModelPicker, {
            harness: "claude",
            model: models[0].id,
            values: {},
            hideSettings: true,
            onChange: vi.fn(),
            onSettingsChange: vi.fn(),
          }),
        ),
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    expect(
      [...container.querySelectorAll('[role="option"]')].map((item) => item.textContent),
    ).toEqual(["Sonnet"]);
    await act(async () => saveModelEnabled("claude:opus-4.6", true));
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
  });

  it("excludes disabled and disallowed models from the recent menu", async () => {
    saveRecentModelChoice("claude", "claude:opus-5");
    saveRecentModelChoice("cursor", "cursor:composer-2.5");
    saveModelEnabled("claude:opus-5", false);
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "grok",
          model: "grok:grok-4.6",
          values: {},
          allowedHarnesses: ["grok", "claude"],
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    await contextMenu(container.querySelector('button[aria-haspopup="dialog"]')!);
    const items = container.querySelectorAll('[role="menuitemradio"]');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain("Grok 4.6");
  });
  it("lists Claude Opus 5.5 before Opus 5: newest version first within the provider", async () => {
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "claude",
          model: "claude:opus-5-5",
          values: {},
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(trigger.textContent).toContain("Claude Opus 5.5");

    await act(async () => trigger.click());
    const options = [...container.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent,
    );
    expect(options).toContain("Claude Opus 5.5");
    expect(options.indexOf("Claude Opus 5.5")).toBeLessThan(options.indexOf("Claude Opus 5"));
  });

  it("keeps the effort summary next to the model when settings are in Extras", async () => {
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "grok",
          model: "grok:grok-4.6",
          values: { effort: "medium" },
          hideSettings: true,
          showEffortSummary: true,
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Grok Build Grok 4.6, effort Medium"]',
    )!;
    expect(trigger.textContent).toBe("Grok 4.6Medium");
    await act(async () => trigger.click());
    expect(container.querySelector('[role="menu"][aria-label="Effort"]')).toBeNull();
  });

  it("can move effort into a dedicated composer control", async () => {
    const onSettingsChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(ModelPicker, {
            harness: "grok",
            model: "grok:grok-4.6",
            values: { effort: "high" },
            hideSettings: true,
            onChange: vi.fn(),
            onSettingsChange,
          }),
          createElement(ModelControlPills, {
            harness: "grok",
            model: "grok:grok-4.6",
            values: { effort: "high" },
            onSettingsChange,
          }),
        ),
      ),
    );

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Grok Build Grok 4.6"]',
    )!;
    expect(modelTrigger.textContent).toBe("Grok 4.6");
    await act(async () => modelTrigger.click());
    expect(
      [...container.querySelectorAll<HTMLButtonElement>("button")].some((button) =>
        button.textContent?.startsWith("Reasoning"),
      ),
    ).toBe(false);

    const effortTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reasoning: High"]',
    )!;
    expect(effortTrigger.textContent).toBe("High");
    expect(effortTrigger.querySelector("svg")).not.toBeNull();
    await act(async () => effortTrigger.click());
    const effortMenu = container.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Reasoning"]',
    )!;
    expect(effortMenu).not.toBeNull();
    await keyDown(effortMenu, "ArrowUp");
    await keyDown(effortMenu, "Enter");
    expect(onSettingsChange).toHaveBeenCalledWith({ effort: "xhigh" });
  });

  it("opens the model list with no intermediate menu when settings live beside the picker", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:composer-2.5",
        harness: "cursor",
        name: "Composer 2.5",
        nativeId: "composer-2.5",
        settings: [
          {
            id: "fast",
            label: "Fast",
            kind: "toggle",
            value: "false",
            options: [
              { value: "false", label: "Off" },
              { value: "true", label: "On" },
            ],
          },
        ],
      },
    ]);
    const onSettingsChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(ModelPicker, {
            harness: "cursor",
            model: "cursor:composer-2.5",
            values: { fast: "false" },
            hideSettings: true,
            onChange: vi.fn(),
            onSettingsChange,
          }),
          createElement(ModelControlPills, {
            harness: "cursor",
            model: "cursor:composer-2.5",
            values: { fast: "false" },
            onSettingsChange,
          }),
        ),
      ),
    );

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => modelTrigger.click());
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Models"]')).not.toBeNull();

    const fastPill = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fast: Standard"]',
    )!;
    await act(async () => fastPill.click());
    const choices = [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter((node) =>
      ["Standard", "Fast"].includes(node.textContent!.trim()),
    );
    expect(choices.map((node) => node.textContent!.trim())).toEqual(["Standard", "Fast"]);
    await act(async () => choices[1]!.click());
    expect(onSettingsChange).toHaveBeenCalledWith({ fast: "true" });
  });

  it("gives a described pill the shared tooltip and never a native title", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:composer-2.5",
        harness: "cursor",
        name: "Composer 2.5",
        nativeId: "composer-2.5",
        settings: [
          {
            id: "serviceTier",
            label: "Service Tier",
            kind: "select",
            value: "standard",
            description: "Priority routing for faster responses.",
            options: [
              { value: "standard", label: "Standard" },
              { value: "priority", label: "Priority" },
            ],
          },
          {
            id: "context",
            label: "Context",
            kind: "select",
            value: "standard",
            options: [
              { value: "standard", label: "Standard" },
              { value: "extended", label: "Extended" },
            ],
          },
        ],
      },
    ]);
    await act(async () =>
      root.render(
        createElement(ModelControlPills, {
          harness: "cursor",
          model: "cursor:composer-2.5",
          values: { serviceTier: "standard", context: "standard" },
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const describedPill = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Service Tier: Standard"]',
    )!;
    const plainPill = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Context: Standard"]',
    )!;
    expect(describedPill.hasAttribute("title")).toBe(false);
    expect(plainPill.hasAttribute("title")).toBe(false);
    expect(describedPill.textContent).toBe("Standard");
  });

  it("renders the OpenCode variant as a beside-picker pill", async () => {
    setHarnessModels("opencode", [
      {
        id: "opencode:some-cloud/spark-1",
        harness: "opencode",
        name: "Spark 1",
        nativeId: "some-cloud/spark-1",
        provider: { id: "some-cloud", name: "Some Cloud" },
        settings: [
          {
            id: "variant",
            label: "Variant",
            kind: "select",
            value: "high",
            options: [
              { value: "low", label: "Low" },
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
              { value: "xhigh", label: "Extra High" },
            ],
          },
        ],
      },
    ]);
    await act(async () =>
      root.render(
        createElement(ModelControlPills, {
          harness: "opencode",
          model: "opencode:some-cloud/spark-1",
          values: { variant: "high" },
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const variantPill = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Variant: High"]',
    )!;
    expect(variantPill.textContent).toBe("High");
    await act(async () => variantPill.click());
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it.each(["pi", "omp"] as const)(
    "shows an effort icon for %s thinking levels",
    async (harness) => {
      const model = `${harness}:gpt-5.4-mini`;
      setHarnessModels(harness, [
        {
          id: model,
          harness,
          name: "GPT-5.4 mini",
          nativeId: "gpt-5.4-mini",
          settings: [
            {
              id: "thinking",
              label: "Thinking",
              kind: "select",
              value: "xhigh",
              options: [
                { value: "high", label: "High" },
                { value: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      ]);

      await act(async () =>
        root.render(
          createElement(ModelControlPills, {
            harness,
            model,
            values: { thinking: "xhigh" },
            onSettingsChange: vi.fn(),
          }),
        ),
      );

      const effortPill = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Thinking: Extra High"]',
      )!;
      expect(effortPill.textContent).toBe("Extra High");
      expect(effortPill.querySelector("svg")).not.toBeNull();
    },
  );

  it("shows a speed icon on the service-tier pill", async () => {
    setHarnessModels("codex", [
      {
        id: "codex:gpt-5.6-luna",
        harness: "codex",
        name: "GPT-5.6 Luna",
        nativeId: "gpt-5.6-luna",
        settings: [
          {
            id: "serviceTier",
            label: "Service Tier",
            kind: "select",
            value: "default",
            options: [
              { value: "default", label: "Standard" },
              { value: "fast", label: "Fast" },
            ],
          },
        ],
      },
    ]);

    await act(async () =>
      root.render(
        createElement(ModelControlPills, {
          harness: "codex",
          model: "codex:gpt-5.6-luna",
          values: { serviceTier: "default" },
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const serviceTierPill = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Service Tier: Standard"]',
    )!;
    expect(serviceTierPill.textContent).toBe("Standard");
    expect(serviceTierPill.querySelector("svg")).not.toBeNull();
  });

  it("keeps service tier independent while preserving effort on a change", async () => {
    setHarnessModels("codex", [
      {
        id: "codex:gpt-5.6-sol",
        harness: "codex",
        name: "GPT-5.6 Sol",
        nativeId: "gpt-5.6-sol",
        settings: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            kind: "select",
            value: "high",
            options: [
              { value: "high", label: "High" },
              { value: "xhigh", label: "Extra High" },
            ],
          },
          {
            id: "serviceTier",
            label: "Service Tier",
            kind: "select",
            value: "default",
            options: [
              { value: "default", label: "Standard" },
              { value: "fast", label: "Fast" },
            ],
          },
        ],
      },
    ]);
    const onSettingsChange = vi.fn();

    await act(async () =>
      root.render(
        createElement(ModelControlPills, {
          harness: "codex",
          model: "codex:gpt-5.6-sol",
          values: { reasoningEffort: "high", serviceTier: "default" },
          onSettingsChange,
        }),
      ),
    );

    const tier = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Service Tier: Standard"]',
    )!;
    expect(tier).not.toBeNull();
    await act(async () => tier.click());
    const fast =
      container.querySelector<HTMLElement>('[role="option"][data-value="fast"]') ??
      [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
        el.textContent?.includes("Fast"),
      )!;
    await act(async () => fast.click());
    expect(onSettingsChange).toHaveBeenCalledWith({
      reasoningEffort: "high",
      serviceTier: "fast",
    });
  });

  it("keeps fast mode independent while preserving effort on a change", async () => {
    setHarnessModels("claude", [
      {
        id: "claude:opus-5",
        harness: "claude",
        name: "Opus 5",
        nativeId: "claude-opus-5",
        settings: [
          {
            id: "effort",
            label: "Reasoning",
            kind: "select",
            value: "high",
            options: [
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
            ],
          },
          {
            id: "fast",
            label: "Fast",
            kind: "toggle",
            value: "false",
            options: [
              { value: "false", label: "Off" },
              { value: "true", label: "On" },
            ],
          },
        ],
      },
    ]);
    const onSettingsChange = vi.fn();

    await act(async () =>
      root.render(
        createElement(ModelControlPills, {
          harness: "claude",
          model: "claude:opus-5",
          values: { effort: "high", fast: "false" },
          onSettingsChange,
        }),
      ),
    );

    const fast = container.querySelector<HTMLButtonElement>('button[aria-label="Fast: Off"]')!;
    expect(fast).not.toBeNull();
    await act(async () => fast.click());
    const on = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("On"),
    )!;
    await act(async () => on.click());
    expect(onSettingsChange).toHaveBeenCalledWith({
      effort: "high",
      fast: "true",
    });
  });

  it("opens the model list directly when settings live beside the picker", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:composer-2.5",
        harness: "cursor",
        name: "Composer 2.5",
        nativeId: "composer-2.5",
        settings: [
          {
            id: "fast",
            label: "Fast",
            kind: "toggle",
            value: "false",
            options: [
              { value: "false", label: "Off" },
              { value: "true", label: "On" },
            ],
          },
        ],
      },
    ]);
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "cursor",
          model: "cursor:composer-2.5",
          values: { fast: "false" },
          hideSettings: true,
          onChange,
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => modelTrigger.click());
    expect(container.querySelector('[role="menu"]')).toBeNull();
    const flyout = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Models"]')!;
    expect(flyout).not.toBeNull();
    expect(flyout.textContent).toContain("Composer 2.5");

    const selected = flyout.querySelector<HTMLButtonElement>(
      '[role="option"][aria-selected="true"]',
    )!;
    await act(async () => selected.click());
    expect(onChange).toHaveBeenCalledWith("cursor", "cursor:composer-2.5");
  });

  it("opens the current selection's extras inside the flyout and returns to the models", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:composer-2.5",
        harness: "cursor",
        name: "Composer 2.5",
        nativeId: "composer-2.5",
        settings: [
          {
            id: "fast",
            label: "Fast",
            kind: "toggle",
            value: "false",
            options: [
              { value: "false", label: "Off" },
              { value: "true", label: "On" },
            ],
          },
        ],
      },
    ]);
    const onSettingsChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "cursor",
          model: "cursor:composer-2.5",
          values: { fast: "false" },
          hideSettings: true,
          showExtras: true,
          onChange: vi.fn(),
          onSettingsChange,
        }),
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    const entry = container.querySelector<HTMLButtonElement>("[data-model-extras-entry]")!;
    expect(entry).not.toBeNull();
    await act(async () => entry.click());
    const extras = container.querySelector<HTMLElement>(
      '[role="group"][aria-label="Provider extras"]',
    )!;
    expect(extras).not.toBeNull();
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    const fast = extras.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Fast"]')!;
    await act(async () => fast.click());
    expect(onSettingsChange).toHaveBeenCalledWith(expect.objectContaining({ fast: "true" }));
    await act(async () =>
      extras.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click(),
    );
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("keeps the extras entry out of pickers that don't keep changes", async () => {
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "cursor",
          model: "cursor:composer-2.5",
          values: { fast: "false" },
          hideSettings: true,
          onChange: vi.fn(),
          onSettingsChange: vi.fn(),
        }),
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    expect(container.querySelector("[data-model-extras-entry]")).toBeNull();
  });

  it("picks the highlighted model on Enter even when focus sits on another row", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:first",
        harness: "cursor",
        name: "First",
        nativeId: "first",
      },
      {
        id: "cursor:second",
        harness: "cursor",
        name: "Second",
        nativeId: "second",
      },
    ]);
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "cursor",
          model: "cursor:first",
          values: {},
          hideSettings: true,
          onChange,
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => modelTrigger.click());
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options).toHaveLength(2);
    // Focus stays on the first row while arrows move the highlight.
    options[0].focus();
    await keyDown(options[0], "ArrowDown");
    await keyDown(options[0], "Enter");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("cursor", "cursor:second");
  });

  it("leaves favorite toggles to native activation on Enter", async () => {
    setHarnessModels("cursor", [
      {
        id: "cursor:first",
        harness: "cursor",
        name: "First",
        nativeId: "first",
      },
      {
        id: "cursor:second",
        harness: "cursor",
        name: "Second",
        nativeId: "second",
      },
    ]);
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "cursor",
          model: "cursor:first",
          values: {},
          hideSettings: true,
          onChange,
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => modelTrigger.click());
    const star = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add to favorites"]',
    )!;
    star.focus();
    await keyDown(star, "Enter");
    // No model pick hijacks the favorite toggle (native click owns it).
    expect(onChange).not.toHaveBeenCalled();
  });

  it("quick-switches between recently used models on right-click", async () => {
    saveRecentModelChoice("claude", "claude:opus-5");
    saveRecentModelChoice("cursor", "cursor:composer-2.5");
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ModelPicker, {
          harness: "grok",
          model: "grok:grok-4.6",
          values: { effort: "high" },
          hotkeys: true,
          onChange,
          onSettingsChange: vi.fn(),
        }),
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    // The key chord is pressed on the focused trigger, so the menu opens from it.
    trigger.focus();
    await contextMenu(trigger);

    const recentMenu = container.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Recently used models"]',
    )!;
    expect(recentMenu.dataset.anchorElement).toBe("true");
    expect(recentMenu.dataset.side).toBe("top");
    const recentItems = [
      ...recentMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ];
    expect(recentItems).toHaveLength(3);
    const grokModel = recentItems.find((item) => item.textContent?.includes("Grok 4.6"))!;
    const claudeModel = recentItems.find((item) => item.textContent?.includes("Opus 5"))!;
    const cursorModel = recentItems.find((item) => item.textContent?.includes("Composer 2.5"))!;
    // The provider rides as its icon, not a repeated name beside the model.
    expect(cursorModel.textContent).not.toContain("Cursor");
    expect(cursorModel.querySelector("svg")).not.toBeNull();

    // The composer can retain focus after opening its toolbar menu. Recent
    // model navigation still needs to own these keys in that state.
    trigger.focus();
    expect(grokModel.dataset.highlighted).toBe("true");
    await keyDown(trigger, "ArrowUp");
    expect(claudeModel.dataset.highlighted).toBe("true");
    await keyDown(trigger, "ArrowDown");
    expect(grokModel.dataset.highlighted).toBe("true");
    await keyDown(trigger, "ArrowDown");
    expect(cursorModel.dataset.highlighted).toBe("true");

    await keyDown(trigger, "Enter");
    expect(onChange).toHaveBeenCalledWith("cursor", "cursor:composer-2.5");
    expect(container.querySelector('[role="menu"][aria-label="Recently used models"]')).toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: ".",
          code: "Period",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(container.querySelector('[role="menu"][aria-label="Recently used models"]')).toBeNull();
    expect(
      container.querySelector('[role="dialog"][aria-label="Model and settings"]'),
    ).not.toBeNull();
  });

  describe("recent-models quick switch from the keyboard", () => {
    it.each([true, false])(
      "skips unavailable recent models (Claude available: %s)",
      async (claudeAvailable) => {
        const models = [
          { id: "grok:grok-4.6", name: "Grok", harness: "grok" as const },
          { id: "claude:opus-5", name: "Opus", harness: "claude" as const },
        ];
        const source = {
          modelsFor: (harness: string) => models.filter((model) => model.harness === harness),
          resolve: () => models[0],
          find: (id: string) => models.find((model) => model.id === id),
          available: (harness: string) => harness === "claude" && claudeAvailable,
          probed: () => false,
          refresh: () => {},
        };
        const onChange = vi.fn();
        saveRecentModelChoice("claude", "claude:opus-5");
        await act(async () =>
          root.render(
            createElement(
              ModelSourceContext.Provider,
              { value: source },
              createElement(ModelPicker, {
                harness: "grok",
                model: models[0].id,
                values: {},
                hotkeys: true,
                onChange,
                onSettingsChange: vi.fn(),
              }),
            ),
          ),
        );
        const trigger = container.querySelector<HTMLButtonElement>(
          'button[aria-haspopup="dialog"]',
        )!;
        await keyDown(trigger, "ContextMenu");
        const menu = recentMenu()!;
        const active = () => menu.getAttribute("aria-activedescendant");
        if (claudeAvailable) {
          const opus = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
            (row) => row.textContent?.includes("Opus"),
          )!;
          expect(active()).toBe(opus.id);
          await keyDown(menu, "ArrowDown");
          expect(active()).toBe(opus.id);
          await keyDown(menu, "Enter");
          expect(onChange).toHaveBeenCalledWith("claude", "claude:opus-5");
        } else {
          expect(active()).toBeNull();
          expect(menu.textContent).toContain("No available provider models found.");
          await keyDown(menu, "ArrowDown");
          await keyDown(menu, "Enter");
          expect(onChange).not.toHaveBeenCalled();
        }
      },
    );

    const chords: { name: string; init: KeyboardEventInit }[] = [
      { name: "Alt+ArrowDown", init: { key: "ArrowDown", altKey: true } },
      { name: "ContextMenu", init: { key: "ContextMenu" } },
      { name: "Shift+F10", init: { key: "F10", shiftKey: true } },
    ];

    async function renderRecentTrigger() {
      saveRecentModelChoice("claude", "claude:opus-5");
      saveRecentModelChoice("cursor", "cursor:composer-2.5");
      await act(async () =>
        root.render(
          createElement(ModelPicker, {
            harness: "grok",
            model: "grok:grok-4.6",
            values: { effort: "high" },
            hotkeys: true,
            onChange: vi.fn(),
            onSettingsChange: vi.fn(),
          }),
        ),
      );
      return container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    }

    const recentMenu = () =>
      container.querySelector<HTMLElement>('[role="menu"][aria-label="Recently used models"]');

    it.each(chords)("opens the menu with $name on the model button", async ({ init }) => {
      const trigger = await renderRecentTrigger();
      trigger.focus();
      expect(recentMenu()).toBeNull();
      await act(async () => {
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
        );
      });
      expect(recentMenu()).not.toBeNull();
      expect(
        container.querySelector('[role="dialog"][aria-label="Model and settings"]'),
      ).toBeNull();
    });

    it("leaves a plain ArrowDown alone and advertises the chords", async () => {
      const trigger = await renderRecentTrigger();
      trigger.focus();
      await keyDown(trigger, "ArrowDown");
      expect(recentMenu()).toBeNull();
      expect(trigger.getAttribute("aria-keyshortcuts")).toContain("Alt+ArrowDown");
    });

    it("selects a recent model with the keyboard alone", async () => {
      const onChange = vi.fn();
      saveRecentModelChoice("cursor", "cursor:composer-2.5");
      await act(async () =>
        root.render(
          createElement(ModelPicker, {
            harness: "grok",
            model: "grok:grok-4.6",
            values: {},
            hotkeys: true,
            onChange,
            onSettingsChange: vi.fn(),
          }),
        ),
      );
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
      trigger.focus();
      await act(async () => {
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            altKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await keyDown(trigger, "ArrowDown");
      await keyDown(trigger, "Enter");
      expect(onChange).toHaveBeenCalledWith("cursor", "cursor:composer-2.5");
      expect(recentMenu()).toBeNull();
    });
  });
});

it("does not refresh or erase model search when a host source object is republished", async () => {
  const models = [{ id: "claude:opus-4-6", name: "Opus", harness: "claude" as const }];
  const refresh = vi.fn();
  const source = {
    id: "remote:host",
    modelsFor: () => models,
    resolve: () => models[0],
    find: () => models[0],
    available: () => true,
    probed: () => true,
    refresh,
  };
  const props = {
    harness: "claude" as const,
    model: models[0].id,
    values: {},
    hideSettings: true,
    onChange: vi.fn(),
    onSettingsChange: vi.fn(),
  };
  const render = async (value: typeof source) =>
    await act(async () =>
      root.render(
        createElement(ModelSourceContext.Provider, { value }, createElement(ModelPicker, props)),
      ),
    );
  await render(source);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
  await inputText(search, "Opus");
  const refreshCount = refresh.mock.calls.length;
  expect(refreshCount).toBeGreaterThan(0);
  await render({ ...source });
  expect(refresh).toHaveBeenCalledTimes(refreshCount);
  expect(
    container.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!.value,
  ).toBe("Opus");
});
