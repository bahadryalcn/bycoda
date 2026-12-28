/**
 * One table's `record id -> local key` map per machine: the local entry under which this computer
 * applied or captured that record. Only such a record may be tombstoned or cleared here.
 */
export type SeenKeysPrefix =
  | "bycoda.sync.seenAppearance.v2:"
  | "bycoda.sync.seenProjectKinds.v1:"
  | "bycoda.sync.seenSessionAppearance.v1:"
  | "bycoda.sync.heldSessionDeletions.v1:";

export function loadSeenKeys(prefix: SeenKeysPrefix, machineId: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(prefix + machineId) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** False when it cannot be saved: what was applied or captured is then learned again. */
export function saveSeenKeys(
  prefix: SeenKeysPrefix,
  machineId: string,
  seen: Record<string, string>,
): boolean {
  try {
    const json = JSON.stringify(seen);
    if (localStorage.getItem(prefix + machineId) !== json)
      localStorage.setItem(prefix + machineId, json);
    return true;
  } catch {
    return false;
  }
}
