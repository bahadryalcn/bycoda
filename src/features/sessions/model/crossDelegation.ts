// The React-free core keeps this model usable from the headless Host bundle.
import { t } from "../../../shared/i18n/core";
import { distinctProviderAccounts } from "../../providers/public/providerAccountId";
import { isModelEnabled, modelEffortSetting, type AgentModel, type ModelSetting } from "./models";
import { modelDisplayName } from "./modelDisplayName";
import { HARNESS_TITLE, type HarnessId } from "./session";
import { CLAUDE_SUBAGENT_SETTINGS } from "./claudeSubagents";
import {
  clearDefaultAccountId,
  implicitHelperAccountId,
} from "../../../shared/model/helperSettings";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import {
  accountModelChoices,
  modelAccountIdentities,
  modelChoiceBaseName,
  type ModelAccountCatalog,
} from "./accountModelChoices";
import {
  AUTOMATIC_SUBAGENTS,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  effortLabel,
  SUBAGENT_EFFORT_LEVELS,
  subagentEffortCeiling,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  DELEGATION_LIMITS,
  advisorFollowsChat,
  decodeAdvisor,
  decodeSubagents,
  decodeSubagentSelection,
  delegateRefKey,
  encodeAdvisor,
  encodeSubagents,
  type DelegateModelRef,
} from "../../../shared/model/host-contracts/delegation";
import {
  IMAGE_MODEL_IDS,
  IMAGE_MODEL_INFO,
  IMAGE_MODELS_KEY,
  decodeImageModels,
  encodeImageModels,
} from "../../../shared/model/host-contracts/image-models";

/** Mode represented by the persisted subagent selection. */
export function subagentMode(value: string | undefined): "auto" | "custom" | "off" {
  const selection = decodeSubagentSelection(value ?? AUTOMATIC_SUBAGENTS);
  return selection === AUTOMATIC_SUBAGENTS ? "auto" : selection.length ? "custom" : "off";
}

/** Wire value for a non-custom mode. Custom is a picker action. */
export function subagentModeValue(mode: "auto" | "off"): string {
  return mode === "auto" ? AUTOMATIC_SUBAGENTS : "[]";
}

export type DelegationInput = {
  current: AgentModel;
  harnesses: readonly HarnessId[];
  source: {
    modelsFor(harness: HarnessId): AgentModel[];
    accounts?: ModelAccountCatalog;
    accountsKnown?(harness: HarnessId): boolean;
    implicitAccount?(harness: HarnessId): string | undefined;
  };
  accountChoices?: boolean;
  currentAccountId?: string;
  /**
   * False for defaults that chats on other accounts also use. `currentAccountId` then only orders
   * the advisor rows: none of them stands for the chat's account.
   */
  chatAccountKnown?: boolean;
  signedOutAccounts?: ReadonlySet<string>;
  signedOutLabel?: string;
  /** Account part of a saved selection whose Host account list has not arrived. */
  savedAccountLabel?: string;
  values: Record<string, string>;
  /** Label for a saved model that is no longer offered; the caller translates it. */
  unavailable(name: string): string;
};

const OFF = { value: "", label: "Off" };

/** Option values are the ref's JSON, so a stored advisor matches its option exactly. */
function refValue(ref: DelegateModelRef): string {
  return encodeAdvisor(ref) ?? "";
}

/** An omitted CLI account is the fixed legacy profile, never the current account. */
function choiceKey(ref: DelegateModelRef): string {
  return delegateRefKey(
    supportsProviderAccounts(ref.harness) && !ref.providerAccountId
      ? { ...ref, providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID }
      : ref,
  );
}

/** The accounts of a provider, or undefined while the computer has not reported them. */
function knownAccounts(harness: HarnessId, { source }: DelegationInput) {
  if (!supportsProviderAccounts(harness) || source.accountsKnown?.(harness) === false)
    return undefined;
  return source.accounts ? source.accounts[harness] : providerAccounts(harness);
}

/**
 * The account a saved entry names, or the one account an entry without one can mean. Undefined
 * when that is unclear, and wherever accounts are not chosen.
 */
function savedAccountId(ref: DelegateModelRef, input: DelegationInput): string | undefined {
  if (ref.providerAccountId || !input.accountChoices) return ref.providerAccountId;
  const accounts = knownAccounts(ref.harness, input);
  if (!accounts) return undefined;
  return input.source.implicitAccount
    ? input.source.implicitAccount(ref.harness)
    : implicitHelperAccountId(accounts);
}

/** Identity of a saved entry: the account it means, never a listed one while that is unclear. */
function savedKey(ref: DelegateModelRef, input: DelegationInput): string {
  const providerAccountId = savedAccountId(ref, input);
  if (providerAccountId) return choiceKey({ ...ref, providerAccountId });
  return input.accountChoices && knownAccounts(ref.harness, input)
    ? `unclear ${delegateRefKey(ref)}`
    : choiceKey(ref);
}

/** The accounts to choose from when a saved entry names none or one that no longer exists. */
function accountFix(ref: DelegateModelRef, input: DelegationInput): DelegationOption["accountFix"] {
  const accounts = knownAccounts(ref.harness, input);
  if (!accounts || !input.accountChoices || !input.harnesses.includes(ref.harness))
    return undefined;
  const id = savedAccountId(ref, input);
  const implicit = savedAccountId({ harness: ref.harness, model: ref.model }, input);
  // A computer can run its original profile without listing it as an account.
  if (id && (id === implicit || accounts.some((account) => account.id === id))) return undefined;
  return modelAccountIdentities(ref.harness, distinctProviderAccounts(accounts)).map((account) => ({
    id: account.id,
    label: account.accountLabel,
    number: account.accountNumber,
    color: account.accountColor,
  }));
}

export function isSubagentSetting(setting: ModelSetting): boolean {
  return setting.id === CROSS_SUBAGENTS_KEY;
}

export function isImageModelsSetting(setting: ModelSetting): boolean {
  return setting.id === IMAGE_MODELS_KEY;
}

/** Settings that toggle several options in place: subagents and image models. */
export function isMultiSetting(setting: ModelSetting): boolean {
  return isSubagentSetting(setting) || isImageModelsSetting(setting);
}

export function isDelegationSetting(setting: ModelSetting): boolean {
  return (
    isMultiSetting(setting) ||
    setting.id === CROSS_ADVISOR_KEY ||
    setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY
  );
}

/**
 * Image models the session's agents may use. Nothing picked is Automatic: every
 * model available on the Host. Codex and Antigravity appear when connected.
 */
export function imageModelsSetting(input: Pick<DelegationInput, "harnesses">): ModelSetting {
  return {
    id: IMAGE_MODELS_KEY,
    label: "Image models",
    kind: "select",
    value: "",
    options: [
      { value: "", label: "Automatic" },
      ...IMAGE_MODEL_IDS.filter((id) => {
        const harness = IMAGE_MODEL_INFO[id].harness;
        return harness !== undefined && input.harnesses.includes(harness);
      }).map((id) => ({ value: id, label: IMAGE_MODEL_INFO[id].name })),
    ],
  };
}

/** Account and model display details computed by the picker, outside the Host DTO. */
export type DelegationOption = ModelSetting["options"][number] & {
  modelLabel?: string;
  accountLabel?: string;
  accountColor?: string;
  accountNumber?: number;
  detail?: string;
  /** A saved model the catalog no longer offers; it is kept so the saved value stays visible. */
  unavailable?: boolean;
  /** An advisor row for the chat's account, whatever account its value names. */
  followsChat?: boolean;
  /** The chat's account, when known; a `followsChat` row runs there. */
  chatAccountId?: string;
  /** An advisor on the chat's account: what picking it saves, whatever account `value` names. */
  chatValue?: string;
  /**
   * An advisor on a named Claude account: what picking it saves, with `accountChosen`. `value`
   * can be the saved advisor without the marker, or without the default account's id.
   */
  namedValue?: string;
  /** The account this advisor runs on needs no choice by the owner; see `advisorStart`. */
  settledAccount?: boolean;
  /** What a pick saves when `value` is a saved entry that does not name its account. */
  exactValue?: string;
  /** A saved entry whose account is missing or unclear: the accounts the owner can choose. */
  accountFix?: { id: string; label: string; number?: number; color?: string }[];
  /** No pick is possible, such as while the accounts are not known. */
  disabled?: boolean;
};

/** What the choice of an advisor account changes in a Claude chat; see `nativeAdvisor`. */
const CLAUDE_ADVISOR_NOTE =
  "A Claude model on the chat's own account is Claude Code's built-in advisor and sees the conversation. Any other model runs separately and sees only the question and context it is sent.";

type DelegationChoice = Omit<DelegationOption, "value"> & {
  ref: DelegateModelRef;
  modelLabel: string;
};

function subagentModelLabel(harness: HarnessId, name: string): string {
  return harness === "claude" ? name.replace(/^Claude(?: Code)?\s+/i, "") : name;
}

/** Identity of an advisor: one that follows its Claude chat is its model, whatever account it names. */
function advisorKey(ref: DelegateModelRef, input: DelegationInput): string {
  return advisorFollowsChat(input.current.harness, ref)
    ? `chat ${delegateRefKey({ harness: ref.harness, model: ref.model })}`
    : savedKey(ref, input);
}

/**
 * Whether an advisor row's account is certain before the owner picks one: the chat's own, a
 * provider without accounts, or the signed-in account that is the Host's default. A row without
 * an account does not show where it runs, and two default marks name no single account.
 */
function settledAccount(choice: DelegationChoice, input: DelegationInput): boolean {
  const { ref } = choice;
  if (advisorFollowsChat(input.current.harness, ref) || !supportsProviderAccounts(ref.harness))
    return true;
  if (!ref.providerAccountId || choice.detail) return false;
  const accounts = input.source.accounts
    ? (input.source.accounts[ref.harness] ?? [])
    : providerAccounts(ref.harness);
  return ref.providerAccountId === clearDefaultAccountId(accounts);
}

/**
 * The advisor rows. A Claude row that names an account records that the owner chose it. In a
 * Claude conversation each Claude model first has a row for the chat's account (the built-in
 * advisor, `nativeAdvisor`), then come the other Claude accounts and the other providers. The
 * The current account gets one row per model. An explicitly saved pin keeps that model's row.
 */
function advisorRows(
  choices: readonly DelegationChoice[],
  input: DelegationInput,
  saved: DelegateModelRef | undefined,
): DelegationChoice[] {
  const onNamedAccount = (choice: DelegationChoice): DelegationChoice =>
    choice.ref.harness === "claude" && choice.ref.providerAccountId
      ? { ...choice, ref: { ...choice.ref, accountChosen: true } }
      : choice;
  if (input.current.harness !== "claude") return choices.map(onNamedAccount);
  const claude = choices.filter((choice) => choice.ref.harness === "claude");
  const others = choices.filter((choice) => choice.ref.harness !== "claude");
  // Without account choices every Claude row already means the chat's account.
  const named = claude.filter((choice) => choice.ref.providerAccountId).map(onNamedAccount);
  if (!named.length) return [...claude, ...others];
  const profiles = knownAccounts("claude", input);
  const canonical = (id: string | undefined) =>
    profiles?.find((account) => account.id === id)?.duplicateOf ?? id;
  const accounts = [...new Set(named.map((choice) => canonical(choice.ref.providerAccountId)))];
  const labelWith = (model: string, account?: string, detail?: string) =>
    [HARNESS_TITLE.claude, model, account, detail].filter(Boolean).join(", ");
  // When no single chat account is active (e.g. Defaults for all accounts/providers),
  // list only the owner's real accounts rather than synthetic "Chat's account" rows.
  if (input.chatAccountKnown === false) {
    const order = ({ ref }: DelegationChoice) =>
      ref.providerAccountId === input.currentAccountId
        ? -1
        : accounts.indexOf(canonical(ref.providerAccountId));
    const singleAccount = accounts.length === 1;
    const rows = named
      .sort((a, b) => order(a) - order(b))
      .map((choice) =>
        singleAccount
          ? {
              ...choice,
              accountLabel: undefined,
              label: labelWith(choice.modelLabel, undefined, choice.detail),
            }
          : choice,
      );
    return [...rows, ...others];
  }
  const own = input.currentAccountId;
  const matchingAccount = canonical(own) ?? (accounts.length === 1 ? accounts[0] : undefined);
  const onlyChatAccount = accounts.length === 1 && accounts[0] === matchingAccount;
  const pin =
    saved?.harness === "claude" &&
    saved.accountChosen &&
    canonical(saved.providerAccountId) === matchingAccount
      ? named.find((choice) => advisorKey(choice.ref, input) === advisorKey(saved, input))
      : undefined;
  const chat = [...new Set(claude.map((choice) => choice.ref.model))].map(
    (model): DelegationChoice => {
      if (pin?.ref.model === model)
        return onlyChatAccount
          ? {
              ...pin,
              accountLabel: undefined,
              label: labelWith(pin.modelLabel, undefined, pin.detail),
            }
          : pin;
      const copies = claude.filter((choice) => choice.ref.model === model);
      const listed = copies.find((choice) => own && choice.ref.providerAccountId === own);
      const { modelLabel } = listed ?? copies[0]!;
      // The chat's account is shown by its own name; only an unknown one gets the generic label.
      const accountLabel = onlyChatAccount
        ? undefined
        : (listed?.accountLabel ?? t("Chat's account"));
      return {
        // Never an account: chats with another provider also read an "All providers" default, and
        // there a saved account would be used.
        ref: { harness: "claude" as const, model },
        label: labelWith(modelLabel, accountLabel, listed?.detail),
        modelLabel,
        accountLabel,
        ...(onlyChatAccount
          ? {}
          : { accountNumber: listed?.accountNumber, accountColor: listed?.accountColor }),
        followsChat: true,
        chatAccountId: own,
        detail: listed?.detail,
      };
    },
  );
  const order = ({ ref }: DelegationChoice) =>
    ref.providerAccountId === input.currentAccountId
      ? -1
      : accounts.indexOf(canonical(ref.providerAccountId));
  return [
    ...chat,
    ...named
      .filter((choice) => canonical(choice.ref.providerAccountId) !== matchingAccount)
      .sort((a, b) => order(a) - order(b)),
    ...others,
  ];
}

/**
 * The two any-provider rows, appended to every model's menu. Their ids are the
 * reserved keys, so the picker writes them like any other setting.
 */
export function crossDelegationSettings(input: DelegationInput): ModelSetting[] {
  const savedSubagents = decodeSubagents(input.values[CROSS_SUBAGENTS_KEY]);
  const savedAdvisor = decodeAdvisor(input.values[CROSS_ADVISOR_KEY]);
  const savedAccounts = [...(savedAdvisor?.accountChosen ? [savedAdvisor] : []), ...savedSubagents];
  const choices = input.harnesses.flatMap((harness) =>
    accountModelChoices(
      input.source.modelsFor(harness).filter((model) => isModelEnabled(model.id)),
      !!input.accountChoices,
      input.source.accounts,
      (model) =>
        savedAccounts.find((ref) => ref.harness === harness && ref.model === model.id)
          ?.providerAccountId ??
        (harness === input.current.harness && input.chatAccountKnown !== false
          ? input.currentAccountId
          : undefined),
    ).map((model) => ({
      ref: {
        harness,
        model: model.id,
        ...(model.accountId ? { providerAccountId: model.accountId } : {}),
      } satisfies DelegateModelRef,
      label: `${HARNESS_TITLE[harness]}, ${modelChoiceBaseName(model)}${model.accountLabel ? `, ${model.accountLabel}` : ""}${model.accountId && input.signedOutAccounts?.has(`${harness}:${model.accountId}`) ? `, ${input.signedOutLabel ?? "Not signed in"}` : ""}`,
      modelLabel: modelChoiceBaseName(model),
      accountColor: model.accountColor,
      accountNumber: model.accountNumber,
      accountLabel: model.accountLabel,
      detail:
        model.accountId && input.signedOutAccounts?.has(`${harness}:${model.accountId}`)
          ? (input.signedOutLabel ?? "Not signed in")
          : undefined,
      // A pick always names its account, so it waits until the accounts are known.
      ...(input.accountChoices && !model.accountId && supportsProviderAccounts(harness)
        ? { disabled: true }
        : {}),
    })),
  );
  const known = new Set(choices.map((choice) => savedKey(choice.ref, input)));
  const unavailable = (ref: DelegateModelRef) => ({
    value: refValue(ref),
    unavailable: true,
    label: input.unavailable(
      `${HARNESS_TITLE[ref.harness]}, ${modelDisplayName(ref.model, ref.harness)}`,
    ),
  });
  const legacyRef = (key: string, accountId?: string): DelegateModelRef | undefined => {
    if (input.current.harness !== "claude") return undefined;
    const value = input.values[key];
    if (!value || value === "default" || value === "off") return undefined;
    const model = input.source
      .modelsFor("claude")
      .find(
        (candidate) =>
          candidate.id === value ||
          candidate.nativeId === value ||
          candidate.id.replace(/^claude:/, "") === value,
      );
    return {
      harness: "claude",
      model: model?.id ?? value,
      ...(accountId ? { providerAccountId: accountId } : {}),
    };
  };
  const legacySubagent =
    input.values[CROSS_SUBAGENTS_KEY] === undefined
      ? legacyRef("subagentModel", input.currentAccountId)
      : undefined;
  // Claude Code's older advisor setting always meant the chat's account.
  const legacyAdvisor =
    input.values[CROSS_ADVISOR_KEY] === undefined ? legacyRef("advisor") : undefined;
  const legacyOption = (ref: DelegateModelRef, subagent = false): DelegationOption => {
    const option =
      ref.harness === "claude" && ref.model !== "default"
        ? CLAUDE_SUBAGENT_SETTINGS[0].options.find((item) => item.value === ref.model)
        : undefined;
    const modelLabel = option?.label ?? modelDisplayName(ref.model, ref.harness);
    // The chat's account is not a listed one, so only the model itself can be unavailable.
    if (
      !subagent &&
      (ref.providerAccountId || input.accountChoices) &&
      advisorFollowsChat(input.current.harness, ref)
    ) {
      if (!option && input.source.accountsKnown?.(ref.harness) !== false) return unavailable(ref);
      const chatAccountId = input.chatAccountKnown === false ? undefined : input.currentAccountId;
      const accountLabel =
        knownAccounts(ref.harness, input)?.find((account) => account.id === chatAccountId)?.label ??
        t("Chat's account");
      return {
        value: refValue(ref),
        label: `${HARNESS_TITLE[ref.harness]}, ${modelLabel}, ${accountLabel}`,
        modelLabel,
        accountLabel,
        followsChat: true,
        chatAccountId,
      };
    }
    const compact = subagent ? { modelLabel: subagentModelLabel(ref.harness, modelLabel) } : {};
    const offered = input.source.modelsFor(ref.harness).find((model) => model.id === ref.model);
    const fix = accountFix(ref, input);
    if (fix) {
      const name = subagentModelLabel(ref.harness, offered?.name ?? modelLabel);
      const detail = t("Choose an account");
      return {
        value: refValue(ref),
        label: `${HARNESS_TITLE[ref.harness]}, ${name}, ${detail}`,
        modelLabel: name,
        detail,
        accountFix: fix,
      };
    }
    // An unknown list never condemns a saved ref; the owning Host validates on send.
    if (input.source.accountsKnown?.(ref.harness) === false)
      return {
        value: refValue(ref),
        label: `${HARNESS_TITLE[ref.harness]}, ${modelLabel}, ${input.savedAccountLabel ?? "Saved account"}`,
        ...compact,
      };
    const accountId =
      savedAccountId(ref, input) ??
      (subagent && input.accountChoices ? DEFAULT_PROVIDER_ACCOUNT_ID : undefined);
    const account = accountId
      ? accountModelChoices(
          [
            {
              id: ref.model,
              harness: ref.harness,
              name: modelLabel,
            },
          ],
          true,
          input.source.accounts,
          () => accountId,
        ).find((item) => item.accountId === accountId)
      : undefined;
    const accountIdentity = {
      accountColor: account?.accountColor,
      accountNumber: account?.accountNumber,
      accountLabel: subagent || account?.accountNumber ? account?.accountLabel : undefined,
    };
    if (!account && accountId === DEFAULT_PROVIDER_ACCOUNT_ID && offered && input.accountChoices) {
      return {
        value: refValue(ref),
        label: `${HARNESS_TITLE[ref.harness]}, ${offered.name}`,
        modelLabel: subagentModelLabel(ref.harness, offered.name),
      };
    }
    if (!option || (ref.providerAccountId && !account))
      return subagent ? { ...unavailable(ref), ...compact, ...accountIdentity } : unavailable(ref);
    return {
      value: refValue(ref),
      label: `${HARNESS_TITLE[ref.harness]}, ${option.label}${account?.accountLabel ? `, ${account.accountLabel}` : ""}${ref.providerAccountId && input.signedOutAccounts?.has(`claude:${ref.providerAccountId}`) ? `, ${input.signedOutLabel ?? "Not signed in"}` : ""}`,
      ...accountIdentity,
      modelLabel: option.label,
      ...compact,
    };
  };
  if (legacySubagent) savedSubagents.push(legacySubagent);
  const option = (
    choice: DelegationChoice,
    saved: DelegateModelRef[],
    keyOf: (ref: DelegateModelRef) => string = (ref) => savedKey(ref, input),
  ): DelegationOption => {
    // Keep the saved wire value for native selects; normalization is presentation only.
    const value = refValue(saved.find((ref) => keyOf(ref) === keyOf(choice.ref)) ?? choice.ref);
    const exactValue = refValue(choice.ref);
    return {
      value,
      label: choice.label,
      accountColor: choice.accountColor,
      accountNumber: choice.accountNumber,
      accountLabel:
        choice.accountNumber || choice.followsChat || choice.ref.accountChosen
          ? choice.accountLabel
          : undefined,
      modelLabel: choice.modelLabel,
      detail: choice.detail,
      ...(choice.followsChat ? { followsChat: true, chatAccountId: choice.chatAccountId } : {}),
      ...(choice.ref.providerAccountId && exactValue !== value ? { exactValue } : {}),
    };
  };
  const subagents: ModelSetting = {
    id: CROSS_SUBAGENTS_KEY,
    label: "Subagents",
    kind: "select",
    value: encodeSubagents(legacySubagent ? [legacySubagent] : []) ?? "",
    options: [
      OFF,
      { value: AUTOMATIC_SUBAGENTS, label: "Automatic" },
      ...choices.map((choice) => ({
        ...option(choice, savedSubagents),
        ...(choice.disabled ? { disabled: true } : {}),
        modelLabel: subagentModelLabel(choice.ref.harness, choice.modelLabel),
        accountLabel: choice.accountLabel,
      })),
      ...savedSubagents
        .filter((ref) => !known.has(savedKey(ref, input)))
        .map((ref) => legacyOption(ref, true)),
    ],
  };
  const chosenAdvisor = savedAdvisor ?? legacyAdvisor;
  const advisorChoices = advisorRows(choices, input, chosenAdvisor);
  const advisorKeyOf = (ref: DelegateModelRef) => {
    if (
      input.chatAccountKnown === false &&
      advisorFollowsChat(input.current.harness, ref) &&
      !advisorChoices.some((choice) => choice.followsChat)
    ) {
      const profiles = knownAccounts("claude", input);
      const fallbackAccount =
        input.currentAccountId ?? (profiles ? clearDefaultAccountId(profiles) : undefined);
      if (fallbackAccount)
        return savedKey({ ...ref, providerAccountId: fallbackAccount, accountChosen: true }, input);
    }
    return advisorKey(ref, input);
  };
  const pickOf = (ref: DelegateModelRef): Pick<DelegationOption, "chatValue" | "namedValue"> =>
    advisorFollowsChat(input.current.harness, ref)
      ? { chatValue: refValue({ harness: ref.harness, model: ref.model }) }
      : ref.harness === "claude" && ref.providerAccountId
        ? { namedValue: refValue({ ...ref, accountChosen: true }) }
        : {};
  const savedOnly = (ref: DelegateModelRef): DelegationOption => {
    const row = legacyOption(ref);
    // An unavailable row names no account, so picking it records no choice of one.
    return (row.unavailable || row.accountFix) && !advisorFollowsChat(input.current.harness, ref)
      ? row
      : { ...row, ...pickOf(ref) };
  };
  const advisor: ModelSetting = {
    id: CROSS_ADVISOR_KEY,
    label: "Advisor",
    ...(input.current.harness === "claude" ? { description: CLAUDE_ADVISOR_NOTE } : {}),
    kind: "select",
    value: encodeAdvisor(legacyAdvisor) ?? "",
    options: [
      OFF,
      ...advisorChoices.map((choice) => ({
        ...option(choice, chosenAdvisor ? [chosenAdvisor] : [], advisorKeyOf),
        ...pickOf(choice.ref),
        ...(choice.disabled && !advisorFollowsChat(input.current.harness, choice.ref)
          ? { disabled: true }
          : {}),
        ...(settledAccount(choice, input) ? { settledAccount: true } : {}),
      })),
      ...(chosenAdvisor &&
      !advisorChoices.some((choice) => advisorKeyOf(choice.ref) === advisorKeyOf(chosenAdvisor))
        ? [savedOnly(chosenAdvisor)]
        : []),
    ],
  };
  return [
    subagents,
    advisor,
    {
      id: CROSS_SUBAGENT_MAX_EFFORT_KEY,
      label: "Subagent max effort",
      description:
        "The highest thinking level a subagent may use, whatever the main model's own level. Automatic sets no limit.",
      kind: "select",
      value: "",
      options: [
        { value: "", label: "Automatic" },
        ...ceilingLevels(input, savedSubagents).map((value) => ({
          value,
          label: effortLabel(value),
        })),
      ],
    },
  ];
}

/**
 * Ceiling levels a subagent can actually reach: the levels offered by the chosen subagent
 * models (every enabled candidate while the choice is Automatic). The saved ceiling stays
 * listed so it remains visible; an empty catalog keeps the full list.
 */
function ceilingLevels(input: DelegationInput, saved: DelegateModelRef[]): string[] {
  const candidates = input.harnesses.flatMap((harness) =>
    input.source.modelsFor(harness).filter((model) => isModelEnabled(model.id)),
  );
  const chosen = saved.length
    ? candidates.filter((model) =>
        saved.some((ref) => ref.harness === model.harness && ref.model === model.id),
      )
    : candidates;
  const offered = new Set(
    (chosen.length ? chosen : candidates).flatMap(
      (model) => modelEffortSetting(model)?.options.map((option) => option.value) ?? [],
    ),
  );
  const current = subagentEffortCeiling(input.values[CROSS_SUBAGENT_MAX_EFFORT_KEY]);
  if (current) offered.add(current);
  const levels = SUBAGENT_EFFORT_LEVELS.filter((level) => offered.has(level));
  return levels.length ? levels : SUBAGENT_EFFORT_LEVELS;
}

/** Identity of an option value or a saved entry, on the account the menu resolved for it. */
function rowKey(setting: ModelSetting, ref: DelegateModelRef): string {
  const value = refValue(ref);
  const option: DelegationOption | undefined = setting.options.find((item) => item.value === value);
  return choiceKey(decodeAdvisor(option?.exactValue) ?? ref);
}

/** Whether an option is on: subagents by membership, the advisor by equality. */
export function delegationOptionSelected(
  setting: ModelSetting,
  values: Record<string, string>,
  value: string,
): boolean {
  if (setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY)
    return (values[setting.id] ?? setting.value) === value;
  if (!isDelegationSetting(setting)) return (values[setting.id] ?? setting.value) === value;
  if (isImageModelsSetting(setting)) {
    const chosen = decodeImageModels(values[IMAGE_MODELS_KEY] ?? setting.value) ?? [];
    return value ? (chosen as string[]).includes(value) : chosen.length === 0;
  }
  if (isSubagentSetting(setting)) {
    const wire = values[CROSS_SUBAGENTS_KEY] ?? setting.value;
    if (value === AUTOMATIC_SUBAGENTS) return wire === AUTOMATIC_SUBAGENTS;
    if (wire === AUTOMATIC_SUBAGENTS) return false;
    const chosen = decodeSubagents(wire);
    if (!value) return chosen.length === 0;
    const ref = decodeAdvisor(value);
    return !!ref && chosen.some((item) => rowKey(setting, item) === rowKey(setting, ref));
  }
  const chosen = decodeAdvisor(values[CROSS_ADVISOR_KEY] ?? setting.value);
  const ref = decodeAdvisor(value);
  if (!chosen) return value === "";
  // The row of the saved advisor holds its exact value. A copy on the default account must not
  // also read as selected when that value names no account.
  const wire = refValue(chosen);
  return setting.options.some((option) => option.value === wire)
    ? value === wire
    : !!ref && choiceKey(chosen) === choiceKey(ref);
}

/**
 * What picking an advisor row saves, also when the row is already selected. The row of a saved
 * advisor holds its exact value so it stays selected. A pick always saves an advisor on the
 * chat's account without an account, and one on a named Claude account as chosen.
 */
export function advisorPick(setting: ModelSetting, value: string): string {
  const option: DelegationOption | undefined = setting.options.find((item) => item.value === value);
  return option?.chatValue ?? option?.namedValue ?? option?.exactValue ?? value;
}

/**
 * The advisor to turn on without a pick by the owner: the inherited one when offered, else the
 * first model. Only an account the owner chose (`accountChosen`) or a settled one is used.
 * Product defaults also write an account, so an unmarked inherited account proves no choice.
 * Undefined when the account is not clear: the owner must pick, no other row stands in.
 */
export function advisorStart(setting: ModelSetting, inherited?: string): string | undefined {
  const rows = setting.options.flatMap((option: DelegationOption) => {
    const ref = decodeAdvisor(option.value);
    return ref && !option.unavailable && !option.accountFix && !option.disabled
      ? [{ option, ref }]
      : [];
  });
  const above = decodeAdvisor(inherited);
  const chosen = !!(above?.accountChosen && above.providerAccountId);
  const match =
    above &&
    rows.find(({ option, ref }) =>
      option.chatValue
        ? !chosen && option.chatValue === refValue({ harness: above.harness, model: above.model })
        : choiceKey(ref) === choiceKey(above),
    );
  if (chosen) return match && inherited;
  const first = rows[0];
  const start =
    match ??
    rows.find(
      ({ option, ref }) =>
        option.settledAccount &&
        ref.harness === first?.ref.harness &&
        ref.model === first.ref.model,
    );
  if (!start?.option.settledAccount) return undefined;
  // The marker records a pick by the owner, so the switch never saves one.
  const { accountChosen: _chosen, ...ref } = start.ref;
  return start.option.chatValue ?? refValue(ref);
}

/**
 * The value after picking `value`. Subagents toggle one model in place (capped at
 * the limit); the advisor follows `advisorPick`; other settings take the value unchanged.
 */
export function delegationNextValue(
  setting: ModelSetting,
  values: Record<string, string>,
  value: string,
): string {
  if (isImageModelsSetting(setting)) {
    if (!value) return "";
    const chosen: string[] = decodeImageModels(values[IMAGE_MODELS_KEY] ?? setting.value) ?? [];
    const next = chosen.includes(value) ? chosen.filter((id) => id !== value) : [...chosen, value];
    // Unpicking the last model returns to Automatic rather than turning images off.
    return next.length ? (encodeImageModels(next) ?? "") : "";
  }
  if (!isSubagentSetting(setting)) return advisorPick(setting, value);
  if (value === AUTOMATIC_SUBAGENTS) return value;
  if (!value) return "[]";
  const ref = decodeAdvisor(value);
  if (!ref) return values[CROSS_SUBAGENTS_KEY] ?? "";
  const chosen = decodeSubagents(values[CROSS_SUBAGENTS_KEY] ?? setting.value);
  const key = rowKey(setting, ref);
  const removing = chosen.some((item) => rowKey(setting, item) === key);
  const next = removing
    ? chosen.filter((item) => rowKey(setting, item) !== key)
    : chosen.length >= DELEGATION_LIMITS.subagentModels
      ? chosen
      : [...chosen, decodeAdvisor(advisorPick(setting, value)) ?? ref];
  return encodeSubagents(next) ?? "[]";
}

/** "Off", the one picked option's label, or "<first> +N" for several subagents. */
export function crossDelegationSummary(
  setting: ModelSetting,
  values: Record<string, string>,
): string {
  if (isSubagentSetting(setting)) {
    const wire = values[setting.id] ?? setting.value;
    if (wire === AUTOMATIC_SUBAGENTS) return "Automatic";
    if (decodeSubagents(wire).length === 0) return "Off";
  }
  if (setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY)
    return (
      setting.options.find(
        (option) => option.value === subagentEffortCeiling(values[setting.id] ?? setting.value),
      )?.label ?? "Automatic"
    );
  const picked = setting.options.filter(
    (option) => option.value && delegationOptionSelected(setting, values, option.value),
  );
  if (picked.length === 0) return setting.options[0]?.label ?? OFF.label;
  const first = picked[0];
  const label = isSubagentSetting(setting)
    ? delegationShortLabel(setting, first.value, first.label)
    : first.label;
  return picked.length === 1 ? label : `${label} +${picked.length - 1}`;
}

/**
 * An option label without its leading "<Provider>, ", for collapsed chips and fields where the
 * provider icon already names it. Pickers keep the full label so same-named models stay apart.
 */
export function delegationShortLabel(setting: ModelSetting, value: string, label: string): string {
  const option: DelegationOption | undefined = setting.options.find((item) => item.value === value);
  if (option?.modelLabel)
    return [
      option.modelLabel,
      option.accountLabel,
      isSubagentSetting(setting) ? undefined : option.detail,
    ]
      .filter(Boolean)
      .join(", ");
  const harness = delegationOptionHarness(setting, value);
  if (!harness) return label;
  const prefix = [", ", " · "]
    .map((separator) => HARNESS_TITLE[harness] + separator)
    .find((value) => label.startsWith(value));
  return prefix ? label.slice(prefix.length) : label;
}

/** The provider of a delegation option, for its icon; undefined for Off and other settings. */
export function delegationOptionHarness(
  setting: ModelSetting,
  value: string,
): HarnessId | undefined {
  return isDelegationSetting(setting) ? decodeAdvisor(value)?.harness : undefined;
}
