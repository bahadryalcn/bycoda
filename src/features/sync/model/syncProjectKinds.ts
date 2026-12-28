import type { ModelRoutingScope } from "../../../shared/model/host-contracts/model-routing";
import { projectKind, readProjectKinds, setProjectKind } from "../../projects/public/projectKinds";
import { rebaseValue } from "./syncMerge";
import { firstContactValue, newestRecordValue, queueLocalChange } from "./syncPeerState";
import { localPathKeyForProjectId, syncStorageError } from "./syncProjects";
import { loadSeenKeys, saveSeenKeys } from "./syncSeenKeys";
import type { SyncProjectKindValue, SyncRecord } from "./syncProtocol";

const SEEN = "bycoda.sync.seenProjectKinds.v1:";

function parseProjectKind(value: unknown): ModelRoutingScope | undefined {
  if (!value || typeof value !== "object") return undefined;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "personal" || kind === "work" ? kind : undefined;
}

/** What this build keeps of a tag record. */
const readKind = (value: unknown) => ({ kind: parseProjectKind(value) });

/** Throws when the tag cannot be saved, or the tags cannot be read, so the record is read again. */
function writeProjectKind(key: string, kind: ModelRoutingScope | undefined): void {
  if (projectKind(key) !== kind && !setProjectKind(key, kind)) throw syncStorageError();
}

/** The first time a project's tag here meets the Host's: the Host's wins over an older one. */
function adoptProjectKind(machineId: string, key: string, host: ModelRoutingScope): void {
  const before = firstContactValue(machineId, "projectKind", key);
  const local = { kind: projectKind(key) };
  const joined = rebaseValue("projectKind", {
    base: null,
    shared: before === undefined ? local : before,
    mine: local,
    theirs: { kind: host },
  });
  writeProjectKind(key, parseProjectKind(joined));
}

/** Queues each resolved project's own Work/Personal tag under its sync project id. */
export function captureLocalProjectKindChanges(
  machineId: string,
  pathToProjectId: Record<string, string> = {},
): void {
  const kinds = readProjectKinds();
  if (!kinds) return;
  const previous = loadSeenKeys(SEEN, machineId);
  const seen: Record<string, string> = {};
  for (const [key, projectId] of Object.entries(pathToProjectId)) {
    let local: ModelRoutingScope | undefined = kinds[key];
    if (previous[projectId] !== key) {
      const host = parseProjectKind(newestRecordValue(machineId, "projectKind", projectId));
      if (host) {
        adoptProjectKind(machineId, key, host);
        local = projectKind(key);
      } else if (!local) continue;
    }
    if (!local) {
      queueLocalChange(machineId, "projectKind", projectId, null, false, readKind);
      continue;
    }
    const value: SyncProjectKindValue = { projectId, kind: local };
    queueLocalChange(machineId, "projectKind", projectId, value, false, readKind);
    seen[projectId] = key;
  }
  saveSeenKeys(SEEN, machineId, seen);
}

/**
 * Applies incoming `projectKind` records. Records for projects not yet mapped locally
 * are skipped and adopted on the next capture once the project has an id.
 */
export function applyRemoteProjectKindRecords(
  machineId: string,
  records: readonly SyncRecord[],
): void {
  const kindRecords = records.filter((record) => record.table === "projectKind");
  if (kindRecords.length === 0) return;
  // Unreadable tags would look absent, and the record would count as applied.
  if (!readProjectKinds()) throw syncStorageError();
  const seen = loadSeenKeys(SEEN, machineId);
  for (const record of kindRecords) {
    const key = localPathKeyForProjectId(record.id);
    if (!key) continue;
    const target = parseProjectKind(record.value);
    const met = seen[record.id] === key;
    if (!target) {
      if (!met) continue;
      writeProjectKind(key, undefined);
      delete seen[record.id];
    } else {
      if (met) writeProjectKind(key, target);
      else adoptProjectKind(machineId, key, target);
      seen[record.id] = key;
    }
  }
  saveSeenKeys(SEEN, machineId, seen);
}
