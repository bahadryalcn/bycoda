import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
  PROVIDER_DEFAULTS_CONFLICT_MESSAGE,
  ProviderDefaultsStateSchema,
  type MachineProviderDefaults,
  type ProviderDefaultsState,
} from "../../src/shared/model/host-contracts/provider-defaults";
import type { HostStore } from "../store";

/** This machine's provider defaults (see `host-contracts/provider-defaults.ts`), one `host_settings` row. */
export type ProviderDefaultsStore = Pick<HostStore, "ready" | "db" | "transaction">;
const KEY = "providerDefaults";

async function prepare(store: ProviderDefaultsStore) {
  await store.db.exec(
    "CREATE TABLE IF NOT EXISTS host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
}

async function read(store: ProviderDefaultsStore): Promise<ProviderDefaultsState> {
  const row = await store.db.prepare("SELECT value FROM host_settings WHERE key=?").get(KEY);
  const empty = () => ({ version: 0, document: structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS) });
  if (!row) return empty();
  let value: unknown;
  try {
    value = JSON.parse(String(row.value));
  } catch {
    value = undefined;
  }
  const parsed = ProviderDefaultsStateSchema.safeParse(value);
  // A damaged row starts new conversations on product defaults; the next save replaces it.
  return parsed.success ? parsed.data : empty();
}

export async function readProviderDefaults(
  store: ProviderDefaultsStore,
): Promise<ProviderDefaultsState> {
  await store.ready;
  return store.db.scope(async () => {
    await prepare(store);
    return read(store);
  });
}

export async function saveProviderDefaults(
  store: ProviderDefaultsStore,
  document: MachineProviderDefaults,
  expectedVersion: number,
  savedBy: string,
  authorize: () => Promise<void> = async () => {},
): Promise<ProviderDefaultsState> {
  await store.ready;
  return store.transaction(async () => {
    await prepare(store);
    const old = await read(store);
    if (old.version !== expectedVersion)
      throw Object.assign(
        new Error(`${PROVIDER_DEFAULTS_CONFLICT_CODE}: ${PROVIDER_DEFAULTS_CONFLICT_MESSAGE}`),
        { code: PROVIDER_DEFAULTS_CONFLICT_CODE },
      );
    const state: ProviderDefaultsState = { version: old.version + 1, document, savedBy };
    await authorize();
    await store.db
      .prepare(
        "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(KEY, JSON.stringify(state));
    return state;
  }, "critical");
}

/** The persistence port of the provider-defaults domain service. */
export const providerDefaultsPorts = (store: ProviderDefaultsStore) => ({
  read: () => readProviderDefaults(store),
  save: (
    document: MachineProviderDefaults,
    expectedVersion: number,
    savedBy: string,
    authorize: () => Promise<void>,
  ) => saveProviderDefaults(store, document, expectedVersion, savedBy, authorize),
});
