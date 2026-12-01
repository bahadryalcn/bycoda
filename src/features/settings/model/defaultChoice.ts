import type { HarnessId } from "../../../shared/model/harnessIdentity";
import {
  defaultProviderAccountId,
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import {
  defaultModelId,
  defaultSessionChoice,
  isEnabledChoice,
  modelEffortSetting,
  resolveModel,
} from "../../sessions/public/models";
import {
  inheritedProjectProviderKey,
  loadOwnProjectProviderSettings,
  loadProjectProviderSettings,
  storedProjectAccountId,
  type ProjectProviderSettings,
} from "../../sessions/public/projectProviders";
import {
  accountSessionDefaults,
  loadGlobalSessionDefaults,
  providerSessionDefaults,
} from "../../sessions/public/providerSessionDefaults";
import {
  accountDraftKey,
  agreedSessionDefaults,
  agreedValue,
  overlaySessionDefaults,
  recordField,
  recordSessionDefaults,
  targetStoreKey,
  withChange,
  type DefaultsDraft,
  type DefaultsTarget,
  type ProviderDefaultsChange,
} from "./providerDefaultsDraft";
import { globalModelFor, storedProjectModel } from "./providerDefaultsSave";

/** The account a target itself stores for a provider; a pinned default on it wins. */
export function ownTargetAccount(
  settings: ProjectProviderSettings,
  harness: HarnessId,
): string | undefined {
  return (
    (settings.defaultHarness === harness ? settings.defaultAccount : undefined) ??
    settings.accounts?.[harness]
  );
}

/** The provider new conversations start with for a target, before pending changes. */
export function storedDefaultProvider(target: DefaultsTarget): HarnessId {
  return defaultSessionChoice(targetStoreKey(target)).harness;
}

/** The provider new conversations start with for a target, pending changes included. */
export function effectiveDefaultProvider(target: DefaultsTarget, draft: DefaultsDraft): HarnessId {
  if (draft.defaultProvider) return draft.defaultProvider;
  const key = targetStoreKey(target);
  if (draft.defaultProvider === null && key)
    return defaultSessionChoice(inheritedProjectProviderKey(key)).harness;
  return storedDefaultProvider(target);
}

/** What new conversations of a target start with, pending changes included. */
export type DefaultChoice = {
  harness: HarnessId;
  /** The account they run on; undefined for a provider without account choices. */
  accountId?: string;
  /** The target pins an account that no longer exists, so `accountId` is not it. */
  accountMissing: boolean;
  model: string;
  /** The effort saved somewhere for this choice; undefined leaves it to the model. */
  effort?: string;
  /** Which values the target itself sets (project and group targets only). */
  own: { provider: boolean; account: boolean; model: boolean; effort: boolean };
};

const keysOf = (targets: readonly DefaultsTarget[]) =>
  targets.map(targetStoreKey).filter((key): key is string => !!key);

/** Where a value of all projects lives: the account's own override when it has one. */
function globalSlot(
  draft: DefaultsDraft,
  harness: HarnessId,
  accountId: string | undefined,
  field: "model" | "effort",
) {
  if (!accountId) return { harness };
  const change = draft.accounts[accountDraftKey(harness, accountId)];
  const overrides =
    change?.[field] !== undefined
      ? change[field] !== null
      : accountSessionDefaults(harness, accountId)[field] !== undefined;
  return overrides ? { harness, accountId } : { harness };
}

export function effectiveDefaultChoice(
  target: DefaultsTarget,
  draft: DefaultsDraft,
  harness = effectiveDefaultProvider(target, draft),
): DefaultChoice {
  const key = targetStoreKey(target);
  const own = loadOwnProjectProviderSettings(key);
  const change: ProviderDefaultsChange = draft.providers[harness] ?? {};
  const parent = key ? inheritedProjectProviderKey(key) : undefined;
  const above = loadProjectProviderSettings(parent);
  const provider = supportsProviderAccounts(harness) ? harness : undefined;
  const profiles = provider ? providerAccounts(provider) : [];
  const listed = (id: string | undefined) =>
    id && profiles.some((account) => account.id === id) ? id : undefined;

  const ownAccount = !key
    ? undefined
    : change.account !== undefined
      ? (change.account ?? undefined)
      : ownTargetAccount(own, harness);
  const pinned =
    change.account !== undefined
      ? (change.account ?? storedProjectAccountId(parent, harness))
      : storedProjectAccountId(key, harness);
  const accountId = provider
    ? (listed(pinned) ??
      (key ? undefined : listed(draft.defaultAccounts?.[harness])) ??
      listed(defaultProviderAccountId(provider)))
    : undefined;

  const ownModel = !key
    ? undefined
    : change.model !== undefined
      ? (change.model ?? undefined)
      : storedProjectModel(key, harness);
  const accountChange = accountId ? draft.accounts[accountDraftKey(harness, accountId)] : undefined;
  const globalChange = key ? {} : change;
  const model = [
    ownModel,
    above.models?.[harness],
    above.defaultHarness === harness ? above.defaultModel : undefined,
    accountChange?.model !== undefined
      ? accountChange.model
      : accountSessionDefaults(harness, accountId).model,
    globalChange.model,
    globalModelFor(harness),
  ].find((id): id is string => !!id && isEnabledChoice(harness, id));

  const ownDefaults = overlaySessionDefaults(
    key ? (own.defaults?.[harness] ?? {}) : {},
    key ? change : undefined,
  );
  const accountEffort =
    accountChange?.effort !== undefined
      ? accountChange.effort
      : accountSessionDefaults(harness, accountId).effort;
  const globalEffort =
    globalChange.effort !== undefined
      ? globalChange.effort
      : loadGlobalSessionDefaults()[harness]?.effort;
  const effort = key
    ? (ownDefaults.effort ?? providerSessionDefaults(harness, parent, accountId).effort)
    : (accountEffort ?? globalEffort ?? undefined);

  return {
    harness,
    accountId,
    accountMissing: !!ownAccount && profiles.length > 0 && !listed(ownAccount),
    // Without pending changes this is exactly what a new conversation reads.
    model:
      draft.defaultProvider === undefined &&
      !draft.defaultAccounts &&
      !change.account &&
      change.model === undefined &&
      accountChange?.model === undefined
        ? storedModel(target, harness, model)
        : (model ?? defaultModelId(harness)),
    effort: effort ?? undefined,
    own: {
      provider:
        !!key &&
        (draft.defaultProvider !== undefined
          ? draft.defaultProvider !== null
          : !!own.defaultHarness),
      account: !!ownAccount,
      model: !!ownModel,
      effort: !!key && !!ownDefaults.effort,
    },
  };
}

function storedModel(target: DefaultsTarget, harness: HarnessId, model: string | undefined) {
  const stored = defaultSessionChoice(targetStoreKey(target));
  return stored.harness === harness ? stored.model : (model ?? defaultModelId(harness));
}

/** The level that runs while no effort is saved for this choice: the model's own. */
export function modelDefaultEffort(harness: HarnessId, model: string): string | undefined {
  return modelEffortSetting(resolveModel(harness, model))?.value;
}

/** The draft with another default provider; `null` follows what the target inherits. */
export function withDefaultProvider(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  harness: HarnessId | null,
): DefaultsDraft {
  const { defaultProvider: _drop, ...rest } = draft;
  const keys = keysOf(targets);
  const unchanged =
    harness === null
      ? keys.every((key) => !loadOwnProjectProviderSettings(key).defaultHarness)
      : targets.every((target) => storedDefaultProvider(target) === harness);
  return unchanged ? rest : { ...rest, defaultProvider: harness };
}

/** The draft with the account new conversations run on; `null` follows what is inherited. */
export function withDefaultAccount(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  harness: HarnessId,
  accountId: string | null,
): DefaultsDraft {
  const keys = keysOf(targets);
  if (keys.length)
    return withChange(
      draft,
      { harness },
      recordField(
        draft.providers[harness],
        "account",
        accountId,
        agreedValue(
          keys.map((key) => ownTargetAccount(loadOwnProjectProviderSettings(key), harness) ?? null),
        ),
      ),
    );
  const { defaultAccounts, ...rest } = draft;
  const { [harness]: _old, ...others } = defaultAccounts ?? {};
  const stored = supportsProviderAccounts(harness) ? defaultProviderAccountId(harness) : undefined;
  const next =
    accountId && accountId !== stored ? { ...others, [harness]: accountId } : { ...others };
  return Object.keys(next).length ? { ...rest, defaultAccounts: next } : rest;
}

export function withDefaultModel(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  choice: Pick<DefaultChoice, "harness" | "accountId">,
  model: string | null,
): DefaultsDraft {
  const { harness, accountId } = choice;
  const keys = keysOf(targets);
  const slot = keys.length ? { harness } : globalSlot(draft, harness, accountId, "model");
  const inAccount = "accountId" in slot && slot.accountId;
  const stored = keys.length
    ? agreedValue(keys.map((key) => storedProjectModel(key, harness)))
    : inAccount
      ? accountSessionDefaults(harness, inAccount).model
      : globalModelFor(harness);
  const change = inAccount
    ? draft.accounts[accountDraftKey(harness, inAccount)]
    : draft.providers[harness];
  return withChange(draft, slot, recordField(change, "model", model, stored));
}

export function withDefaultEffort(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  choice: Pick<DefaultChoice, "harness" | "accountId">,
  effort: string | null,
): DefaultsDraft {
  const { harness, accountId } = choice;
  const keys = keysOf(targets);
  const slot = keys.length ? { harness } : globalSlot(draft, harness, accountId, "effort");
  const inAccount = "accountId" in slot && slot.accountId;
  const accountDefaults = () => {
    const { model: _model, ...defaults } = accountSessionDefaults(harness, inAccount || undefined);
    return defaults;
  };
  const stored = keys.length
    ? agreedSessionDefaults(
        keys.map((key) => loadOwnProjectProviderSettings(key).defaults?.[harness] ?? {}),
      )
    : inAccount
      ? accountDefaults()
      : (loadGlobalSessionDefaults()[harness] ?? {});
  const change = inAccount
    ? draft.accounts[accountDraftKey(harness, inAccount)]
    : draft.providers[harness];
  const next = { ...overlaySessionDefaults(stored, change), effort: effort ?? undefined };
  const result = withChange(draft, slot, recordSessionDefaults(change, stored, next));
  // Automatic must not fall back to the provider's level under the account's own.
  return inAccount && effort === null ? withDefaultEffort(result, targets, choice, null) : result;
}
