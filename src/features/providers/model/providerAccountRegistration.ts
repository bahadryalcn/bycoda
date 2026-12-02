import { loginHarness } from "../../../integrations/harness/core/auth";
import { providerAccounts, saveProviderAccount, type ProviderAccount } from "./providerAccounts";
import {
  readProviderAccountIdentity,
  type ProviderAccountIdentity,
} from "./providerAccountIdentity";
import { removeProviderAccountCredentials } from "./providerAccountCredentials";
import { ProviderAccountError } from "./providerAccountError";
import { clearCachedRateLimits } from "./rateLimitsCache";

export function sameSignedInIdentity(
  left: ProviderAccountIdentity | null,
  right: ProviderAccountIdentity | null,
): boolean {
  const email = left?.email?.trim().toLowerCase();
  return Boolean(
    email &&
    email === right?.email?.trim().toLowerCase() &&
    (left?.organization?.trim().toLowerCase() ?? "") ===
      (right?.organization?.trim().toLowerCase() ?? ""),
  );
}

export async function assertUniqueProviderAccount(account: ProviderAccount): Promise<void> {
  const identity = await readProviderAccountIdentity(account.provider, account.id);
  if (!identity?.email?.trim())
    throw new ProviderAccountError(
      "identityUnverified",
      "Could not verify the signed-in account. Please try again.",
    );
  const duplicate = await findDuplicateProviderAccount(account, identity);
  if (duplicate)
    throw new ProviderAccountError(
      "duplicate",
      `This account is already added as “${duplicate.label}”.`,
      { label: duplicate.label },
    );
}

export async function findDuplicateProviderAccount(
  account: Pick<ProviderAccount, "provider" | "id">,
  identity: ProviderAccountIdentity | null | undefined,
): Promise<ProviderAccount | undefined> {
  if (!identity?.email?.trim()) return undefined;
  const existing = providerAccounts(account.provider).filter((entry) => entry.id !== account.id);
  const identities = await Promise.all(
    existing.map((entry) => readProviderAccountIdentity(entry.provider, entry.id)),
  );
  return existing.find((_, index) => sameSignedInIdentity(identity, identities[index]));
}

const registering = new Set<string>();

/** Do not publish a profile until login and identity checks succeed. */
export async function registerProviderAccount(
  account: ProviderAccount,
  signal?: AbortSignal,
): Promise<void> {
  return withProviderAccountRegistration(account.provider, () => register(account, signal), signal);
}

/** Serialize account additions across the provider's login and terminal-profile flows. */
export async function withProviderAccountRegistration<T>(
  provider: ProviderAccount["provider"],
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (registering.has(provider))
    throw new ProviderAccountError(
      "registrationInProgress",
      "An account sign-in is already in progress for this provider.",
    );
  registering.add(provider);
  try {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return await navigator.locks.request(
        `bycoda-account-registration:${provider}`,
        { signal },
        operation,
      );
    }
    return await operation();
  } finally {
    registering.delete(provider);
  }
}

async function register(account: ProviderAccount, signal?: AbortSignal): Promise<void> {
  try {
    await loginHarness(account.provider, account.id, signal, { createProfile: true });
    signal?.throwIfAborted();
    await assertUniqueProviderAccount(account);
    signal?.throwIfAborted();
    saveProviderAccount(account);
  } catch (error) {
    try {
      await removeProviderAccountCredentials(account.provider, account.id);
    } catch {
      throw new ProviderAccountError(
        "cleanupFailed",
        `${error instanceof Error ? error.message : "Could not add account"} Temporary profile cleanup failed; retry before adding another account.`,
        { cause: error },
      );
    } finally {
      clearCachedRateLimits(account.provider, account.id);
    }
    throw error;
  }
}
