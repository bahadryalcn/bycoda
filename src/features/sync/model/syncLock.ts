import {
  applyRemoteLockRecord,
  subscribeLockRecordChanges,
} from "../../group-lock/model/groupLock";
import {
  groupLockSettingsReadable,
  parseGroupLockSettings,
} from "../../group-lock/model/lockSettings";
import { parsePasswordRecord } from "../../group-lock/model/passwordRecord";
import { knownRecordValue, pendingLocalChange, queueLocalChange } from "./syncPeerState";
import { syncStorageError } from "./syncProjects";
import type { SyncLockValue, SyncRecord } from "./syncProtocol";

const LOCK_RECORD_ID = "lock";

/** `undefined` when the stored protection cannot be read: unknown is not "no password". */
function currentLockSettings() {
  // `getGroupLockView` deliberately omits the record; read it the same way
  // `groupLock.ts` itself does, from its own settings key.
  let raw: string | null;
  try {
    raw = localStorage.getItem("bycoda.groupLock");
  } catch {
    return undefined;
  }
  if (!groupLockSettingsReadable(raw)) return undefined;
  return parseGroupLockSettings(raw);
}

/** The password saved here, `null` for none, `undefined` when that cannot be read. */
export function currentLockRecord(): SyncLockValue["record"] | undefined {
  return currentLockSettings()?.record;
}

const recordOf = (value: unknown) => (value as Partial<SyncLockValue> | null | undefined)?.record;

/** Whether that password was removed or replaced here. One that is merely missing was lost. */
function wasLockRetired(value: unknown): boolean {
  const salt = parsePasswordRecord(recordOf(value))?.salt;
  return salt !== undefined && !!currentLockSettings()?.retiredSalts?.includes(salt);
}

/** Whether the password set `before` is missing now although nobody removed it here. */
export function isLockLost(before: unknown, now: unknown): boolean {
  return !!recordOf(before) && !recordOf(now) && !wasLockRetired(before);
}

/** What this build keeps of a lock record. */
const readLock = (value: unknown) => ({ record: parsePasswordRecord(recordOf(value)) });

/** Queues the password saved here, or its recorded removal. False when it is only missing. */
function queueLockRecord(machineId: string): boolean {
  const record = currentLockRecord();
  if (record === undefined) return true;
  if (record === null) {
    const known = knownRecordValue(machineId, "lock", LOCK_RECORD_ID);
    const last = recordOf(known)
      ? known
      : pendingLocalChange(machineId, "lock", LOCK_RECORD_ID)?.value;
    if (!recordOf(last)) return true;
    if (!wasLockRetired(last)) return false;
  }
  queueLocalChange(machineId, "lock", LOCK_RECORD_ID, { record }, false, readLock);
  return true;
}

/** Queues the current password record, or its removal, for the peer. Harmless to call when nothing
 * changed. An unreadable lock setting queues nothing. A password that the Host holds and that is
 * missing here, without a recorded removal, is not deleted there: it is returned, and the caller
 * puts it back with `applyRemoteLockRecords`. */
export function captureLocalLockChanges(machineId: string): SyncRecord[] {
  if (queueLockRecord(machineId)) return [];
  const known = knownRecordValue(machineId, "lock", LOCK_RECORD_ID) as SyncLockValue | null;
  if (!known?.record) return [];
  // Takes the place of a removal that an earlier build queued for a lost password.
  queueLocalChange(machineId, "lock", LOCK_RECORD_ID, known, false, readLock);
  return [{ table: "lock", id: LOCK_RECORD_ID, rev: 0, value: known }];
}

/** Whether a record sets a password in a form this build cannot check. */
export function isUnreadableLock(record: SyncRecord): boolean {
  return (
    record.table === "lock" &&
    !!recordOf(record.value) &&
    !parsePasswordRecord(recordOf(record.value))
  );
}

/** Throws when the password cannot be saved, so the pull does not count as read. */
export function applyRemoteLockRecords(machineId: string, records: readonly SyncRecord[]): void {
  void machineId;
  for (const record of records) {
    if (record.table !== "lock" || record.id !== LOCK_RECORD_ID) continue;
    const value = record.value as SyncLockValue | null;
    if (value === null || (typeof value === "object" && value.record === null)) {
      if (!applyRemoteLockRecord(null)) throw syncStorageError();
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const parsed = parsePasswordRecord(value.record);
    if (parsed && !applyRemoteLockRecord(parsed)) throw syncStorageError();
  }
}

/** Wires a local password change straight into the outbox for every peer
 * this machine syncs with, without waiting for the orchestration loop's
 * next cycle — losing or changing the lock password is worth pushing
 * immediately. Returns the unsubscribe function. */
export function watchLocalLockChanges(machineIds: () => readonly string[]): () => void {
  return subscribeLockRecordChanges(() => {
    for (const machineId of machineIds()) {
      queueLockRecord(machineId);
    }
  });
}
