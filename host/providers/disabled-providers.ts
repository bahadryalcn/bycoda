import type { HostStore } from "../store";

const KEY = "disabledProviders";
const MAX_IDS = 64;

/** Provider ids the owner turned off in the desktop's provider list; anything else is dropped. */
export function parseDisabledProviders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw.filter((id): id is string => typeof id === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(id)),
    ),
  ].slice(0, MAX_IDS);
}

/** `undefined` until the desktop has published a list, so an unconfigured Host uses every provider. */
export async function readDisabledProviders(
  store: Pick<HostStore, "ready" | "db">,
): Promise<string[] | undefined> {
  await store.ready;
  return store.db.readScope(async () => {
    let row: Record<string, unknown> | undefined;
    try {
      row = await store.db.prepare("SELECT value FROM host_settings WHERE key=?").get(KEY);
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return undefined;
      throw error;
    }
    if (!row) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(String(row.value));
    } catch {
      throw new Error("Saved disabled-provider settings are invalid.");
    }
    if (!Array.isArray(value)) throw new Error("Saved disabled-provider settings are invalid.");
    return parseDisabledProviders(value);
  });
}

/** First provider an automatic pick may use: allowed by `include` and not turned off. */
export function firstProviderOn<T extends string>(
  providers: readonly T[],
  off: readonly string[] | undefined,
  include: (provider: T) => boolean,
): T | undefined {
  return providers.find((provider) => include(provider) && !off?.includes(provider));
}

export async function saveDisabledProviders(
  store: Pick<HostStore, "ready" | "db">,
  raw: unknown,
): Promise<string[]> {
  const next = parseDisabledProviders(raw);
  await store.ready;
  await store.db.scope(async () => {
    await store.db.exec(
      "CREATE TABLE IF NOT EXISTS host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    await store.db
      .prepare(
        "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(KEY, JSON.stringify(next));
  });
  return next;
}
