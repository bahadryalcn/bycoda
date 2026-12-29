import type { StoreDatabase } from "../store-db";

// Mirrors `foldSearchText` in src/shared/lib/searchFold.ts for the non-ASCII letters that
// SQLite's case-insensitive trigram tokenizer does not fold on its own.
const SQL_SEARCH_FOLDS: ReadonlyArray<readonly [string, string]> = [
  ["İ", "i"],
  ["ı", "i"],
  ["î", "i"],
  ["Î", "i"],
  ["ç", "c"],
  ["Ç", "c"],
  ["ğ", "g"],
  ["Ğ", "g"],
  ["ö", "o"],
  ["Ö", "o"],
  ["ş", "s"],
  ["Ş", "s"],
  ["ü", "u"],
  ["Ü", "u"],
  ["û", "u"],
  ["Û", "u"],
  ["â", "a"],
  ["Â", "a"],
];

function sqlFold(expr: string): string {
  return SQL_SEARCH_FOLDS.reduce(
    (acc, [from, to]) => `replace(${acc},'${from}','${to}')`,
    `coalesce(${expr},'')`,
  );
}

const FOLDED_COLUMNS = ["title", "body", "slug", "source_cwd", "tags_json"] as const;
const foldedExprs = (prefix = "") =>
  FOLDED_COLUMNS.map((col) => sqlFold(prefix ? `${prefix}.${col}` : col)).join(", ");

/**
 * The Host's notes table and its full-text index. Trigram tokenizing keeps substring
 * searches (including punctuation and text beyond the list preview) working; the index
 * reads folded text via triggers instead of keeping a second copy of every body.
 */
export async function initializeNotesStore(db: StoreDatabase): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_session_id TEXT,
    source_cwd TEXT,
    slug_pending INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    content_updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS notes_updated_idx ON notes (updated_at DESC, id);
  CREATE INDEX IF NOT EXISTS notes_content_updated_idx ON notes (content_updated_at DESC, id);
  CREATE INDEX IF NOT EXISTS notes_source_cwd_idx ON notes (source_cwd);
  CREATE INDEX IF NOT EXISTS notes_source_session_idx ON notes (source_session_id);`);

  const existingIndex = await db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes_search_index'")
    .get();
  const existingTrigger = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='notes_search_insert'")
    .get();
  const alreadyFolded =
    Boolean(existingIndex) &&
    typeof existingTrigger?.sql === "string" &&
    existingTrigger.sql.includes("replace(") &&
    existingTrigger.sql.includes("'İ','i'");
  if (alreadyFolded) return;

  const newValues = foldedExprs("new");
  const oldValues = foldedExprs("old");
  const backfillValues = foldedExprs();

  await db.exec("SAVEPOINT notes_search_fold_migrate");
  try {
    await db.exec(`DROP TRIGGER IF EXISTS notes_search_insert;
    DROP TRIGGER IF EXISTS notes_search_delete;
    DROP TRIGGER IF EXISTS notes_search_update;
    DROP TABLE IF EXISTS notes_search_index;
    CREATE VIRTUAL TABLE notes_search_index USING fts5(
      title, body, slug, source_cwd, tags_json,
      content='notes', content_rowid='rowid', tokenize='trigram'
    );
    CREATE TRIGGER notes_search_insert AFTER INSERT ON notes BEGIN
      INSERT INTO notes_search_index(rowid, title, body, slug, source_cwd, tags_json)
      VALUES (new.rowid, ${newValues});
    END;
    CREATE TRIGGER notes_search_delete AFTER DELETE ON notes BEGIN
      INSERT INTO notes_search_index(notes_search_index, rowid, title, body, slug, source_cwd, tags_json)
      VALUES ('delete', old.rowid, ${oldValues});
    END;
    CREATE TRIGGER notes_search_update AFTER UPDATE ON notes BEGIN
      INSERT INTO notes_search_index(notes_search_index, rowid, title, body, slug, source_cwd, tags_json)
      VALUES ('delete', old.rowid, ${oldValues});
      INSERT INTO notes_search_index(rowid, title, body, slug, source_cwd, tags_json)
      VALUES (new.rowid, ${newValues});
    END;
    INSERT INTO notes_search_index(rowid, title, body, slug, source_cwd, tags_json)
    SELECT rowid, ${backfillValues} FROM notes;`);
    await db.exec("RELEASE SAVEPOINT notes_search_fold_migrate");
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT notes_search_fold_migrate");
    await db.exec("RELEASE SAVEPOINT notes_search_fold_migrate");
    throw error;
  }
}
