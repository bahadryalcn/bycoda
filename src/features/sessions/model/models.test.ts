import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type HarnessId } from "./session";

it("restores saved Claude version controls only from the alias targeting that exact version", () => {
  const settings: AgentModel["settings"] = [
    {
      id: "fast",
      label: "Fast",
      kind: "toggle",
      value: "false",
      options: [
        { value: "true", label: "On" },
        { value: "false", label: "Off" },
      ],
    },
  ];
  try {
    setHarnessModels("claude", [
      {
        id: "claude:opus",
        nativeId: "opus",
        aliasTarget: "claude-opus-5-5",
        harness: "claude",
        name: "Opus",
        settings,
      },
    ]);
    expect(resolveModel("claude", "claude:opus-5-5")).toMatchObject({
      id: "claude:opus-5-5",
      nativeId: "claude-opus-5-5",
      settings: expect.arrayContaining(settings!),
    });
    expect(
      resolveModel("claude", "claude:opus-5-6").settings?.some((setting) => setting.id === "fast"),
    ).not.toBe(true);
  } finally {
    resetHarnessModelOverlays();
  }
});
import {
  MODELS,
  allModels,
  findModelIdentity,
  catalogModelsFor,
  coerceModelPickerTab,
  isModelEnabled,
  modelsFor,
  resetDisabledModels,
  saveModelEnabled,
  defaultModelId,
  defaultSessionChoice,
  encodeModelLaunchId,
  firstEnabledHarness,
  hasLiveCatalog,
  isPickerProviderVisible,
  loadFavoriteModels,
  loadModelPickerTab,
  saveFavoriteModels,
  saveModelPickerTab,
  loadDefaultModels,
  loadHiddenPickerProviders,
  loadLastModelChoice,
  loadLastModelSettings,
  loadRecentModelChoices,
  mergeModelSettings,
  modelEffortSetting,
  modelPickerTabs,
  modelBelongsToHarness,
  nativeModelId,
  preferredModelId,
  preferredModelSettings,
  resetHarnessModelOverlays,
  resolveModel,
  saveDefaultModel,
  saveLastModelChoice,
  saveLastModelSettings,
  savePickerProviderVisible,
  saveRecentModelChoice,
  setHarnessModels,
  showProviderInModelPicker,
  stepModelPickerTab,
  type AgentModel,
} from "./models";

describe("model provider ownership", () => {
  it("rejects only explicit known foreign provider keys", () => {
    expect(modelBelongsToHarness("codex", "antigravity:gemini-3.8-flash-high")).toBe(false);
    expect(modelBelongsToHarness("codex", " claude:opus-5-5 ")).toBe(false);
    expect(modelBelongsToHarness("codex", "codex:custom")).toBe(true);
    expect(modelBelongsToHarness("codex", "my-private-model")).toBe(true);
    expect(modelBelongsToHarness("codex", "openrouter:vendor/custom-model")).toBe(true);
    expect(modelBelongsToHarness("opencode", "vendor/custom-model")).toBe(true);
  });
});

it("keeps catalog order when nativeId and id collide, and refreshes the index when the catalog changes", () => {
  try {
    setHarnessModels("claude", [
      { id: "claude:earlier", nativeId: "shared-identity", harness: "claude", name: "Earlier" },
      { id: "shared-identity", harness: "claude", name: "Later" },
    ]);
    const expected = allModels().find(
      (model) => model.id === "shared-identity" || model.nativeId === "shared-identity",
    );
    expect(findModelIdentity("shared-identity")).toBe(expected);
    expect(findModelIdentity("shared-identity")?.name).toBe("Earlier");
    setHarnessModels("claude", [{ id: "shared-identity", harness: "claude", name: "Replacement" }]);
    expect(findModelIdentity("shared-identity")?.name).toBe("Replacement");
    expect(findModelIdentity("claude:earlier")).toBeUndefined();
  } finally {
    resetHarnessModelOverlays();
  }
});
import { setProjectDefaultProvider, setProjectProviderHidden } from "./projectProviders";

const opus: AgentModel = {
  id: "claude:opus-5",
  harness: "claude",
  name: "Opus 5",
  settings: [
    {
      id: "effort",
      label: "Reasoning",
      kind: "select",
      value: "high",
      options: [
        { value: "high", label: "High" },
        { value: "xhigh", label: "Extra High" },
        { value: "max", label: "Max" },
      ],
    },
    {
      id: "fast",
      label: "Fast",
      kind: "toggle",
      value: "false",
      options: [
        { value: "true", label: "On" },
        { value: "false", label: "Off" },
      ],
    },
  ],
};

const haiku: AgentModel = {
  id: "claude:haiku-4.5",
  harness: "claude",
  name: "Haiku 4.5",
  settings: [
    {
      id: "thinking",
      label: "Thinking",
      kind: "toggle",
      value: "false",
      options: [
        { value: "true", label: "On" },
        { value: "false", label: "Off" },
      ],
    },
  ],
};

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("model settings memory", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("keeps valid current values when merging onto a model", () => {
    expect(mergeModelSettings(opus, { effort: "xhigh", fast: "true" })).toEqual({
      effort: "xhigh",
      fast: "true",
    });
  });

  it("drops values the new model does not support", () => {
    expect(mergeModelSettings(haiku, { effort: "xhigh", fast: "true" })).toEqual({
      thinking: "false",
    });
  });

  it("maps extra-high onto Claude's xhigh", () => {
    expect(mergeModelSettings(opus, { effort: "extra-high" })).toEqual({
      effort: "xhigh",
      fast: "false",
    });
  });

  it("remembers extra-high and fast across models that support them", () => {
    saveLastModelSettings({ effort: "xhigh", fast: "true" });
    expect(preferredModelSettings(opus)).toEqual({
      effort: "xhigh",
      fast: "true",
    });
    expect(preferredModelSettings(haiku)).toEqual({ thinking: "false" });
  });

  it("merges newly saved settings into previously stored ones", () => {
    saveLastModelSettings({ effort: "xhigh", fast: "true" });
    saveLastModelSettings({ thinking: "true" });
    expect(loadLastModelSettings()).toEqual({
      effort: "xhigh",
      fast: "true",
      thinking: "true",
    });
  });

  it("applies stored preferences over a session's current values", () => {
    saveLastModelSettings({ effort: "xhigh", fast: "true" });
    expect(preferredModelSettings(opus, { effort: "high", fast: "false" })).toEqual({
      effort: "xhigh",
      fast: "true",
    });
  });

  it("fill mode keeps stored preferences when the session still has defaults", () => {
    saveLastModelSettings({ effort: "xhigh", fast: "true" });
    saveLastModelSettings({ effort: "high", fast: "false" }, "fill");
    expect(loadLastModelSettings()).toEqual({
      effort: "xhigh",
      fast: "true",
    });
  });

  it("fill mode records session values that have not been stored yet", () => {
    saveLastModelSettings({ effort: "xhigh" }, "fill");
    expect(loadLastModelSettings()).toEqual({ effort: "xhigh" });
  });

  it("uses the current session when nothing has been stored yet", () => {
    expect(preferredModelSettings(opus, { effort: "xhigh", fast: "true" })).toEqual({
      effort: "xhigh",
      fast: "true",
    });
  });

  it("treats OpenCode variant as the effort setting", () => {
    const model: AgentModel = {
      id: "opencode:some-cloud/spark-1",
      harness: "opencode",
      name: "Spark 1",
      nativeId: "some-cloud/spark-1",
      settings: [
        {
          id: "variant",
          label: "Variant",
          kind: "select",
          value: "medium",
          options: [
            { value: "minimal", label: "Minimal" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
            { value: "xhigh", label: "Extra High" },
          ],
        },
      ],
    };
    expect(modelEffortSetting(model)?.id).toBe("variant");
    expect(mergeModelSettings(model, { variant: "high" })).toEqual({
      variant: "high",
    });
  });
});

describe("provider defaults", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("remembers a model per provider without changing the default provider", () => {
    saveLastModelChoice("cursor", "cursor:grok-4.6");
    saveDefaultModel("claude", "claude:opus-5");
    saveDefaultModel("opencode", "opencode:glm-5");
    expect(loadLastModelChoice()).toEqual({
      harness: "cursor",
      model: "cursor:grok-4.6",
    });
    expect(loadDefaultModels()).toEqual({
      cursor: "cursor:grok-4.6",
      claude: "claude:opus-5",
      opencode: "opencode:glm-5",
    });
    expect(preferredModelId("claude")).toBe("claude:opus-5");
    expect(preferredModelId("cursor")).toBe("cursor:grok-4.6");
  });

  it("falls back to lastModel for the default provider when no map exists", () => {
    localStorage.setItem(
      "bycoda.lastModel",
      JSON.stringify({ harness: "cursor", model: "cursor:grok-4.6" }),
    );
    expect(preferredModelId("cursor")).toBe("cursor:grok-4.6");
    expect(preferredModelId("claude")).toBe(defaultModelId("claude"));
  });

  it("uses the saved default provider and its model for new sessions", () => {
    saveLastModelChoice("claude", "claude:opus-5");
    expect(defaultSessionChoice()).toEqual({
      harness: "claude",
      model: "claude:opus-5",
    });
  });

  it("keeps catalog defaults when nothing is saved", () => {
    expect(defaultSessionChoice()).toEqual({
      harness: "cursor",
      model: defaultModelId("cursor"),
    });
  });

  it("swaps a hidden default provider for the first enabled one", () => {
    saveLastModelChoice("claude", "claude:opus-5");
    setProjectProviderHidden("/repo/a", "claude", true);
    expect(defaultSessionChoice("/repo/a")).toEqual({
      harness: "codex",
      model: defaultModelId("codex"),
    });
    expect(defaultSessionChoice("/repo/b")).toEqual({
      harness: "claude",
      model: "claude:opus-5",
    });
  });

  it("uses a project's own provider and model when set", () => {
    saveLastModelChoice("claude", "claude:opus-5");
    setProjectDefaultProvider("/repo/a", "cursor", "cursor:composer-2.5");
    expect(defaultSessionChoice("/repo/a")).toEqual({
      harness: "cursor",
      model: "cursor:composer-2.5",
    });
    expect(defaultSessionChoice("/repo/b")).toEqual({
      harness: "claude",
      model: "claude:opus-5",
    });
  });

  it("keeps a provider the project still allows", () => {
    setProjectProviderHidden("/repo/a", "cursor", true);
    expect(firstEnabledHarness("/repo/a", "claude")).toBe("claude");
    expect(firstEnabledHarness("/repo/a", "cursor")).toBe("claude");
  });

  it("keeps the six most recently used unique models", () => {
    saveRecentModelChoice("claude", "claude:opus-5");
    saveRecentModelChoice("cursor", "cursor:composer-2.5");
    saveRecentModelChoice("grok", "grok:grok-4.6");
    saveRecentModelChoice("opencode", "opencode:glm-5");
    saveRecentModelChoice("pi", "pi:default");
    saveRecentModelChoice("omp", "omp:default");
    saveRecentModelChoice("fx", "fx:zai/glm-5.2-fast");
    saveRecentModelChoice("cursor", "cursor:composer-2.5");

    expect(loadRecentModelChoices()).toEqual([
      { harness: "cursor", model: "cursor:composer-2.5" },
      { harness: "fx", model: "fx:zai/glm-5.2-fast" },
      { harness: "omp", model: "omp:default" },
      { harness: "pi", model: "pi:default" },
      { harness: "opencode", model: "opencode:glm-5" },
      { harness: "grok", model: "grok:grok-4.6" },
    ]);
  });
});

describe("model picker tabs", () => {
  const available = (id: HarnessId) => id === "claude" || id === "fx" || id === "cursor";

  it("starts with favorites then installed providers", () => {
    expect(modelPickerTabs(available)).toEqual(["favorites", "claude", "cursor", "fx"]);
  });

  it("wraps left and right across favorites and providers", () => {
    expect(stepModelPickerTab("favorites", 1, available)).toBe("claude");
    expect(stepModelPickerTab("claude", 1, available)).toBe("cursor");
    expect(stepModelPickerTab("fx", 1, available)).toBe("favorites");
    expect(stepModelPickerTab("favorites", -1, available)).toBe("fx");
  });

  it("treats an unavailable current tab as the start of the list", () => {
    expect(stepModelPickerTab("pi", 1, available)).toBe("claude");
  });

  it("falls back to favorites when the current tab is hidden", () => {
    expect(coerceModelPickerTab("pi", available)).toBe("favorites");
    expect(coerceModelPickerTab("cursor", available)).toBe("cursor");
    expect(coerceModelPickerTab("favorites", available)).toBe("favorites");
  });
});

describe("picker provider visibility", () => {
  beforeEach(mockLocalStorage);
  afterEach(mockLocalStorage);

  it("shows every provider until the user hides one", () => {
    expect(loadHiddenPickerProviders()).toEqual([]);
    expect(isPickerProviderVisible("pi")).toBe(true);
    savePickerProviderVisible("pi", false);
    savePickerProviderVisible("omp", false);
    expect(isPickerProviderVisible("pi")).toBe(false);
    expect(isPickerProviderVisible("omp")).toBe(false);
    expect(isPickerProviderVisible("claude")).toBe(true);
    expect(loadHiddenPickerProviders()).toEqual(["pi", "omp"]);
    savePickerProviderVisible("pi", true);
    expect(isPickerProviderVisible("pi")).toBe(true);
    expect(loadHiddenPickerProviders()).toEqual(["omp"]);
  });

  it("omits hidden providers even before an install probe", () => {
    savePickerProviderVisible("fx", false);
    expect(showProviderInModelPicker("fx", true, false)).toBe(false);
    expect(showProviderInModelPicker("claude", true, false)).toBe(true);
  });

  it("omits uninstalled providers after the probe, keeps them before", () => {
    expect(showProviderInModelPicker("pi", false, false)).toBe(true);
    expect(showProviderInModelPicker("pi", false, true)).toBe(false);
    expect(showProviderInModelPicker("pi", true, true)).toBe(true);
  });

  it("keeps the ACP Agent provider's saved choices when they are read back", () => {
    savePickerProviderVisible("acp", false);
    expect(isPickerProviderVisible("acp")).toBe(false);
    saveLastModelChoice("acp", "acp:agent-1");
    expect(loadLastModelChoice()).toEqual({ harness: "acp", model: "acp:agent-1" });
    expect(loadDefaultModels()).toMatchObject({ acp: "acp:agent-1" });
  });
});

describe("models turned off in settings", () => {
  beforeEach(() => {
    mockLocalStorage();
    resetHarnessModelOverlays();
    resetDisabledModels();
  });
  afterEach(() => {
    mockLocalStorage();
    resetDisabledModels();
  });

  it("leaves a turned-off model out of the offered list and the default", () => {
    expect(defaultModelId("claude")).toBe("claude:opus-5-5");
    saveModelEnabled("claude:opus-5-5", false);

    expect(isModelEnabled("claude:opus-5-5")).toBe(false);
    expect(modelsFor("claude").map((model) => model.id)).not.toContain("claude:opus-5-5");
    expect(catalogModelsFor("claude").map((model) => model.id)).toContain("claude:opus-5-5");
    expect(defaultModelId("claude")).not.toBe("claude:opus-5-5");
    expect(resolveModel("claude").id).not.toBe("claude:opus-5-5");

    saveModelEnabled("claude:opus-5-5", true);
    expect(defaultModelId("claude")).toBe("claude:opus-5-5");
  });

  it("does not start new conversations on a turned-off saved default", () => {
    saveLastModelChoice("claude", "claude:sonnet-5");
    saveRecentModelChoice("claude", "claude:sonnet-5");
    setProjectDefaultProvider("/repo", "claude", "claude:sonnet-5");
    saveModelEnabled("claude:sonnet-5", false);

    expect(preferredModelId("claude")).not.toBe("claude:sonnet-5");
    expect(defaultSessionChoice("/repo").model).not.toBe("claude:sonnet-5");
    expect(loadRecentModelChoices()).toEqual([]);
  });

  it("still resolves a turned-off model for a conversation that uses it", () => {
    saveModelEnabled("claude:sonnet-5", false);
    expect(resolveModel("claude", "claude:sonnet-5").id).toBe("claude:sonnet-5");
    expect(nativeModelId("claude:sonnet-5")).toBe("claude-sonnet-5");
  });

  it("keeps the full list when every model of a provider is turned off", () => {
    for (const model of catalogModelsFor("grok")) {
      saveModelEnabled(model.id, false);
    }
    expect(modelsFor("grok")).toEqual(catalogModelsFor("grok"));
  });
});

describe("live catalog overlays", () => {
  afterEach(() => {
    resetHarnessModelOverlays();
  });

  it("retains a saved Codex model and settings before its catalog loads", () => {
    resetHarnessModelOverlays();
    const model = resolveModel("codex", "codex:gpt-5.6-sol");
    expect(model).toMatchObject({
      id: "codex:gpt-5.6-sol",
      harness: "codex",
      name: "GPT-5.6-Sol",
      nativeId: "gpt-5.6-sol",
    });
    expect(
      mergeModelSettings(model, {
        reasoningEffort: "high",
        serviceTier: "priority",
      }),
    ).toEqual({ reasoningEffort: "high", serviceTier: "priority" });
    expect(resolveModel("codex")).toMatchObject({
      id: "",
      harness: "codex",
      name: "Codex",
    });
  });

  it("is empty until a CLI catalog replaces the fallback list", () => {
    expect(hasLiveCatalog("pi")).toBe(false);
    setHarnessModels("pi", [
      {
        id: "pi:opus",
        harness: "pi",
        name: "Opus",
        nativeId: "anthropic/opus",
      },
    ]);
    expect(hasLiveCatalog("pi")).toBe(true);
    expect(hasLiveCatalog("omp")).toBe(false);
  });

  it("does not count a stand-in fallback list as the live catalog", () => {
    const fallback = [{ id: "pi:opus", harness: "pi" as const, name: "Opus", nativeId: "opus" }];
    setHarnessModels("pi", fallback, false);
    expect(modelsFor("pi").map((model) => model.id)).toEqual(["pi:opus"]);
    expect(hasLiveCatalog("pi")).toBe(false);
    setHarnessModels("pi", fallback);
    expect(hasLiveCatalog("pi")).toBe(true);
  });

  it("keeps saved Claude versions distinct from a live alias", () => {
    const live = [
      {
        id: "claude:sonnet",
        harness: "claude" as const,
        name: "Sonnet 5",
        nativeId: "sonnet",
      },
      {
        id: "claude:opus",
        harness: "claude" as const,
        name: "Opus 5",
        nativeId: "opus",
      },
    ];

    setHarnessModels("claude", live);
    expect(newSession("claude", "/repo", "claude:opus-5").model).toBe("claude:opus-5");
    const saved = resolveModel("claude", "claude:opus-5-5");
    expect(saved.id).toBe("claude:opus-5-5");
    expect(nativeModelId(saved)).toBe("claude-opus-5-5");

    // A relaunch starts with the built-in catalog until discovery completes.
    resetHarnessModelOverlays();
    const alias = resolveModel("claude", "claude:opus");
    expect(alias.id).toBe("claude:opus");
    expect(nativeModelId(alias)).toBe("opus");
    expect(newSession("claude", "/repo", "claude:opus").model).toBe("claude:opus");
  });

  it("keeps Opus 5.5 when the live catalog drops it", () => {
    // The CLI no longer advertises claude-opus-5-5, so every lookup for the
    // saved id misses. `opus-5-5` prefix-matches both `opus` and `opus-5`;
    // it must not settle for the alias, which silently ran Opus 5.
    setHarnessModels("claude", [
      {
        id: "claude:opus",
        harness: "claude" as const,
        name: "Opus",
        nativeId: "opus",
      },
      {
        id: "claude:opus-5",
        harness: "claude" as const,
        name: "Opus 5",
        nativeId: "claude-opus-5",
      },
      {
        id: "claude:sonnet",
        harness: "claude" as const,
        name: "Sonnet",
        nativeId: "sonnet",
      },
    ]);

    expect(resolveModel("claude", "claude:opus-5-5").id).toBe("claude:opus-5-5");
    expect(nativeModelId("claude:opus-5-5")).toBe("claude-opus-5-5");
    expect(encodeModelLaunchId("claude:opus-5-5")).toBe("claude-opus-5-5");
  });

  it("prefers the bundled versioned model over a singleton fuzzy match", () => {
    // Live catalog has only Opus 5, so `opus-5-5` prefix-matches that one
    // row. Returning it would give ModelSettings the wrong AgentModel for a
    // session saved on 5.5.
    setHarnessModels("claude", [
      {
        id: "claude:opus-5",
        harness: "claude" as const,
        name: "Opus 5",
        nativeId: "claude-opus-5",
      },
    ]);
    expect(resolveModel("claude", "claude:opus-5-5").id).toBe("claude:opus-5-5");
  });

  it("keeps a saved Claude version missing from both catalogs", () => {
    setHarnessModels("claude", [
      {
        id: "claude:sonnet",
        harness: "claude",
        name: "Sonnet",
        nativeId: "sonnet",
      },
      {
        id: "claude:opus-5",
        harness: "claude",
        name: "Opus 5",
        nativeId: "claude-opus-5",
      },
    ]);

    const model = resolveModel("claude", "claude:opus-5-6");
    expect(model).toMatchObject({
      id: "claude:opus-5-6",
      harness: "claude",
      nativeId: "claude-opus-5-6",
    });
    expect(newSession("claude", "/repo", "claude:opus-5-6").model).toBe("claude:opus-5-6");
    expect(nativeModelId(model)).toBe("claude-opus-5-6");

    const dotted = resolveModel("claude", "claude:opus-4.8");
    expect(dotted).toMatchObject({
      id: "claude:opus-4.8",
      nativeId: "claude-opus-4-8",
    });
    expect(nativeModelId("claude:opus-4.8")).toBe("claude-opus-4-8");
  });

  it("prefixes a short live-catalog native id before launching", () => {
    setHarnessModels("claude", [
      {
        id: "claude:opus-5-5",
        harness: "claude" as const,
        name: "Opus 5.5",
        nativeId: "opus-5-5",
      },
    ]);
    expect(nativeModelId("claude:opus-5-5")).toBe("claude-opus-5-5");
    expect(
      nativeModelId({
        id: "claude:opus-5-5",
        harness: "claude",
        name: "Opus 5.5",
        nativeId: "opus-5-5",
      }),
    ).toBe("claude-opus-5-5");
  });

  it("rebuilds a Claude native id for a key no list knows", () => {
    expect(nativeModelId("claude:opus-4-8")).toBe("claude-opus-4-8");
    expect(nativeModelId("claude:opus-4-7")).toBe("claude-opus-4-7");
    expect(nativeModelId("claude:haiku-4-5")).toBe("claude-haiku-4-5");
    expect(nativeModelId("claude:opus-6")).toBe("claude-opus-6");
  });

  it("leaves a bare Claude alias and other providers alone", () => {
    expect(nativeModelId("claude:opus")).toBe("opus");
    expect(nativeModelId("claude:sonnet")).toBe("sonnet");
    expect(nativeModelId("codex:gpt-5.6-unreleased")).toBe("gpt-5.6-unreleased");
    expect(nativeModelId("openrouter:vendor/custom-model")).toBe("openrouter:vendor/custom-model");
    expect(nativeModelId("opencode:openrouter/vendor/model:free")).toBe(
      "openrouter/vendor/model:free",
    );
    expect(nativeModelId("openrouter/vendor/model:free")).toBe("openrouter/vendor/model:free");
  });

  it("resolves a catalog model by a native ID containing a colon", () => {
    const model = {
      id: "opencode:openrouter/vendor/model:free",
      harness: "opencode" as const,
      name: "Model Free",
      nativeId: "openrouter/vendor/model:free",
    };
    setHarnessModels("opencode", [
      { id: "opencode:other/model", harness: "opencode", name: "Other", nativeId: "other/model" },
      model,
    ]);

    expect(resolveModel("opencode", model.nativeId)).toMatchObject(model);
    expect(resolveModel("codex", "openrouter:vendor/custom-model").nativeId).toBe(
      "openrouter:vendor/custom-model",
    );
  });

  it("keeps a lone fuzzy match for a versioned id", () => {
    setHarnessModels("claude", [
      {
        id: "claude:opus-4-6",
        harness: "claude" as const,
        name: "Opus 4.6",
        nativeId: "claude-opus-4-6",
      },
    ]);
    expect(resolveModel("claude", "claude-opus-4-6").nativeId).toBe("claude-opus-4-6");
  });

  it("keeps a live Opus 5.5 id on Opus 5.5 across relaunch", () => {
    setHarnessModels("claude", [
      {
        id: "claude:opus-5-5",
        harness: "claude" as const,
        name: "Claude Opus 5.5",
        nativeId: "claude-opus-5-5",
      },
    ]);
    expect(resolveModel("claude", "claude:opus-5-5").nativeId).toBe("claude-opus-5-5");

    resetHarnessModelOverlays();
    expect(resolveModel("claude", "claude:opus-5-5").id).toBe("claude:opus-5-5");
    expect(resolveModel("claude", "claude:opus-5").id).toBe("claude:opus-5");
    expect(resolveModel("claude", "claude:opus").id).toBe("claude:opus");
  });

  it("keeps a saved alias when live discovery lists only versions", () => {
    setHarnessModels("claude", [
      {
        id: "claude:opus-5-20260101",
        harness: "claude" as const,
        name: "Opus 5",
        nativeId: "claude-opus-5-20260101",
      },
      {
        id: "claude:opus-5-5",
        harness: "claude" as const,
        name: "Opus 5.5",
        nativeId: "claude-opus-5-5",
      },
    ]);
    const alias = resolveModel("claude", "claude:opus");
    expect(alias.id).toBe("claude:opus");
    expect(nativeModelId(alias)).toBe("opus");
  });
});

/**
 * A bundled entry may omit `nativeId`, which means "the key minus the harness
 * prefix is the native id" (`opencode:glm-5` → `glm-5`). An explicit `""` means
 * "omit --model and let the CLI choose", which is a real value.
 */
function expectedNative(id: string, nativeId?: string): string {
  if (nativeId !== undefined) return nativeId;
  const colon = id.indexOf(":");
  return colon >= 0 ? id.slice(colon + 1) : id;
}

function bundledByHarness(): Map<string, AgentModel[]> {
  const grouped = new Map<string, AgentModel[]>();
  for (const model of MODELS) {
    const list = grouped.get(model.harness) ?? [];
    list.push(model);
    grouped.set(model.harness, list);
  }
  return grouped;
}

describe("every bundled model resolves to its own native id", () => {
  beforeEach(() => resetHarnessModelOverlays());

  it("with no live catalog (first turn after launch)", () => {
    const wrong: string[] = [];
    for (const [harness, models] of bundledByHarness()) {
      for (const model of models) {
        const got = nativeModelId(model.id);
        const want = expectedNative(model.id, model.nativeId);
        if (got !== want) {
          wrong.push(`${harness}  ${model.id}  want ${want}  got ${got}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("with a live catalog that dropped the model (stale overlay)", () => {
    const wrong: string[] = [];
    for (const [harness, models] of bundledByHarness()) {
      setHarnessModels(harness as never, [models[0]]);
      for (const model of models) {
        const got = nativeModelId(model.id);
        const want = expectedNative(model.id, model.nativeId);
        if (got !== want) {
          wrong.push(`${harness}  ${model.id}  want ${want}  got ${got}`);
        }
      }
      resetHarnessModelOverlays();
    }
    expect(wrong).toEqual([]);
  });

  it("resolveModel never returns a model from another harness", () => {
    const wrong: string[] = [];
    for (const [harness, models] of bundledByHarness()) {
      setHarnessModels(harness as never, [models[0]]);
      for (const model of models) {
        const resolved = resolveModel(harness as never, model.id);
        if (resolved.harness !== harness) {
          wrong.push(`${harness}  ${model.id}  resolved to ${resolved.id} (${resolved.harness})`);
        }
      }
      resetHarnessModelOverlays();
    }
    expect(wrong).toEqual([]);
  });

  it("encodeModelLaunchId never drops a provider prefix", () => {
    const wrong: string[] = [];
    for (const [harness, models] of bundledByHarness()) {
      setHarnessModels(harness as never, [models[0]]);
      for (const model of models) {
        const launch = encodeModelLaunchId(model.id, { effort: "high" });
        const base = launch.split("[")[0];
        const want = expectedNative(model.id, model.nativeId);
        if (base !== want) {
          wrong.push(`${harness}  ${model.id}  want ${want}  got ${base}`);
        }
      }
      resetHarnessModelOverlays();
    }
    expect(wrong).toEqual([]);
  });
});

describe("host and browser model preference storage split", () => {
  afterEach(() => {
    mockLocalStorage();
    resetDisabledModels();
    vi.restoreAllMocks();
  });

  it("keeps the host fallback and cache mutation silent when storage is missing", () => {
    Reflect.deleteProperty(globalThis, "localStorage");
    resetDisabledModels();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(loadLastModelSettings()).toEqual({});
    expect(loadFavoriteModels()).toEqual([]);
    expect(loadModelPickerTab()).toBe("favorites");
    expect(loadHiddenPickerProviders()).toEqual([]);
    expect(loadDefaultModels()).toEqual({});
    expect(loadLastModelChoice()).toBeNull();
    expect(loadRecentModelChoices()).toEqual([]);
    expect(isModelEnabled("claude:host-test")).toBe(true);
    saveModelEnabled("claude:host-test", false);
    expect(isModelEnabled("claude:host-test")).toBe(false);
    saveLastModelSettings({ effort: "high" });
    saveFavoriteModels(["claude:host-test"]);
    saveModelPickerTab("claude");
    savePickerProviderVisible("claude", false);
    saveLastModelChoice("claude", "claude:host-test");
    expect(saveRecentModelChoice("claude", "claude:host-test")).toEqual([
      { harness: "claude", model: "claude:host-test" },
    ]);
    expect(warning).not.toHaveBeenCalled();
  });

  it("reports a browser getter SecurityError together with the fallback", () => {
    const error = new DOMException("blocked", "SecurityError");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw error;
      },
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(loadLastModelSettings()).toEqual({});
    expect(warning).toHaveBeenCalledWith("Model preferences storage failed", error);
  });

  it("reports existing storage parse and quota errors", () => {
    mockLocalStorage();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(localStorage, "getItem").mockReturnValue("{");
    expect(loadLastModelSettings()).toEqual({});
    expect(warning.mock.calls[0]?.[1]).toBeInstanceOf(SyntaxError);
    const error = new DOMException("full", "QuotaExceededError");
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw error;
    });
    saveFavoriteModels(["claude:host-test"]);
    expect(warning).toHaveBeenCalledWith("Model preferences storage failed", error);
  });
});

describe("cross-provider delegation settings", () => {
  const delegationModel = {
    id: "codex:gpt-delegation",
    harness: "codex" as const,
    name: "GPT Delegation",
    settings: [
      {
        id: "effort",
        label: "Reasoning",
        kind: "select" as const,
        value: "high",
        options: [
          { value: "high", label: "High" },
          { value: "low", label: "Low" },
        ],
      },
    ],
  };
  const subagents = JSON.stringify([{ harness: "claude", model: "claude:opus-5-5" }]);
  const advisor = JSON.stringify({ harness: "claude", model: "claude:sonnet-5" });
  const parent = JSON.stringify({
    parentSessionId: "p",
    runId: "r",
    kind: "subagent",
    model: "codex:gpt-delegation",
    startedAt: 1,
  });

  beforeEach(() => {
    mockLocalStorage();
    setHarnessModels("codex", [delegationModel]);
  });

  afterEach(() => {
    resetHarnessModelOverlays();
    mockLocalStorage();
  });

  it("keeps the reserved keys when the model is merged", () => {
    const merged = mergeModelSettings(delegationModel, {
      effort: "low",
      crossSubagents: subagents,
      crossAdvisor: advisor,
    });
    expect(merged).toEqual({ effort: "low", crossSubagents: subagents, crossAdvisor: advisor });
  });

  it("drops a reserved value that does not decode", () => {
    const merged = mergeModelSettings(delegationModel, { crossAdvisor: "garbage" });
    expect(merged).not.toHaveProperty("crossAdvisor");
  });

  it("carries the parent link through a merge, the way a child keeps its link", () => {
    const merged = mergeModelSettings(delegationModel, { delegationParent: parent });
    expect(merged).toEqual({ effort: "high", delegationParent: parent });
  });

  it("excludes delegation choices from saved and previously stored settings", () => {
    localStorage.setItem(
      "bycoda.lastModelSettings",
      JSON.stringify({ effort: "high", crossAdvisor: advisor, advisor: "opus" }),
    );
    expect(loadLastModelSettings()).toEqual({ effort: "high" });
    saveLastModelSettings({
      effort: "low",
      crossSubagents: subagents,
      crossAdvisor: advisor,
      subagentModel: "sonnet",
    });
    expect(loadLastModelSettings()).toEqual({ effort: "low" });
    expect(JSON.parse(localStorage.getItem("bycoda.lastModelSettings")!)).toEqual({
      effort: "low",
    });
  });

  it("never saves a delegation parent link as last-used settings", () => {
    saveLastModelSettings({ effort: "low", delegationParent: parent });
    expect(loadLastModelSettings()).toEqual({ effort: "low" });
    saveLastModelSettings({ delegationParent: parent }, "fill");
    expect(loadLastModelSettings()).not.toHaveProperty("delegationParent");
  });
});

describe("product model resolution", () => {
  beforeEach(() => {
    mockLocalStorage();
    resetDisabledModels();
    resetHarnessModelOverlays();
  });
  afterEach(() => {
    resetHarnessModelOverlays();
    resetDisabledModels();
  });
  it("prefers product model over catalog order and updates on refresh", () => {
    setHarnessModels("claude", [
      { id: "claude:sonnet", nativeId: "sonnet", harness: "claude", name: "Sonnet" },
      { id: "claude:opus", nativeId: "opus", harness: "claude", name: "Opus" },
    ]);
    expect(defaultModelId("claude")).toBe("claude:opus");
    saveDefaultModel("claude", "claude:sonnet");
    expect(preferredModelId("claude")).toBe("claude:sonnet");
    setHarnessModels("claude", [{ id: "claude:other", harness: "claude", name: "Other" }]);
    expect(defaultModelId("claude")).toBe("claude:other");
  });
  it("falls back when preferred model is disabled", () => {
    setHarnessModels("claude", [
      { id: "claude:opus", nativeId: "opus", harness: "claude", name: "Opus" },
      { id: "claude:sonnet", nativeId: "sonnet", harness: "claude", name: "Sonnet" },
    ]);
    saveModelEnabled("claude:opus", false);
    expect(defaultModelId("claude")).toBe("claude:sonnet");
  });
});

it("does not remember generated delegation when saving unrelated settings", () => {
  mockLocalStorage();
  saveLastModelSettings({
    effort: "high",
    advisor: "default",
    subagentModel: "haiku",
    crossAdvisor: JSON.stringify({
      harness: "claude",
      model: "claude:opus",
      providerAccountId: "a",
    }),
  });
  expect(loadLastModelSettings()).toEqual({ effort: "high" });
});
