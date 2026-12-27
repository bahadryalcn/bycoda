import {
  isProviderAccountKind,
  PROVIDER_ACCOUNT_COLORS,
  PROVIDER_ACCOUNT_PROVIDERS as PROFILE_STYLE_PROVIDERS,
  SHARED_CLI_ACCOUNT_PROVIDERS as SHARED_CLI_STYLE_PROVIDERS,
  providerAccountColorValue,
  type ProviderAccountKind,
} from "../../src/features/providers/model/providerAccounts";
import { hostImplicitAccount } from "../../src/shared/model/helperSettings";
import type { HostStore } from "../store";

const STYLE_PROVIDERS = [...PROFILE_STYLE_PROVIDERS, ...SHARED_CLI_STYLE_PROVIDERS] as const;
type Provider = (typeof STYLE_PROVIDERS)[number];
/** What the owner named and coloured in the desktop; colour is a palette id. */
export type ProviderAccountStyles = Partial<
  Record<
    Provider,
    Record<
      string,
      {
        isDefault?: boolean;
        duplicateOf?: string;
        label?: string;
        color?: string;
        kind?: ProviderAccountKind;
        derivedKind?: "personal" | "work";
      }
    >
  >
>;

const KEY = "providerAccountStyles";
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_ACCOUNTS = 128;

/** Keeps only well-formed names and palette colours; anything else is dropped. */
export function parseProviderAccountStyles(raw: unknown): ProviderAccountStyles {
  const result: ProviderAccountStyles = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const provider of STYLE_PROVIDERS) {
    const entries = (raw as Record<string, unknown>)[provider];
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    const styles: Record<
      string,
      {
        isDefault?: boolean;
        duplicateOf?: string;
        label?: string;
        color?: string;
        kind?: ProviderAccountKind;
        derivedKind?: "personal" | "work";
      }
    > = {};
    for (const [id, value] of Object.entries(entries).slice(0, MAX_ACCOUNTS)) {
      if (!ACCOUNT_ID.test(id) || !value || typeof value !== "object") continue;
      const { label, color, kind, derivedKind, isDefault, duplicateOf } = value as Record<
        string,
        unknown
      >;
      const alias =
        typeof duplicateOf === "string" && duplicateOf !== id && ACCOUNT_ID.test(duplicateOf)
          ? duplicateOf
          : undefined;
      const cleaned =
        typeof label === "string" ? label.replace(/\s+/g, " ").trim().slice(0, 48) : "";
      const palette = PROVIDER_ACCOUNT_COLORS.some((entry) => entry.id === color);
      if (
        typeof isDefault === "boolean" ||
        alias ||
        cleaned ||
        palette ||
        isProviderAccountKind(kind) ||
        derivedKind === "personal" ||
        derivedKind === "work"
      )
        styles[id] = {
          ...(typeof isDefault === "boolean" ? { isDefault } : {}),
          ...(alias ? { duplicateOf: alias } : {}),
          ...(cleaned ? { label: cleaned } : {}),
          ...(isProviderAccountKind(kind) ? { kind } : {}),
          ...(derivedKind === "personal" || derivedKind === "work" ? { derivedKind } : {}),
          ...(palette ? { color: color as string } : {}),
        };
    }
    result[provider] = styles;
  }
  return result;
}

export async function readProviderAccountStyles(
  store: Pick<HostStore, "ready" | "db">,
): Promise<ProviderAccountStyles> {
  await store.ready;
  return store.db.readScope(async () => {
    const row = await store.db.prepare("SELECT value FROM host_settings WHERE key=?").get(KEY);
    try {
      return row ? parseProviderAccountStyles(JSON.parse(String(row.value))) : {};
    } catch {
      return {};
    }
  });
}

/** Replaces the stored names and colours of each provider given; others keep theirs. */
export async function saveProviderAccountStyles(
  store: Pick<HostStore, "ready" | "db">,
  raw: unknown,
) {
  const incoming = parseProviderAccountStyles(raw);
  await store.ready;
  return store.db.scope(async () => {
    // Pruning removed accounts must compare against the same row we merged.
    const previous = await readProviderAccountStyles(store);
    const next = { ...previous, ...incoming };
    await store.db
      .prepare(
        "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(KEY, JSON.stringify(next));
    return { previous, next };
  });
}

/**
 * Points every duplicate sign-in at the profile the owner keeps. A named profile the owner keeps
 * is never a duplicate itself; a leftover folder of a removed account is.
 */
function withKeptOriginals<T extends { id: string; duplicateOf?: string }>(
  accounts: readonly T[],
  kept: Record<string, unknown>,
): T[] {
  const originals = new Map<string, string>();
  for (const { id, duplicateOf } of accounts)
    if (id !== "default" && kept[id]) {
      const group = duplicateOf ?? id;
      if (!originals.has(group)) originals.set(group, id);
    }
  return accounts.map((account) => {
    const { duplicateOf, ...own } = account;
    if (account.id !== "default" && kept[account.id]) return duplicateOf ? (own as T) : account;
    const original = originals.get(duplicateOf ?? account.id);
    return original && original !== account.id ? { ...account, duplicateOf: original } : account;
  });
}

/** The catalog with the owner's names and colours applied; unstyled accounts keep the Host's. */
export function applyProviderAccountStyles<
  T extends Partial<
    Record<
      Provider,
      {
        id: string;
        label: string;
        color?: string;
        kind?: ProviderAccountKind;
        derivedKind?: "personal" | "work";
        duplicateOf?: string;
      }[]
    >
  >,
>(catalog: T, styles: ProviderAccountStyles): T {
  const result: T = { ...catalog };
  for (const provider of PROFILE_STYLE_PROVIDERS) {
    const accounts = catalog[provider];
    if (!accounts) continue;
    result[provider] = withKeptOriginals(accounts, styles[provider] ?? {}).map((account) => {
      const style = styles[provider]?.[account.id];
      if (!style) {
        const aliasId = account.id === "default" ? account.duplicateOf : undefined;
        const alias = aliasId ? styles[provider]?.[aliasId] : undefined;
        if (!alias) return account;
        return {
          ...account,
          ...(alias.label ? { label: alias.label } : {}),
          ...(alias.color && aliasId
            ? {
                color: providerAccountColorValue({
                  provider,
                  id: aliasId,
                  color: alias.color as never,
                }),
              }
            : {}),
        };
      }
      return {
        ...account,
        ...(style.isDefault !== undefined ? { isDefault: style.isDefault } : {}),
        ...(style.duplicateOf ? { duplicateOf: style.duplicateOf } : {}),
        kind: style.kind,
        derivedKind: style.derivedKind,
        ...(style.label && (account.id !== "default" || style.label !== "Default account")
          ? { label: style.label }
          : {}),
        ...(style.color
          ? {
              color: providerAccountColorValue({
                provider,
                id: account.id,
                color: style.color as never,
              }),
            }
          : {}),
      };
    }) as never;
  }
  for (const provider of SHARED_CLI_STYLE_PROVIDERS) {
    const style = styles[provider]?.default;
    if (!style) continue;
    const existing = catalog[provider]?.find((account) => account.id === "default");
    const resolvedColor = style.color
      ? providerAccountColorValue({
          provider,
          id: "default",
          color: style.color as never,
        })
      : existing?.color;
    result[provider] = [
      {
        ...existing,
        id: "default",
        label: style.label || existing?.label || "",
        ...(style.kind ? { kind: style.kind } : {}),
        ...(resolvedColor ? { color: resolvedColor } : {}),
      },
    ] as never;
  }
  return result;
}

/** Explicit desktop default; legacy Hosts retain the fixed default profile. */
export function providerDefaultAccounts(styles: ProviderAccountStyles) {
  return Object.fromEntries(
    PROFILE_STYLE_PROVIDERS.map((provider) => [
      provider,
      Object.entries(styles[provider] ?? {})
        .sort(([a], [b]) => a.localeCompare(b, "en"))
        .find(([, style]) => style.isDefault)?.[0] ?? "default",
    ]),
  );
}

/** The account a helper saved without one means here; absent when the owner must choose one. */
export function providerImplicitAccounts(styles: ProviderAccountStyles) {
  return Object.fromEntries(
    PROFILE_STYLE_PROVIDERS.flatMap((provider) => {
      const saved = styles[provider] ?? {};
      const id = hostImplicitAccount([
        ...("default" in saved ? [] : [{ id: "default" }]),
        ...Object.entries(saved).map(([id, { isDefault }]) => ({ id, isDefault })),
      ]);
      return id ? [[provider, id] as const] : [];
    }),
  );
}
