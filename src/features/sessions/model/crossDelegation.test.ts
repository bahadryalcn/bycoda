import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  DELEGATION_LIMITS,
  decodeAdvisor,
  decodeSubagents,
  encodeAdvisor,
  encodeSubagents,
  nativeAdvisor,
  type DelegateModelRef,
} from "../../../shared/model/host-contracts/delegation";
import type { AgentModel } from "./models";
import { resetDisabledModels, saveModelEnabled } from "./models";
import {
  advisorPick,
  advisorStart,
  crossDelegationSettings,
  crossDelegationSummary,
  delegationNextValue,
  delegationOptionSelected,
  delegationShortLabel,
  isDelegationSetting,
  type DelegationInput,
  type DelegationOption,
} from "./crossDelegation";
import {
  helperAccountProblems,
  withHelperAccount,
  withoutHelperAccounts,
} from "./helperAccountFix";

const CLAUDE_OPUS: AgentModel = { id: "claude:opus-5-5", harness: "claude", name: "Opus 5.5" };
const CLAUDE_SONNET: AgentModel = { id: "claude:sonnet-5", harness: "claude", name: "Sonnet 5" };
const CODEX_A: AgentModel = { id: "codex:gpt-a", harness: "codex", name: "GPT A" };
const CODEX_B: AgentModel = { id: "codex:gpt-b", harness: "codex", name: "GPT B" };
const CURSOR_C: AgentModel = { id: "cursor:composer", harness: "cursor", name: "Composer" };

const BY_HARNESS: Record<string, AgentModel[]> = {
  claude: [CLAUDE_OPUS, CLAUDE_SONNET],
  codex: [CODEX_A, CODEX_B],
  cursor: [CURSOR_C],
};

const source = {
  modelsFor: (harness: string) => BY_HARNESS[harness] ?? [],
};

function input(overrides: Partial<DelegationInput> = {}): DelegationInput {
  return {
    current: CLAUDE_OPUS,
    harnesses: ["claude", "codex", "cursor"] as DelegationInput["harnesses"],
    source: source as DelegationInput["source"],
    values: {},
    unavailable: (name) => `Unavailable · ${name}`,
    ...overrides,
  };
}

function settingsFor(overrides: Partial<DelegationInput> = {}) {
  const [subagents, advisor] = crossDelegationSettings(input(overrides));
  return { subagents, advisor };
}

const ref = (harness: string, model: string): DelegateModelRef => ({
  harness: harness as DelegateModelRef["harness"],
  model,
});

// Local storage backs the disabled-model list; provide a minimal in-memory one.
function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
      clear: () => data.clear(),
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
  });
}

beforeEach(() => {
  mockLocalStorage();
  resetDisabledModels();
});

afterEach(() => {
  resetDisabledModels();
});

describe("crossDelegationSettings", () => {
  it("shows one row for two profiles of the same sign-in and keeps the saved fixed profile", () => {
    const saved = {
      ...ref("claude", CLAUDE_OPUS.id),
      providerAccountId: "alias",
      accountChosen: true as const,
    };
    const value = encodeAdvisor(saved)!;
    const values = { [CROSS_ADVISOR_KEY]: value };
    const { advisor } = settingsFor({
      currentAccountId: "default",
      accountChoices: true,
      harnesses: ["claude"],
      source: {
        ...source,
        accounts: {
          claude: [
            { id: "default", label: "Default account" },
            { id: "alias", label: "Terminal", duplicateOf: "default" },
          ],
        },
      },
      values,
    });
    expect(advisor.options).toHaveLength(3);
    expect(advisor.options[1]?.label).toBe("Claude Code · Opus 5.5");
    expect(advisorPick(advisor, advisor.options[1]!.value)).toBe(value);
  });

  it.each([
    {},
    { currentAccountId: "default" },
    { currentAccountId: "default", chatAccountKnown: false },
  ])("offers one advisor per model with a single Claude account (%j)", (context) => {
    const profile = { id: "default", label: "Default account" };
    const saved = {
      ...ref("claude", CLAUDE_OPUS.id),
      providerAccountId: profile.id,
      accountChosen: true as const,
    };
    for (const value of [undefined, encodeAdvisor(saved)]) {
      const values: Record<string, string> = value ? { [CROSS_ADVISOR_KEY]: value } : {};
      const { advisor } = settingsFor({
        ...context,
        accountChoices: true,
        harnesses: ["claude"],
        source: { ...source, accounts: { claude: [profile] } },
        values,
      });
      expect(advisor.options).toHaveLength(3);
      expect(advisor.options.map(({ label }) => label)).toEqual([
        "Off",
        "Claude Code · Opus 5.5",
        "Claude Code · Sonnet 5",
      ]);
      if (value) {
        const selected = advisor.options.filter((row) =>
          delegationOptionSelected(advisor, values, row.value),
        );
        expect(selected).toHaveLength(1);
        expect(advisorPick(advisor, selected[0]!.value)).toBe(value);
      }
    }
  });

  it("shows the account labels when the chat and the only offered profile differ", () => {
    const { advisor } = settingsFor({
      currentAccountId: "legacy",
      accountChoices: true,
      harnesses: ["claude"],
      source: { ...source, accounts: { claude: [{ id: "work", label: "Work" }] } },
    });
    expect(advisor.options.map(({ label }) => label)).toContain("Claude Code · Opus 5.5 · Work");
    expect(advisor.options.map(({ label }) => label)).toContain(
      "Claude Code · Opus 5.5 · Chat's account",
    );
  });

  it.each([CLAUDE_OPUS, CODEX_A])(
    "matches a legacy implicit default account for $harness",
    (model) => {
      const implicit = ref(model.harness, model.id);
      const values = {
        crossAdvisor: encodeAdvisor(implicit)!,
        crossSubagents: encodeSubagents([implicit])!,
      };
      const { advisor, subagents } = settingsFor({
        current: model,
        currentAccountId: "work",
        harnesses: [model.harness],
        accountChoices: true,
        source: {
          ...source,
          accounts: {
            [model.harness]: [
              { id: "work", label: "Work" },
              { id: "default", label: "Default" },
            ],
          },
        },
        values,
      });
      for (const setting of [advisor, subagents]) {
        expect(setting.options.some((option) => option.label.startsWith("Unavailable"))).toBe(
          false,
        );
        const selected = setting.options.filter((option) =>
          delegationOptionSelected(setting, values, option.value),
        );
        expect(selected).toHaveLength(1);
        expect(selected[0].label).toContain(
          // The advisor follows the chat, so it shows the chat's account by name.
          setting === advisor && model.harness === "claude" ? "Work" : "Default",
        );
      }
      // Native selects compare serialized values; retain the saved wire reference.
      expect(advisor.options.some((option) => option.value === values.crossAdvisor)).toBe(true);
      const explicitDefault = encodeAdvisor({ ...implicit, providerAccountId: "default" })!;
      expect(delegationNextValue(subagents, values, explicitDefault)).toBe("[]");
      expect(values.crossAdvisor).toBe(encodeAdvisor(implicit));
    },
  );

  it.each([undefined, "removed"])(
    "retains unavailable account %s when not offered",
    (providerAccountId) => {
      const saved = {
        ...ref("codex", CODEX_A.id),
        ...(providerAccountId ? { providerAccountId } : {}),
      };
      const values = { crossAdvisor: encodeAdvisor(saved)! };
      const { advisor } = settingsFor({
        harnesses: ["codex"],
        accountChoices: true,
        source: { ...source, accounts: { codex: [{ id: "work", label: "Work" }] } },
        values,
      });
      // Without an account it can only mean the one account; a removed one waits for a choice.
      expect(crossDelegationSummary(advisor, values)).toBe(
        providerAccountId ? "Codex · GPT A · Choose an account" : "Codex · GPT A · Work",
      );
    },
  );

  it("offers the chat's account first and tells a chosen account from an old saved one", () => {
    const accounts = {
      claude: [
        { id: "work", label: "Work" },
        { id: "home", label: "Home" },
      ],
      codex: [
        { id: "work", label: "Work" },
        { id: "home", label: "Home" },
      ],
    };
    const onWork = { ...ref("claude", CLAUDE_SONNET.id), providerAccountId: "work" };
    const menu = (saved: DelegateModelRef, currentAccountId: string | undefined = "home") => {
      const values = { crossAdvisor: encodeAdvisor(saved)! };
      const settings = settingsFor({
        currentAccountId,
        harnesses: ["codex", "claude"],
        accountChoices: true,
        source: { ...source, accounts },
        values,
      });
      const selected = settings.advisor.options.filter((option) =>
        delegationOptionSelected(settings.advisor, values, option.value),
      );
      expect(selected.map((option) => decodeAdvisor(option.value))).toEqual([saved]);
      return { ...settings, selected: selected[0]!.label };
    };
    const { advisor, subagents, selected } = menu(onWork);
    const labels = advisor.options.map((option) => option.label);
    expect(labels.slice(0, 5)).toEqual([
      "Off",
      "Claude Code · Opus 5.5 · Home",
      "Claude Code · Sonnet 5 · Home",
      "Claude Code · Opus 5.5 · Work",
      "Claude Code · Sonnet 5 · Work",
    ]);
    expect(labels.filter((label) => label.startsWith("Codex"))).toHaveLength(4);
    expect(advisor.description).toContain("built-in advisor");
    // Nobody chose this saved account, so the advisor is on the chat's, and its value stays.
    expect(selected).toBe("Claude Code · Sonnet 5 · Home");
    const [own, , named] = advisor.options.slice(1).map((option) => decodeAdvisor(option.value));
    expect(own).toEqual(ref("claude", CLAUDE_OPUS.id));
    expect(named).toEqual({
      ...ref("claude", CLAUDE_OPUS.id),
      providerAccountId: "work",
      accountChosen: true,
    });
    const chosen: DelegateModelRef = { ...onWork, accountChosen: true };
    expect(menu(chosen).selected).toBe("Claude Code · Sonnet 5 · Work");
    // A chosen account stays a row of its own while it is also the chat's account.
    expect(menu(chosen, "work").selected).toBe("Claude Code · Sonnet 5 · Work");
    // Extras and task helpers may not know the chat's account: no listed account stands for it.
    const unknown = settingsFor({
      harnesses: ["claude"],
      accountChoices: true,
      source: { ...source, accounts },
      values: { crossAdvisor: encodeAdvisor(ref("claude", CLAUDE_SONNET.id))! },
    }).advisor;
    expect(unknown.options.map((option) => option.label)).toEqual([
      "Off",
      "Claude Code · Opus 5.5 · Chat's account",
      "Claude Code · Sonnet 5 · Chat's account",
      "Claude Code · Opus 5.5 · Work",
      "Claude Code · Sonnet 5 · Work",
      "Claude Code · Opus 5.5 · Home",
      "Claude Code · Sonnet 5 · Home",
    ]);
    expect(decodeAdvisor(unknown.options[1]!.value)).toEqual(ref("claude", CLAUDE_OPUS.id));
    // Subagents are Host children on their own accounts.
    expect(subagents.options.filter((option) => option.label.startsWith("Claude"))).toHaveLength(4);
    const codexConversation = settingsFor({
      current: CODEX_A,
      harnesses: ["claude", "codex"],
      accountChoices: true,
      source: { ...source, accounts },
    }).advisor;
    expect(
      codexConversation.options.filter((option) => option.label.startsWith("Claude")),
    ).toHaveLength(4);
    expect(decodeAdvisor(codexConversation.options[1]!.value)?.accountChosen).toBe(true);
    expect(codexConversation.description).toBeUndefined();
  });

  it("returns the subagent and advisor rows keyed by the reserved keys", () => {
    const { subagents, advisor } = settingsFor();
    expect(subagents.id).toBe(CROSS_SUBAGENTS_KEY);
    expect(advisor.id).toBe(CROSS_ADVISOR_KEY);
    expect(isDelegationSetting(subagents)).toBe(true);
    expect(isDelegationSetting(advisor)).toBe(true);
  });

  it("lists every enabled model of every harness, with the off choice first", () => {
    const { subagents } = settingsFor();
    expect(subagents.options[0]).toEqual({ value: "", label: "Off" });
    expect(subagents.options.slice(2).map((option) => option.label)).toEqual([
      "Claude Code · Opus 5.5",
      "Claude Code · Sonnet 5",
      "Codex · GPT A",
      "Codex · GPT B",
      "Cursor · Composer",
    ]);
  });

  it("encodes each option as the JSON ref the Host decodes", () => {
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    expect(subagents.options[2]).toMatchObject({
      value: encodeAdvisor(ref("codex", "codex:gpt-a")),
      label: "Codex · GPT A",
      modelLabel: "GPT A",
    });
  });

  it("hides models the owner disabled", () => {
    saveModelEnabled(CODEX_B.id, false);
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    expect(subagents.options.map((option) => option.label)).toEqual([
      "Off",
      "Automatic",
      "Codex · GPT A",
    ]);
  });

  it("offers the current model for an independent advisor and for subagents", () => {
    const { subagents, advisor } = settingsFor();
    const advisorLabels = advisor.options.map((option) => option.label);
    const subagentLabels = subagents.options.map((option) => option.label);
    expect(advisorLabels).toContain("Claude Code · Opus 5.5");
    expect(advisorLabels).toContain("Claude Code · Sonnet 5");
    expect(subagentLabels).toContain("Claude Code · Opus 5.5");
  });

  it("keeps saved refs that are no longer offered, marked unavailable", () => {
    const saved = encodeSubagents([ref("codex", "codex:retired")]) ?? "";
    const { subagents } = settingsFor({
      harnesses: ["codex"],
      values: { [CROSS_SUBAGENTS_KEY]: saved },
    });
    expect(subagents.options.at(-1)).toMatchObject({
      value: encodeAdvisor(ref("codex", "codex:retired")),
      label: "Unavailable · Codex · Retired",
      modelLabel: "Retired",
    });
  });

  it("keeps a saved advisor that is no longer offered, marked unavailable", () => {
    const saved = encodeAdvisor(ref("codex", "codex:retired")) ?? "";
    const { advisor } = settingsFor({
      harnesses: ["codex"],
      values: { [CROSS_ADVISOR_KEY]: saved },
    });
    expect(advisor.options.at(-1)?.label).toBe("Unavailable · Codex · Retired");
  });

  it("does not add an unavailable row for a saved ref that is still offered", () => {
    const saved = encodeSubagents([ref("codex", "codex:gpt-a")]) ?? "";
    const { subagents } = settingsFor({
      harnesses: ["codex"],
      values: { [CROSS_SUBAGENTS_KEY]: saved },
    });
    expect(subagents.options.some((option) => option.label.startsWith("Unavailable"))).toBe(false);
  });
});

describe("delegationOptionSelected", () => {
  it("removes both legacy and explicit default aliases on one subagent toggle", () => {
    const implicit = ref("codex", CODEX_A.id);
    const explicit = { ...implicit, providerAccountId: "default" };
    const values = { crossSubagents: encodeSubagents([implicit, explicit])! };
    const { subagents } = settingsFor({
      harnesses: ["codex"],
      accountChoices: true,
      values,
      source: { ...source, accounts: { codex: [{ id: "default", label: "Default" }] } },
    });
    expect(
      subagents.options.filter((option) =>
        delegationOptionSelected(subagents, values, option.value),
      ),
    ).toHaveLength(1);
    expect(delegationNextValue(subagents, values, encodeAdvisor(explicit)!)).toBe("[]");
    expect(decodeSubagents(values.crossSubagents)).toHaveLength(2);
  });
  it("selects subagents by membership and Off when none are chosen", () => {
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    const values = { [CROSS_SUBAGENTS_KEY]: encodeSubagents([ref("codex", "codex:gpt-b")]) ?? "" };
    expect(delegationOptionSelected(subagents, values, "")).toBe(false);
    expect(delegationOptionSelected(subagents, values, subagents.options[3].value)).toBe(true);
    expect(delegationOptionSelected(subagents, {}, "")).toBe(true);
  });

  it("selects the advisor by equality", () => {
    const { advisor } = settingsFor({ harnesses: ["codex"] });
    const values = { [CROSS_ADVISOR_KEY]: encodeAdvisor(ref("codex", "codex:gpt-b")) ?? "" };
    expect(delegationOptionSelected(advisor, values, advisor.options[2].value)).toBe(true);
    expect(delegationOptionSelected(advisor, values, advisor.options[1].value)).toBe(false);
  });
});

describe("delegationNextValue", () => {
  it("adds and then removes one subagent in place", () => {
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    const gptA = subagents.options[2].value;
    const gptB = subagents.options[3].value;

    const added = delegationNextValue(subagents, {}, gptA);
    const both = delegationNextValue(subagents, { [CROSS_SUBAGENTS_KEY]: added }, gptB);
    expect(JSON.parse(both)).toHaveLength(2);

    const removed = delegationNextValue(subagents, { [CROSS_SUBAGENTS_KEY]: both }, gptA);
    expect(JSON.parse(removed)).toEqual([JSON.parse(gptB)]);
  });

  it("clears every subagent when Off is picked", () => {
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    expect(delegationNextValue(subagents, {}, "")).toBe("[]");
  });

  it("caps the subagent list instead of adding past the limit", () => {
    const models = Array.from({ length: DELEGATION_LIMITS.subagentModels + 1 }, (_, index) => ({
      id: `codex:m${index}`,
      harness: "codex" as const,
      name: `M${index}`,
    }));
    BY_HARNESS.codex = models;
    try {
      const { subagents } = settingsFor({ harnesses: ["codex"] });
      const full =
        encodeSubagents(
          models.slice(0, DELEGATION_LIMITS.subagentModels).map((model) => ref("codex", model.id)),
        ) ?? "";
      const extra = subagents.options.at(-1)?.value ?? "";
      expect(delegationNextValue(subagents, { [CROSS_SUBAGENTS_KEY]: full }, extra)).toBe(full);
    } finally {
      BY_HARNESS.codex = [CODEX_A, CODEX_B];
    }
  });

  it("takes the picked value unchanged for the advisor", () => {
    const { advisor } = settingsFor({ harnesses: ["codex"] });
    const picked = advisor.options[1].value;
    expect(delegationNextValue(advisor, {}, picked)).toBe(picked);
    expect(delegationNextValue(advisor, {}, "")).toBe("");
  });
});

describe("crossDelegationSummary", () => {
  it("reads Off when nothing is chosen", () => {
    const { subagents, advisor } = settingsFor({ harnesses: ["codex"] });
    expect(crossDelegationSummary(subagents, {})).toBe("Off");
    expect(crossDelegationSummary(advisor, {})).toBe("Off");
  });

  it("names the one chosen model", () => {
    const { advisor } = settingsFor({ harnesses: ["codex"] });
    const values = { [CROSS_ADVISOR_KEY]: encodeAdvisor(ref("codex", "codex:gpt-b")) ?? "" };
    expect(crossDelegationSummary(advisor, values)).toBe("Codex · GPT B");
  });

  it("reads the first name and the remaining count for several subagents", () => {
    const { subagents } = settingsFor({ harnesses: ["codex"] });
    const values = {
      [CROSS_SUBAGENTS_KEY]:
        encodeSubagents([ref("codex", "codex:gpt-a"), ref("codex", "codex:gpt-b")]) ?? "",
    };
    expect(crossDelegationSummary(subagents, values)).toBe("GPT A +1");
  });
});

describe("delegationShortLabel", () => {
  it("shows only model and known account for saved subagents, including retired models", () => {
    const available = { ...ref("claude", CLAUDE_OPUS.id), providerAccountId: "default" };
    const retired = { ...ref("claude", "claude:sonnet-5-5"), providerAccountId: "default" };
    const removed = { ...ref("claude", "claude:haiku-5-5"), providerAccountId: "removed" };
    const values = { [CROSS_SUBAGENTS_KEY]: encodeSubagents([available, retired, removed])! };
    const { subagents } = settingsFor({
      accountChoices: true,
      signedOutAccounts: new Set(["claude:default"]),
      values,
      source: {
        modelsFor: (harness) =>
          harness === "claude"
            ? [{ ...CLAUDE_OPUS, name: "Claude Opus 5.5" }]
            : source.modelsFor(harness),
        accounts: { claude: [{ id: "default", label: "Personal" }] },
      },
    });
    const label = (ref: DelegateModelRef) => {
      const option = subagents.options.find((item) => item.value === encodeAdvisor(ref))!;
      return delegationShortLabel(subagents, option.value, option.label);
    };
    expect(label(available)).toBe("Opus 5.5 · Personal");
    expect(label(retired)).toBe("Sonnet 5.5 · Personal");
    expect(label(removed)).toBe("Haiku 5.5");
  });

  it("drops the provider prefix that the option's icon already shows", () => {
    const { advisor } = settingsFor({ harnesses: ["codex"] });
    const option = advisor.options.find((item) => item.label === "Codex · GPT B")!;
    expect(delegationShortLabel(advisor, option.value, option.label)).toBe("GPT B");
  });

  it("keeps Off and labels that do not start with the provider", () => {
    const { advisor } = settingsFor({ harnesses: ["codex"] });
    expect(delegationShortLabel(advisor, "", "Off")).toBe("Off");
    const value = encodeAdvisor(ref("codex", "codex:gone")) ?? "";
    expect(delegationShortLabel(advisor, value, "Unavailable: Codex · gone")).toBe(
      "Unavailable: Codex · gone",
    );
  });
});

it("keeps distinct provider account identities in delegation choices", () => {
  const { subagents } = settingsFor({
    accountChoices: true,
    source: {
      ...source,
      accounts: {
        codex: [
          { id: "work", label: "Work" },
          { id: "personal", label: "Personal" },
        ],
        claude: [],
      },
    },
  });
  expect(subagents.options.map((option) => option.value)).toContain(
    encodeAdvisor({ harness: "codex", model: CODEX_A.id, providerAccountId: "work" }),
  );
  expect(subagents.options.map((option) => option.label)).toContain("Codex · GPT A · Work");
});

it("selects the same Claude model on two accounts as separate subagents", () => {
  const accounts = {
    claude: [
      { id: "work", label: "Work" },
      { id: "personal", label: "Personal" },
    ],
    codex: [],
  };
  const { subagents } = settingsFor({ accountChoices: true, source: { ...source, accounts } });
  const pick = (account: string) =>
    encodeAdvisor({ harness: "claude", model: CLAUDE_SONNET.id, providerAccountId: account })!;
  const one = delegationNextValue(subagents, {}, pick("work"));
  const both = delegationNextValue(subagents, { [CROSS_SUBAGENTS_KEY]: one }, pick("personal"));
  expect(decodeSubagents(both).map((item) => item.providerAccountId)).toEqual(["work", "personal"]);
});

it("shows legacy Claude selections in unified controls", () => {
  const { subagents, advisor } = settingsFor({
    values: { subagentModel: "sonnet-5", advisor: "opus" },
  });
  expect(
    delegationOptionSelected(subagents, {}, encodeAdvisor(ref("claude", CLAUDE_SONNET.id))!),
  ).toBe(true);
  expect(decodeURIComponent(advisor.value)).toContain('"model":"opus"');
  expect(delegationNextValue(subagents, {}, "")).toBe("[]");
});

it("labels expired authentication for the exact selected account", () => {
  const { subagents } = settingsFor({
    accountChoices: true,
    signedOutAccounts: new Set(["codex:work"]),
    signedOutLabel: "Not signed in",
    source: {
      ...source,
      accounts: {
        codex: [
          { id: "work", label: "Work" },
          { id: "personal", label: "Personal" },
        ],
        claude: [],
      },
    },
  });
  expect(
    subagents.options.find((option) => option.label.includes("GPT A · Work"))?.label,
  ).toContain("Not signed in");
  expect(
    subagents.options.find((option) => option.label.includes("GPT A · Personal"))?.label,
  ).not.toContain("Not signed in");
});

it("retains a persisted Claude alias alongside another provider and its account", () => {
  const alias = { harness: "claude" as const, model: "haiku", providerAccountId: "work" };
  const values = { [CROSS_SUBAGENTS_KEY]: encodeSubagents([alias, ref("codex", CODEX_A.id)])! };
  const { subagents } = settingsFor({
    accountChoices: true,
    values,
    source: { ...source, accounts: { claude: [{ id: "work", label: "Work" }], codex: [] } },
  });
  const option = subagents.options.find((item) => item.value === encodeAdvisor(alias));
  expect(option?.label).toContain("Haiku");
  expect(option?.label).toContain("Work");
  expect(option?.label).not.toContain("Unavailable");
  expect(delegationOptionSelected(subagents, values, option!.value)).toBe(true);
});

describe("subagent max effort levels", () => {
  const effort = (...values: string[]) => [
    {
      id: "reasoningEffort",
      label: "Effort",
      kind: "select" as const,
      value: values[0],
      options: values.map((value) => ({ value, label: value })),
    },
  ];
  const withEffort: Record<string, AgentModel[]> = {
    claude: [{ ...CLAUDE_OPUS, settings: effort("low", "medium", "high", "max") }],
    codex: [{ ...CODEX_A, settings: effort("low", "medium", "high", "xhigh") }],
  };
  const levels = (overrides: Partial<DelegationInput> = {}) =>
    crossDelegationSettings(
      input({
        harnesses: ["claude", "codex"] as DelegationInput["harnesses"],
        source: {
          modelsFor: (harness: string) => withEffort[harness] ?? [],
        } as DelegationInput["source"],
        ...overrides,
      }),
    )[2].options.map((option) => option.value);

  it("offers only levels a candidate model supports while subagents are Automatic", () => {
    expect(levels()).toEqual(["", "low", "medium", "high", "xhigh", "max"]);
  });

  it("follows the chosen subagent models", () => {
    const values = { [CROSS_SUBAGENTS_KEY]: encodeSubagents([ref("claude", CLAUDE_OPUS.id)])! };
    expect(levels({ values })).toEqual(["", "low", "medium", "high", "max"]);
  });

  it("keeps a saved ceiling the models no longer offer, and the full list without a catalog", () => {
    const values = { crossSubagentMaxEffort: "ultra" };
    expect(levels({ values })).toContain("ultra");
    expect(
      levels({ source: { modelsFor: () => [] } as unknown as DelegationInput["source"] }),
    ).toEqual(["", "low", "medium", "high", "xhigh", "max", "ultra"]);
  });
});

describe("the account an advisor is saved with", () => {
  const onAccount = (model: AgentModel, providerAccountId: string): DelegateModelRef => ({
    ...ref(model.harness, model.id),
    providerAccountId,
  });
  type Account = { id: string; label: string; isDefault?: boolean };
  const work: Account = { id: "work", label: "Work" };
  const main: Account = { id: "default", label: "Main" };
  const menu = (current: AgentModel, claude: Account[], overrides: Partial<DelegationInput> = {}) =>
    settingsFor({
      current,
      harnesses: ["claude", "codex", "cursor"],
      accountChoices: true,
      source: { ...source, accounts: { claude, codex: [work, main] } } as DelegationInput["source"],
      ...overrides,
    }).advisor;

  it("saves no account for Chat's account, also from an old value or a legacy setting", () => {
    const old = encodeAdvisor(onAccount(CLAUDE_OPUS, "work"))!;
    const none = encodeAdvisor(ref("claude", CLAUDE_OPUS.id))!;
    const overrides = { currentAccountId: "work", values: { [CROSS_ADVISOR_KEY]: old } };
    const saved = menu(CLAUDE_OPUS, [work, main], overrides);
    // The saved value stays selected until the owner picks.
    expect(delegationOptionSelected(saved, overrides.values, old)).toBe(true);
    expect(advisorPick(saved, old)).toBe(none);
    expect(delegationNextValue(saved, overrides.values, old)).toBe(none);
    // Without account choices the same row also means the chat's account.
    const plain = settingsFor({ values: overrides.values }).advisor;
    expect(plain.options.some((option) => advisorPick(plain, option.value) === old)).toBe(false);
    const legacy = menu(CLAUDE_OPUS, [work, main], {
      currentAccountId: "work",
      values: { advisor: CLAUDE_OPUS.id },
    });
    expect(legacy.value).toBe(none);
    // A row that names an account is saved unchanged.
    const named = encodeAdvisor({ ...onAccount(CLAUDE_OPUS, "default"), accountChosen: true })!;
    expect(saved.options.some((option) => option.value === named)).toBe(true);
    expect(advisorPick(saved, named)).toBe(named);
    // A chat with another provider reads the pick as the Host's fixed default profile.
    const codex = menu(CODEX_A, [work, main], { values: { [CROSS_ADVISOR_KEY]: none } });
    expect(crossDelegationSummary(codex, { [CROSS_ADVISOR_KEY]: none })).toContain("Main");
  });

  it("saves a picked Claude account as chosen, also when its row is already selected", () => {
    const pickAgain = (saved: DelegateModelRef, overrides: Partial<DelegationInput> = {}) => {
      const value = encodeAdvisor(saved)!;
      const values = { [CROSS_ADVISOR_KEY]: value };
      const advisor = menu(CODEX_A, [work, main], { values, ...overrides });
      const selected = advisor.options.filter((option) =>
        delegationOptionSelected(advisor, values, option.value),
      );
      expect(selected.map((option) => option.value)).toEqual([value]);
      expect(delegationNextValue(advisor, values, value)).toBe(advisorPick(advisor, value));
      return advisorPick(advisor, value);
    };
    const chosen = (account: string): DelegateModelRef => ({
      ...onAccount(CLAUDE_OPUS, account),
      accountChosen: true,
    });
    // The switch picks no account, so it saves Work unmarked. Picking Work then does.
    const started = advisorStart(menu(CODEX_A, [{ ...work, isDefault: true }, main]))!;
    expect(decodeAdvisor(started)).toEqual(onAccount(CLAUDE_OPUS, "work"));
    const picked = pickAgain(decodeAdvisor(started)!);
    expect(decodeAdvisor(picked)).toEqual(chosen("work"));
    // A Claude chat on another account: unmarked follows the chat, picked stays on Work.
    expect(nativeAdvisor("claude", { [CROSS_ADVISOR_KEY]: started }, "personal")).toBeDefined();
    expect(nativeAdvisor("claude", { [CROSS_ADVISOR_KEY]: picked }, "personal")).toBeUndefined();
    const values = { [CROSS_ADVISOR_KEY]: picked };
    const claude = menu(CLAUDE_OPUS, [work, main], { currentAccountId: "default", values });
    expect(crossDelegationSummary(claude, values)).toContain("Work");
    expect(advisorPick(claude, picked)).toBe(picked);
    // Main is the row of a saved value without an account.
    expect(decodeAdvisor(pickAgain(ref("claude", CLAUDE_OPUS.id)))).toEqual(chosen("default"));
    // Picking a chosen row again keeps it, and other providers have no marker.
    expect(decodeAdvisor(pickAgain(chosen("work")))).toEqual(chosen("work"));
    const codex = onAccount(CODEX_B, "work");
    expect(decodeAdvisor(pickAgain(codex))).toEqual(codex);
    // The same holds for a saved model that only its own row offers.
    const alias: DelegateModelRef = { ...ref("claude", "opus"), providerAccountId: "work" };
    expect(decodeAdvisor(pickAgain(alias))).toEqual({ ...alias, accountChosen: true });
    // An unavailable row names no account.
    const gone = onAccount(CLAUDE_OPUS, "removed");
    expect(decodeAdvisor(pickAgain(gone))).toEqual(gone);
  });

  it("leaves subagents on the account they are saved with", () => {
    const saved = encodeSubagents([ref("claude", CLAUDE_OPUS.id)])!;
    const values = { [CROSS_SUBAGENTS_KEY]: saved };
    const { subagents } = settingsFor({
      current: CODEX_A,
      accountChoices: true,
      source: { ...source, accounts: { claude: [work, main] } } as DelegationInput["source"],
      values,
    });
    const added = delegationNextValue(
      subagents,
      values,
      encodeAdvisor(onAccount(CLAUDE_SONNET, "work"))!,
    );
    expect(decodeSubagents(added)).toEqual([
      ref("claude", CLAUDE_OPUS.id),
      onAccount(CLAUDE_SONNET, "work"),
    ]);
  });

  it("shows no account's status on Chat's account in defaults that many chats share", () => {
    const overrides = {
      currentAccountId: "default",
      signedOutAccounts: new Set(["claude:default"]),
      values: {},
    };
    const labels = (chatAccountKnown?: boolean) =>
      menu(CLAUDE_OPUS, [work, main], { ...overrides, chatAccountKnown })
        .options.slice(1, 5)
        .map((option) => option.label);
    expect(labels()[0]).toBe("Claude Code · Opus 5.5 · Main · Not signed in");
    expect(labels(false)).toEqual([
      "Claude Code · Opus 5.5 · Chat's account",
      "Claude Code · Sonnet 5 · Chat's account",
      // The page's account can be chosen too, and comes first.
      "Claude Code · Opus 5.5 · Main · Not signed in",
      "Claude Code · Sonnet 5 · Main · Not signed in",
    ]);
  });

  it("starts outside Claude on the Host's default account, never the first row's", () => {
    const start = (claude: Account[], inherited?: string, overrides = {}) =>
      decodeAdvisor(advisorStart(menu(CODEX_A, claude, overrides), inherited));
    expect(start([work, main])).toEqual(onAccount(CLAUDE_OPUS, "default"));
    expect(start([main, { ...work, isDefault: true }])).toEqual(onAccount(CLAUDE_OPUS, "work"));
    // Missing, signed out, marked twice or unknown: the owner picks, no other model stands in.
    expect(start([work])).toBeUndefined();
    expect(
      start([work, main], undefined, { signedOutAccounts: new Set(["claude:default"]) }),
    ).toBeUndefined();
    expect(
      start([
        { ...work, isDefault: true },
        { ...main, isDefault: true },
      ]),
    ).toBeUndefined();
    expect(advisorStart(menu(CODEX_A, [], { accountChoices: false }))).toBeUndefined();
    // A provider without accounts has nothing to choose.
    expect(start([], undefined, { harnesses: ["cursor"] })).toEqual(ref("cursor", CURSOR_C.id));
  });

  it("keeps an inherited account only when the owner chose it or it is settled", () => {
    const start = (current: AgentModel, inherited: DelegateModelRef) =>
      decodeAdvisor(advisorStart(menu(current, [work, main]), encodeAdvisor(inherited)));
    const chosen: DelegateModelRef = { ...onAccount(CLAUDE_SONNET, "work"), accountChosen: true };
    expect(start(CODEX_A, chosen)).toEqual(chosen);
    expect(start(CLAUDE_OPUS, chosen)).toEqual(chosen);
    expect(start(CODEX_A, { ...chosen, providerAccountId: "removed" })).toBeUndefined();
    // Product defaults write an account too.
    expect(start(CODEX_A, onAccount(CLAUDE_SONNET, "work"))).toBeUndefined();
    expect(start(CODEX_A, onAccount(CODEX_B, "work"))).toBeUndefined();
    expect(start(CODEX_A, onAccount(CODEX_B, "default"))).toEqual(onAccount(CODEX_B, "default"));
    expect(start(CLAUDE_OPUS, onAccount(CLAUDE_SONNET, "work"))).toEqual(
      ref("claude", CLAUDE_SONNET.id),
    );
  });
});

describe("saved delegation against a Host account list", () => {
  const saved = {
    harness: "claude",
    model: CLAUDE_OPUS.id,
    providerAccountId: "account-win",
  } as const;
  const values = {
    [CROSS_ADVISOR_KEY]: encodeAdvisor(saved)!,
    [CROSS_SUBAGENTS_KEY]: encodeSubagents([saved])!,
  };
  const remote = (accounts: Record<string, { id: string; label: string }[]>, known: boolean) =>
    ({
      modelsFor: source.modelsFor,
      accounts,
      accountsKnown: () => known,
    }) as DelegationInput["source"];
  const labelsOf = (setting: { options: { value: string; label: string }[] }) =>
    setting.options.filter((o) => o.value).map((o) => o.label);
  const run = (src: DelegationInput["source"], accountChosen = false) =>
    settingsFor({
      source: src,
      values: accountChosen
        ? { ...values, [CROSS_ADVISOR_KEY]: encodeAdvisor({ ...saved, accountChosen: true })! }
        : values,
      harnesses: ["claude"],
      accountChoices: true,
      savedAccountLabel: "Saved account",
    });

  it("keeps the saved ref neutral and offers Host models without local accounts while the list is unknown", () => {
    const { advisor, subagents } = run(remote({}, false), true);
    const hostModels = source.modelsFor("claude").map((m) => `Claude Code · ${m.name}`);
    expect(labelsOf(advisor)).toEqual([
      ...hostModels,
      "Claude Code · Claude Opus 5.5 · Saved account",
    ]);
    expect(labelsOf(subagents).filter((l) => !l.startsWith("Automatic"))).toEqual([
      ...hostModels,
      "Claude Code · Claude Opus 5.5 · Saved account",
    ]);
    expect(advisor.options.map((o) => o.label).join()).not.toContain("Unavailable");
  });

  it("asks for an account only when a known list lacks the saved one", () => {
    const without = remote({ claude: [{ id: "default", label: "Host main" }] }, true);
    const { advisor, subagents } = run(without, true);
    expect(labelsOf(subagents)).toContain("Claude Code · Opus 5.5 · Choose an account");
    expect(labelsOf(advisor)).toContain("Claude Code · Opus 5.5 · Choose an account");
    // An account nobody chose is not used, so a missing one changes nothing.
    expect(labelsOf(run(without).advisor).join()).not.toContain("Choose an account");
  });

  it("keeps a saved advisor on its sole known account without repeating the account label", () => {
    const { advisor, subagents } = run(
      remote({ claude: [{ id: "account-win", label: "Windows" }] }, true),
      true,
    );
    expect(labelsOf(subagents)).toContain("Claude Code · Opus 5.5 · Windows");
    expect(labelsOf(advisor)).toContain("Claude Code · Opus 5.5");
    expect(labelsOf(advisor).join()).not.toContain("Unavailable");
  });
});

describe("saved helpers whose account is not clear", () => {
  const twoClaude = {
    claude: [
      { id: "work", label: "Work", isDefault: true },
      { id: "home", label: "Home" },
    ],
    codex: [{ id: "default", label: "Default", isDefault: true }],
  };
  // What Automatic setup saved before it recorded accounts, read by a chat with another provider.
  const saved = [
    ref("codex", CODEX_A.id),
    ref("claude", CLAUDE_SONNET.id),
    ref("claude", CLAUDE_OPUS.id),
    { ...ref("claude", CLAUDE_OPUS.id), providerAccountId: "removed" },
  ];
  const values = {
    [CROSS_SUBAGENTS_KEY]: encodeSubagents(saved)!,
    [CROSS_ADVISOR_KEY]: encodeAdvisor(ref("claude", CLAUDE_OPUS.id))!,
  };
  const menu = (overrides: Partial<DelegationInput> = {}) =>
    settingsFor({
      current: CURSOR_C,
      accountChoices: true,
      source: { ...source, accounts: twoClaude } as DelegationInput["source"],
      values,
      ...overrides,
    });

  it("asks once per provider instead of showing account-less or unavailable models", () => {
    const { subagents, advisor } = menu();
    for (const setting of [subagents, advisor]) {
      const [problem, ...others] = helperAccountProblems(setting, values);
      expect(others).toEqual([]);
      expect(problem).toMatchObject({
        harness: "claude",
        accounts: [
          { id: "work", label: "Work" },
          { id: "home", label: "Home" },
        ],
      });
      expect(setting.options.some((option) => option.label.startsWith("Unavailable"))).toBe(false);
    }
    expect(helperAccountProblems(subagents, values)[0]!.models).toEqual(["Sonnet 5", "Opus 5.5"]);
    expect(
      subagents.options.filter((option) => (option as DelegationOption).accountFix),
    ).toHaveLength(3);
  });

  it("puts every unclear entry on the chosen account, or removes them together", () => {
    const { subagents, advisor } = menu();
    const fixed = decodeSubagents(withHelperAccount(subagents, values, "claude", "home"));
    expect(fixed).toEqual([
      saved[0],
      { ...saved[1], providerAccountId: "home" },
      { ...saved[2], providerAccountId: "home" },
    ]);
    expect(decodeSubagents(withoutHelperAccounts(subagents, values, "claude"))).toEqual([saved[0]]);
    // The owner picks an account for other providers; Claude chats keep their built-in advisor.
    expect(decodeAdvisor(withHelperAccount(advisor, values, "claude", "home"))).toEqual({
      ...ref("claude", CLAUDE_OPUS.id),
      providerAccountId: "home",
    });
    expect(withoutHelperAccounts(advisor, values, "claude")).toBe("");
  });

  it("gives an entry the only account it can mean, and saves that account with the next pick", () => {
    const accounts = { ...twoClaude, claude: [{ id: "work", label: "Work" }] };
    const only = [ref("claude", CLAUDE_SONNET.id)];
    const wire = { [CROSS_SUBAGENTS_KEY]: encodeSubagents(only)! };
    const { subagents } = menu({
      values: wire,
      source: { ...source, accounts } as DelegationInput["source"],
    });
    expect(helperAccountProblems(subagents, wire)).toEqual([]);
    const row = subagents.options.find((option) => option.value === encodeAdvisor(only[0]))!;
    expect(row.label).toBe("Claude Code · Sonnet 5 · Work");
    expect(delegationOptionSelected(subagents, wire, row.value)).toBe(true);
    const off = delegationNextValue(subagents, wire, row.value);
    expect(off).toBe("[]");
    expect(
      decodeSubagents(delegationNextValue(subagents, { [CROSS_SUBAGENTS_KEY]: off }, row.value)),
    ).toEqual([{ ...only[0], providerAccountId: "work" }]);
  });

  it("offers no pick without an account while the computer's account list is missing", () => {
    const { subagents, advisor } = menu({
      values: {},
      source: { ...source, accounts: {}, accountsKnown: () => false } as DelegationInput["source"],
    });
    for (const setting of [subagents, advisor])
      for (const option of setting.options as DelegationOption[]) {
        const model = decodeAdvisor(option.value);
        if (model && model.harness !== "cursor") expect(option.disabled).toBe(true);
      }
  });
});
