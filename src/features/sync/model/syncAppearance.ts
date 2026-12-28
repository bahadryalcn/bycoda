import {
  TAB_GROUP_COLORS,
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadCustomTabGroupLabels,
  loadWorkspaceProjectNames,
  saveWorkspaceProjectNames,
  loadTabGroupMascots,
  saveTabGroupColor,
  saveTabGroupCustomColor,
  saveTabGroupLabel,
  saveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { localPathKeyForProjectId } from "./syncProjects";
import { rebaseValue } from "./syncMerge";
import { firstContactValue, newestRecordValue, queueLocalChange } from "./syncPeerState";
import { loadSeenKeys, saveSeenKeys } from "./syncSeenKeys";
import type { SyncAppearanceValue, SyncRecord } from "./syncProtocol";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_TEXT = 200;

type Appearance = Omit<SyncAppearanceValue, "projectId">;

/** projectId -> the path key under which this machine applied or captured that
 * project's appearance. Only such a project may be tombstoned: one merely
 * without a look here may carry another machine's rename. Bound to the path
 * key so a project that moved (remote project replaced by a local folder)
 * takes the host's look over instead of deleting it. */
const SEEN = "bycoda.sync.seenAppearance.v2:";

type Stores = {
  labels: Record<string, string>;
  workspaceLabels: Record<string, string>;
  colors: Record<string, number>;
  customColors: Record<string, string>;
  mascots: Record<string, string>;
};

function loadStores(): Stores {
  return {
    labels: loadCustomTabGroupLabels(),
    workspaceLabels: loadWorkspaceProjectNames(),
    colors: loadTabGroupColors(),
    customColors: loadTabGroupCustomColors(),
    mascots: loadTabGroupMascots(),
  };
}

/** The appearance stores are keyed by `projectKey(path)`, which is the same
 * path key the project id map uses, for local and `remote://` projects alike. */
function localAppearance(stores: Stores, key: string): Appearance {
  const label = stores.labels[key]?.trim();
  const workspaceLabel = stores.workspaceLabels[key]?.trim();
  const customColor = stores.customColors[key];
  const colorIndex = stores.colors[key];
  const mascot = stores.mascots[key];
  return {
    ...(label ? { label } : {}),
    ...(workspaceLabel ? { workspaceLabel } : {}),
    ...(customColor ? { customColor } : colorIndex != null ? { colorIndex } : {}),
    ...(mascot ? { mascot } : {}),
  };
}

/** Every look set on this computer, by path key. */
export function localAppearances(): Record<string, Appearance> {
  const stores = loadStores();
  const keys = new Set(Object.values(stores).flatMap((store) => Object.keys(store)));
  return Object.fromEntries([...keys].map((key) => [key, localAppearance(stores, key)]));
}

/** Keeps only the fields this build understands and can store. */
function parseAppearance(value: unknown): Appearance {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_TEXT) : "";
  const workspaceLabel = typeof raw.workspaceLabel === "string" ? raw.workspaceLabel.trim() : "";
  const customColor =
    typeof raw.customColor === "string" && HEX_COLOR_RE.test(raw.customColor)
      ? raw.customColor.toLowerCase()
      : "";
  const colorIndex =
    Number.isInteger(raw.colorIndex) &&
    (raw.colorIndex as number) >= 0 &&
    (raw.colorIndex as number) < TAB_GROUP_COLORS.length
      ? (raw.colorIndex as number)
      : undefined;
  const mascot = typeof raw.mascot === "string" && raw.mascot.length <= MAX_TEXT ? raw.mascot : "";
  return {
    ...(label ? { label } : {}),
    ...(workspaceLabel ? { workspaceLabel } : {}),
    ...(customColor ? { customColor } : colorIndex != null ? { colorIndex } : {}),
    ...(mascot ? { mascot } : {}),
  };
}

const isEmpty = (appearance: Appearance) => Object.keys(appearance).length === 0;

/** Makes the project look exactly like `target`, touching only what differs. */
function writeAppearance(key: string, target: Appearance): void {
  const current = localAppearance(loadStores(), key);
  if ((current.label ?? "") !== (target.label ?? "")) saveTabGroupLabel(key, target.label ?? "");
  if ((current.workspaceLabel ?? "") !== (target.workspaceLabel ?? ""))
    saveWorkspaceProjectNames([key], { [key]: target.workspaceLabel ?? "" });
  if (current.customColor !== target.customColor || current.colorIndex !== target.colorIndex) {
    if (target.customColor) saveTabGroupCustomColor(key, target.customColor);
    else saveTabGroupColor(key, target.colorIndex ?? null);
  }
  if ((current.mascot ?? "") !== (target.mascot ?? ""))
    saveTabGroupMascot(key, target.mascot ?? null);
}

/** The host's look and this computer's, joined the first time they meet for a project. */
function adoptAppearance(machineId: string, key: string, host: Appearance): void {
  const local = localAppearance(loadStores(), key);
  const before = firstContactValue(machineId, "appearance", key);
  const joined = rebaseValue("appearance", {
    base: null,
    shared: before === undefined ? local : before,
    mine: local,
    theirs: host,
  });
  writeAppearance(key, parseAppearance(joined));
}

/** Queues the appearance of every project this machine can resolve to a sync
 * id. A project without a custom look queues nothing, unless this machine
 * applied or pushed a look for it earlier: then the reset is a tombstone. A
 * host look this machine could not apply when it was pulled (the project was
 * not on its rail yet) is joined with the local one here first, so it is
 * neither read as a reset nor overwritten by an old local look. */
export function captureLocalAppearanceChanges(
  machineId: string,
  pathToProjectId: Record<string, string> = {},
): void {
  const previous = loadSeenKeys(SEEN, machineId);
  // Rebuilt from the projects on the rail now: a project that left it and
  // comes back later must take the host's look, not delete it.
  const seen: Record<string, string> = {};
  let stores = loadStores();
  for (const [key, projectId] of Object.entries(pathToProjectId)) {
    let local = localAppearance(stores, key);
    const wasSeen = previous[projectId] === key;
    if (!wasSeen) {
      const host = parseAppearance(newestRecordValue(machineId, "appearance", projectId));
      if (!isEmpty(host)) {
        adoptAppearance(machineId, key, host);
        stores = loadStores();
        local = localAppearance(stores, key);
      } else if (isEmpty(local)) continue;
    }
    if (isEmpty(local)) {
      queueLocalChange(machineId, "appearance", projectId, null, false, parseAppearance);
      continue;
    }
    const value: SyncAppearanceValue = { projectId, ...local };
    queueLocalChange(machineId, "appearance", projectId, value, false, parseAppearance);
    seen[projectId] = key;
  }
  saveSeenKeys(SEEN, machineId, seen);
}

/** Applies incoming appearance records through the regular save functions,
 * so the rail repaints. A record for a project this machine does not have is
 * skipped; the next capture applies it once the project is here. A tombstone
 * clears label, color and mascot (never the logo), and only for a project
 * whose look this machine has synced before. */
export function applyRemoteAppearanceRecords(
  machineId: string,
  records: readonly SyncRecord[],
): void {
  const appearanceRecords = records.filter((record) => record.table === "appearance");
  if (appearanceRecords.length === 0) return;
  const seen = loadSeenKeys(SEEN, machineId);
  for (const record of appearanceRecords) {
    const key = localPathKeyForProjectId(record.id);
    if (!key) continue;
    const target = parseAppearance(record.value);
    const met = seen[record.id] === key;
    if (isEmpty(target)) {
      if (!met) continue;
      writeAppearance(key, {});
      delete seen[record.id];
    } else {
      if (met) writeAppearance(key, target);
      else adoptAppearance(machineId, key, target);
      seen[record.id] = key;
    }
  }
  saveSeenKeys(SEEN, machineId, seen);
}
