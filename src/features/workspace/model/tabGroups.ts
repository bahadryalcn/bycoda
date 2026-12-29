import { TAB_GROUP_COLORS } from "./tabGroupColors";
import { subscribePreferenceChanges } from "../../../shared/lib/storedSetting";
import { createObservedSnapshot } from "../../../shared/lib/store";
import type { Tab } from "../../../app/shell/TitleBar";
import {
  isRemoteProjectPath,
  normalizeLegacyExtendedPathKey,
  projectKey,
  projectName,
} from "../../../shared/lib/paths";
import {
  knownProjectPaths,
  notifyProjectPathsChanged,
  subscribeProjectPathsChanged,
} from "../../projects/model/recents";
import { useSyncExternalStore } from "react";
import {
  detectedProjectLogo,
  notifyTabGroupLogosChanged,
  TAB_GROUP_LOGOS_CHANGED,
  useDetectedProjectLogo,
} from "./projectLogoState";

export { TAB_GROUP_COLORS };

export function tabGroupColor(project: string): string {
  let hash = 0;
  for (let i = 0; i < project.length; i++) {
    hash = (hash * 31 + project.charCodeAt(i)) >>> 0;
  }
  return TAB_GROUP_COLORS[(hash % (TAB_GROUP_COLORS.length - 1)) + 1];
}

const COLOR_KEY = "bycoda:tab-group:colors";
const CUSTOM_COLOR_KEY = "bycoda:tab-group:custom-colors";
const LABEL_KEY = "bycoda:tab-group:labels";
const AUTO_LABEL_KEY = "bycoda:tab-group:auto-labels";
const WORKSPACE_LABEL_KEY = "bycoda:tab-group:workspace-labels";
const LABELS_CHANGED = "bycoda:tab-group-labels-changed";
const LOGO_KEY = "bycoda:tab-group:logos";
const MASCOT_KEY = "bycoda:tab-group:mascots";
const RAIL_BACKGROUND_KEY = "bycoda:tab-group:rail-backgrounds";

export type RailBackground = { color: string; opacity: number };
export type RailBackgrounds = { header?: RailBackground; body?: RailBackground };

export function loadRailBackgrounds(project: string): RailBackgrounds {
  try {
    const value = JSON.parse(readRecord(RAIL_BACKGROUND_KEY)[project] ?? "{}");
    const result: RailBackgrounds = {};
    for (const part of ["header", "body"] as const) {
      const item = value?.[part];
      if (
        item &&
        typeof item.color === "string" &&
        HEX_COLOR_RE.test(item.color) &&
        typeof item.opacity === "number" &&
        Number.isFinite(item.opacity)
      ) {
        result[part] = { color: item.color, opacity: Math.max(0, Math.min(100, item.opacity)) };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveRailBackgrounds(project: string, value: RailBackgrounds): void {
  const next = readRecord(RAIL_BACKGROUND_KEY);
  if (!value.header && !value.body) delete next[project];
  else next[project] = JSON.stringify(value);
  if (writeRecord(RAIL_BACKGROUND_KEY, next)) notifyProjectPathsChanged();
}

export function railBackgroundColor(value?: RailBackground): string | undefined {
  return value ? `color-mix(in oklch, ${value.color} ${value.opacity}%, transparent)` : undefined;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export {
  notifyTabGroupLogosChanged,
  TAB_GROUP_LOGOS_CHANGED,
  tabGroupLogoDisplayRevision,
} from "./projectLogoState";

function readRecord(key: string): Record<string, string> {
  migrateProjectAppearanceKeys();
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [rawKey, value] of Object.entries(parsed)) {
      if (typeof rawKey !== "string" || typeof value !== "string") continue;
      const key = normalizeLegacyExtendedPathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeRecord(key: string, value: Record<string, string>): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const APPEARANCE_KEYS = [
  COLOR_KEY,
  CUSTOM_COLOR_KEY,
  LABEL_KEY,
  AUTO_LABEL_KEY,
  WORKSPACE_LABEL_KEY,
  LOGO_KEY,
  MASCOT_KEY,
  RAIL_BACKGROUND_KEY,
] as const;

const KEY_VERSION_KEY = "bycoda:tab-group:key-version";
const KEY_VERSION = "2";
/** Guards the reads the migration itself makes. */
let migrating = false;
/** One attempt per storage instance, so an unfinished pass is not re-run hot. */
let attemptedFor: unknown = null;

/** Folder names carry no separator; every path key does, drive roots aside. */
function looksLikeFolderNameKey(key: string): boolean {
  return !key.includes("/") && key !== "~" && !/^[A-Za-z]:$/.test(key);
}

/**
 * Appearance used to be filed under the project's folder name, so checkouts that
 * share a name — `cortex/agentbase` and `cortex-finance/agentbase` — overwrote
 * each other's label, color, logo and mascot. Keys are full paths now; each old
 * entry moves to every remembered project that carries its name, which keeps
 * both rails looking the same until one of them is changed.
 *
 * A project we do not remember yet — evicted from recents, never pinned — cannot
 * be matched, so its entry stays under the old name and the pass is left unfinished.
 * Later launches retry until every name is claimed, which is what stops a
 * reopened project from losing its label for good.
 */
export function migrateProjectAppearanceKeys(): void {
  if (migrating) return;
  let store: Storage;
  try {
    store = localStorage;
    if (store.getItem(KEY_VERSION_KEY) === KEY_VERSION) return;
  } catch {
    return;
  }
  if (attemptedFor === store) return;
  attemptedFor = store;
  migrating = true;
  try {
    if (migrateNow()) store.setItem(KEY_VERSION_KEY, KEY_VERSION);
  } catch {
    /* quota or storage loss: the pass stays unfinished and retries next launch */
  } finally {
    migrating = false;
  }
}

/** `true` once nothing folder-name-shaped is left to claim. */
function migrateNow(): boolean {
  const byName = new Map<string, string[]>();
  for (const path of knownProjectPaths()) {
    const name = projectName(path);
    const keys = byName.get(name);
    if (keys) keys.push(projectKey(path));
    else byName.set(name, [projectKey(path)]);
  }

  let done = true;
  for (const store of APPEARANCE_KEYS) {
    // Rail backgrounds were introduced with path keys and also hold group IDs.
    if (store === RAIL_BACKGROUND_KEY) continue;
    const record = readRecord(store);
    const next: Record<string, string> = {};
    let changed = false;
    for (const [name, value] of Object.entries(record)) {
      const keys = byName.get(name);
      if (keys) {
        for (const key of keys) {
          if (
            key === name ||
            (!Object.prototype.hasOwnProperty.call(record, key) &&
              !Object.prototype.hasOwnProperty.call(next, key))
          ) {
            next[key] = value;
          }
        }
        changed ||= keys.some((key) => key !== name);
        continue;
      }
      // A name nothing claims stays put, and keeps the pass unfinished.
      next[name] = value;
      done &&= !looksLikeFolderNameKey(name);
    }
    if (changed && !writeRecord(store, next)) done = false;
  }
  return done;
}

export function loadTabGroupColors(): Record<string, number> {
  const raw = readRecord(COLOR_KEY);
  const out: Record<string, number> = {};
  for (const [project, value] of Object.entries(raw)) {
    const index = Number.parseInt(value, 10);
    if (index >= 0 && index < TAB_GROUP_COLORS.length) out[project] = index;
  }
  return out;
}

export function loadTabGroupCustomColors(): Record<string, string> {
  const raw = readRecord(CUSTOM_COLOR_KEY);
  const out: Record<string, string> = {};
  for (const [project, value] of Object.entries(raw)) {
    if (HEX_COLOR_RE.test(value)) out[project] = value.toLowerCase();
  }
  return out;
}

/** A reader of one stored record that keeps one result while the stored text is unchanged. */
function cachedRecordReader<T>(key: string, read: () => T): () => T {
  let raw: string | null | undefined;
  let value: T;
  return () => {
    migrateProjectAppearanceKeys();
    let now: string | null = null;
    try {
      now = localStorage.getItem(key);
    } catch {
      /* storage unavailable: nothing saved */
    }
    if (now !== raw) {
      raw = now;
      value = read();
    }
    return value;
  };
}

const getTabGroupColorsSnapshot = cachedRecordReader(COLOR_KEY, loadTabGroupColors);
const getTabGroupCustomColorsSnapshot = cachedRecordReader(
  CUSTOM_COLOR_KEY,
  loadTabGroupCustomColors,
);
const NO_COLORS: Record<string, number> = {};
const NO_CUSTOM_COLORS: Record<string, string> = {};

function subscribeTabGroupColors(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  // Saved colors announce themselves as a rail change; other windows via `storage`.
  const stop = subscribeProjectPathsChanged(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    stop();
    window.removeEventListener("storage", onChange);
  };
}

/** Reactive `loadTabGroupColors`. */
export function useTabGroupColors(): Record<string, number> {
  return useSyncExternalStore(subscribeTabGroupColors, getTabGroupColorsSnapshot, () => NO_COLORS);
}

/** Reactive `loadTabGroupCustomColors`. */
export function useTabGroupCustomColors(): Record<string, string> {
  return useSyncExternalStore(
    subscribeTabGroupColors,
    getTabGroupCustomColorsSnapshot,
    () => NO_CUSTOM_COLORS,
  );
}

function writeTabGroupColorIndices(next: Record<string, number>): void {
  writeRecord(COLOR_KEY, Object.fromEntries(Object.entries(next).map(([k, v]) => [k, String(v)])));
}

function writeTabGroupCustomColors(next: Record<string, string>): void {
  writeRecord(CUSTOM_COLOR_KEY, next);
}

function clearTabGroupColorIndex(project: string): void {
  const next = loadTabGroupColors();
  if (!(project in next)) return;
  delete next[project];
  writeTabGroupColorIndices(next);
}

function clearTabGroupCustomColor(project: string): void {
  const next = loadTabGroupCustomColors();
  if (!(project in next)) return;
  delete next[project];
  writeTabGroupCustomColors(next);
}

export function saveTabGroupColor(project: string, index: number | null): void {
  clearTabGroupCustomColor(project);
  const next = loadTabGroupColors();
  if (index == null) delete next[project];
  else next[project] = index;
  writeTabGroupColorIndices(next);
  notifyProjectPathsChanged();
}

export function saveTabGroupCustomColor(project: string, color: string | null): void {
  clearTabGroupColorIndex(project);
  const next = loadTabGroupCustomColors();
  if (color == null || !HEX_COLOR_RE.test(color)) delete next[project];
  else next[project] = color.toLowerCase();
  writeTabGroupCustomColors(next);
  notifyProjectPathsChanged();
}

const getAutomaticLabels = cachedRecordReader(AUTO_LABEL_KEY, () => {
  const automatic = loadAutoTabGroupLabels();
  for (const [path, label] of Object.entries(automatic)) {
    // Older remote labels appended a machine hint to the folder name.
    if (
      isRemoteProjectPath(path) &&
      label.startsWith(`${projectName(path)} (`) &&
      /\)(?: \d+)?$/.test(label)
    ) {
      delete automatic[path];
    }
  }
  return automatic;
});
const getCustomLabels = cachedRecordReader(LABEL_KEY, loadCustomTabGroupLabels);
const getWorkspaceLabels = cachedRecordReader(WORKSPACE_LABEL_KEY, loadWorkspaceProjectNames);

/** What each project is shown as: the name the user gave it, else its automatic one. */
export function loadTabGroupLabels(): Record<string, string> {
  return { ...getAutomaticLabels(), ...getCustomLabels(), ...getWorkspaceLabels() };
}

export function loadWorkspaceProjectNames(): Record<string, string> {
  return readRecord(WORKSPACE_LABEL_KEY);
}

/** Workspace aliases are appearance only; project and session identity stays path based. */
export function saveWorkspaceProjectNames(
  paths: readonly string[],
  names: Readonly<Record<string, string>>,
): void {
  const next = readRecord(WORKSPACE_LABEL_KEY);
  let changed = false;
  for (const path of paths) {
    const key = projectKey(path);
    const name = names[key]?.trim() ?? "";
    if ((next[key] ?? "") === name) continue;
    changed = true;
    if (name) next[key] = name;
    else delete next[key];
  }
  if (!changed || !writeRecord(WORKSPACE_LABEL_KEY, next)) return;
  notifyTabGroupLabelsChanged();
  notifyProjectPathsChanged();
}

/** Only the names the user typed. These are the ones that sync. */
export function loadCustomTabGroupLabels(): Record<string, string> {
  return readRecord(LABEL_KEY);
}

// Names given automatically to keep two rail rows from reading the same are
// kept apart from the user's labels and never synced: each desktop sees a
// different set of clashes, so a synced one would be renamed back and forth.
export function loadAutoTabGroupLabels(): Record<string, string> {
  return readRecord(AUTO_LABEL_KEY);
}

export function saveAutoTabGroupLabel(project: string, label: string): void {
  const trimmed = label.trim();
  const next = loadAutoTabGroupLabels();
  if ((next[project] ?? "") === trimmed) return;
  if (!trimmed) delete next[project];
  else next[project] = trimmed;
  if (!writeRecord(AUTO_LABEL_KEY, next)) return;
  notifyTabGroupLabelsChanged();
  notifyProjectPathsChanged();
}

export function subscribeTabGroupLabels(onChange: () => void): () => void {
  return subscribePreferenceChanges(
    [LABEL_KEY, AUTO_LABEL_KEY, WORKSPACE_LABEL_KEY],
    LABELS_CHANGED,
    onChange,
  );
}

function notifyTabGroupLabelsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LABELS_CHANGED));
}

export function saveTabGroupLabel(project: string, label: string): void {
  const trimmed = label.trim();
  const next = loadCustomTabGroupLabels();
  if (!trimmed) delete next[project];
  else next[project] = trimmed;
  if (!writeRecord(LABEL_KEY, next)) return;
  // A name chosen by the user, or a reset to the folder name, replaces the automatic one.
  const auto = loadAutoTabGroupLabels();
  if (project in auto) {
    delete auto[project];
    writeRecord(AUTO_LABEL_KEY, auto);
  }
  notifyTabGroupLabelsChanged();
  notifyProjectPathsChanged();
}

export function loadTabGroupLogos(): Record<string, string> {
  return readRecord(LOGO_KEY);
}

/** Same record as `loadTabGroupLogos`, parsed once per stored change and shared by every reader. */
export const getTabGroupLogosSnapshot = cachedRecordReader(LOGO_KEY, loadTabGroupLogos);

export function saveTabGroupLogo(project: string, path: string | null): void {
  const next = loadTabGroupLogos();
  if (!path) delete next[project];
  else next[project] = path;
  writeRecord(LOGO_KEY, next);
}

export function loadTabGroupMascots(): Record<string, string> {
  return readRecord(MASCOT_KEY);
}

const mascotsStore = createObservedSnapshot(
  cachedRecordReader(MASCOT_KEY, loadTabGroupMascots),
  (notify) => subscribePreferenceChanges([MASCOT_KEY], TAB_GROUP_LOGOS_CHANGED, notify),
);
const NO_MASCOTS: Record<string, string> = {};

/** Reactive `loadTabGroupMascots`. */
export function useTabGroupMascots(): Record<string, string> {
  return useSyncExternalStore(mascotsStore.subscribe, mascotsStore.getSnapshot, () => NO_MASCOTS);
}

/** `null` restores the mascot picked from the project's name. */
export function saveTabGroupMascot(project: string, name: string | null): void {
  const next = loadTabGroupMascots();
  if (!name) delete next[project];
  else next[project] = name;
  writeRecord(MASCOT_KEY, next);
  notifyProjectPathsChanged();
  notifyTabGroupLogosChanged(); // A picked mascot hides the project's shipped logo.
}

/** Drops every saved appearance override for a project. */
export function clearTabGroupSettings(project: string): void {
  let colorsChanged = false;
  for (const key of APPEARANCE_KEYS) {
    const next = readRecord(key);
    if (!(project in next)) continue;
    delete next[project];
    if (!writeRecord(key, next)) continue;
    if (key === LABEL_KEY || key === AUTO_LABEL_KEY || key === WORKSPACE_LABEL_KEY) {
      notifyTabGroupLabelsChanged();
    }
    if (key === MASCOT_KEY) notifyTabGroupLogosChanged(); // A cleared mascot shows the shipped logo again.
    colorsChanged ||= key === COLOR_KEY || key === CUSTOM_COLOR_KEY;
  }
  if (colorsChanged) notifyProjectPathsChanged();
}

/** Move project appearance overrides to the key derived from its new path. */
export function rebaseProjectTabGroupSettings(from: string, to: string): void {
  const oldKey = projectKey(from);
  const newKey = projectKey(to);
  if (oldKey === newKey) return;
  let labelsChanged = false;
  let logosChanged = false;
  let colorsChanged = false;
  for (const key of APPEARANCE_KEYS) {
    const next = readRecord(key);
    if (!(oldKey in next)) continue;
    if (!(newKey in next)) next[newKey] = next[oldKey];
    delete next[oldKey];
    if (!writeRecord(key, next)) continue;
    labelsChanged ||= key === LABEL_KEY || key === AUTO_LABEL_KEY || key === WORKSPACE_LABEL_KEY;
    logosChanged ||= key === LOGO_KEY || key === MASCOT_KEY;
    colorsChanged ||= key === COLOR_KEY || key === CUSTOM_COLOR_KEY;
  }
  if (colorsChanged) notifyProjectPathsChanged();
  if (labelsChanged) notifyTabGroupLabelsChanged();
  if (logosChanged) notifyTabGroupLogosChanged();
}

export function resolveTabGroupMascot(
  project: string,
  overrides?: Record<string, string>,
): string | null {
  return overrides?.[project] ?? null;
}

/** A chosen logo, else the one the project ships unless the user picked a mascot instead. */
export function resolveTabGroupLogo(
  project: string,
  overrides?: Record<string, string>,
): string | null {
  const chosen = overrides?.[project];
  if (chosen) return chosen;
  const shipped = detectedProjectLogo(project);
  return shipped && !(project in loadTabGroupMascots()) ? shipped : null;
}

/** `resolveTabGroupLogo` with the shipped logo and mascots passed in (from the hooks). */
export function resolveTabGroupLogoWith(
  project: string,
  overrides: Record<string, string> | undefined,
  shipped: string | null,
  mascots: Record<string, string>,
): string | null {
  const chosen = overrides?.[project];
  if (chosen) return chosen;
  return shipped && !(project in mascots) ? shipped : null;
}

/**
 * Reactive `resolveTabGroupLogo`: re-renders when the shipped logo is detected or a
 * mascot is picked, cleared or moved.
 */
export function useResolvedTabGroupLogo(
  project: string,
  overrides?: Record<string, string>,
): string | null {
  const mascots = useTabGroupMascots();
  // A chosen logo wins, so nothing is detected for it (same as `resolveTabGroupLogo`).
  const shipped = useDetectedProjectLogo(overrides?.[project] ? "" : project);
  return resolveTabGroupLogoWith(project, overrides, shipped, mascots);
}

/**
 * Reactive `resolveTabGroupLogo` for a list of projects: one hook call for every row.
 * Re-renders when a shipped logo is detected or a mascot is picked, cleared or moved. The
 * snapshot is the resolved text, so it only changes with a result.
 */
export function useResolvedTabGroupLogos(
  projects: readonly string[],
  overrides?: Record<string, string>,
): Record<string, string | null> {
  const key = useSyncExternalStore(
    mascotsStore.subscribe,
    () => {
      const mascots = mascotsStore.getSnapshot();
      return JSON.stringify(
        Object.fromEntries(
          projects.map((project) => [
            project,
            resolveTabGroupLogoWith(
              project,
              overrides,
              overrides?.[project] ? null : detectedProjectLogo(project),
              mascots,
            ),
          ]),
        ),
      );
    },
    () => "{}",
  );
  return JSON.parse(key) as Record<string, string | null>;
}

export function resolveTabGroupColor(
  project: string,
  overrides?: Record<string, number>,
  customOverrides?: Record<string, string>,
  fallbackKey?: string,
): string {
  return (
    resolveExplicitTabGroupColor(project, overrides, customOverrides) ??
    tabGroupColor(fallbackKey || project)
  );
}

/** Only a user-chosen palette swatch or custom hex color; `undefined` when automatic. */
export function resolveExplicitTabGroupColor(
  project: string,
  overrides?: Record<string, number>,
  customOverrides?: Record<string, string>,
): string | undefined {
  const custom = customOverrides?.[project];
  if (custom && HEX_COLOR_RE.test(custom)) return custom;

  const index = overrides?.[project];
  if (index != null && index >= 0 && index < TAB_GROUP_COLORS.length) {
    return TAB_GROUP_COLORS[index];
  }
  return undefined;
}

export function resolveTabGroupCustomColor(
  project: string,
  overrides?: Record<string, string>,
): string | null {
  const custom = overrides?.[project];
  return custom && HEX_COLOR_RE.test(custom) ? custom : null;
}

export function resolveTabGroupLabel(
  project: string,
  overrides?: Record<string, string>,
  fallback = "Group",
): string {
  return overrides?.[project]?.trim() || fallback;
}

export function resolveTabGroupColorIndex(
  project: string,
  overrides?: Record<string, number>,
  customOverrides?: Record<string, string>,
): number | null {
  if (resolveTabGroupCustomColor(project, customOverrides)) return null;

  const index = overrides?.[project];
  if (index != null && index >= 0 && index < TAB_GROUP_COLORS.length) {
    return index;
  }
  return null;
}

export type TabGroupSegment =
  | { kind: "single"; tab: Tab; index: number }
  | {
      kind: "group";
      project: string;
      tabs: Tab[];
      startIndex: number;
      color: string;
      key: string;
    };

export type GroupedTab = { id: string; groupId?: string };

/**
 * Groups never span projects, so every membership change is checked against the
 * project each tab belongs to. Callers supply the lookup because the project is
 * derived from the tab's session, not stored on the tab.
 */
export type TabProjectLookup = (tabId: string) => string | undefined;

/** An unknown project is a wildcard — nothing to scope against. */
function groupScopeKey(project: string | undefined): string {
  return project?.trim() ?? "";
}

function sameProject(a: string, b: string): boolean {
  return !a || !b || a === b;
}

/** The project a group belongs to, or null when it has none in common. */
export function tabGroupProject<T extends GroupedTab>(
  tabs: T[],
  groupId: string,
  projectOf: TabProjectLookup,
): string | null {
  let project: string | null = null;
  for (const tab of tabs) {
    if (tab.groupId !== groupId) continue;
    const key = groupScopeKey(projectOf(tab.id));
    if (!project) project = key;
    else if (key && project !== key) return null;
  }
  return project;
}

/** Whether a tab may join an existing group. */
export function canJoinTabGroup<T extends GroupedTab>(
  tabs: T[],
  tabId: string,
  groupId: string,
  projectOf?: TabProjectLookup,
): boolean {
  if (!projectOf) return true;
  const project = tabGroupProject(tabs, groupId, projectOf);
  if (project == null) return true;
  return sameProject(project, groupScopeKey(projectOf(tabId)));
}

/** Whether dropping one tab onto another may form or extend a group. */
export function canJoinTabOnto<T extends GroupedTab>(
  tabs: T[],
  draggedId: string,
  targetId: string,
  projectOf?: TabProjectLookup,
): boolean {
  if (draggedId === targetId) return false;
  if (!projectOf) return true;
  const dragged = tabs.find((tab) => tab.id === draggedId);
  const target = tabs.find((tab) => tab.id === targetId);
  if (!dragged || !target) return false;
  if (target.groupId) {
    return canJoinTabGroup(tabs, draggedId, target.groupId, projectOf);
  }
  if (dragged.groupId) {
    return canJoinTabGroup(tabs, targetId, dragged.groupId, projectOf);
  }
  return sameProject(groupScopeKey(projectOf(draggedId)), groupScopeKey(projectOf(targetId)));
}

export function newTabGroupId(): string {
  return crypto.randomUUID();
}

export function sharedGroupProject(tabs: { project: string }[]): string | null {
  if (tabs.length === 0) return null;
  const first = tabs[0].project.trim();
  if (!first || first === "~") return null;
  return tabs.every((tab) => tab.project.trim() === first) ? first : null;
}

function withGroup<T extends GroupedTab>(tab: T, groupId: string | undefined): T {
  if (!groupId) {
    if (!tab.groupId) return tab;
    const next = { ...tab };
    delete next.groupId;
    return next;
  }
  if (tab.groupId === groupId) return tab;
  return { ...tab, groupId };
}

export function segmentTabs(tabs: Tab[]): TabGroupSegment[] {
  const segments: TabGroupSegment[] = [];
  let i = 0;

  while (i < tabs.length) {
    const tab = tabs[i];
    const groupId = tab.groupId?.trim();
    if (!groupId) {
      segments.push({ kind: "single", tab, index: i });
      i += 1;
      continue;
    }

    let j = i + 1;
    while (j < tabs.length && tabs[j].groupId === groupId) j += 1;
    const run = tabs.slice(i, j);
    segments.push({
      kind: "group",
      project: sharedGroupProject(run) ?? "",
      tabs: run,
      startIndex: i,
      color: tabGroupColor(groupId),
      key: groupId,
    });
    i = j;
  }

  return segments;
}

/** Move a whole segment (group or single tab) to a new position. */
export function reorderTabSegments(
  tabs: Tab[],
  fromSegmentIndex: number,
  toSegmentIndex: number,
): string[] | null {
  const segments = segmentTabs(tabs);
  if (
    fromSegmentIndex < 0 ||
    toSegmentIndex < 0 ||
    fromSegmentIndex >= segments.length ||
    toSegmentIndex >= segments.length
  ) {
    return null;
  }
  if (fromSegmentIndex === toSegmentIndex) {
    return tabs.map((tab) => tab.id);
  }

  const nextSegments = segments.slice();
  const [moved] = nextSegments.splice(fromSegmentIndex, 1);
  nextSegments.splice(toSegmentIndex, 0, moved);

  return nextSegments.flatMap((segment) =>
    segment.kind === "group" ? segment.tabs.map((tab) => tab.id) : [segment.tab.id],
  );
}

function permutationOf<T extends GroupedTab>(tabs: T[], orderedIds: string[]): T[] | null {
  if (orderedIds.length !== tabs.length) return null;
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  if (orderedIds.some((id) => !byId.has(id))) return null;
  return orderedIds.map((id) => byId.get(id)!);
}

/** Push a tab that landed inside a group it cannot join back out of the run. */
function slideOutOfGroup<T extends GroupedTab>(
  tabs: T[],
  ordered: T[],
  movedIndex: number,
  groupId: string,
): T[] {
  let start = movedIndex;
  while (start > 0 && ordered[start - 1].groupId === groupId) start -= 1;
  let end = movedIndex;
  while (end < ordered.length - 1 && ordered[end + 1].groupId === groupId) {
    end += 1;
  }

  const moved = ordered[movedIndex];
  const fromLeft =
    tabs.findIndex((tab) => tab.id === moved.id) <
    tabs.findIndex((tab) => tab.id === ordered[start].id);

  const next = ordered.slice();
  next.splice(movedIndex, 1);
  next.splice(fromLeft ? end : start, 0, withGroup(moved, undefined));
  return next;
}

/** Reorder tabs, joining a drop in the middle of a group and leaving when dragged out. */
export function applyGroupedReorder<T extends GroupedTab>(
  tabs: T[],
  orderedIds: string[],
  movedId: string,
  projectOf?: TabProjectLookup,
): T[] | null {
  const ordered = permutationOf(tabs, orderedIds);
  if (!ordered) return null;

  const movedIndex = ordered.findIndex((tab) => tab.id === movedId);
  if (movedIndex < 0) return ordered;

  const moved = ordered[movedIndex];
  const prev = ordered[movedIndex - 1];
  const next = ordered[movedIndex + 1];
  const prevGroup = prev?.groupId;
  const nextGroup = next?.groupId;

  let groupId = moved.groupId;
  if (prevGroup && prevGroup === nextGroup) {
    // A drop inside a run joins it, unless the group belongs to another
    // project — then the tab slides past the group instead of splitting it.
    if (!canJoinTabGroup(tabs, movedId, prevGroup, projectOf)) {
      return slideOutOfGroup(tabs, ordered, movedIndex, prevGroup);
    }
    groupId = prevGroup;
  } else if (groupId && (prev?.groupId === groupId || next?.groupId === groupId)) {
    // Keep membership when sliding along the edge of the same group.
  } else {
    groupId = undefined;
  }

  return ordered.map((tab) => (tab.id === movedId ? withGroup(tab, groupId) : tab));
}

export function addTabToGroup<T extends GroupedTab>(
  tabs: T[],
  tabId: string,
  groupId: string,
  projectOf?: TabProjectLookup,
): T[] {
  const tab = tabs.find((entry) => entry.id === tabId);
  if (!tab) return tabs;
  if (!canJoinTabGroup(tabs, tabId, groupId, projectOf)) return tabs;
  const without = tabs.filter((entry) => entry.id !== tabId);
  const lastInGroup = without.reduce(
    (last, entry, index) => (entry.groupId === groupId ? index : last),
    -1,
  );
  const insertAt = lastInGroup >= 0 ? lastInGroup + 1 : without.length;
  const next = without.slice();
  next.splice(insertAt, 0, withGroup(tab, groupId));
  return next;
}

export function addTabsToNewGroup<T extends GroupedTab>(
  tabs: T[],
  tabIds: string[],
  groupId: string,
): T[] {
  const idSet = new Set(tabIds);
  const members = tabs.filter((tab) => idSet.has(tab.id)).map((tab) => withGroup(tab, groupId));
  if (members.length === 0) return tabs;
  const firstIndex = tabs.findIndex((tab) => idSet.has(tab.id));
  const rest = tabs.filter((tab) => !idSet.has(tab.id));
  rest.splice(Math.max(0, firstIndex), 0, ...members);
  return rest;
}

export function joinTabOnto<T extends GroupedTab>(
  tabs: T[],
  draggedId: string,
  targetId: string,
  createGroupId: () => string = newTabGroupId,
  projectOf?: TabProjectLookup,
): { tabs: T[]; groupId: string; created: boolean } | null {
  if (draggedId === targetId) return null;
  const dragged = tabs.find((tab) => tab.id === draggedId);
  const target = tabs.find((tab) => tab.id === targetId);
  if (!dragged || !target) return null;
  if (!canJoinTabOnto(tabs, draggedId, targetId, projectOf)) return null;

  const created = !target.groupId && !dragged.groupId;
  const groupId = target.groupId ?? dragged.groupId ?? createGroupId();

  const next = tabs.map((tab) => {
    if (tab.id === draggedId) return withGroup(tab, groupId);
    if (!target.groupId && tab.id === targetId) return withGroup(tab, groupId);
    return tab;
  });

  let dest = next.findIndex((tab) => tab.id === targetId);
  while (
    dest + 1 < next.length &&
    next[dest + 1].groupId === groupId &&
    next[dest + 1].id !== draggedId
  ) {
    dest += 1;
  }

  const from = next.findIndex((tab) => tab.id === draggedId);
  const [item] = next.splice(from, 1);
  if (from < dest) dest -= 1;
  next.splice(dest + 1, 0, item);
  return { tabs: next, groupId, created };
}

export function ungroupTabs<T extends GroupedTab>(tabs: T[], groupId: string): T[] {
  return tabs.map((tab) => (tab.groupId === groupId ? withGroup(tab, undefined) : tab));
}

export function removeTabFromGroup<T extends GroupedTab>(tabs: T[], tabId: string): T[] {
  return tabs.map((tab) => (tab.id === tabId ? withGroup(tab, undefined) : tab));
}

/** New tab inherits the active tab's group and sits beside it. */
export function insertTabBesideActive<T extends GroupedTab>(
  tabs: T[],
  tab: T,
  activeId: string | undefined,
  projectOf?: TabProjectLookup,
): T[] {
  if (!activeId) return [...tabs, tab];
  const activeIndex = tabs.findIndex((entry) => entry.id === activeId);
  if (activeIndex < 0) return [...tabs, tab];
  const active = tabs[activeIndex];
  const inherits =
    !!active.groupId && canJoinTabGroup([...tabs, tab], tab.id, active.groupId, projectOf);
  const incoming = inherits ? withGroup(tab, active.groupId) : tab;
  const next = tabs.slice();
  next.splice(activeIndex + 1, 0, incoming);
  return next;
}

export function insertTabInGroup<T extends GroupedTab>(tabs: T[], tab: T, groupId: string): T[] {
  const without = tabs.filter((entry) => entry.id !== tab.id);
  return addTabToGroup([...without, tab], tab.id, groupId);
}

const COLLAPSED_KEY = "bycoda:tab-groups:collapsed";

export function loadCollapsedTabGroups(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

export function saveCollapsedTabGroups(collapsed: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* ignore quota errors */
  }
}

export { replaceGroupInTabOrder } from "./workspaceTabGroups";
