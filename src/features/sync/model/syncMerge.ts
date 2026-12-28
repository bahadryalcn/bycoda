import { canonicalJson } from "./canonicalJson";
import { mergeIdOrder } from "./syncOrder";
import { currentProjectId } from "./syncProjectId";
import type { SyncRailLayoutValue, SyncRecordValue, SyncTable } from "./syncProtocol";

type Fields = Readonly<Record<string, unknown>>;
type Prefer = "mine" | "theirs";

/** Tables that hold a look, and the fields that only name what it belongs to. */
const LOOK_IDENTITY: Partial<Record<SyncTable, readonly string[]>> = {
  appearance: ["projectId"],
  projectKind: ["projectId"],
  sessionAppearance: ["hostEnvironmentId", "sessionId"],
};

/**
 * Fields that only make sense together: the one color of a project or group, stored as a palette
 * index or as a custom value, and the root of a workspace.
 */
const FIELD_UNITS = [
  ["colorIndex", "customColor"],
  ["rootProjectId", "includesRoot", "sourceMachineId"],
];

/** The fields that builds of this version write. Any other field belongs to a newer one. */
const OWNED_FIELDS: Record<SyncTable, readonly string[]> = {
  project: ["id", "createdAt"],
  projectPath: ["projectId", "path", "archived", "hostEnvironmentId", "machineId"],
  group: [
    "id",
    "name",
    "collapsed",
    "colorIndex",
    "customColor",
    "mascot",
    "kind",
    "workspaceFile",
    "workspaceFolders",
    "memberOrder",
    "lockable",
  ],
  assignment: ["projectId", "groupId"],
  railLayout: ["order", "pinned"],
  groupOrder: ["order"],
  workspaceLayout: [
    "rootProjectId",
    "includesRoot",
    "sourceMachineId",
    "groupId",
    "projectId",
    "sameAs",
    "derivedId",
  ],
  lock: ["record"],
  appearance: ["label", "workspaceLabel", "colorIndex", "customColor", "mascot"],
  hiddenGroup: ["groupId", "hidden"],
  projectKind: ["kind"],
  sessionAppearance: ["color", "tag", "icon", "background"],
};

export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

/** The side that changed since `base` wins; `prefer` decides only when both changed. */
function pickChanged<T>(base: unknown, mine: T, theirs: T, prefer: Prefer): T {
  if (sameValue(mine, base)) return theirs;
  if (sameValue(theirs, base)) return mine;
  return prefer === "mine" ? mine : theirs;
}

function fieldsOf(value: unknown, without: readonly string[] = []): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([key, field]) => field !== undefined && !without.includes(key)),
  );
}

function mergeFields(base: Fields, mine: Fields, theirs: Fields, prefer: Prefer): Fields {
  const pick = (source: Fields, unit: readonly string[]): Fields =>
    Object.fromEntries(unit.flatMap((key) => (key in source ? [[key, source[key]]] : [])));
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  const single = [...keys].filter((key) => !FIELD_UNITS.some((unit) => unit.includes(key)));
  return Object.assign(
    {},
    ...[...single.map((key) => [key]), ...FIELD_UNITS].map((unit) =>
      pickChanged(pick(base, unit), pick(mine, unit), pick(theirs, unit), prefer),
    ),
  ) as Fields;
}

function idList(value: unknown, field: string): string[] {
  const list = (value as Fields | null | undefined)?.[field];
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
}

function mergeOrder(base: unknown, mine: unknown, theirs: unknown, prefer: Prefer): string[] {
  const own = idList(mine, "order");
  const host = idList(theirs, "order");
  const chosen = pickChanged(idList(base, "order"), own, host, prefer);
  return chosen === own && !sameValue(host, idList(base, "order"))
    ? mergeIdOrder(host, own, new Set(own))
    : chosen;
}

/** Each pin on its own, so there is never a conflict: only one side can have changed it. */
function mergePins(base: unknown, mine: unknown, theirs: unknown): string[] {
  if (sameValue(idList(base, "pinned"), idList(theirs, "pinned"))) return idList(mine, "pinned");
  const was = new Set(idList(base, "pinned"));
  const own = new Set(idList(mine, "pinned"));
  const host = new Set(idList(theirs, "pinned"));
  return [...new Set([...host, ...own])].filter((id) =>
    own.has(id) === was.has(id) ? host.has(id) : own.has(id),
  );
}

/** A rail layout with every project under the id this build uses. Older ones may hold long ids. */
export function readRailLayout(value: unknown): Fields & SyncRailLayoutValue {
  const ids = (field: string) => [...new Set(idList(value, field).map(currentProjectId))];
  return { ...fieldsOf(value), order: ids("order"), pinned: ids("pinned") };
}

function mergeRailLayouts(
  baseValue: unknown,
  mineValue: unknown,
  theirsValue: unknown,
  prefer: Prefer,
): SyncRecordValue {
  const base = readRailLayout(baseValue);
  const mine = readRailLayout(mineValue);
  const theirs = readRailLayout(theirsValue);
  const merged = {
    ...mergeFields(base, mine, theirs, prefer),
    order: mergeOrder(base, mine, theirs, prefer),
    pinned: mergePins(base, mine, theirs),
  };
  // Shorter ids alone are no change: an older desktop would write its long ones back each time.
  return theirsValue && sameValue(merged, theirs) ? (theirsValue as SyncRecordValue) : merged;
}

/** Three-way merge of one record: `base` is the last value both sides had, if any. */
export function mergeRecordValue(
  table: SyncTable,
  base: unknown,
  mine: unknown,
  theirs: unknown,
  prefer: Prefer,
): SyncRecordValue | null {
  const identity = LOOK_IDENTITY[table];
  if (identity) {
    const look = mergeFields(
      fieldsOf(base, identity),
      fieldsOf(mine, identity),
      fieldsOf(theirs, identity),
      prefer,
    );
    if (Object.keys(look).length === 0) return null;
    const named = { ...fieldsOf(mine), ...fieldsOf(theirs) };
    const names = identity.flatMap((key) => (key in named ? [[key, named[key]]] : []));
    return { ...Object.fromEntries(names), ...look } as SyncRecordValue;
  }
  if (table === "railLayout") return mergeRailLayouts(base, mine, theirs, prefer);
  if (table === "groupOrder")
    return {
      ...mergeFields(fieldsOf(base), fieldsOf(mine), fieldsOf(theirs), prefer),
      order: mergeOrder(base, mine, theirs, prefer),
    };
  if (table === "lock") {
    // Older builds may leave a plain tombstone; both mean "no password".
    const lock = (value: unknown) => ({ record: null, ...fieldsOf(value) });
    return mergeFields(lock(base), lock(mine), lock(theirs), prefer) as SyncRecordValue;
  }
  if (mine && theirs)
    return mergeFields(fieldsOf(base), fieldsOf(mine), fieldsOf(theirs), prefer) as SyncRecordValue;
  return pickChanged(base, mine, theirs, prefer) as SyncRecordValue | null;
}

/** What a build keeps of a record it read, in the form in which it would send it again. */
export type RecordReader = (value: unknown) => object;

/**
 * `value`, set on this computer, on top of `known`, the last record the Host had. What this build
 * did not take from that record (`read`) was not removed here: a newer build's field, or a value
 * this build cannot show, stays as it is.
 */
export function editRecord(
  table: SyncTable,
  known: unknown,
  value: SyncRecordValue | null,
  read: RecordReader = (record) =>
    Object.fromEntries(
      Object.entries(fieldsOf(record)).filter(([key]) => OWNED_FIELDS[table].includes(key)),
    ),
): SyncRecordValue | null {
  if (!known || (!value && !LOOK_IDENTITY[table])) return value;
  return mergeRecordValue(table, read(known), value, known, "mine");
}

/**
 * Joins this computer's value with the Host's `theirs`. `shared` is the state both sides raced over:
 * the change the Host refused, or what was set here before the two ever met. Where it conflicts with
 * the Host's value, the Host's wins. What the owner changed after it (`mine`) is newer and stays.
 */
export function rebaseValue(
  table: SyncTable,
  values: { base: unknown; shared?: unknown; mine: unknown; theirs: unknown },
): SyncRecordValue | null {
  const { base, shared, mine, theirs } = values;
  if (shared === undefined) return mergeRecordValue(table, base, mine, theirs, "mine");
  const settled = mergeRecordValue(table, base, shared, theirs, "theirs");
  return mergeRecordValue(table, shared, mine, settled, "mine");
}
