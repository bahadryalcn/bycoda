import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { HostStore } from "../store";
import { isProjectField } from "./project-id-rewrite";
import { PROJECT_REFERENCES } from "./project-references";

const SOURCES = [join(import.meta.dirname, ".."), join(import.meta.dirname, "../../src/shared")];

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/(?<!\.test|\.d|test-support|test-fixture)\.ts$/.test(entry.name))
      yield readFileSync(path, "utf8");
  }
}

/** `CREATE TABLE name (...)` statements in a source file, up to their closing parenthesis. */
function tableStatements(text: string): string[] {
  return [...text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?\w+\s*\(/g)].flatMap((match) => {
    let depth = 0;
    for (let at = match.index + match[0].length - 1; at < text.length; at++) {
      if (text[at] === "(") depth++;
      if (text[at] === ")" && --depth === 0) return [text.slice(match.index, at + 1)];
    }
    return [];
  });
}

/** Every text column a Host can have: those of a started one, and tables it creates on first use. */
const columns = new Set<string>();
const read = (db: { table: string; column: string; type: string }[]) => {
  for (const { table, column, type } of db)
    if (!type || /TEXT|CHAR|JSON/i.test(type)) columns.add(`${table}.${column}`);
};
const SCHEMA = `SELECT t.name AS "table", c.name AS "column", c.type AS type
  FROM pragma_table_list t, pragma_table_info(t.name) c WHERE t.schema='main' AND t.type='table'`;
let cleanup: (() => Promise<void>) | undefined;
/** Every database the undo test opened by hand, closed also when it fails halfway. */
const databases: DatabaseSync[] = [];
const raw = (file: string) => {
  const db = new DatabaseSync(file);
  databases.push(db);
  return db;
};
/** An empty database as a started Host leaves it, with the listed tables it creates on first use. */
let schemaFile = "";

beforeAll(async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-project-references-"));
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  const engine = new HostEngine(store, {
    codex: { send: vi.fn(), cancel: vi.fn(), stop: vi.fn(), bind: vi.fn() } as never,
  });
  await engine.openProject(directory);
  const server = await createHostServer(engine, ["codex"]);
  cleanup = async () => {
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  };
  read((await store.db.prepare(SCHEMA).all()) as never);
  schemaFile = join(directory, "schema.db");
  await store.db.prepare("VACUUM INTO ?").run(schemaFile);
  const schema = new DatabaseSync(schemaFile);
  const scratch = new DatabaseSync(":memory:");
  for (const text of sources(SOURCES[0]!))
    for (const statement of tableStatements(text))
      try {
        scratch.exec(statement);
        const name = /CREATE TABLE (?:IF NOT EXISTS )?(\w+)/.exec(statement)![1]!;
        if (Object.hasOwn(PROJECT_REFERENCES, name)) schema.exec(statement);
      } catch {
        // The same table twice, or a name or column that is put in at run time.
      }
  schema.close();
  read(scratch.prepare(SCHEMA).all() as never);
  scratch.close();
}, 60_000);
afterAll(() => cleanup?.());

const listed = Object.entries(PROJECT_REFERENCES).flatMap(([table, { ids, json, scopes }]) =>
  [...(ids ?? []), ...(json ?? []), ...(scopes ?? [])].map((column) => `${table}.${column}`),
);

/** Moved by the merge itself, or the registry it works on. */
const MERGE = /^(?:sessions|projects|project_merges|project_merge_records)\./;
/** Names of things other than projects: ids, hashes, labels, paths and plain text. Nothing with
 * "project" in its name passes, whatever it ends in. */
const PLAIN =
  /^(?!.*project)(?:id|\w*_ids?|\w*(?:hash(?:es)?|key|token|digest|fingerprint|signature|stamp|epoch|version|nonce|jkt|sha|sha256|etag|kind|status|phase|name|label|title|_code|_at|_path)|url|path|root|repo|repository|\w*branch|\w*cwd|harness|provider|platform|day|body|text|slug|email|address|actor|action|channel|volume|model|reason|error|consumer|generation|principal|resource|redirect_uris?|challenge|scopes)$/;
/** Tables whose records stay as they were written, or name a project only by its folder. */
const UNTOUCHED = new RegExp(
  `^(?:${[
    "sqlite_\\w+",
    // Transcripts and events: what was said and done, under the session's own project.
    "events",
    "session_journal_blocks",
    // Frozen evidence and originals of finished migrations; most are signed.
    "host_authority_journal",
    "native_delivery_receipts",
    "automation_native_migrations",
    "steward_automation_migrations",
    "desktop_import_receipts",
    // By folder.
    "sync_records",
    "usage_\\w+",
    // Databases of their own, outside \`host.db\`.
    "studio_jobs",
    "calls",
    "meta",
    // Filed under a conversation; its key is a digest nothing else can read.
    "bypilot_\\w+",
  ].join("|")})\\.`,
);
/** Structured text, or a short word, that holds no project id. */
const WITHOUT_PROJECT = new Set(
  Object.entries({
    source:
      "social_list_members assistant_observation_native_pages assistant_observation_events assistant_observation_source_revisions assistant_observation_native_coverage assistant_observation_project_pages desktop_native_identities pull_request_links automation_github_cursors",
    state:
      "social_media_claims push_assistant_occurrences social_media_files managed_workspaces remote_inbox_jobs mcp_oauth_consents desktop_command_delivery session_archive_pr_links",
    scope:
      "mcp_oauth_clients task_run_budget_history task_run_budget_rollup compact_workspace_receipts workspace_mutation_receipts assistant_action_journal_clears social_media_operations workspace_feature_claims",
    value:
      "social_media_meta assistant_native_voice_leases desktop_control_configuration social_metric_samples social_suppressions",
    receipt: "receipts compact_command_receipts",
    result: "session_pin_receipts session_folder_results personal_journal",
    draft_json: "pull_request_review_drafts",
    guide_json: "pull_request_review_guides",
    settings_json: "pull_request_settings",
    payload_json: "editor_drafts pull_request_cache",
    part: "pull_request_cache",
    tags_json: "notes",
    permissions: "social_assistant_revocations",
    child: "session_completion_notices",
    starter: "session_completion_notices",
    message: "session_completion_notices",
    identity: "assistant_action_journal",
    ids: "composer_draft_files",
    command_evidence: "workspace_bootstrap_receipts",
    family: "mcp_oauth_tokens",
    decision: "mcp_oauth_consents",
    dedupe: "assistant_observation_events",
    source_revision: "assistant_observation_events",
    content: "session_queue_agent_removed",
    base_commit: "workspace_siblings",
    branch_ref: "managed_workspaces",
    requested_by: "remote_inbox_jobs",
    host_instance: "desktop_command_delivery",
    proof_x: "devices",
  }).flatMap(([column, tables]) => tables.split(" ").map((table) => `${table}.${column}`)),
);

it("lists every column of the Host database that can name a project", () => {
  const open = [...columns].filter(
    (column) =>
      !MERGE.test(column) &&
      !UNTOUCHED.test(column) &&
      !listed.includes(column) &&
      !WITHOUT_PROJECT.has(column) &&
      !PLAIN.test(column.split(".")[1]!),
  );
  expect(open).toEqual([]);
  // A renamed table or column must not leave a dead entry that looks like coverage.
  expect(listed.filter((column) => !columns.has(column))).toEqual([]);
});

it("accepts every project field name the Host and its contracts use", () => {
  const names = new Set<string>();
  for (const root of SOURCES)
    for (const text of sources(root))
      for (const [, name] of text.matchAll(/\b(\w*[pP]roject_?[iI]ds?)\??:/g)) names.add(name!);
  expect([...names].filter((name) => !isProjectField(name))).toEqual([]);
});

type Cell = string | number | null;
const text = (value: unknown) => String(value);
const quote = (name: string) => `"${name}"`;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const FILES = ["secrets/state.json", "delegation/messages.json"];

/** Counters, stamps and search indexes that triggers move forward with every write. */
const DERIVED =
  /^(?:sqlite_\w+|\w+_search(?:_\w+)?|task_cache_revision|task_change_stamp|composer_draft_stamps|social_workspace_revision|project_merge_records)$/;

/** Every row of every table and every state file, exactly as stored. */
function contents(dir: string): Record<string, string[]> {
  const db = raw(join(dir, "host.db"));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const result: Record<string, string[]> = {};
  for (const table of tables.map(({ name }) => text(name)).filter((name) => !DERIVED.test(name))) {
    const cells = db
      .prepare(`PRAGMA table_info(${quote(table)})`)
      .all()
      .map(({ name }) => `quote(${quote(text(name))})`);
    const rows = db.prepare(
      `SELECT ${cells.join("||','||")} AS row FROM ${quote(table)}${table === "projects" ? " ORDER BY rowid" : ""}`,
    );
    result[table] = rows.all().map(({ row }) => text(row));
    // Registration order matters for projects and nowhere else.
    if (table !== "projects") result[table].sort();
  }
  db.close();
  for (const file of FILES) result[file] = [readFileSync(join(dir, file), "utf8")];
  return result;
}

/** Runs `work` without the triggers, which report or derive what a person or provider wrote. */
function withoutTriggers(db: DatabaseSync, work: () => void) {
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger'").all();
  // One commit: hundreds of single ones took over a minute on a slow runner disk.
  db.exec("BEGIN IMMEDIATE");
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${quote(text(name))}`);
  work();
  for (const { sql } of triggers) db.exec(text(sql));
  db.exec("COMMIT");
}

/** Undoes merges with nothing but their records, as `PROJECT_MERGE_SCHEMA` describes. */
function undo(dir: string, after = 0) {
  const db = raw(join(dir, "host.db"));
  db.exec("PRAGMA foreign_keys=OFF; DROP INDEX projects_folder");
  const records = db
    .prepare("SELECT * FROM project_merge_records WHERE id>? AND kind<>'kept' ORDER BY id DESC")
    .all(after) as Record<string, string | null>[];
  const where = (key: Record<string, Cell>) =>
    Object.keys(key)
      .map((name) => `${quote(name)} IS ?`)
      .join(" AND ");
  withoutTriggers(db, () => {
    for (let at = 0; at < records.length;) {
      const { table_name, old_key, row_key, kind, before, column_name, alias_id } = records[at]!;
      const table = table_name!;
      const key = JSON.parse(row_key!) as Record<string, Cell>;
      if (FILES.includes(table)) {
        at++;
        const path = join(dir, table);
        if (column_name === "*") writeFileSync(path, before!);
        else {
          const state = JSON.parse(readFileSync(path, "utf8"));
          const entries = [state, state.secrets, state.requests].filter(Array.isArray).flat();
          entries.find((entry) =>
            Object.entries(key).every(([name, value]) => entry[name] === value),
          ).projectId = alias_id;
          writeFileSync(path, JSON.stringify(state));
        }
      } else if (kind === "removed") {
        at++;
        const row = JSON.parse(before!) as Record<string, Cell>;
        const names = Object.keys(row);
        db.prepare(
          `INSERT INTO ${quote(table)}(${names.map(quote).join(",")}) VALUES (${names.map(() => "?").join(",")})`,
        ).run(...Object.values(row));
      } else if (kind === "added") {
        at++;
        db.prepare(`DELETE FROM ${quote(table)} WHERE ${where(key)}`).run(...Object.values(key));
      } else {
        const cells: string[] = [];
        const values: Cell[] = [];
        for (; at < records.length; at++) {
          const cell = records[at]!;
          if (
            (cell.kind !== "moved" && cell.kind !== "field") ||
            cell.table_name !== table ||
            cell.old_key !== old_key ||
            cell.row_key !== row_key ||
            cells.some((other) => other.startsWith(`${quote(cell.column_name!)}=`))
          )
            break;
          const column = quote(cell.column_name!);
          cells.push(
            `${column}=${cell.kind === "field" ? `json_replace(${column},'$.projectId',?)` : "?"}`,
          );
          values.push(cell.before ?? cell.alias_id!);
        }
        const { changes } = db
          .prepare(`UPDATE ${quote(table)} SET ${cells.join(",")} WHERE ${where(key)}`)
          .run(...values, ...Object.values(key));
        expect(changes, `${table} ${row_key}`).toBe(1);
      }
    }
  });
  db.close();
}

it("restores every table and state file, byte for byte, from the records of two merges", async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-merge-undo-")));
  const file = join(dir, "host.db");
  let current: HostStore | undefined;
  const open = async () => {
    const store = (current = new HostStore(file));
    await store.ready;
    return store;
  };
  /** Keeps the database as it is now: closing also writes the seeded journal into its sessions. */
  const stop = async (store: HostStore) => {
    await store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all();
    copyFileSync(file, `${file}.now`);
    await store.close().catch(() => undefined);
    for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
    copyFileSync(`${file}.now`, file);
  };
  try {
    copyFileSync(schemaFile, file);
    // The link does not exist yet, so the first merge knows nothing of the third project.
    const link = join(dir, "link");
    mkdirSync(join(dir, "real"));
    const ids = ["project-a", "project-b", "project-c"];
    const cwds = [`${link}/`, link, join(dir, "real")];

    const session = (id: string, projectId: string) =>
      ({
        projectId,
        revision: 1,
        status: "idle",
        createdAt: 1,
        updatedAt: 1,
        session: { id, harness: "codex", model: "m", modelSettings: {}, title: id, blocks: [] },
      }) as unknown as HostSession;
    const seeded = await open();
    // As before the first merge.
    await seeded.db.exec("DROP INDEX IF EXISTS projects_folder");
    for (const [n, id] of ids.entries()) {
      await seeded.db.prepare("INSERT INTO projects VALUES (?,?,?)").run(id, cwds[n]!, id);
      // The more conversations, the later it is merged.
      for (let i = 0; i <= n * n; i++) await seeded.save(session(`session-${n}-${i}`, id), {});
    }
    await seeded.close();

    const db = raw(file);
    db.exec("PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON");
    // Text that writing the id back alone would not restore.
    db.exec(`UPDATE sessions SET snapshot=replace(snapshot,'"revision":','"revision" : ') WHERE id='session-0-0';
      UPDATE sessions SET summary=json_replace(summary,'$.projectId','other') WHERE id='session-1-0'`);
    withoutTriggers(db, () => {
      for (const [table, listed] of Object.entries(PROJECT_REFERENCES)) {
        if (table === "session_state") continue;
        const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all();
        db.exec(`DELETE FROM ${quote(table)}`);
        for (const [n, id] of ids.entries()) {
          const row = columns.map(({ name, type }): Cell => {
            const column = text(name);
            if (listed.ids?.includes(column)) return id;
            if (listed.scopes?.includes(column))
              return table === "host_settings" ? `sessionLayout:${id}` : `project:${id}`;
            if (table === "host_settings")
              return JSON.stringify({
                revision: n,
                layout: { folders: [{ id: `f${n}`, name: "F", sessionIds: [] }], order: {} },
                baseReceived: n === 0,
              });
            if (listed.json?.includes(column))
              return column === "project_ids"
                ? JSON.stringify([id, ids[2]])
                : `{ "projectId": "${id}", "projectIds": ["${ids.join('","')}"], "n": 1.0 }`;
            if (table === "social_records" && column === "kind") return "campaign";
            // Old receipts are compacted when the store opens.
            if (column.endsWith("_at")) return Date.now() + n;
            return /INT|REAL|NUM/i.test(text(type)) ? n + 1 : `${table}-${column}-${n}`;
          });
          db.prepare(
            `INSERT INTO ${quote(table)}(${columns.map(({ name }) => quote(text(name))).join(",")}) VALUES (${row.map(() => "?").join(",")})`,
          ).run(...row);
        }
      }
      // The files of each draft, which saving a draft lists.
      db.exec("INSERT INTO composer_draft_files SELECT session_id,'[]' FROM composer_drafts");
      // Signatures and keys that are derived from a project id.
      for (const { id, value } of db.prepare("SELECT id, value FROM social_records").all())
        db.prepare("INSERT INTO social_approvals VALUES (?,?,1,'owner')").run(
          id!,
          digest(JSON.parse(text(value))),
        );
      const metadata = db.prepare("INSERT INTO metadata VALUES (?,?)");
      metadata.run(
        "room-child:one",
        JSON.stringify({ threadId: "thread", projectId: ids[0], requestId: "request" }),
      );
      metadata.run(`voice-work:${digest(["thread", ids[0], "request"])}`, "{}");
    });
    db.close();
    for (const name of ["secrets", "delegation"]) mkdirSync(join(dir, name));
    writeFileSync(
      join(dir, FILES[0]!),
      JSON.stringify({
        version: 1,
        secrets: ids.map((projectId, n) => ({ secretRef: `sec_${n}`, projectId })),
        requests: ids.map((projectId, n) => ({ sessionId: "s", requestId: `r${n}`, projectId })),
      }),
    );
    writeFileSync(
      join(dir, FILES[1]!),
      JSON.stringify(
        ids.map((projectId, id) => ({ id: `m${id}`, projectId })),
        null,
        2,
      ),
    );
    // What only opening the store changes is not the merge's to undo.
    await stop(await open());
    const original = contents(dir);

    const merge = async () => {
      const failed = vi.spyOn(console, "error");
      const store = await open();
      await store.startupStates();
      await store.rehomeProjectFiles();
      expect(failed).not.toHaveBeenCalled();
      failed.mockRestore();
      const last = await store.db.prepare("SELECT max(id) AS id FROM project_merge_records").get();
      const moved = ids.map((id) => store.currentProjectId(id));
      const changed = await store.db
        .prepare("SELECT DISTINCT table_name||'.'||column_name AS cell FROM project_merge_records")
        .all();
      await stop(store);
      return { last: Number(last!.id), moved, changed: changed.map(({ cell }) => text(cell)) };
    };
    const first = await merge();
    expect(first.moved).toEqual(["project-b", "project-b", "project-c"]);
    const between = contents(dir);
    symlinkSync(join(dir, "real"), link, "junction");
    const second = await merge();
    expect(second.moved).toEqual(["project-c", "project-c", "project-c"]);

    // Every listed column took part, so none of them can be missing from the comparison.
    const touched = new Set(second.changed);
    const whole = new Set([...touched].filter((cell) => cell.endsWith(".*")));
    expect(
      listed.filter((cell) => !touched.has(cell) && !whole.has(`${cell.split(".")[0]}.*`)),
    ).toEqual([]);
    expect([...touched]).toEqual(
      expect.arrayContaining([
        "sessions.project_id",
        "sessions.snapshot",
        "sessions.summary",
        "social_approvals.signature",
        "metadata.key",
        "project_merges.project_id",
        "secrets/state.json.projectId",
        "delegation/messages.json.*",
      ]),
    );

    undo(dir, first.last);
    expect(contents(dir)).toEqual(between);
    const records = raw(file);
    records.prepare("DELETE FROM project_merge_records WHERE id>?").run(first.last);
    records.exec("CREATE INDEX projects_folder ON projects(cwd)");
    records.close();
    undo(dir);
    expect(contents(dir)).toEqual(original);
  } finally {
    await current?.close().catch(() => undefined);
    for (const db of databases) if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}, 60_000);
