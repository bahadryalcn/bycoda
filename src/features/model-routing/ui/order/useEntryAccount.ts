import { useSyncExternalStore } from "react";
import type { ModelRoutingEntry } from "../../../../shared/model/host-contracts/model-routing";
import {
  accountDisplayLabel,
  defaultProviderAccountId,
  isSharedCliAccountProvider,
  PROVIDER_ACCOUNT_PROVIDERS,
  providerAccounts,
  providerAccountsStorageRevision,
  sharedCliAccount,
  subscribeProviderAccounts,
  supportsProviderAccounts,
  type ProviderAccount,
} from "../../../providers/public/providerAccounts";
import { useProviderAccounts } from "../../../providers/public/useProviderAccounts";
import { distinctProviderAccounts } from "../../../providers/public/providerAccountId";
import { useModelSource, type ModelSource } from "../../../sessions/public/modelSource";

const noopSubscribe = () => () => {};
const emptySnapshot = () => "";

type EntryAccountProfile = Pick<ProviderAccount, "id" | "label" | "isDefault" | "kind"> & {
  color?: string;
};

export type EntryAccount = {
  supported: boolean;
  id: string;
  accounts: readonly EntryAccountProfile[];
  known: boolean;
  /** The selected account, when it still exists. */
  account?: EntryAccountProfile;
  /** The account's type, with Personal for legacy profiles. */
  kind?: "personal" | "work";
};

/**
 * The provider account an entry runs on, read outside React (e.g. to build menu rows);
 * undefined for shared accounts.
 */
export function entryProviderAccount(
  entry: Pick<ModelRoutingEntry, "harness" | "providerAccountId">,
  source?: ModelSource,
): EntryAccountProfile | undefined {
  if (!supportsProviderAccounts(entry.harness)) return undefined;
  const accounts =
    source?.accounts === undefined
      ? providerAccounts(entry.harness)
      : (source.accounts[entry.harness] ?? []);
  return accounts.find((candidate) => candidate.id === entryAccountId(entry, source));
}

export function entryAccountId(
  entry: Pick<ModelRoutingEntry, "harness" | "providerAccountId">,
  source?: ModelSource,
) {
  if (!supportsProviderAccounts(entry.harness)) return "";
  return (
    entry.providerAccountId ??
    (source?.accounts === undefined
      ? defaultProviderAccountId(entry.harness)
      : (source.accounts[entry.harness]?.find((account) => account.isDefault)?.id ?? "default"))
  );
}

/** The name every surface shows for an account of `harness` (never the generated account id). */
export function entryAccountName(
  providerId: string,
  account: Pick<ProviderAccount, "id" | "label">,
  source?: ModelSource,
): string {
  const harness = PROVIDER_ACCOUNT_PROVIDERS.find((candidate) => candidate === providerId);
  if (!harness) return account.label;
  const accounts =
    source?.accounts === undefined ? providerAccounts(harness) : (source.accounts[harness] ?? []);
  return accountDisplayLabel(
    { id: account.id, provider: harness, label: account.label },
    accounts.map((entry) => ({ id: entry.id, provider: harness })),
  );
}

/** The Personal/Work kind of the account an entry runs on; undefined for Shared accounts. */
export function entryAccountKind(
  entry: Pick<ModelRoutingEntry, "harness" | "providerAccountId">,
  source?: ModelSource,
): "personal" | "work" | undefined {
  if (isSharedCliAccountProvider(entry.harness)) {
    const stored =
      source?.accounts === undefined
        ? sharedCliAccount(entry.harness)
        : source.accounts[entry.harness]?.[0];
    const kind = stored?.kind ?? "personal";
    return kind === "shared" ? undefined : kind;
  }
  const account = entryProviderAccount(entry, source);
  if (!account) return undefined;
  const kind = account.kind ?? "personal";
  return kind === "shared" ? undefined : kind;
}

/** The account an order entry runs on, with its Personal/Work kind. */
export function useEntryAccount(
  entry: Pick<ModelRoutingEntry, "harness" | "providerAccountId">,
): EntryAccount {
  const source = useModelSource();
  const provider = supportsProviderAccounts(entry.harness) ? entry.harness : undefined;
  const sharedCli = isSharedCliAccountProvider(entry.harness) ? entry.harness : undefined;
  // Shared store snapshot: rows get the same array identity, so no per-row parse.
  const localAccounts = useProviderAccounts(
    source.accounts === undefined ? (provider ?? null) : null,
  );
  // Subscribe so shared CLI kind edits (Personal / Work / Shared) update order grouping live.
  useSyncExternalStore(
    sharedCli && source.accounts === undefined ? subscribeProviderAccounts : noopSubscribe,
    sharedCli && source.accounts === undefined ? providerAccountsStorageRevision : emptySnapshot,
  );
  const accounts =
    provider && source.accounts !== undefined ? (source.accounts[provider] ?? []) : localAccounts;
  const id = entryAccountId(entry, source);
  const account = accounts.find((candidate) => candidate.id === id);
  const rawKind = sharedCli
    ? ((source.accounts === undefined
        ? sharedCliAccount(sharedCli)
        : source.accounts[sharedCli]?.[0]
      )?.kind ?? "personal")
    : account
      ? (account.kind ?? "personal")
      : undefined;
  return {
    supported: provider !== undefined,
    id,
    accounts: distinctProviderAccounts(accounts, id),
    known: source.accountsKnown?.(entry.harness) !== false,
    account,
    kind: rawKind === "shared" ? undefined : rawKind,
  };
}
