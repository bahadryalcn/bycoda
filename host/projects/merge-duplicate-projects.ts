import { createHash } from "node:crypto";
import { realpath } from "node:fs";
import { promisify } from "node:util";
import type { SQLInputValue } from "node:sqlite";
import { mergeLayouts } from "../../src/shared/model/sessionLayout";
import {
  folderSpelling,
  selectCanonicalProject,
  workFolderKey,
} from "../domains/projects/work-visibility";
import { decode } from "../session-folders/storage";
import { PROJECTLESS_SCOPE } from "../sessions/projectless-scope";
import type { StoreDatabase } from "../store-db";
import {
  rewriteProjectIds,
  rewriteProjectScope,
  type ProjectMoves,
  type ProjectRewrite,
} from "./project-id-rewrite";
import { PROJECT_REFERENCES, type ProjectColumns } from "./project-references";

type MergeStore = {
  db: StoreDatabase;
  transaction<T>(work: () => Promise<T>): Promise<T>;
};
type Row = Record<string, SQLInputValue>;
type ProjectRow = { id: string; cwd: string; name: string };

/**
 * `project_merges` keeps the row of every project that was merged into another one, so its id
 * keeps resolving. `project_merge_records` holds everything a merge changes. Applied from the last
 * record to the first, without `projects_folder` and the triggers, it restores every byte:
 * - `moved`: the cell `column_name` of the row now under `row_key` held `before`; without one it
 *   was `alias_id` itself. Records of one row that share both keys are one update, because the
 *   cell can be part of the key: `old_key` is the primary key before, `row_key` after.
 * - `field`: the same for `$.projectId` inside the JSON of a cell too large to keep twice.
 * - `removed`: the row is gone; `before` is all of it as JSON.
 * - `added`: the row is new.
 * - `kept`: nothing changed. The surviving project has its own record under this unique key.
 * `alias_id` is the project the cell named, or null when it named several.
 */
export const PROJECT_MERGE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS project_merges (
    alias_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, cwd TEXT NOT NULL, name TEXT NOT NULL,
    opened INTEGER NOT NULL, merged_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_merge_records (
    id INTEGER PRIMARY KEY, merged_at INTEGER NOT NULL, alias_id TEXT, table_name TEXT NOT NULL,
    old_key TEXT NOT NULL, row_key TEXT NOT NULL, column_name TEXT NOT NULL, kind TEXT NOT NULL,
    before TEXT
  );`;

/** `workFolderKey` in SQL, without case folding outside ASCII: it never rejects what that allows. */
const path = String.raw`(CASE WHEN cwd GLOB '\\[?]\[A-Za-z]:[\/]*' OR cwd GLOB '//[?]/[A-Za-z]:[\/]*'
  THEN substr(cwd,5) ELSE cwd END)`;
const trimmed = (text: string) => `coalesce(nullif(rtrim(${text},'/'),''),'/')`;
const FOLDER_KEY = String.raw`CASE
  WHEN ${path} GLOB '[A-Za-z]:' OR ${path} GLOB '[A-Za-z]:[\/]*' OR substr(cwd,1,2) IN ('//','\\')
  THEN lower(${trimmed(String.raw`replace(${path},'\','/')`)}) ELSE ${trimmed(path)} END`;

/** Refuses a second row for a folder. `apart` are rows that stay beside one with the same key:
 * folders that differ in case only, where the file system keeps them apart or cannot be asked. */
const folderIndex = (apart: readonly string[]) =>
  `CREATE UNIQUE INDEX projects_folder ON projects (${FOLDER_KEY})${
    apart.length
      ? ` WHERE id NOT IN (${apart.map((id) => `'${id.replaceAll("'", "''")}'`).join(",")})`
      : ""
  }`;

/** Their inserts report work that a person or a provider did; a changed project id is neither.
 * `session_state_update` would copy the older `sessions` columns over newer checkpoints. */
const REPORTING =
  /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(?:task_history|assistant_observation_events|automation_event_outbox)\b/i;

/** An unreachable drive may not hold up the start; its projects then merge by spelling only. */
const REAL_PATH_DEADLINE_MS = 2_000;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const isConstraint = (error: unknown) =>
  (Number((error as { errcode?: unknown } | null)?.errcode) & 0xff) === 19;

/** Ids of merged projects, the project each one is today and the folder spelling each one had. */
export async function loadProjectMoves(db: StoreDatabase) {
  const rows = await db
    .prepare("SELECT alias_id, project_id, cwd FROM project_merges ORDER BY rowid")
    .all();
  return new Map(
    rows.map((row) => [
      String(row.alias_id),
      { to: String(row.project_id), folder: String(row.cwd) },
    ]),
  );
}

/** The folder each project really is, for those that can be reached in time. */
async function realFolders(rows: readonly ProjectRow[]): Promise<ReadonlyMap<string, string>> {
  const resolve = promisify(realpath.native);
  const found = new Map<string, string>();
  const queue = [...rows];
  let expired = false;
  // Two at a time: a dead share blocks its worker thread, and the others keep serving.
  const work = async () => {
    for (let row = queue.shift(); row && !expired; row = queue.shift()) {
      const path = await resolve(row.cwd).catch(() => undefined);
      if (path && !expired) found.set(row.id, folderSpelling(path));
    }
  };
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all([work(), work()]),
    new Promise<void>((done) => {
      timer = setTimeout(done, REAL_PATH_DEADLINE_MS);
    }),
  ]);
  clearTimeout(timer);
  expired = true;
  return found;
}

/**
 * Rows of one folder, spelled differently or reached through a link, with the one that stays.
 * Names that differ in case only are proof of nothing: both rows stay until the file system says
 * that they are one folder.
 */
async function duplicates(db: StoreDatabase, rows: readonly ProjectRow[]) {
  if (rows.length < 2) return [];
  const real = await realFolders(rows);
  const folders = new Map<string, ProjectRow[]>();
  for (const row of rows) {
    const path = real.get(row.id);
    const keys = [`name:${folderSpelling(row.cwd)}`, ...(path ? [`real:${path}`] : [])];
    const group = [...new Set(keys.flatMap((key) => folders.get(key) ?? [])), row];
    // A row can join two groups that had nothing in common until now.
    for (const [key, members] of folders)
      if (members.some((member) => group.includes(member))) folders.set(key, group);
    for (const key of keys) folders.set(key, group);
  }
  const groups = [...new Set(folders.values())].filter((group) => group.length > 1);
  if (!groups.length) return [];
  const sessions = new Map(
    (await db.prepare("SELECT project_id, COUNT(*) AS n FROM session_state GROUP BY 1").all()).map(
      (row) => [String(row.project_id), Number(row.n)],
    ),
  );
  const count = (row: ProjectRow) => sessions.get(row.id) ?? 0;
  return groups.map((group) => {
    // The project with the most conversations stays, so the fewest records change their owner.
    const most = Math.max(...group.map(count));
    const survivor = selectCanonicalProject(group.filter((row) => count(row) === most));
    return { survivor, merged: group.filter((row) => row !== survivor) };
  });
}

/**
 * Leaves one registered project per folder. Rows of the same folder (`G:\\x`, `G:/x`, a junction
 * to it) become one project, together with every record that names them, in a single
 * transaction: a crash or a failure leaves everything as it was, and the next start tries again.
 * Returns whether projects were merged.
 */
export async function mergeDuplicateProjects(store: MergeStore, now = Date.now()) {
  const { db } = store;
  const rows = (await db
    .prepare("SELECT id, cwd, name FROM projects WHERE id<>? ORDER BY rowid")
    .all(PROJECTLESS_SCOPE.id)) as unknown as ProjectRow[];
  const groups = await duplicates(db, rows);
  const gone = new Set(groups.flatMap(({ merged }) => merged));
  const folders = new Set<string>();
  const apart = rows.filter((row) => {
    const key = workFolderKey(row.cwd);
    return !gone.has(row) && folders.size === folders.add(key).size;
  });
  const index = folderIndex(apart.map(({ id }) => id));
  const current = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='projects_folder'")
    .get();
  if (!groups.length && current?.sql === index) return false;
  await store.transaction(async () => {
    if (groups.length) await merge(db, groups, now);
    await db.exec("DROP INDEX IF EXISTS projects_folder");
    await db.exec(index);
  });
  return groups.length > 0;
}

type MergeRecord = {
  aliases: ReadonlySet<string>;
  table: string;
  /** Primary key before and, where the id is part of it, after. */
  key: Row;
  now?: Row;
  column: string;
  kind: "moved" | "field" | "removed" | "added" | "kept";
  before?: SQLInputValue;
};
type Recorder = (entry: MergeRecord) => Promise<unknown>;

async function merge(
  db: StoreDatabase,
  groups: Awaited<ReturnType<typeof duplicates>>,
  now: number,
): Promise<void> {
  const moves: ProjectMoves = new Map(
    groups.flatMap(({ survivor, merged }) =>
      merged.map((row) => [row.id, { to: survivor.id, cwd: { from: row.cwd, to: survivor.cwd } }]),
    ),
  );
  const record: Recorder = (entry) =>
    db
      .prepare(
        "INSERT INTO project_merge_records(merged_at,alias_id,table_name,old_key,row_key,column_name,kind,before) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        now,
        entry.aliases.size === 1 ? [...entry.aliases][0]! : null,
        entry.table,
        JSON.stringify(entry.key),
        JSON.stringify(entry.now ?? entry.key),
        entry.column,
        entry.kind,
        entry.before ?? null,
      );

  for (const { survivor, merged } of groups)
    for (const row of merged) {
      const opened = await db
        .prepare("SELECT 1 FROM opened_projects WHERE project_id=?")
        .get(row.id);
      const change = { aliases: new Set([row.id]), table: "project_merges" };
      for (const { alias_id } of await db
        .prepare("SELECT alias_id FROM project_merges WHERE project_id=? ORDER BY rowid")
        .all(row.id))
        await record({ ...change, key: { alias_id }, column: "project_id", kind: "moved" });
      await db
        .prepare("UPDATE project_merges SET project_id=? WHERE project_id=?")
        .run(survivor.id, row.id);
      await record({ ...change, key: { alias_id: row.id }, column: "*", kind: "added" });
      await db
        .prepare("INSERT INTO project_merges VALUES (?,?,?,?,?,?)")
        .run(row.id, survivor.id, row.cwd, row.name, opened ? 1 : 0, now);
    }

  const triggers = (
    await db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger'").all()
  ).filter((row) => row.name === "session_state_update" || REPORTING.test(String(row.sql)));
  for (const trigger of triggers) await db.exec(`DROP TRIGGER ${quote(String(trigger.name))}`);

  for (const [alias, { to }] of moves) {
    const ids = await db.prepare("SELECT id FROM sessions WHERE project_id=?").all(alias);
    for (const { id } of ids) await moveSession(db, id as string, alias, to, record);
  }

  const tables = new Set(
    (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).map((row) =>
      String(row.name),
    ),
  );
  for (const [table, columns] of Object.entries(PROJECT_REFERENCES))
    if (tables.has(table)) await sweep(db, table, columns, moves, record);
  await rekeyVoiceWork(db, moves, record);

  for (const [alias] of moves) {
    const before = await db.prepare("SELECT rowid AS rowid, * FROM projects WHERE id=?").get(alias);
    await record({
      aliases: new Set([alias]),
      table: "projects",
      key: { id: alias },
      column: "*",
      kind: "removed",
      before: JSON.stringify(before),
    });
    await db.prepare("DELETE FROM projects WHERE id=?").run(alias);
  }
  for (const trigger of triggers) await db.exec(String(trigger.sql));
}

/** SQLite edits the one field inside the stored snapshot, so no transcript is parsed or rebuilt. */
async function moveSession(
  db: StoreDatabase,
  id: string,
  alias: string,
  to: string,
  record: Recorder,
): Promise<void> {
  const change = { aliases: new Set([alias]), table: "sessions", key: { id } };
  await db.prepare("UPDATE sessions SET project_id=? WHERE id=?").run(to, id);
  await record({ ...change, column: "project_id", kind: "moved" });
  for (const column of ["snapshot", "summary"]) {
    // Kept whole only where putting the old id back would not give the same text again.
    const cell = await db
      .prepare(
        `SELECT CASE WHEN json_replace(json_replace(${column},'$.projectId',?),'$.projectId',?)
          IS NOT ${column} THEN ${column} END AS before FROM sessions
        WHERE id=? AND CASE WHEN json_valid(${column}) THEN json_type(${column},'$.projectId') END NOT NULL`,
      )
      .get(to, alias, id);
    if (!cell) continue;
    await db
      .prepare(`UPDATE sessions SET ${column}=json_replace(${column},'$.projectId',?) WHERE id=?`)
      .run(to, id);
    await record(
      cell.before === null
        ? { ...change, column, kind: "field" }
        : { ...change, column, kind: "moved", before: cell.before },
    );
  }
}

/** Rewrites every listed cell of one table that names a merged project. */
async function sweep(
  db: StoreDatabase,
  table: string,
  listed: ProjectColumns,
  moves: ProjectMoves,
  record: Recorder,
): Promise<void> {
  const info = await db.prepare(`PRAGMA table_info(${quote(table)})`).all();
  const names = new Set(info.map((column) => String(column.name)));
  const rewrites = (
    [
      [listed.ids, (text) => rewriteId(text, moves)],
      [listed.scopes, (text) => rewriteProjectScope(text, moves)],
      [listed.json, (text, column) => rewriteJson(text, column, moves)],
    ] satisfies [readonly string[] | undefined, (text: string, column: string) => ProjectRewrite][]
  ).flatMap(([columns = [], rewrite]) =>
    columns.filter((column) => names.has(column)).map((column) => ({ column, rewrite })),
  );
  if (!rewrites.length) return;
  const primary = info
    .filter((column) => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => String(column.name));
  const mentions = rewrites.map(({ column }) => `instr(t.${quote(column)},a.value)>0`).join(" OR ");
  const rows = (await db
    .prepare(
      `SELECT t.*${primary.length ? "" : ", t.rowid AS rowid"} FROM ${quote(table)} t WHERE EXISTS (SELECT 1 FROM json_each(?) a WHERE ${mentions})`,
    )
    .all(JSON.stringify([...moves.keys()]))) as Row[];
  const keyColumns = primary.length ? primary : ["rowid"];
  const where = keyColumns.map((column) => `${quote(column)} IS ?`).join(" AND ");
  for (const row of rows) {
    const cells = rewrites.flatMap(({ column, rewrite }) => {
      const before = row[column];
      if (typeof before !== "string") return [];
      const { value, aliases } = rewrite(before, column);
      // A cell that was only the id says so through `alias_id`.
      return aliases.size
        ? [
            {
              column,
              text: value as string,
              aliases,
              before: moves.has(before) ? undefined : before,
            },
          ]
        : [];
    });
    if (!cells.length) continue;
    const key = Object.fromEntries(keyColumns.map((column) => [column, row[column]!]));
    const keyAfter = (changed: typeof cells) => {
      const stored = new Map(changed.map(({ column, text }) => [column, text]));
      return Object.fromEntries(keyColumns.map((name) => [name, stored.get(name) ?? key[name]!]));
    };
    const update = async (changed: typeof cells) => {
      try {
        await db
          .prepare(
            `UPDATE ${quote(table)} SET ${changed.map(({ column }) => `${quote(column)}=?`).join(",")} WHERE ${where}`,
          )
          .run(...changed.map(({ text }) => text), ...Object.values(key));
      } catch (error) {
        if (isConstraint(error)) return false;
        throw error;
      }
      const now = keyAfter(changed);
      for (const { column, aliases, before } of changed)
        await record({ aliases, table, key, now, column, kind: "moved", before });
      const value = changed.find(({ column }) => column === "value");
      if (table === "social_records" && value)
        await carryApproval(db, row, value.text, value.aliases, record);
      return true;
    };
    if (await update(cells)) continue;
    // The surviving project already has a record under this key. Both stay: combined where one
    // record has to answer for both, else next to each other with every free cell moved.
    const aliases = new Set(cells.flatMap((cell) => [...cell.aliases]));
    const now = keyAfter(cells);
    const kept = (await db
      .prepare(`SELECT * FROM ${quote(table)} WHERE ${where}`)
      .get(...Object.values(now))) as Row | undefined;
    const joined = kept && COMBINED[table]?.(kept, row);
    if (joined) {
      for (const [column, value] of Object.entries(joined)) {
        await db
          .prepare(`UPDATE ${quote(table)} SET ${quote(column)}=? WHERE ${where}`)
          .run(value, ...Object.values(now));
        await record({ aliases, table, key: now, column, kind: "moved", before: kept[column] });
      }
      await db.prepare(`DELETE FROM ${quote(table)} WHERE ${where}`).run(...Object.values(key));
      const before = JSON.stringify(row);
      await record({ aliases, table, key, column: "*", kind: "removed", before });
      continue;
    }
    for (const cell of cells)
      if (keyColumns.includes(cell.column) || !(await update([cell])))
        await record({
          aliases: cell.aliases,
          table,
          key,
          column: cell.column,
          kind: "kept",
          before: cell.before,
        });
  }
}

const unchanged = (text: string): ProjectRewrite => ({ value: text, aliases: new Set() });

function rewriteId(text: string, moves: ProjectMoves): ProjectRewrite {
  const move = moves.get(text);
  return move ? { value: move.to, aliases: new Set([text]) } : unchanged(text);
}

function rewriteJson(text: string, column: string, moves: ProjectMoves): ProjectRewrite {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return unchanged(text);
  }
  const { value, aliases } = rewriteProjectIds(parsed, moves, column);
  return value === parsed ? unchanged(text) : { value: JSON.stringify(value), aliases };
}

/** Records that answer for the whole folder: what one that replaces two under a key holds. */
const COMBINED: Record<string, (kept: Row, moved: Row) => Row | undefined> = {
  // One row says it for both, and the other one would go with its project.
  opened_projects: () => ({}),
  // The earlier position: reading an event again is recognised, skipping one is not.
  automation_github_cursors: (kept, moved) => ({
    started_at: Math.min(Number(kept.started_at), Number(moved.started_at)),
    read_at: Math.min(Number(kept.read_at), Number(moved.read_at)),
  }),
  assistant_observation_consumers: (kept, moved) => ({
    acknowledged: Math.min(Number(kept.acknowledged), Number(moved.acknowledged)),
    offered: Math.min(Number(kept.offered), Number(moved.offered)),
  }),
  host_settings: (kept, moved) => {
    if (!String(kept.key).startsWith("sessionLayout:")) return undefined;
    try {
      const base = decode(String(kept.value));
      const extra = decode(String(moved.value));
      const value = JSON.stringify({
        ...base,
        revision: Math.max(base.revision, extra.revision) + 1,
        layout: mergeLayouts(base.layout, extra.layout).layout,
        baseReceived: base.baseReceived || extra.baseReceived,
      });
      // Two valid layouts can add up to more than one may hold; then both originals stay.
      decode(value);
      return { value };
    } catch {
      return undefined;
    }
  },
};

/** The owner approved this exact content; its project got another id, nothing they reviewed changed. */
async function carryApproval(
  db: StoreDatabase,
  before: Row,
  after: string,
  aliases: ReadonlySet<string>,
  record: Recorder,
): Promise<void> {
  if (before.kind !== "campaign" && before.kind !== "draft") return;
  const approvals = await db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='social_approvals'")
    .get();
  if (!approvals) return;
  // The same digest as `SocialService.approvalSignature`; any other approval stays invalid.
  const signature = (text: string) => {
    const value = JSON.parse(text) as Record<string, unknown>;
    return digest("variants" in value ? { ...value, paused: false } : value);
  };
  const approved = signature(String(before.value));
  const { changes } = await db
    .prepare("UPDATE social_approvals SET signature=? WHERE entity_id=? AND signature=?")
    .run(signature(after), before.id!, approved);
  if (Number(changes))
    await record({
      aliases,
      table: "social_approvals",
      key: { entity_id: before.id! },
      column: "signature",
      kind: "moved",
      before: approved,
    });
}

/** Receipts of assistant work are filed under a digest that includes the project id. */
async function rekeyVoiceWork(
  db: StoreDatabase,
  moves: ProjectMoves,
  record: Recorder,
): Promise<void> {
  const sources = new Map([...moves.values()].map(({ to }) => [to, [] as string[]]));
  for (const [alias, { to }] of moves) sources.get(to)!.push(alias);
  const rows = await db
    .prepare(
      `SELECT key, json_extract(value,'$.threadId') AS thread, json_extract(value,'$.projectId') AS project,
        json_extract(value,'$.requestId') AS request FROM metadata
      WHERE key GLOB 'room-*child:*' AND json_valid(value)
      UNION ALL SELECT key, json_extract(value,'$.ownership.threadId'),
        json_extract(value,'$.ownership.projectId'), json_extract(value,'$.ownership.id') FROM metadata
      WHERE key GLOB 'voice-work:crew-task:*' AND json_valid(value)`,
    )
    .all();
  for (const { key, thread, project, request } of rows) {
    const prefix = String(key).startsWith("voice-work:") ? "voice-work:crew-task:" : "voice-work:";
    const now = { key: prefix + digest([thread, project, request]) };
    for (const alias of sources.get(String(project)) ?? []) {
      const old = { key: prefix + digest([thread, alias, request]) };
      const { changes } = await db
        .prepare("UPDATE OR IGNORE metadata SET key=? WHERE key=?")
        .run(now.key, old.key);
      if (Number(changes))
        await record({
          aliases: new Set([alias]),
          table: "metadata",
          key: old,
          now,
          column: "key",
          kind: "moved",
          before: old.key,
        });
    }
  }
}
