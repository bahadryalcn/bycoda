import type { StoreDatabase } from "../store-db";

/**
 * The Host's notes table and its full-text index. Trigram tokenizing keeps substring
 * searches (including punctuation and text beyond the list preview) working; the index
 * reads the note rows instead of keeping a second copy of every body.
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
  CREATE INDEX IF NOT EXISTS notes_source_session_idx ON notes (source_session_id);
  CREATE VIRTUAL TABLE IF NOT EXISTS notes_search_index USING fts5(
    title, body, slug, source_cwd, tags_json,
    content='notes', content_rowid='rowid', tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS notes_search_insert AFTER INSERT ON notes BEGIN
    INSERT INTO notes_search_index(rowid, title, body, slug, source_cwd, tags_json)
    VALUES (new.rowid, new.title, new.body, new.slug, new.source_cwd, new.tags_json);
  END;
  CREATE TRIGGER IF NOT EXISTS notes_search_delete AFTER DELETE ON notes BEGIN
    INSERT INTO notes_search_index(notes_search_index, rowid, title, body, slug, source_cwd, tags_json)
    VALUES ('delete', old.rowid, old.title, old.body, old.slug, old.source_cwd, old.tags_json);
  END;
  CREATE TRIGGER IF NOT EXISTS notes_search_update AFTER UPDATE ON notes BEGIN
    INSERT INTO notes_search_index(notes_search_index, rowid, title, body, slug, source_cwd, tags_json)
    VALUES ('delete', old.rowid, old.title, old.body, old.slug, old.source_cwd, old.tags_json);
    INSERT INTO notes_search_index(rowid, title, body, slug, source_cwd, tags_json)
    VALUES (new.rowid, new.title, new.body, new.slug, new.source_cwd, new.tags_json);
  END;`);
}
