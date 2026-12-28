import { readSavedHiddenGroupIds } from "../../group-lock/public/hiddenGroups";
import { computeLockSnapshot } from "../../group-lock/public/lockState";
import type { Protection } from "../../group-lock/public/protection";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupsReadable,
} from "../../projects/public/projectGroups";
import { currentLockRecord } from "./syncLock";
import { sameValue } from "./syncMerge";
import { localProjectIdsByPath } from "./syncProjects";
import {
  derivedIds,
  knownRecords,
  newestRecords,
  recordProtection,
  withRecords,
  type RecordView,
} from "./syncProtection";
import type { SyncOp, SyncRecordValue, SyncTable } from "./syncProtocol";

/**
 * The one privacy rule for sending: another computer may read the Host after any push, so nothing
 * goes there while the Host would not protect it as this computer does, and nothing is taken away
 * there that still protects something. Both sides ask the same function (`protectionOf`): what is
 * protected here, and what the Host's records protect once it accepts a change.
 */

/** Records another computer reads first: a group before its filings, a project after both. */
const RANK: Partial<Record<SyncTable, number>> = {
  hiddenGroup: 0,
  lock: 0,
  group: 1,
  assignment: 2,
  workspaceLayout: 3,
};

/** Fields that name other groups and projects. A project's id holds its folder path. */
const ID_LISTS = ["order", "pinned", "memberOrder"] as const;

type Fields = Record<string, unknown>;

/** Whether a change hides a group or sets the password that locks groups. */
function protects(op: SyncOp): boolean {
  if (op.table === "hiddenGroup") return op.value !== null;
  return op.table === "lock" && !!(op.value as { record?: unknown } | null)?.record;
}

/** The changes the Host may hold now, in the order in which to send them. */
export function sendableChanges(machineId: string, ops: readonly SyncOp[]): SyncOp[] {
  const here = protectedHere();
  // Unknown protection cannot be confirmed.
  if (!here) return ops.filter(protects);
  const rule = privacyRule(machineId, here);
  const rank = (op: SyncOp) => RANK[op.table] ?? 4;
  const allowed = [...ops]
    .sort((a, b) => rank(a) - rank(b))
    .filter((op) => protects(op) || rule.allows(op));
  const open = allowed.flatMap((op) => rule.withoutHeldIds(op) ?? []);
  // A list that must leave ids out waits: what they name may be confirmed by then.
  const unchanged = new Set(allowed);
  const whole = open.filter((op) => unchanged.has(op));
  return whole.length > 0 ? whole : open;
}

/** What is protected here, also while the owner has it open. Undefined when that cannot be read. */
function protectedHere() {
  const hidden = readSavedHiddenGroupIds();
  const password = currentLockRecord();
  if (!hidden || password === undefined || !projectGroupsReadable()) return undefined;
  const groups = loadProjectGroups();
  const assignments = loadProjectGroupAssignments(groups);
  const lock = computeLockSnapshot({
    groups,
    assignments,
    hasPassword: password !== null,
    unlocked: new Set(),
    hiddenGroupIds: new Set(hidden),
  });
  return lock;
}

function privacyRule(machineId: string, here: NonNullable<ReturnType<typeof protectedHere>>) {
  const known = knownRecords(machineId);
  const there = recordProtection(known);
  // Also what the Host's records say of projects that are not on this rail.
  const newestView = newestRecords(machineId);
  const newest = recordProtection(newestView);
  const projectIds = localProjectIdsByPath();
  const derived = derivedIds(newestView);
  const hereIds = new Set(
    [...here.lockedProjectKeys].flatMap((key) =>
      projectIds[key] && !derived.has(projectIds[key]) ? [projectIds[key]] : [],
    ),
  );
  const groupHeld = (id: unknown) =>
    typeof id === "string" && (here.lockedGroupIds.has(id) || newest.groupIds.has(id));
  const projectHeld = (id: unknown) =>
    typeof id === "string" && (hereIds.has(id) || newest.names.has(id));

  /** What the Host protects now that is protected here as well. */
  const kept = {
    groupIds: [...there.groupIds].filter(groupHeld),
    names: [...there.names].filter(projectHeld),
  };
  /** Ids whose filing can change what protects something else. */
  const linked = new Set<unknown>();
  for (const view of [known, newestView])
    for (const id of view.ids("workspaceLayout")) {
      const { rootProjectId, projectId, sameAs } = view.value("workspaceLayout", id) ?? {};
      for (const linkedId of [rootProjectId, projectId, sameAs]) linked.add(linkedId);
    }

  /** Older desktops see where a project belongs only by its filing, so that arrives first. */
  const filingWaits = (id: string) =>
    !!newestView.value("assignment", id) &&
    !sameValue(newestView.value("assignment", id), known.value("assignment", id));

  /** Whether the Host protects everything that `op` names, and what it did before, after `op`. */
  function safe(op: SyncOp, after: Protection): boolean {
    const value = op.value as Fields | null;
    const groupSafe = (id: unknown) => !groupHeld(id) || after.groupIds.has(id as string);
    const projectSafe = (id: unknown) => !projectHeld(id) || after.names.has(id as string);
    if (value && op.table === "group" && !groupSafe(op.id)) return false;
    if (value && op.table === "assignment" && !(projectSafe(op.id) && groupSafe(value.groupId)))
      return false;
    if (value && op.table === "workspaceLayout") {
      const { projectId, sameAs, rootProjectId, groupId = op.id } = value;
      if (sameAs ? !projectSafe(projectId) || !projectSafe(sameAs) : !projectSafe(rootProjectId))
        return false;
      if (!sameAs && !groupSafe(groupId)) return false;
    }
    return (
      kept.groupIds.every((id) => after.groupIds.has(id)) &&
      kept.names.every((id) => after.names.has(id))
    );
  }

  /** The Host once it accepted every change so far that takes protection from anything. */
  let reduced: RecordView = known;
  let reducedThere = there;

  function allows(op: SyncOp): boolean {
    const { table, id } = op;
    const value = op.value as Fields | null;
    switch (table) {
      case "project":
      case "projectPath":
      case "appearance":
      case "projectKind":
        return !value || !projectHeld(id) || (there.names.has(id) && !filingWaits(id));
      case "assignment":
        // Older desktops show a project whose group is missing without any protection.
        if (value && groupHeld(value.groupId) && !known.value("group", value.groupId as string))
          return false;
        if (!projectHeld(id) && !there.names.has(id) && !linked.has(id)) return true;
        break;
      case "hiddenGroup":
      case "lock":
      case "group":
      case "workspaceLayout":
        break;
      // Holds opaque ids and a look; the session itself never comes from sync.
      case "sessionAppearance":
      case "railLayout":
      case "groupOrder":
        return true;
    }
    if (!safe(op, recordProtection(withRecords(known, [op])))) return false;
    const next = withRecords(reduced, [op]);
    const after = recordProtection(next);
    // Changes that are safe one by one may together leave something open.
    if (reduced !== known && !safe(op, after)) return false;
    if (
      [...reducedThere.groupIds].some((item) => !after.groupIds.has(item)) ||
      [...reducedThere.names].some((item) => !after.names.has(item))
    ) {
      reduced = next;
      reducedThere = after;
    }
    return true;
  }

  /** `op` without ids of what the Host must not hold yet; nothing when it then changes nothing. */
  function withoutHeldIds(op: SyncOp): SyncOp | undefined {
    if (!op.value || (here.lockedGroupIds.size === 0 && newest.groupIds.size === 0)) return op;
    const value = op.value as Fields;
    const before = known.value(op.table, op.id);
    const held = (id: unknown) => {
      if (typeof id !== "string") return false;
      const groupId = id.startsWith("group:") ? id.slice("group:".length) : id;
      // The id of a group that the Host already holds tells nothing.
      if (groupHeld(groupId)) return !known.value("group", groupId);
      return here.lockedProjectKeys.has(id) || (projectHeld(id) && !there.names.has(id));
    };
    const lists = ID_LISTS.flatMap((field) => {
      const ids = value[field];
      if (!Array.isArray(ids)) return [];
      const listed = new Set(Array.isArray(before?.[field]) ? (before[field] as unknown[]) : []);
      return [[field, ids.filter((id) => listed.has(id) || !held(id))] as const];
    });
    if (lists.every(([field, ids]) => ids.length === (value[field] as unknown[]).length)) return op;
    const open = { ...value, ...Object.fromEntries(lists) } as SyncRecordValue;
    return sameValue(open, before) ? undefined : { ...op, value: open };
  }

  return { allows, withoutHeldIds };
}
