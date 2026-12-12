import { expect, it } from "vitest";
import {
  defaultsSource,
  mapDefaultsToProviders,
  type DefaultsProviderSupport,
} from "./providerDefaultsMapping";
import { withAutoCompactSettings, withAutoCompactToggle } from "../../sessions/model/autoCompact";

it("copies compaction only to providers that offer the exact control and threshold", () => {
  const model = withAutoCompactSettings({
    id: "codex:test",
    name: "Test",
    harness: "codex",
    contextWindow: 200_000,
  });
  const omp = withAutoCompactToggle({ id: "omp:test", name: "Test", harness: "omp" });
  const result = mapDefaultsToProviders(
    {
      accounts: {},
      providers: { claude: { extras: { autoCompact: "off", autoCompactWindow: "500000" } } },
    },
    "claude",
    [
      { harness: "codex", effort: [], permissions: [], extras: model.settings! },
      { harness: "omp", effort: [], permissions: [], extras: omp.settings! },
    ],
  );
  expect(result.draft.providers.omp?.extras).toEqual({ autoCompact: "off" });
  expect(result.draft.providers.codex).toBeUndefined();
  expect(result.skipped).toEqual(
    expect.arrayContaining([
      { harness: "codex", field: "autoCompact", value: "off" },
      { harness: "codex", field: "autoCompactWindow", value: "500000" },
      { harness: "omp", field: "autoCompactWindow", value: "500000" },
    ]),
  );
});

const codex: DefaultsProviderSupport = {
  harness: "codex",
  effort: ["low", "high"],
  permissions: ["full-access"],
  extras: [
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
};

it("copies supported explicit values, maps fast, and never copies model/account identities", () => {
  const draft = {
    accounts: { "claude\na": { model: "opus" } },
    providers: {
      claude: {
        model: "opus",
        effort: "high",
        runtimeMode: "full-access",
        extras: { fast: "true", crossAdvisor: "model-identity", crossSubagents: "[]" },
      },
    },
  };
  const mapped = mapDefaultsToProviders(draft, "claude", [codex]);
  expect(mapped.draft.providers.codex).toEqual({
    effort: "high",
    runtimeMode: "full-access",
    extras: { serviceTier: "fast" },
  });
  expect(mapped.draft.accounts).toEqual(draft.accounts);
  // Helpers have their own All providers choice, so they are neither copied nor reported.
  expect(mapped.skipped).toEqual([]);
  expect(draft.providers).not.toHaveProperty("codex");
});

it("reports unsupported values and preserves resets and explicit Off", () => {
  const mapped = mapDefaultsToProviders(
    {
      accounts: {},
      providers: {
        claude: {
          effort: "max",
          runtimeMode: null,
          extras: { fast: "false", crossAdvisor: "null" },
        },
      },
    },
    "claude",
    [codex],
  );
  expect(mapped.skipped).toEqual([{ harness: "codex", field: "effort", value: "max" }]);
  expect(mapped.draft.providers.codex).toEqual({
    runtimeMode: null,
    extras: { serviceTier: "default" },
  });
});

it("does not reinterpret unknown service tiers as Standard", () => {
  const claude: DefaultsProviderSupport = {
    harness: "claude",
    permissions: [],
    effort: [],
    extras: [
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
  const mapped = mapDefaultsToProviders(
    { accounts: {}, providers: { codex: { extras: { serviceTier: "flex" } } } },
    "codex",
    [claude],
  );
  expect(mapped.draft.providers.claude).toBeUndefined();
  expect(mapped.skipped).toEqual([{ harness: "claude", field: "serviceTier", value: "flex" }]);
});

it("never copies helpers to other providers", () => {
  const result = mapDefaultsToProviders(
    {
      accounts: {},
      providers: {
        claude: {
          effort: "low",
          extras: { crossSubagents: "auto", crossSubagentMaxEffort: "max" },
        },
      },
    },
    "claude",
    [codex],
  );
  expect(result.draft.providers.codex).toEqual({ effort: "low" });
  expect(result.skipped).toEqual([]);
});

it("copies the source's saved values with the edit, so every provider ends up as shown", () => {
  const mapped = mapDefaultsToProviders(
    { accounts: {}, providers: { claude: { extras: { crossSubagents: "[]" } } } },
    "claude",
    [codex],
    {
      effort: "low",
      runtimeMode: "full-access",
      extras: { crossSubagentMaxEffort: "low", imageModels: "", crossSubagents: "auto" },
    },
  );
  expect(mapped.draft.providers.codex).toEqual({
    effort: "low",
    runtimeMode: "full-access",
  });
  expect(mapped.draft.providers.claude).toEqual({ extras: { crossSubagents: "[]" } });
});

it("copies the edited provider and keeps a pending edit over another provider's saved value", () => {
  const card = { accounts: {}, providers: { claude: { effort: "high" } } };
  expect(defaultsSource(card, "antigravity", "claude")).toBe("claude");
  const both = {
    accounts: {},
    providers: { ...card.providers, codex: { runtimeMode: "full-access" } },
  };
  expect(defaultsSource(both, "codex", "claude")).toBe("codex");
  const result = mapDefaultsToProviders(
    both,
    "codex",
    [{ harness: "claude", effort: ["low", "high"], permissions: ["full-access"], extras: [] }],
    { effort: "low" },
  );
  expect(result.draft.providers.claude).toEqual({ effort: "high", runtimeMode: "full-access" });
});

it("maps portable edits from the source provider's active account when providerScope is all", () => {
  const draft = {
    providerScope: "all" as const,
    accounts: {
      "claude\nwork": {
        model: "opus",
        effort: "high",
        runtimeMode: "full-access",
        extras: { fast: "true" },
      },
    },
    providers: {},
  };
  expect(defaultsSource(draft, "antigravity", "claude")).toBe("claude");
  const mapped = mapDefaultsToProviders(draft, "claude", [codex], {}, { sourceAccountId: "work" });
  expect(mapped.draft.providers.claude).toEqual({
    effort: "high",
    runtimeMode: "full-access",
    extras: { fast: "true" },
  });
  expect(mapped.draft.providers.codex).toEqual({
    effort: "high",
    runtimeMode: "full-access",
    extras: { serviceTier: "fast" },
  });
  expect(mapped.draft.accounts).toEqual({ "claude\nwork": { model: "opus" } });
  expect(mapped.skipped).toEqual([]);
});

it("copies delegation extras across providers when no Host delegation profile is present", () => {
  const mapped = mapDefaultsToProviders(
    {
      providerScope: "all",
      accounts: {},
      providers: {
        claude: {
          effort: "high",
          extras: {
            crossSubagents: "[]",
            crossAdvisor: "auto",
            crossSubagentMaxEffort: "low",
            imageModels: "gpt-image",
          },
        },
      },
    },
    "claude",
    [codex],
    {},
    { hostDelegation: false },
  );
  expect(mapped.draft.providers.codex).toEqual({
    effort: "high",
    extras: {
      crossSubagents: "[]",
      crossAdvisor: "auto",
      crossSubagentMaxEffort: "low",
      imageModels: "gpt-image",
    },
  });
  expect(mapped.skipped).toEqual([]);
});

it("sends the source's helper values to All providers and keeps a reset on the source", () => {
  const mapped = mapDefaultsToProviders(
    {
      providerScope: "all",
      accounts: {},
      providers: { claude: { extras: { crossSubagents: "[]", crossAdvisor: null } } },
    },
    "claude",
    [codex],
  );
  expect(mapped.draft.delegation).toEqual({ crossSubagents: "[]" });
  expect(mapped.draft.providers.claude).toEqual({ extras: { crossAdvisor: null } });
  expect(mapped.draft.providers.codex).toBeUndefined();
});
