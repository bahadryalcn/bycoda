import {
  loadAllSessionAppearances,
  parseSessionAppearanceKey,
  saveSessionAppearance,
  sessionAppearanceKey,
  type SessionAppearance,
} from "../../sessions/public/sessionAppearanceSync";
import { TAB_GROUP_COLORS } from "../../workspace/public/tabGroups";
import { canonicalJson } from "./canonicalJson";
import { mergeRecordValue, rebaseValue } from "./syncMerge";
import {
  firstContactValue,
  hasPendingOp,
  knownRecordValue,
  newestRecordValue,
  queueLocalChange,
} from "./syncPeerState";
import { hostSessionId, isSessionSyncId } from "./syncProjectId";
import { localHostEnvironmentId, syncStorageError } from "./syncProjects";
import { loadSeenKeys, saveSeenKeys } from "./syncSeenKeys";
import type { SyncRecord, SyncSessionAppearanceValue } from "./syncProtocol";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_TEXT = 200;

type SessionPresets = Omit<SyncSessionAppearanceValue, "hostEnvironmentId" | "sessionId">;

const SEEN = "bycoda.sync.seenSessionAppearance.v1:";

/**
 * The sync id a stored entry has now, or `undefined` while this computer's own Host is unknown.
 * It changes when that Host's identity does; the entry itself was then not removed.
 */
function currentSyncId(storageKey: string, ownEnvId: string | undefined): string | undefined {
  const parsed = parseSessionAppearanceKey(storageKey);
  const hostEnvironmentId = parsed?.hostEnvironmentId ?? ownEnvId;
  return parsed && hostEnvironmentId
    ? hostSessionId(hostEnvironmentId, parsed.sessionId)
    : undefined;
}

/**
 * Local entries whose record was deleted or replaced while this computer's own Host was unknown, by
 * sync id. Whose session the entry is gets decided once the Host is known; what the Host sent in
 * its place waits under the key that names the Host.
 */
const HELD = "bycoda.sync.heldSessionDeletions.v1:";

/** The local entry, and the look that both sides had before. */
type HeldDeletion = { key: string; before: SessionPresets };

/** Keeps only the synced preset fields this build understands (never local `logo` paths). */
function parsePresets(value: unknown): SessionPresets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  let color: number | string | undefined;
  if (typeof raw.color === "string" && HEX_COLOR_RE.test(raw.color)) {
    color = raw.color.toLowerCase();
  } else if (
    typeof raw.color === "number" &&
    Number.isInteger(raw.color) &&
    raw.color >= 0 &&
    raw.color < TAB_GROUP_COLORS.length
  ) {
    color = raw.color;
  }
  const tag = raw.tag === "personal" || raw.tag === "work" ? raw.tag : undefined;
  const icon =
    typeof raw.icon === "string" && raw.icon.trim().length > 0 && raw.icon.trim().length <= MAX_TEXT
      ? raw.icon.trim()
      : undefined;
  let background: { color: string; opacity: number } | undefined;
  if (raw.background && typeof raw.background === "object" && !Array.isArray(raw.background)) {
    const bg = raw.background as Record<string, unknown>;
    if (
      typeof bg.color === "string" &&
      HEX_COLOR_RE.test(bg.color) &&
      typeof bg.opacity === "number" &&
      Number.isFinite(bg.opacity)
    ) {
      background = {
        color: bg.color.toLowerCase(),
        opacity: Math.max(0, Math.min(100, bg.opacity)),
      };
    }
  }
  return {
    ...(color !== undefined ? { color } : {}),
    ...(tag !== undefined ? { tag } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(background !== undefined ? { background } : {}),
  };
}

const isEmpty = (presets: SessionPresets) => Object.keys(presets).length === 0;

/** Every session's presets on this computer by storage key; `undefined` when unreadable. */
export function localSessionPresets(): Record<string, SessionPresets> | undefined {
  const entries = loadAllSessionAppearances();
  return (
    entries &&
    Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, parsePresets(value)]))
  );
}

/**
 * One entry as storage holds it now. The view's own copy may predate an edit in another window,
 * and writing that back would undo it.
 */
function storedAppearance(
  sessionId: string,
  hostEnvironmentId: string | undefined,
): SessionAppearance | undefined {
  const entries = loadAllSessionAppearances();
  if (!entries) throw syncStorageError();
  return entries[sessionAppearanceKey(sessionId, hostEnvironmentId)];
}

function writePresets(
  sessionId: string,
  hostEnvironmentId: string | undefined,
  target: SessionPresets,
): void {
  const existing = storedAppearance(sessionId, hostEnvironmentId);
  const current = parsePresets(existing);
  if (canonicalJson(current) === canonicalJson(target)) return;
  const next: SessionAppearance = {
    ...target,
    ...(existing?.logo ? { logo: existing.logo } : {}),
  };
  try {
    saveSessionAppearance(sessionId, next, hostEnvironmentId);
  } catch {
    throw syncStorageError();
  }
}

/** Joins presets stored under `localKey` with ones from the Host that they meet for the first time. */
function joinPresets(
  machineId: string,
  localKey: string,
  local: SessionPresets,
  host: SessionPresets,
): SessionPresets {
  const before = firstContactValue(machineId, "sessionAppearance", localKey);
  return parsePresets(
    rebaseValue("sessionAppearance", {
      base: null,
      shared: before === undefined ? local : before,
      mine: local,
      theirs: host,
    }),
  );
}

function adoptPresets(
  machineId: string,
  sessionId: string,
  hostEnvironmentId: string | undefined,
  host: SessionPresets,
): SessionPresets {
  const merged = joinPresets(
    machineId,
    sessionAppearanceKey(sessionId, hostEnvironmentId),
    parsePresets(storedAppearance(sessionId, hostEnvironmentId)),
    host,
  );
  writePresets(sessionId, hostEnvironmentId, merged);
  return merged;
}

/**
 * Moves any `session@<ownEnvId>:<id>` entries that arrived before this computer learned its own
 * Host environment id into the local `session:<id>` slot so both views stay unified.
 */
function migrateOwnHostEntries(
  machineId: string,
  entries: Readonly<Record<string, SessionAppearance>>,
  ownEnvId: string,
  previousSeen: Record<string, string>,
): boolean {
  let migrated = false;
  for (const [storageKey, appearance] of Object.entries(entries)) {
    const parsed = parseSessionAppearanceKey(storageKey);
    if (!parsed || parsed.hostEnvironmentId !== ownEnvId) continue;
    const localKey = sessionAppearanceKey(parsed.sessionId);
    const localExisting = entries[localKey];
    const merged: SessionAppearance = {
      ...joinPresets(machineId, localKey, parsePresets(localExisting), parsePresets(appearance)),
      ...(localExisting?.logo
        ? { logo: localExisting.logo }
        : appearance.logo
          ? { logo: appearance.logo }
          : {}),
    };
    try {
      saveSessionAppearance(parsed.sessionId, merged);
      saveSessionAppearance(parsed.sessionId, {}, ownEnvId);
    } catch {
      throw syncStorageError();
    }
    const syncId = hostSessionId(ownEnvId, parsed.sessionId);
    if (previousSeen[syncId] === storageKey) previousSeen[syncId] = localKey;
    migrated = true;
  }
  return migrated;
}

/** Carries out the deletions that waited for this computer's own Host to be known. */
function applyHeldDeletions(
  machineId: string,
  ownEnvId: string,
  seen: Record<string, string>,
): void {
  const held = loadSeenKeys(HELD, machineId);
  if (Object.keys(held).length === 0) return;
  for (const [syncId, saved] of Object.entries(held)) {
    const { key, before } = JSON.parse(saved) as HeldDeletion;
    const parsed = parseSessionAppearanceKey(key);
    if (!parsed || currentSyncId(key, ownEnvId) !== syncId) continue;
    const local = parsePresets(storedAppearance(parsed.sessionId, undefined));
    const host = parsePresets(storedAppearance(parsed.sessionId, ownEnvId));
    // What the owner changed since then is newer than what the Host sent.
    const theirs = isEmpty(host) ? null : host;
    const merged = mergeRecordValue("sessionAppearance", before, local, theirs, "mine");
    writePresets(parsed.sessionId, undefined, parsePresets(merged));
    writePresets(parsed.sessionId, ownEnvId, {});
    if (theirs) seen[syncId] = key;
    else delete seen[syncId];
  }
  saveSeenKeys(SEEN, machineId, seen);
  saveSeenKeys(HELD, machineId, {});
}

/**
 * Queues session color, tag, icon and background presets keyed by owning Host and session id.
 * Local image files (`logo`) stay per-computer and never sync.
 */
export function captureLocalSessionAppearanceChanges(machineId: string): void {
  const ownEnvId = localHostEnvironmentId();
  const previous = loadSeenKeys(SEEN, machineId);
  if (loadAllSessionAppearances() === undefined) return;
  if (ownEnvId) applyHeldDeletions(machineId, ownEnvId, previous);
  const initial = loadAllSessionAppearances();
  if (initial === undefined) return;
  const entries =
    ownEnvId && migrateOwnHostEntries(machineId, initial, ownEnvId, previous)
      ? (loadAllSessionAppearances() ?? initial)
      : initial;
  const seen: Record<string, string> = {};
  const capturedIds = new Set<string>();

  for (const [storageKey, rawAppearance] of Object.entries(entries)) {
    const parsed = parseSessionAppearanceKey(storageKey);
    if (!parsed) continue;
    const hostEnvironmentId = parsed.hostEnvironmentId ?? ownEnvId;
    if (!hostEnvironmentId) continue;
    const syncId = hostSessionId(hostEnvironmentId, parsed.sessionId);
    const qualEnv =
      parsed.hostEnvironmentId && parsed.hostEnvironmentId !== ownEnvId
        ? parsed.hostEnvironmentId
        : undefined;
    let local = parsePresets(rawAppearance);
    const wasSeen = previous[syncId] === storageKey;
    if (!wasSeen) {
      const host = parsePresets(newestRecordValue(machineId, "sessionAppearance", syncId));
      if (!isEmpty(host)) {
        local = adoptPresets(machineId, parsed.sessionId, qualEnv, host);
      } else if (isEmpty(local)) continue;
    }
    capturedIds.add(syncId);
    if (isEmpty(local)) {
      queueLocalChange(machineId, "sessionAppearance", syncId, null, false, parsePresets);
      continue;
    }
    const value: SyncSessionAppearanceValue = {
      hostEnvironmentId,
      sessionId: parsed.sessionId,
      ...local,
    };
    queueLocalChange(machineId, "sessionAppearance", syncId, value, false, parsePresets);
    seen[syncId] = storageKey;
  }

  for (const [syncId, storageKey] of Object.entries(previous)) {
    if (capturedIds.has(syncId)) continue;
    const now = currentSyncId(storageKey, ownEnvId);
    if (now === undefined) {
      // Decided once this computer's own Host is known again.
      seen[syncId] = storageKey;
      continue;
    }
    // Another identity of this computer's Host: the owner removed nothing.
    if (now !== syncId) continue;
    if (
      knownRecordValue(machineId, "sessionAppearance", syncId) != null ||
      hasPendingOp(machineId, "sessionAppearance", syncId)
    )
      queueLocalChange(machineId, "sessionAppearance", syncId, null, false, parsePresets);
  }
  saveSeenKeys(SEEN, machineId, seen);
}

/**
 * Applies incoming session appearance preset records into local storage (local `session:<id>`
 * for sessions owned by this computer's Host, `session@<env>:<id>` for remote Hosts),
 * preserving any local logo image path.
 */
export function applyRemoteSessionAppearanceRecords(
  machineId: string,
  records: readonly SyncRecord[],
): void {
  const appearanceRecords = records.filter((record) => record.table === "sessionAppearance");
  if (appearanceRecords.length === 0) return;
  const ownEnvId = localHostEnvironmentId();
  const seen = loadSeenKeys(SEEN, machineId);
  const held = loadSeenKeys(HELD, machineId);
  for (const record of appearanceRecords) {
    if (!isSessionSyncId(record.id)) continue;
    const raw = record.value as SyncSessionAppearanceValue | null;
    const prevKey = seen[record.id];
    const parsed = prevKey ? parseSessionAppearanceKey(prevKey) : null;
    const now = prevKey && currentSyncId(prevKey, ownEnvId);
    const holdLocal = () => {
      if (!prevKey || !parsed || now !== undefined) return false;
      const before = parsePresets(knownRecordValue(machineId, "sessionAppearance", record.id));
      held[record.id] ??= JSON.stringify({ key: prevKey, before } satisfies HeldDeletion);
      return true;
    };
    if (!raw) {
      if (!prevKey || holdLocal()) continue;
      // An entry that belongs to another identity of this Host now is not this record's.
      if (parsed && now === record.id) {
        const qualEnv =
          parsed.hostEnvironmentId && parsed.hostEnvironmentId !== ownEnvId
            ? parsed.hostEnvironmentId
            : undefined;
        writePresets(parsed.sessionId, qualEnv, {});
      }
      delete seen[record.id];
      continue;
    }
    if (
      typeof raw.hostEnvironmentId !== "string" ||
      !raw.hostEnvironmentId ||
      typeof raw.sessionId !== "string" ||
      !raw.sessionId
    ) {
      continue;
    }
    if (hostSessionId(raw.hostEnvironmentId, raw.sessionId) !== record.id) continue;
    holdLocal();
    const target = parsePresets(raw);
    const qualEnv = raw.hostEnvironmentId === ownEnvId ? undefined : raw.hostEnvironmentId;
    const storageKey = sessionAppearanceKey(raw.sessionId, qualEnv);
    if (isEmpty(target)) {
      if (seen[record.id] !== storageKey) continue;
      writePresets(raw.sessionId, qualEnv, {});
      delete seen[record.id];
    } else {
      if (seen[record.id] === storageKey) writePresets(raw.sessionId, qualEnv, target);
      else adoptPresets(machineId, raw.sessionId, qualEnv, target);
      seen[record.id] = storageKey;
    }
  }
  if (!saveSeenKeys(HELD, machineId, held)) throw syncStorageError();
  saveSeenKeys(SEEN, machineId, seen);
}
