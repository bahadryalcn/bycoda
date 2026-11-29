import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Must match the desktop app's Tauri identifiers and its session database
// (src-tauri/tauri*.conf.json, src-tauri/src/session_store.rs).
const RELEASE_IDENTIFIER = "com.bycoda.desktop";
const DEV_IDENTIFIER = "com.bycoda.desktop.dev";
const DATABASE = "bycoda.db";

/**
 * The desktop databases this machine may hold, in import order: an explicit override, an
 * isolated development profile, else the release app's, falling back to the dev app's only
 * when there is no release database (a machine that only ever ran the dev app).
 */
export function desktopImportPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  exists: (path: string) => boolean = existsSync,
): string[] {
  if (env.BYCODA_DESKTOP_DB)
    return env.BYCODA_DESKTOP_DB.split(delimiter).filter(Boolean).filter(exists);
  if (env.BYCODA_DESKTOP_DATA_DIR)
    return [join(env.BYCODA_DESKTOP_DATA_DIR, DATABASE)].filter(exists);
  const base =
    platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : env.XDG_DATA_HOME || join(home, ".local", "share");
  const release = join(base, RELEASE_IDENTIFIER, DATABASE);
  if (exists(release)) return [release];
  const dev = join(base, DEV_IDENTIFIER, DATABASE);
  return exists(dev) ? [dev] : [];
}

/** Read-only; nothing here may ever write to the desktop database. */
export function openDesktopDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function hasTable(db: DatabaseSync, name: string): boolean {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type IN ('table','view')")
    .get(name);
}

/** Most recent change of the database or its write-ahead log, in epoch milliseconds. */
export function lastDesktopWrite(path: string): number {
  let latest = 0;
  for (const file of [path, `${path}-wal`]) {
    try {
      latest = Math.max(latest, statSync(file).mtimeMs);
    } catch {
      /* the log is absent while the app is closed */
    }
  }
  return latest;
}

/** Sessions the desktop is running a turn for right now, from its own in-flight table. */
export function inFlightSessions(db: DatabaseSync): string[] {
  if (!hasTable(db, "in_flight_sessions")) return [];
  return db
    .prepare("SELECT session_id FROM in_flight_sessions")
    .all()
    .map((row) => String(row.session_id));
}

export function parseJson(value: unknown): unknown {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
