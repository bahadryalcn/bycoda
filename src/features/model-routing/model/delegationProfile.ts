import {
  MODEL_ROUTING_DELEGATION_KEYS,
  ModelRoutingDelegationSchema,
  type ModelRoutingDraft,
  type ModelRoutingPool,
  type ModelRoutingRole,
  type ModelRoutingState,
} from "../../../shared/model/host-contracts/model-routing";
import {
  DELEGATION_LIMITS,
  pruneDelegationAccounts,
  type DelegateModelRef,
} from "../../../shared/model/host-contracts/delegation";
import { supportsProviderAccounts } from "../../providers/public/providerAccounts";
import type { HarnessId } from "../../../shared/model/harnessIdentity";

export const HOST_DELEGATION_SYNCED = "bycoda.hostDelegationSynced.v1";
type Settings = Record<string, string>;
export type DelegationChanges = {
  providers: Partial<Record<string, { extras?: Record<string, string | null> }>>;
  accounts: Record<string, { extras?: Record<string, string | null> }>;
  /** The "All providers" layer; `null` removes a key. */
  delegation?: Record<string, string | null>;
};

/**
 * Drops provider and account keys that repeat what they inherit (provider: All providers;
 * account: its provider, else All providers). Such a copy changes nothing today but keeps a
 * later change to All providers from reaching that provider or account.
 */
export function withoutRedundantDelegation(
  delegation: ModelRoutingState["delegation"],
): ModelRoutingState["delegation"] {
  const next = structuredClone(delegation);
  for (const [harness, layer] of Object.entries(next.providers)) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer))
      if (next.global[key] === value) delete layer[key];
    if (!Object.keys(layer).length) delete next.providers[harness as keyof typeof next.providers];
  }
  for (const [id, layer] of Object.entries(next.accounts)) {
    const provider = delegation.providers[id.split("\n")[0] as keyof typeof next.providers] ?? {};
    for (const [key, value] of Object.entries(layer))
      if ((provider[key] ?? next.global[key]) === value) delete layer[key];
    if (!Object.keys(layer).length) delete next.accounts[id];
  }
  return next;
}

/** Copy only the four portable routing keys, with command admission bounds. */
export function delegationKeys(settings: Settings = {}): Settings {
  const next: Settings = {};
  for (const key of MODEL_ROUTING_DELEGATION_KEYS) {
    const value = settings[key];
    if (value === undefined) continue;
    if (
      typeof value !== "string" ||
      value.length > DELEGATION_LIMITS.valueBytes ||
      value.includes("\0")
    )
      throw new Error(`Invalid delegation setting: ${key}`);
    next[key] = value;
  }
  return next;
}

/** Apply explicit edits only; resets remove a layer's override, preserving inheritance. */
export function delegationSaveInput(state: ModelRoutingState, changes: DelegationChanges) {
  const nextDelegation = structuredClone(state.delegation);
  // Global edits ("All providers") clear per-provider and per-account overrides for those keys
  // so the new global value is not silently shadowed by older downstream overrides.
  if (changes.delegation) {
    const editedGlobalKeys = MODEL_ROUTING_DELEGATION_KEYS.filter(
      (key) => changes.delegation?.[key] !== undefined,
    );
    if (editedGlobalKeys.length) {
      for (const bucket of ["providers", "accounts"] as const) {
        const values: Record<string, Settings | undefined> = nextDelegation[bucket];
        for (const [id, layer] of Object.entries(values)) {
          if (!layer) continue;
          for (const key of editedGlobalKeys) delete layer[key];
          if (!Object.keys(layer).length) delete values[id];
        }
      }
    }
  }
  // Provider edits clear per-account overrides for that provider on the edited keys.
  for (const [harness, change] of Object.entries(changes.providers)) {
    const editedProviderKeys = MODEL_ROUTING_DELEGATION_KEYS.filter(
      (key) => change?.extras?.[key] !== undefined,
    );
    if (!editedProviderKeys.length) continue;
    const prefix = `${harness}\n`;
    for (const [id, layer] of Object.entries(nextDelegation.accounts)) {
      if (!id.startsWith(prefix)) continue;
      for (const key of editedProviderKeys) delete layer[key];
      if (!Object.keys(layer).length) delete nextDelegation.accounts[id];
    }
  }
  // Copies are dropped before the edit, so a new All providers value reaches every provider
  // that only repeated the old one.
  const delegation = withoutRedundantDelegation(nextDelegation);
  if (changes.delegation) {
    const next = { ...delegation.global };
    for (const key of MODEL_ROUTING_DELEGATION_KEYS) {
      const value = changes.delegation[key];
      if (value === undefined) continue;
      if (value === null) delete next[key];
      else next[key] = value;
    }
    delegation.global = delegationKeys(next);
  }
  for (const bucket of ["providers", "accounts"] as const) {
    const values: Record<string, Settings> = delegation[bucket];
    for (const [id, change] of Object.entries(changes[bucket])) {
      const next = { ...values[id] };
      for (const key of MODEL_ROUTING_DELEGATION_KEYS) {
        const value = change?.extras?.[key];
        if (value === undefined) continue;
        if (value === null) delete next[key];
        else next[key] = value;
      }
      if (Object.keys(next).length) values[id] = delegationKeys(next);
      else delete values[id];
    }
  }
  const { version, updatedAt: _updatedAt, ...draft } = state;
  return {
    expectedVersion: version,
    draft: { ...draft, delegation: ModelRoutingDelegationSchema.parse(delegation) },
  };
}

/** Replace delegation without disturbing model, effort, permissions or other extras. */
export function replaceDelegation<T extends { extras?: Settings }>(own: T, settings: Settings): T {
  const extras = { ...own.extras };
  for (const key of MODEL_ROUTING_DELEGATION_KEYS) delete extras[key];
  const next = { ...own, extras: { ...extras, ...delegationKeys(settings) } };
  if (!Object.keys(next.extras).length) delete (next as { extras?: Settings }).extras;
  return next;
}

function pruneEmptyRoutingPools(pools: ModelRoutingPool[]): ModelRoutingPool[] {
  let remaining = pools;
  while (true) {
    const ids = new Set(remaining.map((pool) => pool.id));
    const next = remaining
      .map((pool): ModelRoutingPool => {
        const poolIds = pool.poolIds?.filter((id) => ids.has(id));
        if (poolIds?.length === pool.poolIds?.length) return pool;
        const { poolIds: _previous, ...rest } = pool;
        return poolIds?.length ? { ...rest, poolIds } : rest;
      })
      .filter((pool) => pool.entryIds.length || pool.poolIds?.length);
    if (next.length === remaining.length) return next;
    remaining = next;
  }
}

/**
 * Strips removed provider accounts from every model-routing layer: order entries, pools,
 * role bindings, and global/provider/account delegation helpers.
 */
export function pruneModelRoutingAccounts(
  state: ModelRoutingState,
  isRemoved: (harness: DelegateModelRef["harness"], accountId: string) => boolean,
): { changed: boolean; expectedVersion: number; draft: ModelRoutingDraft } {
  const targetRemoved = (target: { harness: HarnessId; providerAccountId?: string }) =>
    supportsProviderAccounts(target.harness) &&
    isRemoved(target.harness, target.providerAccountId ?? "default");

  const removedEntryIds = new Set(state.entries.filter(targetRemoved).map((entry) => entry.id));
  const entries = removedEntryIds.size
    ? state.entries.filter((entry) => !removedEntryIds.has(entry.id))
    : state.entries;

  let changed = removedEntryIds.size > 0;
  let pools = state.pools;
  if (removedEntryIds.size > 0) {
    pools = pruneEmptyRoutingPools(
      state.pools.map((pool) => {
        const entryIds = pool.entryIds.filter((id) => !removedEntryIds.has(id));
        const { memberSettings, ...rest } = pool;
        const keptSettings = Object.entries(memberSettings ?? {}).filter(
          ([id]) => !removedEntryIds.has(id),
        );
        return {
          ...rest,
          entryIds,
          ...(keptSettings.length ? { memberSettings: Object.fromEntries(keptSettings) } : {}),
        };
      }),
    );
  }
  const poolIds = new Set(pools.map((pool) => pool.id));
  const roles = { ...state.roles };
  for (const role of Object.keys(roles) as ModelRoutingRole[]) {
    const choice = roles[role];
    if (
      (choice?.kind === "pool" && !poolIds.has(choice.poolId)) ||
      (choice?.kind === "fixed" && targetRemoved(choice.target))
    ) {
      delete roles[role];
      changed = true;
    }
  }

  const nextGlobal = pruneDelegationAccounts(state.delegation.global, isRemoved) ?? {};
  if (nextGlobal !== state.delegation.global) changed = true;

  const nextProviders: ModelRoutingState["delegation"]["providers"] = {};
  for (const [harness, layer] of Object.entries(state.delegation.providers)) {
    if (!layer) continue;
    const pruned = pruneDelegationAccounts(layer, isRemoved) ?? {};
    if (pruned !== layer) changed = true;
    if (Object.keys(pruned).length) nextProviders[harness as keyof typeof nextProviders] = pruned;
    else changed = true;
  }

  const nextAccounts: Record<string, Settings> = {};
  for (const [key, layer] of Object.entries(state.delegation.accounts)) {
    const [harness, accountId] = key.split("\n");
    if (
      harness &&
      accountId &&
      supportsProviderAccounts(harness as HarnessId) &&
      isRemoved(harness as DelegateModelRef["harness"], accountId)
    ) {
      changed = true;
      continue;
    }
    const pruned = pruneDelegationAccounts(layer, isRemoved) ?? {};
    if (pruned !== layer) changed = true;
    if (Object.keys(pruned).length) nextAccounts[key] = pruned;
    else changed = true;
  }

  const { version, updatedAt: _updatedAt, ...rest } = state;
  return {
    changed,
    expectedVersion: version,
    draft: {
      ...rest,
      entries,
      pools,
      roles,
      delegation: ModelRoutingDelegationSchema.parse({
        global: nextGlobal,
        providers: nextProviders,
        accounts: nextAccounts,
      }),
    },
  };
}
