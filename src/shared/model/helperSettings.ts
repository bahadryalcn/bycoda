import { CROSS_ADVISOR_KEY, CROSS_SUBAGENTS_KEY } from "./host-contracts/delegation";
import { MODEL_ROUTING_DELEGATION_KEYS } from "./host-contracts/model-routing";

type Settings = Readonly<Record<string, string>>;

/** Claude's own helper settings, with the value that means nobody chose one. */
const NATIVE_HELPERS = { advisor: "default", subagentModel: "default", subagentPolicy: "fallback" };

/** A choice of the first also decides Claude's own setting for the same helper. */
const DECIDES_TOO: Readonly<Record<string, string>> = {
  [CROSS_ADVISOR_KEY]: "advisor",
  [CROSS_SUBAGENTS_KEY]: "subagentModel",
};

/** Every setting that says which advisor, subagents or image models a chat uses. */
export const HELPER_SETTINGS: readonly string[] = [
  ...MODEL_ROUTING_DELEGATION_KEYS,
  ...Object.keys(NATIVE_HELPERS),
];

/** Whether settings name an advisor or helpers. Turning one off is a choice too. */
export function choosesHelpers(settings: Settings | undefined): boolean {
  return (
    MODEL_ROUTING_DELEGATION_KEYS.some((id) => settings?.[id] !== undefined) ||
    Object.entries(NATIVE_HELPERS).some(([id, unset]) => !!settings?.[id] && settings[id] !== unset)
  );
}

/**
 * The helper settings a change decides: those whose value differs, and `repicked`, the setting
 * whose current value somebody picked again.
 */
export function decidedHelpers(before: Settings, after: Settings, repicked?: string): string[] {
  const changed = HELPER_SETTINGS.filter((id) => id === repicked || before[id] !== after[id]);
  return [...new Set(changed.flatMap((id) => (DECIDES_TOO[id] ? [id, DECIDES_TOO[id]] : [id])))];
}

/**
 * The account a computer uses when nobody chose one, if that is clear: the marked default, or
 * `default` when none is marked. Two marks name no single account.
 */
export function clearDefaultAccountId(
  accounts: readonly { id: string; isDefault?: boolean }[],
): string | undefined {
  const marked = accounts.filter((account) => account.isDefault);
  if (marked.length > 1) return undefined;
  if (marked.length === 1) return marked[0]!.id;
  const managed = accounts.filter((account) => account.isDefault !== undefined);
  if (managed.length) return managed.length === 1 ? managed[0]!.id : undefined;
  return "default";
}

/**
 * The one account a saved helper without an account can mean: the original profile `default`
 * while the owner lists it, else the only account. Undefined means the owner must choose.
 */
export function implicitHelperAccountId(accounts: readonly { id: string }[]): string | undefined {
  return accounts.some((account) => account.id === "default")
    ? "default"
    : accounts.length === 1
      ? accounts[0]!.id
      : undefined;
}

/**
 * `implicitHelperAccountId` over a Host's catalog, which also lists profiles the owner does not
 * keep. Once the Host knows the owner's accounts, exactly those carry `isDefault`.
 */
export function hostImplicitAccount(
  accounts: readonly { id: string; isDefault?: boolean }[] = [],
): string | undefined {
  const kept = accounts.filter((account) => account.isDefault !== undefined);
  return implicitHelperAccountId(kept.length ? kept : accounts);
}

/** `settings` without the helper settings that are not in `decided`. */
export function onlyDecidedHelpers(
  settings: Settings,
  decided: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([id]) => !HELPER_SETTINGS.includes(id) || decided.includes(id),
    ),
  );
}
