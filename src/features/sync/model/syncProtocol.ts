/**
 * Wire types for library sync between this desktop and a paired machine's
 * host. Shared by `host/sync/sync.ts` (the authoritative store) and every
 * `src/features/sync/model/*` client module. A table's `value` shape is
 * opaque here on purpose: each table's own module (syncProjects,
 * syncGroups, syncLock) validates its own fields before trusting them.
 */
export const SYNC_TABLES = [
  "project",
  "projectPath",
  "group",
  "assignment",
  "railLayout",
  "groupOrder",
  "workspaceLayout",
  "lock",
  "appearance",
  "hiddenGroup",
  "projectKind",
  "sessionAppearance",
] as const;

export type SyncTable = (typeof SYNC_TABLES)[number];

/**
 * Longest record id a Host accepts. Desktops shorten longer ids (`syncProjectId.ts`). The Host must
 * keep refusing them: an older desktop sends a long folder path as it is, and storing that would
 * give one folder two records.
 */
export const SYNC_MAX_ID_LENGTH = 200;

/** Tables every sync-capable Host supported before capability negotiation (`tables` / `workspaceLayout`). */
export const LEGACY_SYNC_TABLES: ReadonlySet<SyncTable> = new Set([
  "project",
  "projectPath",
  "group",
  "assignment",
  "railLayout",
  "groupOrder",
  "lock",
  "appearance",
]);

export type SyncProjectValue = { id: string; createdAt: number };
/** Stored under its `projectId`: one record per folder, whoever pushes it. */
export type SyncProjectPathValue = {
  projectId: string;
  path: string;
  /** Whether the machine that holds the folder has it archived. */
  archived: boolean;
  /** The host running on the folder's machine, through which it can be opened remotely. */
  hostEnvironmentId?: string;
  /** Only for a desktop without a host of its own. */
  machineId?: string;
};
export type SyncGroupValue = {
  id: string;
  name: string;
  /** Per-machine UI state; never sent, only tolerated from older clients. */
  collapsed?: boolean;
  colorIndex?: number;
  customColor?: string;
  mascot?: string;
  kind?: "personal" | "work";
  workspaceFile?: string;
  workspaceFolders?: string[];
  memberOrder?: string[];
  lockable?: boolean;
};
export type SyncAssignmentValue = { projectId: string; groupId: string };
/**
 * Stored under the group's id by the computer that linked it first. Any other computer that links
 * the group to its own folder keeps its link under an id of its own, with the `groupId`.
 */
export type SyncWorkspaceLayoutValue = {
  rootProjectId: string;
  includesRoot: boolean;
  sourceMachineId?: string;
  groupId?: string;
};
/**
 * Also in the layout table, where older builds skip ids they do not know: two project ids name one
 * folder, by another path to it or since a rename. The filing of `derivedId`, one of the two, is a
 * copy or a leftover and says nothing by itself.
 */
export type SyncSameFolderValue = {
  projectId: string;
  sameAs: string;
  derivedId?: string;
  sourceMachineId: string;
};
export type SyncRailLayoutValue = { order: string[]; pinned: string[] };
export type SyncGroupOrderValue = { order: string[] };
export type SyncLockValue = { record: unknown | null };
/** A project's rail look. The logo is a local image file and stays per-machine. */
export type SyncAppearanceValue = {
  projectId: string;
  label?: string;
  workspaceLabel?: string;
  colorIndex?: number;
  customColor?: string;
  mascot?: string;
};
/** Permanent hidden-group state for one group id. Temporary restores stay local. */
export type SyncHiddenGroupValue = {
  groupId: string;
  hidden: true;
};
/** A project's own Work/Personal tag, separate from `appearance` so older desktops cannot strip it. */
export type SyncProjectKindValue = {
  projectId: string;
  kind: "personal" | "work";
};
/** A session's synced appearance presets, keyed by owning Host and session id. Local logo/chat images never sync. */
export type SyncSessionAppearanceValue = {
  hostEnvironmentId: string;
  sessionId: string;
  color?: number | string;
  tag?: "personal" | "work";
  icon?: string;
  background?: { color: string; opacity: number };
};

export type SyncRecordValue =
  | SyncProjectValue
  | SyncProjectPathValue
  | SyncGroupValue
  | SyncAssignmentValue
  | SyncRailLayoutValue
  | SyncGroupOrderValue
  | SyncWorkspaceLayoutValue
  | SyncSameFolderValue
  | SyncLockValue
  | SyncAppearanceValue
  | SyncHiddenGroupValue
  | SyncProjectKindValue
  | SyncSessionAppearanceValue;

/** One row in the host's sync store. `value === null` is a tombstone: the
 * record existed at an earlier revision and was deleted. */
export type SyncRecord = {
  table: SyncTable;
  id: string;
  rev: number;
  value: SyncRecordValue | null;
};

/** A pending local change, sent to `sync.push`. `baseRev` is the revision
 * this device last saw for this exact record (0 for one it has never seen),
 * so the host can tell a stale edit from a fresh one. */
export type SyncOp = {
  table: SyncTable;
  id: string;
  baseRev: number;
  value: SyncRecordValue | null;
};

export const SYNC_PUSH_BATCH_BYTES = 1024 * 1024;

/** Most ops one `sync.push` may carry; the host rejects larger pushes before its transaction. */
export const SYNC_PUSH_MAX_OPS = 100;

/** Batches leave room for the RPC envelope under the host's 4 MiB limit. */
export function syncPushBatches(ops: readonly SyncOp[]): {
  batches: SyncOp[][];
  invalid: SyncOp[];
} {
  const batches: SyncOp[][] = [];
  const invalid: SyncOp[] = [];
  let batch: SyncOp[] = [];
  let bytes = 256;
  const encoder = new TextEncoder();
  for (const op of ops) {
    const size = encoder.encode(JSON.stringify(op)).byteLength + 1;
    if (size + 256 > SYNC_PUSH_BATCH_BYTES) {
      invalid.push(op);
      continue;
    }
    if (
      batch.length &&
      (bytes + size > SYNC_PUSH_BATCH_BYTES || batch.length >= SYNC_PUSH_MAX_OPS)
    ) {
      batches.push(batch);
      batch = [];
      bytes = 256;
    }
    batch.push(op);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return { batches, invalid };
}

export type SyncPullResult = {
  /** Names the Host's history; revisions of another one mean nothing here. Absent on older Hosts. */
  environmentId?: string;
  workspaceLayout?: boolean;
  /** Sync tables this Host accepts; absent on older Hosts. */
  tables?: SyncTable[];
  rev: number;
  records: SyncRecord[];
  more?: boolean;
  /** Fixed end of a paginated pass. Writes beyond this are read next cycle. */
  untilRev?: number;
};
export type SyncPushResult = {
  rev: number;
  applied: { table: SyncTable; id: string; rev: number }[];
  rejected: { table: SyncTable; id: string; current: SyncRecord }[];
  invalid?: { table: string; id: string; error: string }[];
};

function isSyncTable(value: unknown): value is SyncTable {
  return typeof value === "string" && (SYNC_TABLES as readonly string[]).includes(value);
}

/** A record read back from the host, or `null` when it is malformed. The
 * value's own shape is not re-validated here; each table's module does
 * that against the fields it actually reads. */
export function parseSyncRecord(value: unknown): SyncRecord | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<SyncRecord>;
  if (!isSyncTable(raw.table)) return null;
  if (typeof raw.id !== "string" || !raw.id) return null;
  if (!Number.isInteger(raw.rev)) return null;
  if (raw.value !== null && (typeof raw.value !== "object" || Array.isArray(raw.value)))
    return null;
  return {
    table: raw.table,
    id: raw.id,
    rev: raw.rev as number,
    value: raw.value ?? null,
  };
}
