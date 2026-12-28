import { AUTO_LOCK_DEFAULT, parseAutoLockMinutes, type AutoLockMinutes } from "./autoLock";
import { parsePasswordRecord, type PasswordRecord } from "./passwordRecord";

export type GroupLockSettings = {
  /** `null` until a password is set. */
  record: PasswordRecord | null;
  relockOnLaunch: boolean;
  startInPrivacyMode: boolean;
  autoLockMinutes: AutoLockMinutes;
  /** One correct password opens every locked group. */
  unlockAll: boolean;
  /**
   * Salts of the passwords that were removed or replaced here, newest last. A password that is
   * missing without its salt in this list was lost, not removed.
   */
  retiredSalts?: string[];
};

const MAX_RETIRED_SALTS = 20;

/** `settings` with `record` as the password, remembering which one it takes the place of. */
export function withPasswordRecord(
  settings: GroupLockSettings,
  record: PasswordRecord | null,
): GroupLockSettings {
  const { retiredSalts = [], record: previous, ...rest } = settings;
  const retired = [...new Set([...retiredSalts, ...(previous ? [previous.salt] : [])])]
    .filter((salt) => salt !== record?.salt)
    .slice(-MAX_RETIRED_SALTS);
  return { ...rest, record, ...(retired.length > 0 ? { retiredSalts: retired } : {}) };
}

export const GROUP_LOCK_SETTINGS_DEFAULT: GroupLockSettings = {
  record: null,
  relockOnLaunch: true,
  startInPrivacyMode: false,
  autoLockMinutes: AUTO_LOCK_DEFAULT,
  unlockAll: false,
};

export function parseGroupLockSettings(raw: string | null): GroupLockSettings {
  if (!raw) return GROUP_LOCK_SETTINGS_DEFAULT;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return GROUP_LOCK_SETTINGS_DEFAULT;
    const stored = value as Record<string, unknown>;
    const retired = Array.isArray(stored.retiredSalts)
      ? stored.retiredSalts.filter((salt): salt is string => typeof salt === "string")
      : [];
    return {
      record: parsePasswordRecord(stored.record),
      relockOnLaunch: stored.relockOnLaunch !== false,
      startInPrivacyMode: stored.startInPrivacyMode === true,
      autoLockMinutes: parseAutoLockMinutes(stored.autoLockMinutes),
      unlockAll: stored.unlockAll === true,
      ...(retired.length > 0 ? { retiredSalts: retired } : {}),
    };
  } catch {
    return GROUP_LOCK_SETTINGS_DEFAULT;
  }
}

/** Missing storage is first use; malformed existing protection is never first use. */
export function groupLockSettingsReadable(raw: string | null): boolean {
  if (raw === null) return true;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = (value as Record<string, unknown>).record;
    return record === undefined || record === null || parsePasswordRecord(record) !== null;
  } catch {
    return false;
  }
}

export function parseUnlockedIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
