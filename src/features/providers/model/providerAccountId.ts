/** Providers whose CLIs support isolated, locally named account profiles. The Host
 * imports this module, so it stays free of UI state. */
export const PROVIDER_ACCOUNT_PROVIDERS = ["claude", "codex", "grok", "antigravity"] as const;

type CatalogAccount = {
  id: string;
  isDefault?: boolean;
  duplicateOf?: string;
  status?: "ready" | "signed-out" | "unknown" | "disabled";
};

/** Keep one choice per verified sign-in, retaining the exact profile used by a saved selection.
 * A retained CLI profile (`default`) takes the name and colour of the account it duplicates, so
 * the list never shows the same sign-in under a second, generic name.
 * Returns `accounts` itself when nothing is dropped, so store snapshots keep their identity. */
export function distinctProviderAccounts<T extends Pick<CatalogAccount, "id" | "duplicateOf">>(
  accounts: readonly T[],
  selectedId?: string,
): readonly T[] {
  const ids = new Set(accounts.filter(({ duplicateOf }) => !duplicateOf).map(({ id }) => id));
  const selected = accounts.find(({ id }) => id === selectedId);
  const replace =
    selected?.duplicateOf && ids.has(selected.duplicateOf) ? selected.duplicateOf : undefined;
  const original =
    replace && selected?.id === "default" ? accounts.find(({ id }) => id === replace) : undefined;
  const distinct = accounts
    .filter(
      ({ id, duplicateOf }) =>
        id === selectedId || (id !== replace && (!duplicateOf || !ids.has(duplicateOf))),
    )
    .map((account) =>
      original && account === selected ? { ...account, ...sharedIdentity(original) } : account,
    );
  return distinct.length === accounts.length && !original ? accounts : distinct;
}

/** The display fields a duplicate profile borrows from the account it duplicates. */
function sharedIdentity(account: object): { label?: string; color?: string } {
  const { label, color } = account as { label?: unknown; color?: unknown };
  return {
    ...(typeof label === "string" ? { label } : {}),
    ...(typeof color === "string" ? { color } : {}),
  };
}

/** Account offers shared by clients of both current and older Hosts. An active thread can retain its ready CLI profile. */
export function usableHostAccounts<T extends CatalogAccount>(
  accounts: readonly T[],
  activeAccountId?: string,
): T[] {
  const hasManagedNamed = accounts.some(
    ({ id, isDefault }) => id !== "default" && isDefault !== undefined,
  );
  const hasMarkedDefault = accounts.some(({ isDefault }) => isDefault);
  const seen = new Set<string>();
  return accounts.filter(({ id, isDefault, status }) => {
    const activeReady = id === activeAccountId && status === "ready";
    if (id === "default" && isDefault === undefined && hasManagedNamed && !activeReady)
      return false;
    if (seen.has(id)) return false;
    const usable =
      status === undefined ||
      status === "ready" ||
      (status === "unknown" && (isDefault || (id === "default" && !hasMarkedDefault)));
    if (usable) seen.add(id);
    return !!usable;
  });
}

/** Account profile names are local identifiers, never paths or credentials. */
export function parseProviderAccountId(value: unknown, provider: string): string | undefined {
  if (value === undefined) return undefined;
  if (
    !PROVIDER_ACCOUNT_PROVIDERS.some((candidate) => candidate === provider) ||
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(value)
  )
    throw new Error("Invalid provider account ID");
  return value;
}
