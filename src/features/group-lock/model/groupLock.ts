import { createStore } from "../../../shared/lib/store";
import { clearPrivacyOptionFailures } from "./privacySettingsOperations";
import {
  queueRoomPrivacyProjection,
  settleHeldRoomPrivacyProjection,
  withRoomPrivacyMutation,
} from "./roomPrivacyProjection";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupParentId,
  saveProjectGroups,
  updateProjectGroup,
  type ProjectGroup,
} from "../../projects/model/projectGroups";
import {
  loadArchivedProjects,
  loadRecents,
  subscribeProjectPathsChanged,
} from "../../projects/model/recents";
import { autoLockDue, type AutoLockMinutes } from "./autoLock";
import {
  blockedForMs,
  NO_ATTEMPTS,
  parseAttemptState,
  recordFailure,
  type AttemptState,
} from "./attemptThrottle";
import {
  computeLockSnapshot,
  groupParents,
  initialUnlocked,
  isProjectLockedIn,
  lockReducer,
  visibleProjects as filterVisible,
  type LockAction,
  type LockSnapshot,
  type UnlockedGroups,
} from "./lockState";
import {
  groupLockSettingsReadable,
  parseGroupLockSettings,
  parseUnlockedIds,
  withPasswordRecord,
  type GroupLockSettings,
} from "./lockSettings";
import { createPasswordRecord, verifyPassword, type PasswordRecord } from "./passwordRecord";

/**
 * The app lock for project groups. One password, many groups.
 *
 * What lives where: the password hash and options are in localStorage with the
 * other settings; each group's `lockable` flag is on its record; which groups
 * are currently open is held in memory only (and mirrored to other windows
 * over a BroadcastChannel). This is an access lock for the Bycoda interface.
 * It does not encrypt anything on disk.
 */
const SETTINGS_KEY = "bycoda.groupLock";
const UNLOCKED_KEY = "bycoda.groupLock.unlocked";
const HIDDEN_KEY = "bycoda.groupLock.hiddenGroups.v1";
const ATTEMPTS_KEY = "bycoda.groupLock.attempts";
const CHANNEL_NAME = "bycoda.groupLock";
const GROUPS_KEY = "bycoda.projectGroups";
const ASSIGNMENTS_KEY = "bycoda.projectGroupAssignments";
const RAIL_KEYS = [
  GROUPS_KEY,
  ASSIGNMENTS_KEY,
  "bycoda.recentProjects",
  "bycoda.archivedProjects",
] as const;
const ACTIVITY_BROADCAST_MS = 5_000;
const AUTO_LOCK_CHECK_MS = 10_000;

export type GroupLockView = {
  storageAvailable: boolean;
  unsavedOptions: readonly string[];
  lock: LockSnapshot;
  hasPassword: boolean;
  settings: Omit<GroupLockSettings, "record" | "retiredSalts">;
  groups: readonly ProjectGroup[];
  hiddenGroupIds: ReadonlySet<string>;
  /** Hidden groups and every group that one of them holds, on this or another computer. */
  concealedGroupIds: ReadonlySet<string>;
  savedHiddenGroupIds: ReadonlySet<string>;
  hiddenGroupsAuthorized: boolean;
};

export type VerifyResult =
  | {
      ok: true;
      /**
       * Verification passed but the change was not fully saved: `not-saved`
       * changed nothing and can be retried, `partial` removed the password but
       * left some group locks in saved data.
       */
      incomplete?: "not-saved" | "partial";
    }
  | {
      ok: false;
      reason: "wrong" | "blocked" | "no-password";
      /** How long until another attempt is accepted. */
      retryAfterMs: number;
    };

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // private mode / quota
  }
}

let storageAvailable = true;
let unsavedOptions: string[] = [];
let readHiddenIds: string[] = [];
function readSettings(): GroupLockSettings | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!groupLockSettingsReadable(raw)) return null;
    const hiddenRaw = localStorage.getItem(HIDDEN_KEY);
    const hidden: unknown = hiddenRaw === null ? [] : JSON.parse(hiddenRaw);
    if (!Array.isArray(hidden) || hidden.some((id) => typeof id !== "string")) return null;
    readHiddenIds = hidden;
    return parseGroupLockSettings(raw);
  } catch {
    return null;
  }
}
const initialSettings = readSettings();
storageAvailable = initialSettings !== null;
let settings: GroupLockSettings = initialSettings ?? parseGroupLockSettings(null);
let unlocked: UnlockedGroups = initialUnlocked(
  settings.relockOnLaunch,
  parseUnlockedIds(readItem(UNLOCKED_KEY)),
);
let view: GroupLockView | null = null;
let hiddenGroups = new Set(readHiddenIds);
let temporarilyVisible = new Set<string>();
// UI-only concealment while a lock waits for native drain. Never persisted.
const optimisticLocks = new Set<string>();
let hiddenGroupsAuthorized = false;
let previousLock: LockSnapshot | null = null;
const listeners = createStore({ snapshot: true });
let channel: BroadcastChannel | null = null;
let lastActivityAt = Date.now();
let privacyRevision = 0;
/**
 * Moves whenever this desktop locks everything, changes or loses its password, or
 * re-reads its settings. The Host ends every phone's unlock when it changes; the
 * nonce makes a restarted desktop differ from its earlier self.
 */
let remoteGrantCount = 0;
// Created on first use: importing this module must not need WebCrypto (tests stub it, sync imports this).
let remoteGrantNonce: string | undefined;
export function getRemoteGrantEpoch(lifetimeId?: string): string {
  const prefix = lifetimeId || (remoteGrantNonce ??= crypto.randomUUID());
  return `${prefix}:${remoteGrantCount}`;
}
let stateRequest: { id: string; revision: number } | undefined;

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

function currentView(): GroupLockView {
  if (view) return view;
  const groups = loadProjectGroups();
  const hasPassword = settings.record !== null;
  const savedHiddenGroupIds = new Set(
    groups.filter((group) => hiddenGroups.has(group.id)).map((group) => group.id),
  );
  const hiddenGroupIds = new Set(
    [...savedHiddenGroupIds].filter((id) => !temporarilyVisible.has(id) || optimisticLocks.has(id)),
  );
  // Unknown persisted protection conceals all groups until an authoritative read.
  if (!storageAvailable) for (const group of groups) hiddenGroupIds.add(group.id);
  const assignments = loadProjectGroupAssignments(groups);
  let lock = computeLockSnapshot({
    groups,
    assignments,
    hasPassword: hasPassword || !storageAvailable,
    unlocked: new Set([...unlocked].filter((id) => !optimisticLocks.has(id))),
    hiddenGroupIds,
  });
  // Keep the object when nothing changed so hooks that read only the lock
  // state do not re-render for unrelated rail edits.
  if (
    previousLock &&
    sameSet(previousLock.lockedGroupIds, lock.lockedGroupIds) &&
    sameSet(previousLock.lockedProjectKeys, lock.lockedProjectKeys)
  ) {
    lock = previousLock;
  }
  previousLock = lock;
  const { record: _record, retiredSalts: _retired, ...options } = settings;
  view = {
    storageAvailable,
    unsavedOptions,
    lock,
    hasPassword,
    settings: options,
    groups,
    hiddenGroupIds,
    concealedGroupIds: computeLockSnapshot({
      groups,
      assignments,
      hasPassword: false,
      unlocked: new Set(),
      hiddenGroupIds,
    }).lockedGroupIds,
    savedHiddenGroupIds,
    hiddenGroupsAuthorized,
  };
  return view;
}

function invalidate(qualify = true) {
  privacyRevision += 1;
  qualifiedRail = railProtection();
  if (qualify) queueRoomPrivacyProjection();
  view = null;
  listeners.notify();
}

/** What the rail storage contributes to protection: which projects and groups, never their order. */
let qualifiedRail: string | undefined;
let railRead: { raw: string; protection: string | undefined } | undefined;
function railProtection(): string | undefined {
  // Every path event asks, and most change none of these keys: parse only what was written.
  let raw: string;
  try {
    raw = JSON.stringify(RAIL_KEYS.map((key) => localStorage.getItem(key)));
  } catch {
    return undefined;
  }
  if (railRead?.raw !== raw) railRead = { raw, protection: readRailProtection() };
  return railRead.protection;
}
function readRailProtection(): string | undefined {
  try {
    const groups = loadProjectGroups();
    return JSON.stringify([
      groups
        .map(({ name: _name, collapsed: _collapsed, ...group }) => JSON.stringify(group))
        .sort(),
      Object.entries(loadProjectGroupAssignments(groups)).sort(([a], [b]) => a.localeCompare(b)),
      loadRecents(true)
        .map(({ path }) => path)
        .sort(),
      loadArchivedProjects()
        .map(({ path }) => path)
        .sort(),
    ]);
  } catch {
    return undefined; // Unreadable storage is never "unchanged".
  }
}
/**
 * A rail write that only reorders, renames or folds changes nothing that is private. Qualifying
 * it again would close the Host's visibility fence and end an assistant request that is running.
 */
function railChanged() {
  const next = railProtection();
  if (next === undefined || next !== qualifiedRail) return invalidate();
  view = null;
  listeners.notify();
}

export function subscribeGroupLock(listener: () => void): () => void {
  return listeners.subscribe(listener);
}

export function getGroupPrivacyRevision(): number {
  return privacyRevision;
}

export function getGroupLockView(): GroupLockView {
  return currentView();
}

export function isProjectLocked(path: string): boolean {
  return isProjectLockedIn(currentView().lock, path);
}

/** Execution policy uses password locks only; hiding is a visibility preference. */
export function isProjectPasswordLocked(path: string): boolean {
  if (!storageAvailable) return true;
  const groups = loadProjectGroups();
  return isProjectLockedIn(
    computeLockSnapshot({
      groups,
      assignments: loadProjectGroupAssignments(groups),
      hasPassword: settings.record !== null,
      unlocked,
    }),
    path,
  );
}

/** Drops the items that belong to a locked group. */
export function visibleProjects<T>(items: readonly T[], pathOf: (item: T) => string): T[] {
  return filterVisible(currentView().lock, items, pathOf);
}

function persistUnlocked() {
  writeItem(UNLOCKED_KEY, settings.relockOnLaunch ? null : JSON.stringify([...unlocked]));
}

function dispatch(action: LockAction) {
  if (action.type === "lock" || action.type === "lockAll") {
    hiddenGroupsAuthorized = false;
    if (action.type === "lockAll") {
      temporarilyVisible.clear();
      remoteGrantCount += 1;
    } else for (const id of action.groupIds) temporarilyVisible.delete(id);
  }
  unlocked = lockReducer(unlocked, action);
  persistUnlocked();
  channel?.postMessage({
    type: "state",
    groupIds: [...unlocked],
    visibleHiddenIds: [...temporarilyVisible],
    remoteGrantCount,
  });
  invalidate();
}

/** Returns whether the settings reached storage; memory and subscribers follow either way unless persistence is required. */
function saveSettings(next: GroupLockSettings, requirePersistence = false): boolean {
  if (!storageAvailable) {
    if (requirePersistence)
      throw new Error(
        "Privacy settings are unavailable. Retry reading them before making changes.",
      );
    return false;
  }
  const recordChanged = JSON.stringify(settings.record) !== JSON.stringify(next.record);
  let persisted = true;
  if (requirePersistence) {
    // A password must survive restart before the UI reports that it is set.
    // Keep the previous record in memory if storage rejects the write.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } else {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      persisted = false;
    }
  }
  unsavedOptions = persisted
    ? []
    : [
        ...new Set([
          ...unsavedOptions,
          ...(
            ["startInPrivacyMode", "relockOnLaunch", "autoLockMinutes", "unlockAll"] as const
          ).filter((key) => settings[key] !== next[key]),
        ]),
      ];
  settings = next;
  if (persisted) clearPrivacyOptionFailures();
  if (recordChanged) {
    hiddenGroupsAuthorized = false;
    remoteGrantCount += 1;
    channel?.postMessage({ type: "grant-epoch", remoteGrantCount });
  }
  persistUnlocked();
  invalidate();
  if (recordChanged && !applyingRemoteLock) {
    lockRecordListeners.notify(next.record);
  }
  return persisted;
}

const lockRecordListeners = createStore<[PasswordRecord | null]>();
let applyingRemoteLock = false;
const hiddenGroupsListeners = createStore<[readonly string[]]>();
let applyingRemoteHiddenGroups = false;

export function subscribeLockRecordChanges(
  listener: (record: PasswordRecord | null) => void,
): () => void {
  return lockRecordListeners.subscribe(listener);
}

/** Fires when permanent hidden-group preferences change locally (never on temporary restore or remote sync apply). */
export function subscribeHiddenGroupsChanges(
  listener: (groupIds: readonly string[]) => void,
): () => void {
  return hiddenGroupsListeners.subscribe(listener);
}

/** Saved permanent hidden group ids, or `undefined` when privacy storage is unreadable. */
export function readSavedHiddenGroupIds(): string[] | undefined {
  if (!storageAvailable) return undefined;
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== "string")) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Applies hidden-group updates learned from a peer without re-announcing them as local edits.
 * Returns false when privacy storage is unavailable or cannot be written.
 */
export function applyRemoteHiddenGroups(updates: ReadonlyMap<string, boolean>): boolean {
  const persisted = readSavedHiddenGroupIds();
  if (!persisted) return false;
  if (updates.size === 0) return true;
  const next = new Set(persisted);
  let changed = !sameSet(hiddenGroups, next);
  let newlyHidden = false;
  for (const [groupId, hidden] of updates) {
    if (hidden) {
      if (!next.has(groupId)) {
        next.add(groupId);
        changed = true;
        newlyHidden = true;
      }
      if (temporarilyVisible.delete(groupId)) changed = true;
    } else if (next.delete(groupId)) {
      changed = true;
      temporarilyVisible.delete(groupId);
    }
  }
  if (!changed) return true;
  const serialized = JSON.stringify([...next]);
  try {
    localStorage.setItem(HIDDEN_KEY, serialized);
    if (localStorage.getItem(HIDDEN_KEY) !== serialized) return false;
  } catch {
    return false;
  }
  applyingRemoteHiddenGroups = true;
  try {
    hiddenGroups = next;
    if (newlyHidden) hiddenGroupsAuthorized = false;
    invalidate();
  } finally {
    applyingRemoteHiddenGroups = false;
  }
  return true;
}

/** Applies a password record (or its absence) learned from a peer, without
 * re-announcing it as a local change. Clearing the record also drops every
 * group's unlocked-in-memory state, same as `clearPassword` does when the
 * password is removed here directly; it does not touch any group's
 * `lockable` flag (that is a `ProjectGroup` field, synced separately).
 * Returns false, with nothing changed, when the record cannot reach storage:
 * a password held only in memory would be gone after a restart. */
export function applyRemoteLockRecord(record: PasswordRecord | null): boolean {
  const wanted = JSON.stringify(record);
  if (
    JSON.stringify(settings.record) === wanted &&
    JSON.stringify(parseGroupLockSettings(readItem(SETTINGS_KEY)).record) === wanted
  )
    return true;
  applyingRemoteLock = true;
  try {
    saveSettings(withPasswordRecord(settings, record), true);
    if (!record) {
      unlocked = new Set();
      temporarilyVisible.clear();
      persistUnlocked();
      invalidate();
    }
    return true;
  } catch {
    return false;
  } finally {
    applyingRemoteLock = false;
  }
}

// ---- attempts --------------------------------------------------------------

function readAttempts(): AttemptState {
  const raw = readItem(ATTEMPTS_KEY);
  if (!raw) return NO_ATTEMPTS;
  try {
    return parseAttemptState(JSON.parse(raw));
  } catch {
    return NO_ATTEMPTS;
  }
}

function writeAttempts(state: AttemptState) {
  writeItem(ATTEMPTS_KEY, state.failures === 0 ? null : JSON.stringify(state));
}

/** Milliseconds until a password is accepted again after too many wrong ones. */
export function lockCooldownMs(): number {
  return blockedForMs(readAttempts(), Date.now());
}

/**
 * Checks a password against the stored hash, counting wrong guesses. Every
 * place that asks for the password goes through here, so the cool-down cannot
 * be sidestepped by switching dialogs.
 */
export async function verifyLockPassword(password: string): Promise<VerifyResult> {
  if (!storageAvailable)
    throw new Error("Privacy settings are unavailable. Retry reading them before making changes.");
  const record = settings.record ? { ...settings.record } : null;
  const recordSnapshot = JSON.stringify(record);
  const revision = privacyRevision;
  if (!record) return { ok: false, reason: "no-password", retryAfterMs: 0 };
  const wait = blockedForMs(readAttempts(), Date.now());
  if (wait > 0) return { ok: false, reason: "blocked", retryAfterMs: wait };
  let matches = false;
  try {
    matches = await verifyPassword(password, record);
  } catch {
    matches = false;
  }
  // Hashing is asynchronous. A result for a prior record/state must neither
  // grant access nor reset/increment the current record's attempt counter.
  if (privacyRevision !== revision || JSON.stringify(settings.record) !== recordSnapshot)
    return staleVerification();
  if (matches) {
    writeAttempts(NO_ATTEMPTS);
    return { ok: true };
  }
  const failed = recordFailure(readAttempts(), Date.now());
  writeAttempts(failed);
  return {
    ok: false,
    reason: "wrong",
    retryAfterMs: blockedForMs(failed, Date.now()),
  };
}
function staleVerification(): VerifyResult {
  return { ok: false, reason: settings.record ? "wrong" : "no-password", retryAfterMs: 0 };
}
function groupFingerprint(groupId: string): string | null {
  const group = loadProjectGroups().find((value) => value.id === groupId);
  return group ? JSON.stringify(group) : null;
}

// ---- password --------------------------------------------------------------

export async function setLockPassword(password: string): Promise<void> {
  if (!storageAvailable)
    throw new Error("Privacy settings are unavailable. Retry reading them before making changes.");
  const revision = privacyRevision;
  const previous = JSON.stringify(settings.record);
  const record = await createPasswordRecord(password);
  if (privacyRevision !== revision || JSON.stringify(settings.record) !== previous)
    throw new Error(
      "Privacy settings changed. Review the current state before setting a password.",
    );
  await withRoomPrivacyMutation(() => {
    if (privacyRevision !== revision || JSON.stringify(settings.record) !== previous)
      throw new Error(
        "Privacy settings changed. Review the current state before setting a password.",
      );
    saveSettings(withPasswordRecord(settings, record), true);
    writeAttempts(NO_ATTEMPTS);
  });
}

export async function changeLockPassword(current: string, next: string): Promise<VerifyResult> {
  const revision = privacyRevision;
  const result = await verifyLockPassword(current);
  if (result.ok && privacyRevision !== revision) return staleVerification();
  if (result.ok) {
    await settleHeldRoomPrivacyProjection();
    await setLockPassword(next);
  }
  return result;
}

export type PasswordClearOutcome = "complete" | "not-saved" | "partial";

/**
 * Forgets the password and un-marks every group; their projects stay put. The
 * password record goes first and must reach storage: when it cannot, nothing
 * else changes (`not-saved`) and the call can be repeated. When only the
 * per-group flags fail to save the password is gone but those groups stay
 * marked in saved data (`partial`).
 */
function clearPassword(): PasswordClearOutcome {
  try {
    saveSettings(withPasswordRecord(settings, null), true);
  } catch {
    return "not-saved";
  }
  temporarilyVisible.clear();
  optimisticLocks.clear();
  hiddenGroupsAuthorized = false;
  writeAttempts(NO_ATTEMPTS);
  unlocked = new Set();
  persistUnlocked();
  const groupsCleared = saveProjectGroups(
    loadProjectGroups().map(({ lockable: _lockable, ...group }) => group),
  );
  invalidate();
  channel?.postMessage({ type: "state", groupIds: [] });
  return groupsCleared ? "complete" : "partial";
}

export async function removeLockPassword(current: string): Promise<VerifyResult> {
  const revision = privacyRevision;
  const result = await verifyLockPassword(current);
  if (result.ok && privacyRevision !== revision) return staleVerification();
  if (result.ok) {
    await settleHeldRoomPrivacyProjection();
    const outcome = await withRoomPrivacyMutation(() =>
      privacyRevision === revision ? clearPassword() : null,
    );
    if (outcome === null) return staleVerification();
    if (outcome !== "complete") return { ok: true, incomplete: outcome };
  }
  return result;
}

/**
 * The "forgot password" reset. Nothing is asked of the user here beyond what
 * the caller's dialog asks: there is no second factor on this device.
 */
export function resetForgottenPassword(): Promise<PasswordClearOutcome> {
  return withRoomPrivacyMutation(clearPassword);
}

// ---- groups ----------------------------------------------------------------

/** Hiding is a device preference; it does not change group membership or jobs. */
export function hideGroup(groupId: string): Promise<boolean> {
  return withRoomPrivacyMutation(() => hideGroupNow(groupId));
}

function hideGroupNow(groupId: string): boolean {
  if (!loadProjectGroups().some((group) => group.id === groupId)) return false;
  const next = new Set([...hiddenGroups, groupId]);
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
  } catch {
    return false;
  }
  hiddenGroups = next;
  temporarilyVisible.delete(groupId);
  hiddenGroupsAuthorized = false;
  dispatch({ type: "replace", groupIds: [...unlocked] });
  if (!applyingRemoteHiddenGroups) hiddenGroupsListeners.notify([...hiddenGroups]);
  return true;
}

export async function authorizeHiddenGroups(password: string): Promise<VerifyResult> {
  const revision = privacyRevision;
  const result = await verifyLockPassword(password);
  if (result.ok && privacyRevision !== revision) return staleVerification();
  if (result.ok) {
    hiddenGroupsAuthorized = true;
    invalidate();
  }
  return result;
}

export function closeHiddenGroups() {
  hiddenGroupsAuthorized = false;
  invalidate();
}

/**
 * A phone that passed the hidden-list password shows a group again. Only the hiding
 * preference changes: the desktop's own unlock and hidden-list state stay as they are.
 */
export function unhideGroupForRemote(groupId: string): Promise<boolean> {
  if (!storageAvailable) return Promise.resolve(false);
  return withRoomPrivacyMutation(() => {
    if (!hiddenGroups.has(groupId)) return false;
    const next = new Set(hiddenGroups);
    next.delete(groupId);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
    } catch {
      return false;
    }
    hiddenGroups = next;
    temporarilyVisible.delete(groupId);
    optimisticLocks.delete(groupId);
    dispatch({ type: "replace", groupIds: [...unlocked] });
    if (!applyingRemoteHiddenGroups) hiddenGroupsListeners.notify([...hiddenGroups]);
    return true;
  });
}

/** Restore only this group, even when the unlock-all preference is enabled. */
export function restoreHiddenGroup(groupId: string, temporary = false): Promise<boolean> {
  if (!storageAvailable) return Promise.resolve(false);
  return withRoomPrivacyMutation(() => restoreHiddenGroupNow(groupId, temporary));
}

function restoreHiddenGroupNow(groupId: string, temporary: boolean): boolean {
  if (!storageAvailable) return false;
  if (settings.record && !hiddenGroupsAuthorized) return false;
  if (!hiddenGroups.has(groupId)) return false;
  if (temporary) temporarilyVisible.add(groupId);
  else {
    const next = new Set(hiddenGroups);
    next.delete(groupId);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
    } catch {
      return false;
    }
    hiddenGroups = next;
    temporarilyVisible.delete(groupId);
  }
  optimisticLocks.delete(groupId);
  dispatch({ type: "unlock", groupIds: [groupId] });
  if (!temporary && !applyingRemoteHiddenGroups) hiddenGroupsListeners.notify([...hiddenGroups]);
  return true;
}

/**
 * Marks the group lockable, leaving it open until it is locked. False when
 * there is no password or the flag could not be saved; nothing changes then.
 */
export function makeGroupLockable(groupId: string): Promise<boolean> {
  return withRoomPrivacyMutation(() => makeGroupLockableNow(groupId));
}
function makeGroupLockableNow(groupId: string): boolean {
  if (!settings.record) return false;
  if (!updateProjectGroup(groupId, (group) => ({ ...group, lockable: true }))) return false;
  dispatch({ type: "unlock", groupIds: [groupId] });
  return true;
}

/** Locks a lockable group now and folds it away. */
export function lockGroup(groupId: string): Promise<void> {
  optimisticLocks.add(groupId);
  invalidate(false);
  return withRoomPrivacyMutation(() => {
    dispatch({ type: "lock", groupIds: [groupId] });
    optimisticLocks.delete(groupId);
    updateProjectGroup(groupId, (group) => ({ ...group, collapsed: true }));
  });
}

export function lockAllGroups(): Promise<void> {
  for (const group of loadProjectGroups()) {
    if ((settings.record && group.lockable) || hiddenGroups.has(group.id))
      optimisticLocks.add(group.id);
  }
  invalidate(false);
  return withRoomPrivacyMutation(() => {
    dispatch({ type: "lockAll" });
    optimisticLocks.clear();
  });
}

/**
 * Groups that hold this one on another computer but not in this rail. Their lock keeps it closed
 * here as well, and nothing in the rail would say which group to open.
 */
function unseenParents(groupId: string): string[] {
  const groups = loadProjectGroups();
  const group = groups.find((item) => item.id === groupId);
  if (!group) return [];
  const assignments = loadProjectGroupAssignments(groups);
  const shown = projectGroupParentId(group, groups, assignments);
  return groupParents(group, assignments).filter((id) => id !== shown);
}

/** Opens the group when the password is right, and expands it. */
export async function unlockGroup(groupId: string, password: string): Promise<VerifyResult> {
  const revision = privacyRevision;
  const group = groupFingerprint(groupId);
  if (!group) return staleVerification();
  const result = await verifyLockPassword(password);
  if (!result.ok) return result;
  await settleHeldRoomPrivacyProjection();
  if (privacyRevision !== revision || groupFingerprint(groupId) !== group)
    return staleVerification();
  return withRoomPrivacyMutation(() => {
    if (privacyRevision !== revision || groupFingerprint(groupId) !== group)
      return staleVerification();
    const locked = currentView().lock.lockedGroupIds;
    const ids = settings.unlockAll
      ? [...locked, groupId]
      : [groupId, ...unseenParents(groupId).filter((id) => locked.has(id))];
    for (const id of ids) optimisticLocks.delete(id);
    dispatch({ type: "unlock", groupIds: ids });
    updateProjectGroup(groupId, (group) => ({ ...group, collapsed: false }));
    return result;
  });
}

/** Takes the lock off one group. Asks for the password even when it is open. */
export async function removeGroupLock(groupId: string, password: string): Promise<VerifyResult> {
  const revision = privacyRevision;
  const group = groupFingerprint(groupId);
  if (!group) return staleVerification();
  const result = await verifyLockPassword(password);
  if (!result.ok) return result;
  await settleHeldRoomPrivacyProjection();
  if (privacyRevision !== revision || groupFingerprint(groupId) !== group)
    return staleVerification();
  return withRoomPrivacyMutation(() => {
    if (privacyRevision !== revision || groupFingerprint(groupId) !== group)
      return staleVerification();
    const saved = updateProjectGroup(groupId, ({ lockable: _lockable, ...group }) => group);
    if (saved) optimisticLocks.delete(groupId);
    dispatch({ type: "lock", groupIds: [groupId] });
    return saved ? result : { ok: true, incomplete: "not-saved" };
  });
}

// ---- options ---------------------------------------------------------------

/**
 * The option setters apply to this window at once and return whether the
 * choice reached storage; false means the next launch will read the old value.
 */
export function setRelockOnLaunch(value: boolean): boolean {
  return saveSettings({ ...settings, relockOnLaunch: value });
}

export function setStartInPrivacyMode(value: boolean): boolean {
  return saveSettings({ ...settings, startInPrivacyMode: value });
}

export function setAutoLockMinutes(value: AutoLockMinutes): boolean {
  return saveSettings({ ...settings, autoLockMinutes: value });
}

export function setUnlockAll(value: boolean): boolean {
  return saveSettings({ ...settings, unlockAll: value });
}

// ---- sync and inactivity ---------------------------------------------------

/** Read-only recovery; retains corrupt bytes and never grants or unlocks a group. */
export function retryGroupLockStorage(): boolean {
  const next = readSettings();
  storageAvailable = next !== null;
  if (next) {
    settings = next;
    hiddenGroups = new Set(readHiddenIds);
    unsavedOptions = [];
    clearPrivacyOptionFailures();
  }
  unlocked = new Set();
  temporarilyVisible.clear();
  hiddenGroupsAuthorized = false;
  remoteGrantCount += 1;
  channel?.postMessage({ type: "grant-epoch", remoteGrantCount });
  invalidate();
  return storageAvailable;
}

function onStorage(event: StorageEvent) {
  const key = event.key;
  if (key === null) {
    // localStorage was cleared.
    retryGroupLockStorage();
    hiddenGroups = new Set(parseUnlockedIds(readItem(HIDDEN_KEY)));
    temporarilyVisible.clear();
    hiddenGroupsAuthorized = false;
    invalidate();
    return;
  }
  if (key === SETTINGS_KEY) {
    hiddenGroupsAuthorized = false;
    const nextReadable = groupLockSettingsReadable(event.newValue);
    const wasAvailable = storageAvailable;
    storageAvailable = nextReadable;
    let revoke = !nextReadable || !wasAvailable;
    if (nextReadable) {
      const next = parseGroupLockSettings(event.newValue);
      if (JSON.stringify(settings.record) !== JSON.stringify(next.record)) revoke = true;
      settings = next;
      unsavedOptions = [];
      clearPrivacyOptionFailures();
    }
    if (revoke) {
      remoteGrantCount += 1;
      channel?.postMessage({ type: "grant-epoch", remoteGrantCount });
    }
    if (!settings.record) {
      unlocked = new Set();
      temporarilyVisible.clear();
    }
    invalidate();
  } else if (key === HIDDEN_KEY) {
    try {
      const ids: unknown = event.newValue === null ? [] : JSON.parse(event.newValue);
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
        throw new Error("Invalid hidden groups");
      hiddenGroups = new Set(ids);
    } catch {
      storageAvailable = false;
      remoteGrantCount += 1;
      channel?.postMessage({ type: "grant-epoch", remoteGrantCount });
    }
    temporarilyVisible = new Set([...temporarilyVisible].filter((id) => hiddenGroups.has(id)));
    hiddenGroupsAuthorized = false;
    invalidate();
  } else if (key === UNLOCKED_KEY && !settings.relockOnLaunch) {
    unlocked = lockReducer(unlocked, {
      type: "replace",
      groupIds: parseUnlockedIds(event.newValue),
    });
    invalidate();
  } else if ((RAIL_KEYS as readonly string[]).includes(key)) {
    railChanged();
  }
}

function onChannelMessage(event: MessageEvent) {
  const message = event.data as
    | {
        type?: string;
        groupIds?: unknown;
        visibleHiddenIds?: unknown;
        requestId?: unknown;
        remoteGrantCount?: unknown;
      }
    | undefined;
  if (
    typeof message?.remoteGrantCount === "number" &&
    Number.isInteger(message.remoteGrantCount) &&
    message.remoteGrantCount > remoteGrantCount
  ) {
    remoteGrantCount = message.remoteGrantCount;
  }
  if (message?.type === "hello-v2" && typeof message.requestId === "string") {
    channel?.postMessage({
      type: "state-v2",
      requestId: message.requestId,
      groupIds: [...unlocked],
      visibleHiddenIds: [...temporarilyVisible],
      remoteGrantCount,
    });
  } else if (
    (message?.type === "state" ||
      (message?.type === "state-v2" &&
        stateRequest !== undefined &&
        stateRequest.id === message.requestId &&
        stateRequest.revision === privacyRevision)) &&
    Array.isArray(message.groupIds)
  ) {
    stateRequest = undefined;
    const nextVisible = new Set(
      Array.isArray(message.visibleHiddenIds)
        ? message.visibleHiddenIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const nextUnlocked = lockReducer(unlocked, {
      type: "replace",
      groupIds: message.groupIds.filter((id): id is string => typeof id === "string"),
    });
    // Identical join replies are not privacy mutations and must not revoke a
    // password authorization in an already open window.
    if (sameSet(temporarilyVisible, nextVisible) && sameSet(unlocked, nextUnlocked)) return;
    hiddenGroupsAuthorized = false;
    temporarilyVisible = nextVisible;
    unlocked = nextUnlocked;
    invalidate();
  } else if (message?.type === "activity") {
    lastActivityAt = Date.now();
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", onStorage);
  subscribeProjectPathsChanged(railChanged);
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = onChannelMessage;
    // Node (tests) would otherwise wait on the open channel before exiting.
    (channel as { unref?: () => void }).unref?.();
    // A window opened later learns which groups are already open.
    stateRequest = { id: crypto.randomUUID(), revision: privacyRevision };
    channel.postMessage({ type: "hello-v2", requestId: stateRequest.id });
  }
}

/**
 * Locks every group after the configured time without input anywhere in the
 * app. Activity in one window counts for all of them. Returns the cleanup.
 */
export function startGroupLockWatcher(): () => void {
  lastActivityAt = Date.now();
  let lastBroadcast = 0;
  let lockPending = false;
  const touch = () => {
    const now = Date.now();
    lastActivityAt = now;
    if (now - lastBroadcast >= ACTIVITY_BROADCAST_MS) {
      lastBroadcast = now;
      channel?.postMessage({ type: "activity" });
    }
  };
  const events = ["keydown", "pointerdown", "pointermove", "wheel"] as const;
  for (const name of events) {
    window.addEventListener(name, touch, { capture: true, passive: true });
  }
  const timer = window.setInterval(() => {
    if (
      !lockPending &&
      unlocked.size > 0 &&
      autoLockDue(lastActivityAt, Date.now(), settings.autoLockMinutes)
    ) {
      lockPending = true;
      void lockAllGroups()
        .finally(() => {
          lockPending = false;
        })
        .catch(() => {
          // The shared privacy status retains the failure for explicit recovery.
        });
    }
  }, AUTO_LOCK_CHECK_MS);
  return () => {
    for (const name of events) {
      window.removeEventListener(name, touch, { capture: true });
    }
    window.clearInterval(timer);
  };
}
