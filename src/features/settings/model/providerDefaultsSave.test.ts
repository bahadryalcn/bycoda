// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  saveDefaultsDraft,
  saveDefaultsTargets,
  saveDefaultsTargetsWithDelegation,
} from "./providerDefaultsSave";
import { prepareDefaultsDraft } from "./providerDefaultsSupport";
import { EMPTY_MODEL_ROUTING } from "../../../shared/model/host-contracts/model-routing";
import { EMPTY_DRAFT, type DefaultsTarget } from "./providerDefaultsDraft";
import {
  accountSessionDefaults,
  loadGlobalSessionDefaults,
  saveAccountSessionDefaults,
} from "../../sessions/public/providerSessionDefaults";
import { saveDefaultModel, setHarnessModels } from "../../sessions/public/models";

beforeEach(() => {
  localStorage.clear();
});

it("attempts every target, reports partial refusal, and retries only failed targets", () => {
  const targets: DefaultsTarget[] = [
    { kind: "global" },
    { kind: "project", path: "C:/one" },
    { kind: "project", path: "C:/two" },
  ];
  const save = vi
    .fn()
    .mockReturnValueOnce({ state: "saved" })
    .mockReturnValueOnce({ state: "unsaved", message: "Storage refused" })
    .mockReturnValueOnce({ state: "saved" });
  const result = saveDefaultsTargets(EMPTY_DRAFT, targets, save);
  expect(result.saved).toEqual([targets[0], targets[2]]);
  expect(result.failed).toEqual([{ target: targets[1], message: "Storage refused" }]);
  save.mockReset().mockReturnValue({ state: "saved" });
  expect(
    saveDefaultsTargets(
      EMPTY_DRAFT,
      result.failed.map((entry) => entry.target),
      save,
    ).failed,
  ).toEqual([]);
  expect(save).toHaveBeenCalledExactlyOnceWith(EMPTY_DRAFT, targets[1]);
});

it("continues after thrown storage errors", () => {
  const save = vi
    .fn()
    .mockImplementationOnce(() => {
      throw new Error("Offline");
    })
    .mockReturnValueOnce({ state: "saved" });
  const result = saveDefaultsTargets(
    EMPTY_DRAFT,
    [{ kind: "global" }, { kind: "project", path: "C:/one" }],
    save,
  );
  expect(result.failed[0]?.message).toBe("Offline");
  expect(result.saved).toHaveLength(1);
});

it("saves Global delegation to the Host first and keeps other targets retryable independently", async () => {
  const draft = { ...EMPTY_DRAFT, providers: { claude: { extras: { crossSubagents: "[]" } } } };
  const order: string[] = [];
  const host = {
    saveChanges: vi.fn(async () => {
      order.push("host");
      return { ...structuredClone(EMPTY_MODEL_ROUTING), version: 1, updatedAt: 1 };
    }),
  };
  const save = vi.fn((_draft, target) => {
    order.push(target.kind);
    return { state: "saved" as const };
  });
  const targets = [{ kind: "global" } as const, { kind: "project", path: "/one" } as const];
  const outcome = await saveDefaultsTargetsWithDelegation(draft, targets, host, save);
  expect(order).toEqual(["host", "global", "project"]);
  expect(outcome.failed).toEqual([]);
  expect(host.saveChanges).toHaveBeenCalledExactlyOnceWith(draft);
  host.saveChanges.mockRejectedValueOnce(new Error("Conflict"));
  save.mockClear();
  const failed = await saveDefaultsTargetsWithDelegation(draft, targets, host, save);
  expect(failed.failed).toEqual([{ target: targets[0], message: "Conflict" }]);
  expect(save).toHaveBeenCalledExactlyOnceWith(draft, targets[1]);
});

it("project targets and older Hosts keep renderer-only saves", async () => {
  const draft = { ...EMPTY_DRAFT, providers: { claude: { extras: { crossAdvisor: "auto" } } } };
  const host = { saveChanges: vi.fn() };
  const save = vi.fn(() => ({ state: "saved" as const }));
  const targets = [
    { kind: "project", path: "/one" } as const,
    { kind: "project", path: "/two" } as const,
  ];
  expect((await saveDefaultsTargetsWithDelegation(draft, targets, host, save)).saved).toEqual(
    targets,
  );
  expect(host.saveChanges).not.toHaveBeenCalled();
  expect(
    (await saveDefaultsTargetsWithDelegation(draft, [{ kind: "global" }], undefined, save)).failed,
  ).toEqual([]);
});

it("clears conflicting account overrides on Global All providers saves while preserving model and untouched extras", () => {
  saveAccountSessionDefaults("claude", "work", {
    model: "claude-opus-4-6",
    effort: "low",
    runtimeMode: "auto",
    extras: { fast: "false", context: "1m" },
  });
  saveAccountSessionDefaults("codex", "personal", {
    model: "gpt-5.4",
    effort: "medium",
    extras: { serviceTier: "default" },
  });

  const outcome = saveDefaultsDraft(
    {
      providerScope: "all",
      accounts: {},
      providers: {
        claude: { effort: "high", runtimeMode: "full-access", extras: { fast: "true" } },
        codex: { effort: "high", runtimeMode: "full-access", extras: { serviceTier: "fast" } },
      },
    },
    { kind: "global" },
  );
  expect(outcome).toEqual({ state: "saved" });
  expect(loadGlobalSessionDefaults().claude).toEqual({
    effort: "high",
    runtimeMode: "full-access",
    extras: { fast: "true" },
  });
  expect(loadGlobalSessionDefaults().codex).toEqual({
    effort: "high",
    runtimeMode: "full-access",
    extras: { serviceTier: "fast" },
  });
  expect(accountSessionDefaults("claude", "work")).toEqual({
    model: "claude-opus-4-6",
    extras: { context: "1m" },
  });
  expect(accountSessionDefaults("codex", "personal")).toEqual({
    model: "gpt-5.4",
  });
});

it("keeps account overrides intact on single-provider Global saves", () => {
  saveAccountSessionDefaults("claude", "work", {
    model: "claude-opus-4-6",
    effort: "low",
  });

  const outcome = saveDefaultsDraft(
    {
      accounts: {},
      providers: { claude: { effort: "high" } },
    },
    { kind: "global" },
  );
  expect(outcome).toEqual({ state: "saved" });
  expect(accountSessionDefaults("claude", "work")).toEqual({
    model: "claude-opus-4-6",
    effort: "low",
  });
});

it("uses configured default models and provider-wide settings in prepareDefaultsDraft", () => {
  setHarnessModels("codex", [
    { id: "codex:basic", name: "Basic", harness: "codex", settings: [] },
    {
      id: "codex:configured",
      name: "Configured",
      harness: "codex",
      settings: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          kind: "select",
          value: "medium",
          options: [
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
    {
      id: "codex:fast-capable",
      name: "Fast Capable",
      harness: "codex",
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
  try {
    saveDefaultModel("codex", "codex:configured");
    const prepared = prepareDefaultsDraft(
      {
        providerScope: "all",
        accounts: {},
        providers: {
          claude: {
            effort: "high",
            extras: { fast: "true" },
          },
        },
      },
      "claude",
      ["claude", "codex"],
      { kind: "global" },
    );
    expect(prepared.skipped).toEqual([]);
    expect(prepared.draft.providers.codex).toEqual({
      effort: "high",
      extras: { serviceTier: "fast" },
    });
  } finally {
    setHarnessModels("codex", []);
  }
});
