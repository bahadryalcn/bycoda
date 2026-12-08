import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { pruneDelegationAccounts } from "../../../shared/model/host-contracts/delegation";
import { normalizeProviderDefaults, type ProviderSessionDefaults } from "./projectProviders";
import type { HarnessId } from "./session";

/** One account's own new-conversation defaults; unset fields follow the provider's. */
export type AccountSessionDefaults = ProviderSessionDefaults & { model?: string };

export const ACCOUNT_DEFAULTS_KEY = "bycoda.providerAccountSessionDefaults.v1";
/** Shared with provider defaults so every listener refreshes on either change. */
export const SESSION_DEFAULTS_CHANGE = "bycoda:provider-session-defaults";

type Stored = Partial<Record<HarnessId, Record<string, AccountSessionDefaults>>>;

export function normalizeAccountDefaults(value: AccountSessionDefaults): AccountSessionDefaults {
  const next: AccountSessionDefaults = normalizeProviderDefaults(value);
  if (typeof value.model === "string" && value.model) next.model = value.model;
  return next;
}

function loadAll(): Stored {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ACCOUNT_DEFAULTS_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Stored = {};
    for (const [harness, accounts] of Object.entries(value)) {
      if (!accounts || typeof accounts !== "object" || Array.isArray(accounts)) continue;
      const entries = Object.entries(accounts as Record<string, unknown>).flatMap(([id, entry]) =>
        id && entry && typeof entry === "object" && !Array.isArray(entry)
          ? [[id, normalizeAccountDefaults(entry as AccountSessionDefaults)] as const]
          : [],
      );
      out[harness as HarnessId] = Object.fromEntries(entries);
    }
    return out;
  } catch {
    return {};
  }
}

/** The account a new conversation of `harness` uses when none was picked. */
export function newSessionAccountId(harness: HarnessId, accountId?: string): string | undefined {
  if (!supportsProviderAccounts(harness)) return undefined;
  return accountId ?? defaultProviderAccountId(harness);
}

/** Saved defaults of one account; empty when it follows the provider. */
export function accountSessionDefaults(
  harness: HarnessId,
  accountId?: string,
): AccountSessionDefaults {
  const id = newSessionAccountId(harness, accountId);
  return (id && loadAll()[harness]?.[id]) || {};
}

export function saveAccountSessionDefaults(
  harness: HarnessId,
  accountId: string,
  defaults: AccountSessionDefaults,
): void {
  const all = loadAll();
  const accounts = { ...all[harness] };
  const next = normalizeAccountDefaults(defaults);
  if (Object.keys(next).length) accounts[accountId] = next;
  else delete accounts[accountId];
  try {
    localStorage.setItem(ACCOUNT_DEFAULTS_KEY, JSON.stringify({ ...all, [harness]: accounts }));
  } catch {
    // Private mode / quota: the caller verifies and reports the unsaved value.
  }
  window.dispatchEvent(new CustomEvent(SESSION_DEFAULTS_CHANGE));
}

export function accountSessionDefaultsSnapshot(): string {
  return JSON.stringify(loadAll());
}

/** Every saved account default, by provider and account. */
export function loadAllAccountSessionDefaults(): Stored {
  return loadAll();
}

/** Replaces every saved account default at once (machine defaults sync); listeners refresh once. */
export function replaceAllAccountSessionDefaults(next: Stored): void {
  try {
    localStorage.setItem(ACCOUNT_DEFAULTS_KEY, JSON.stringify(next));
  } catch {
    // Private mode / quota: the next sync compares and tries again.
  }
  window.dispatchEvent(new CustomEvent(SESSION_DEFAULTS_CHANGE));
}

/** Drops removed accounts' own defaults and strips references to them from other accounts' helpers. */
export function pruneAccountSessionDefaults(
  isRemoved: (harness: HarnessId, accountId: string) => boolean,
): boolean {
  const all = loadAll();
  let changed = false;
  const next: Stored = {};
  for (const [rawHarness, accounts] of Object.entries(all)) {
    const harness = rawHarness as HarnessId;
    if (!accounts) continue;
    const keptAccounts: Record<string, AccountSessionDefaults> = {};
    for (const [accountId, entry] of Object.entries(accounts)) {
      if (isRemoved(harness, accountId)) {
        changed = true;
        continue;
      }
      const extras = pruneDelegationAccounts(entry.extras, isRemoved);
      if (extras !== entry.extras) changed = true;
      const cleaned = normalizeAccountDefaults({
        ...entry,
        ...(extras && Object.keys(extras).length ? { extras } : { extras: undefined }),
      });
      if (Object.keys(cleaned).length) keptAccounts[accountId] = cleaned;
      else changed = true;
    }
    if (Object.keys(keptAccounts).length) next[harness] = keptAccounts;
    else if (Object.keys(accounts).length) changed = true;
  }
  if (!changed) return false;
  replaceAllAccountSessionDefaults(next);
  return true;
}
