import type { DatabaseSync } from "node:sqlite";
import type { StoreDatabase } from "../../store-db";
import { hasTable } from "./source";

type Database = Pick<StoreDatabase, "scope" | "prepare" | "exec">;

const SCHEMA = `CREATE TABLE IF NOT EXISTS desktop_native_identities (
  source_store_id TEXT NOT NULL, source_profile_id TEXT NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY (source_store_id, source_profile_id))`;

/** The store and profile ids the old desktop database stamped on the conversations it held. */
export function readNativeIdentity(
  db: DatabaseSync,
): { storeId: string; profileId: string } | undefined {
  if (!hasTable(db, "native_authority_identity")) return undefined;
  const row = db
    .prepare("SELECT source_store_id, source_profile_id FROM native_authority_identity WHERE id=1")
    .get();
  const storeId = row?.source_store_id;
  const profileId = row?.source_profile_id;
  return typeof storeId === "string" && storeId && typeof profileId === "string" && profileId
    ? { storeId, profileId }
    : undefined;
}

/** Idempotent: an identity already saved stays as it is. */
export async function saveNativeIdentity(
  database: Database,
  identity: { storeId: string; profileId: string },
  source: string,
): Promise<void> {
  await database.scope(async () => {
    await database.exec(SCHEMA);
    await database
      .prepare(
        "INSERT OR IGNORE INTO desktop_native_identities(source_store_id,source_profile_id,source) VALUES(?,?,?)",
      )
      .run(identity.storeId, identity.profileId, source);
  });
}

export async function hasNativeIdentityFor(database: Database, source: string): Promise<boolean> {
  return database.scope(async () => {
    await database.exec(SCHEMA);
    return !!(await database
      .prepare("SELECT 1 FROM desktop_native_identities WHERE source=?")
      .get(source));
  });
}

/** Whether both ids are the ones a desktop database imported into this Host carried. */
export async function isImportedNativeIdentity(
  database: Database,
  storeId: string,
  profileId: string,
): Promise<boolean> {
  return database.scope(async () => {
    // A read never creates the table: a Host that imported nothing has none.
    if (
      !(await database
        .prepare("SELECT 1 FROM sqlite_master WHERE name='desktop_native_identities'")
        .get())
    )
      return false;
    return !!(await database
      .prepare(
        "SELECT 1 FROM desktop_native_identities WHERE source_store_id=? AND source_profile_id=?",
      )
      .get(storeId, profileId));
  });
}
