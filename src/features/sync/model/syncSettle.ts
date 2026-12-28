import { readSavedHiddenGroupIds } from "../../group-lock/public/hiddenGroups";
import { readProjectKinds } from "../../projects/public/projectKinds";
import { loadProjectGroups, projectGroupsReadable } from "../../projects/public/projectGroups";
import { localAppearances } from "./syncAppearance";
import { syncableGroup } from "./syncGroups";
import { currentLockRecord, isLockLost } from "./syncLock";
import { mergeRecordValue, rebaseValue, sameValue } from "./syncMerge";
import { firstContactValue, knownRecordValue, loadPeerState } from "./syncPeerState";
import type { FirstContact, RebasedChange } from "./syncPeerState";
import { localSessionPresets } from "./syncSessionAppearance";
import type { SyncOp, SyncRecord, SyncRecordValue, SyncTable } from "./syncProtocol";

/** Tables whose local values are found by record id. Looks are found by path or session key. */
const BY_RECORD_ID: ReadonlySet<SyncTable> = new Set(["group", "hiddenGroup", "lock"]);

/** Everything set on this computer that a first pull may meet; unreadable stores are left out. */
export function localValues(): FirstContact {
  const kinds = readProjectKinds();
  const sessionAppearance = localSessionPresets();
  const hidden = readSavedHiddenGroupIds();
  const record = currentLockRecord();
  return {
    appearance: localAppearances(),
    ...(kinds && {
      projectKind: Object.fromEntries(Object.entries(kinds).map(([key, kind]) => [key, { kind }])),
    }),
    ...(sessionAppearance && { sessionAppearance }),
    ...(projectGroupsReadable() && {
      group: Object.fromEntries(loadProjectGroups().map((item) => [item.id, syncableGroup(item)])),
    }),
    ...(hidden && {
      hiddenGroup: Object.fromEntries(hidden.map((id) => [id, { groupId: id, hidden: true }])),
    }),
    ...(record !== undefined && { lock: { lock: { record } } }),
  };
}

/**
 * Joins what the Host holds now with the changes it does not have yet. `refused` are the changes it
 * just turned down. Returns the records to write here, the changes left to send on top of the Host's
 * revisions, and whether an owner's change lost to the Host's value.
 */
export function settleRecords(
  machineId: string,
  received: readonly SyncRecord[],
  refused: readonly SyncOp[],
): { write: SyncRecord[]; rebased: RebasedChange[]; lost: boolean } {
  const outbox = new Map(
    loadPeerState(machineId).outbox.map((entry) => [`${entry.table}:${entry.id}`, entry]),
  );
  const refusedValues = new Map(refused.map((op) => [`${op.table}:${op.id}`, op.value]));
  let now: FirstContact | undefined;
  const write: SyncRecord[] = [];
  const rebased: RebasedChange[] = [];
  let lost = false;
  for (const record of received) {
    const { table, id, value: theirs } = record;
    const pending = outbox.get(`${table}:${id}`);
    let base = knownRecordValue(machineId, table, id);
    let mine: SyncRecordValue | null | undefined = pending?.value;
    if (base === undefined && BY_RECORD_ID.has(table)) {
      // Nothing was captured before a first pull: the owner's edits since it began are found here.
      const before = firstContactValue(machineId, table, id);
      now ??= localValues();
      const current = (now[table]?.[id] ?? null) as SyncRecordValue | null;
      if (
        before !== undefined &&
        now[table] &&
        !sameValue(before, current) &&
        !(table === "lock" && isLockLost(before, current))
      ) {
        if (mine === undefined) base = before;
        mine = current;
      }
    }
    if (mine === undefined) {
      const met = firstContactValue(machineId, table, id) as { lockable?: boolean } | null;
      if (table === "group" && theirs && base === undefined && met?.lockable) {
        // The Host never heard of this lock, so its record does not say that it was taken off.
        const value = { ...theirs, lockable: true } as SyncRecordValue;
        write.push({ ...record, value });
        rebased.push({ record, value });
        continue;
      }
      write.push(record);
      continue;
    }
    const sent = refusedValues.get(`${table}:${id}`);
    const value = rebaseValue(table, {
      base,
      // An automatic change never wins over another computer's.
      shared: pending?.automatic ? mine : sent,
      mine,
      theirs,
    });
    if (sent !== undefined && !pending?.automatic)
      lost ||= !sameValue(
        mergeRecordValue(table, base, sent, theirs, "mine"),
        mergeRecordValue(table, base, sent, theirs, "theirs"),
      );
    rebased.push({ record, value });
    if (!sameValue(value, mine)) write.push({ ...record, value });
  }
  return { write, rebased, lost };
}
