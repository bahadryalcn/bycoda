import type { HostStore } from "../../store";
import { SshDeviceError, isSshSourceId, sshSourceIdFor } from "./ssh-endpoint";

const SETTING_KEY = "deviceSshSources";
export const MAX_SSH_SOURCES = 8;
type SettingsStore = Pick<HostStore, "ready" | "db">;

/** A saved SSH device source. Only a reference to the desktop's saved server is kept. */
export interface SshSourceRecord {
  id: string;
  serverId: string;
  name: string;
}

const hasControlCharacter = (value: string) =>
  [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);

function serverIdOf(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 200 ||
    hasControlCharacter(value)
  )
    throw new Error("serverId must be 1 to 200 printable characters");
  return value;
}
function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length === 0 || name.length > 80 || hasControlCharacter(name))
    throw new Error("name must be 1 to 80 printable characters");
  return name;
}

/** Stored text that no longer parses reads as an empty list instead of failing the Host. */
function parseRecords(raw: unknown): SshSourceRecord[] {
  if (typeof raw !== "string") return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const records: SshSourceRecord[] = [];
  for (const entry of value.slice(0, MAX_SSH_SOURCES)) {
    const row = entry as Partial<SshSourceRecord> | null;
    if (
      row &&
      typeof row.serverId === "string" &&
      typeof row.name === "string" &&
      isSshSourceId(row.id) &&
      row.id === sshSourceIdFor(row.serverId) &&
      !records.some((record) => record.id === row.id)
    )
      records.push({ id: row.id, serverId: row.serverId, name: row.name });
  }
  return records;
}

export async function readSshSources(store: SettingsStore): Promise<SshSourceRecord[]> {
  await store.ready;
  return store.db.readScope(async () => {
    const row = await store.db
      .prepare("SELECT value FROM host_settings WHERE key=?")
      .get(SETTING_KEY);
    return parseRecords(row?.value);
  });
}

async function writeRecords(store: SettingsStore, records: SshSourceRecord[]): Promise<void> {
  await store.db
    .prepare(
      "INSERT INTO host_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .run(SETTING_KEY, JSON.stringify(records));
}

/** Saves or renames the source of one saved server; at most eight sources exist. */
export async function saveSshSource(
  store: SettingsStore,
  serverId: unknown,
  name: unknown,
): Promise<SshSourceRecord> {
  const record: SshSourceRecord = {
    id: sshSourceIdFor(serverIdOf(serverId)),
    serverId: serverIdOf(serverId),
    name: nameOf(name),
  };
  await store.ready;
  await store.db.scope(async () => {
    const row = await store.db
      .prepare("SELECT value FROM host_settings WHERE key=?")
      .get(SETTING_KEY);
    const records = parseRecords(row?.value);
    const index = records.findIndex((entry) => entry.id === record.id);
    if (index >= 0) records[index] = record;
    else if (records.length >= MAX_SSH_SOURCES) throw new SshDeviceError("DEVICE_SSH_SOURCE_LIMIT");
    else records.push(record);
    await writeRecords(store, records);
  });
  return record;
}

/** `false` when no such source was saved. */
export async function removeSshSource(store: SettingsStore, id: unknown): Promise<boolean> {
  if (!isSshSourceId(id)) throw new Error("id must be a device source id");
  await store.ready;
  let removed = false;
  await store.db.scope(async () => {
    const row = await store.db
      .prepare("SELECT value FROM host_settings WHERE key=?")
      .get(SETTING_KEY);
    const records = parseRecords(row?.value);
    const kept = records.filter((entry) => entry.id !== id);
    removed = kept.length !== records.length;
    if (removed) await writeRecords(store, kept);
  });
  return removed;
}
