import {
  applyRemoteHiddenGroups,
  readSavedHiddenGroupIds,
} from "../../group-lock/public/hiddenGroups";
import { loadProjectGroups, projectGroupsReadable } from "../../projects/public/projectGroups";
import { hasPendingOp, knownRecordIds, queueLocalChange } from "./syncPeerState";
import { syncStorageError } from "./syncProjects";
import type { SyncHiddenGroupValue, SyncRecord } from "./syncProtocol";

const seenKey = (machineId: string) => `bycoda.sync.seenHiddenGroups:${machineId}`;

function loadSeen(machineId: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(seenKey(machineId)) ?? "[]");
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function saveSeen(machineId: string, ids: ReadonlySet<string>): void {
  const json = JSON.stringify([...ids]);
  try {
    if (localStorage.getItem(seenKey(machineId)) !== json) {
      localStorage.setItem(seenKey(machineId), json);
    }
  } catch {
    throw syncStorageError();
  }
}

/**
 * Queues permanent hidden-group preferences for groups present on this computer. A group is
 * unhidden elsewhere only when its saved hiding was removed here; a group this computer lacks
 * keeps its hiding. Temporary visibility stays per-window and is never captured. Unreadable
 * privacy or group storage queues nothing so a corrupt read can never unhide groups elsewhere.
 */
export function captureLocalHiddenGroupChanges(machineId: string): void {
  if (!projectGroupsReadable()) return;
  const saved = readSavedHiddenGroupIds();
  if (saved === undefined) return;
  const localGroupIds = new Set(loadProjectGroups().map((group) => group.id));
  const hidden = new Set(saved);
  const seen = loadSeen(machineId);
  for (const groupId of hidden) {
    if (!localGroupIds.has(groupId)) continue;
    const value: SyncHiddenGroupValue = { groupId, hidden: true };
    queueLocalChange(machineId, "hiddenGroup", groupId, value);
    seen.add(groupId);
  }
  const known = new Set(knownRecordIds(machineId, "hiddenGroup"));
  for (const id of seen) {
    if (hidden.has(id)) continue;
    if (known.has(id) || hasPendingOp(machineId, "hiddenGroup", id)) {
      queueLocalChange(machineId, "hiddenGroup", id, null);
    }
    seen.delete(id);
  }
  saveSeen(machineId, seen);
}

/**
 * Applies incoming hidden-group records. A hidden record is persisted even if its
 * `group` record arrives on a later page so concealed groups never flash visible.
 * An old tombstone on first contact never unhides a group hidden locally here.
 */
export function applyRemoteHiddenGroupRecords(
  machineId: string,
  records: readonly SyncRecord[],
): void {
  const hiddenRecords = records.filter((record) => record.table === "hiddenGroup");
  if (hiddenRecords.length === 0) return;
  const seen = loadSeen(machineId);
  const updates = new Map<string, boolean>();
  for (const record of hiddenRecords) {
    const value = record.value as SyncHiddenGroupValue | null;
    if (
      value &&
      typeof value === "object" &&
      value.hidden === true &&
      value.groupId === record.id
    ) {
      updates.set(record.id, true);
      seen.add(record.id);
    } else if (value === null) {
      if (!seen.has(record.id)) continue;
      updates.set(record.id, false);
      seen.delete(record.id);
    }
  }
  if (updates.size > 0 && !applyRemoteHiddenGroups(updates)) {
    throw syncStorageError();
  }
  saveSeen(machineId, seen);
}
