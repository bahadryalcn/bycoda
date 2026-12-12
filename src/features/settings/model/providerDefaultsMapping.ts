import type { HarnessId } from "../../../shared/model/harnessIdentity";
import { MODEL_ROUTING_DELEGATION_KEYS } from "../../../shared/model/host-contracts/model-routing";
import type { ModelSetting } from "../../sessions/public/models";
import type { ProviderSessionDefaults } from "../../sessions/public/projectProviders";
import {
  accountDraftKey,
  parseAccountDraftKey,
  type DefaultsDraft,
  type ProviderDefaultsChange,
} from "./providerDefaultsDraft";

export type DefaultsProviderSupport = {
  harness: HarnessId;
  permissions: readonly string[];
  effort: readonly string[];
  extras: readonly ModelSetting[];
};
export type DefaultsSkip = { harness: HarnessId; field: string; value: string | null };

export type MapDefaultsOptions = {
  /**
   * Whether a Host delegation profile manages delegation keys separately. When `false` (or
   * explicitly `undefined`), delegation extras are copied across providers too. Defaults to `true`.
   */
  hostDelegation?: unknown;
  /** Active account ID for `source`, so portable edits in `draft.accounts` are included. */
  sourceAccountId?: string;
};

const hasProviderOrAccountEdit = (draft: DefaultsDraft, harness: HarnessId) =>
  !!draft.providers[harness] ||
  Object.keys(draft.accounts).some((key) => parseAccountDraftKey(key).harness === harness);

/** The provider "All providers" copies: the shown one, unless only the default one was edited. */
export function defaultsSource(
  draft: DefaultsDraft,
  shown: HarnessId,
  defaultProvider: HarnessId,
): HarnessId {
  return !hasProviderOrAccountEdit(draft, shown) && hasProviderOrAccountEdit(draft, defaultProvider)
    ? defaultProvider
    : shown;
}

const isDelegationKey = (field: string) =>
  (MODEL_ROUTING_DELEGATION_KEYS as readonly string[]).includes(field);

/** Copies portable, explicit edits only. Model/account identities never cross providers. */
export function mapDefaultsToProviders(
  draft: DefaultsDraft,
  source: HarnessId,
  providers: readonly DefaultsProviderSupport[],
  /** The source's saved values in the target: "All providers" copies what the page shows, not only the edit. */
  stored: ProviderSessionDefaults = {},
  options?: MapDefaultsOptions,
) {
  const result: DefaultsDraft = {
    ...draft,
    providers: { ...draft.providers },
    accounts: { ...draft.accounts },
  };
  const skipped: DefaultsSkip[] = [];
  const hasHostDelegation =
    options && "hostDelegation" in options ? Boolean(options.hostDelegation) : true;
  // One "Apply to" for the whole page: All providers sends the source's helper values to the
  // shared helper layer (the Host then clears every provider's own copy of those keys). A reset
  // (`null`) only drops the source's own value, so it stays a provider edit.
  if (hasHostDelegation && draft.providerScope === "all") {
    const sourceExtras = result.providers[source]?.extras;
    const shared = Object.entries(sourceExtras ?? {}).filter(
      ([field, value]) => isDelegationKey(field) && value !== null,
    );
    if (shared.length) {
      result.delegation = { ...draft.delegation, ...Object.fromEntries(shared) };
      const extras = { ...sourceExtras };
      for (const [field] of shared) delete extras[field];
      const next: ProviderDefaultsChange = { ...result.providers[source], extras };
      if (!Object.keys(extras).length) delete next.extras;
      if (Object.keys(next).length) result.providers[source] = next;
      else delete result.providers[source];
    }
  }
  const providerEdit = result.providers[source];
  const sourceAccountKey =
    draft.providerScope === "all"
      ? options?.sourceAccountId && draft.accounts[accountDraftKey(source, options.sourceAccountId)]
        ? accountDraftKey(source, options.sourceAccountId)
        : Object.keys(draft.accounts).find((key) => parseAccountDraftKey(key).harness === source)
      : undefined;
  const accountEdit = sourceAccountKey ? draft.accounts[sourceAccountKey] : undefined;
  const accountHasPortable =
    accountEdit !== undefined &&
    (accountEdit.effort !== undefined ||
      accountEdit.runtimeMode !== undefined ||
      Object.keys(accountEdit.extras ?? {}).length > 0);
  const mergedExtras =
    providerEdit?.extras || accountEdit?.extras
      ? { ...providerEdit?.extras, ...accountEdit?.extras }
      : undefined;
  const edit: ProviderDefaultsChange | undefined =
    providerEdit || accountHasPortable
      ? {
          ...providerEdit,
          ...(accountEdit?.effort !== undefined ? { effort: accountEdit.effort } : {}),
          ...(accountEdit?.runtimeMode !== undefined
            ? { runtimeMode: accountEdit.runtimeMode }
            : {}),
          ...(mergedExtras ? { extras: mergedExtras } : {}),
        }
      : undefined;
  if (!edit) return { draft: result, skipped };

  // When an "All providers" edit landed in the source's active account (e.g. via DefaultChoiceGroup),
  // promote its portable fields to the source's provider layer and clear them from the account draft
  // so they apply across all providers and aren't shadowed by the account entry.
  if (sourceAccountKey && accountEdit && accountHasPortable) {
    const nextSourceProvider: ProviderDefaultsChange = { ...result.providers[source] };
    if (accountEdit.effort !== undefined) nextSourceProvider.effort = accountEdit.effort;
    if (accountEdit.runtimeMode !== undefined)
      nextSourceProvider.runtimeMode = accountEdit.runtimeMode;
    if (accountEdit.extras) {
      const portableExtras = Object.fromEntries(
        Object.entries(accountEdit.extras).filter(
          ([field]) => !(hasHostDelegation && isDelegationKey(field)),
        ),
      );
      if (Object.keys(portableExtras).length) {
        nextSourceProvider.extras = { ...nextSourceProvider.extras, ...portableExtras };
      }
    }
    if (Object.keys(nextSourceProvider).length) result.providers[source] = nextSourceProvider;

    const nextAccount: ProviderDefaultsChange = { ...accountEdit };
    delete nextAccount.effort;
    delete nextAccount.runtimeMode;
    if (nextAccount.extras) {
      const remaining = Object.fromEntries(
        Object.entries(nextAccount.extras).filter(
          ([field]) => hasHostDelegation && isDelegationKey(field),
        ),
      );
      if (Object.keys(remaining).length) nextAccount.extras = remaining;
      else delete nextAccount.extras;
    }
    if (Object.keys(nextAccount).length) result.accounts[sourceAccountKey] = nextAccount;
    else delete result.accounts[sourceAccountKey];
  }

  const own: ProviderDefaultsChange = {
    effort: edit.effort !== undefined ? edit.effort : stored.effort,
    runtimeMode: edit.runtimeMode !== undefined ? edit.runtimeMode : stored.runtimeMode,
    extras: { ...stored.extras, ...edit.extras },
  };
  for (const support of providers) {
    if (support.harness === source) continue;
    const change: ProviderDefaultsChange = { ...result.providers[support.harness] };
    const copy = (field: "effort" | "runtimeMode", values: readonly string[]) => {
      const value = own[field];
      if (value === undefined) return;
      // A saved value that only comes along never replaces another provider's pending edit.
      if (edit[field] === undefined && change[field] !== undefined) return;
      if (values.length && (value === null || values.includes(value))) change[field] = value;
      else skipped.push({ harness: support.harness, field, value });
    };
    copy("effort", support.effort);
    copy("runtimeMode", support.permissions);
    for (const [field, value] of Object.entries(own.extras ?? {})) {
      if (isDelegationKey(field)) {
        // Helpers have their own All providers choice when a Host delegation profile is present;
        // copying them here would leave a per-provider copy that hides later All providers changes.
        if (hasHostDelegation) continue;
        if (edit.extras?.[field] === undefined && change.extras?.[field] !== undefined) continue;
        change.extras = { ...change.extras, [field]: value };
        continue;
      }
      if (/advisor|subagentModel/i.test(field)) {
        skipped.push({ harness: support.harness, field, value });
        continue;
      }
      const fast = field === "fast" || field === "serviceTier";
      const setting = support.extras.find(
        (entry) =>
          entry.id === field || (fast && (entry.id === "fast" || entry.id === "serviceTier")),
      );
      const mapped =
        fast &&
        value !== null &&
        setting?.id !== field &&
        ["fast", "true", "false", "default", "standard"].includes(value)
          ? setting?.id === "fast"
            ? value === "fast" || value === "true"
              ? "true"
              : "false"
            : value === "true" || value === "fast"
              ? "fast"
              : "default"
          : value;
      if (
        setting &&
        (mapped === null || setting.options.some((option) => option.value === mapped))
      ) {
        change.extras = { ...change.extras, [setting.id]: mapped };
      } else skipped.push({ harness: support.harness, field, value });
    }
    if (Object.keys(change).length) result.providers[support.harness] = change;
  }
  return { draft: result, skipped };
}
