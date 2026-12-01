import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { EditorDraftPayloadSchema } from "../../../src/shared/model/host-contracts/editor-drafts";
import { EditorDrafts } from "../../editor-drafts/editor-drafts";
import { copyNoteImages } from "../../notes/note-assets";
import { initializeNotesStore } from "../../notes/notes-schema";
import type { HostStore } from "../../store";
import { importAssistantDrafts } from "./assistant-drafts";
import type { ImportLog } from "./sessions";
import { hasTable, parseJson } from "./source";

export type RecordImportCounts = {
  notes: number;
  noteImages: number;
  composerDrafts: number;
  assistantDrafts: number;
  editorDrafts: number;
  reminders: number;
  queues: number;
  /** Desktop automations not yet moved to the Host; they are reported, not converted. */
  automationsPending: number;
  /** Rows that could not be copied; each one is in the log. */
  recordsFailed: number;
};

type Row = Record<string, unknown>;

/** Notes keep their ids, slugs and times; a note the Host already has is never overwritten. */
async function importNotes(
  store: HostStore,
  db: DatabaseSync,
  desktopDataDir: string,
  hostDataDir: string,
  log: ImportLog,
): Promise<{ notes: number; images: number }> {
  if (!hasTable(db, "notes")) return { notes: 0, images: 0 };
  await store.db.scope(() => initializeNotesStore(store.db));
  const rows = db.prepare("SELECT * FROM notes ORDER BY created_at, id").all() as Row[];
  let notes = 0;
  let images = 0;
  for (const row of rows) {
    const id = String(row.id);
    try {
      const inserted = await store.transaction(async () => {
        if (await store.db.prepare("SELECT 1 FROM notes WHERE id=?").get(id)) return false;
        let slug = String(row.slug);
        // A slug is unique across notes; a Host note may already own this spelling.
        if (await store.db.prepare("SELECT 1 FROM notes WHERE slug=?").get(slug))
          slug = `${slug}-${id.slice(0, 8)}`;
        const updatedAt = Number(row.updated_at);
        await store.db
          .prepare(
            "INSERT INTO notes(id,slug,title,body,tags_json,source_session_id,source_cwd,slug_pending,created_at,updated_at,content_updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            id,
            slug,
            String(row.title),
            String(row.body ?? ""),
            String(row.tags_json ?? "[]"),
            row.source_session_id ? String(row.source_session_id) : null,
            row.source_cwd ? String(row.source_cwd) : null,
            Number(row.slug_pending ?? 0) ? 1 : 0,
            Number(row.created_at),
            updatedAt,
            Number(row.content_updated_at) || updatedAt,
          );
        return true;
      }, "critical");
      if (inserted) notes++;
      images += await copyNoteImages(join(desktopDataDir, "note-assets"), hostDataDir, id);
    } catch (error) {
      log(`could not import note ${id}`, error);
    }
  }
  return { notes, images };
}

/** Unsent composer text; a draft the Host already holds is newer than any desktop copy. */
async function importComposerDrafts(
  store: HostStore,
  db: DatabaseSync,
  log: ImportLog,
): Promise<number> {
  if (!hasTable(db, "composer_drafts")) return 0;
  await store.db.scope(() =>
    store.db.exec(`CREATE TABLE IF NOT EXISTS composer_drafts (
      session_id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`),
  );
  const rows = db
    .prepare("SELECT session_id, draft_json, updated_at FROM composer_drafts")
    .all() as Row[];
  return store.transaction(async () => {
    let count = 0;
    for (const row of rows) {
      try {
        if (!parseJson(row.draft_json)) continue;
        const result = await store.db
          .prepare(
            "INSERT OR IGNORE INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?)",
          )
          .run(String(row.session_id), String(row.draft_json), Number(row.updated_at));
        if (Number(result.changes)) count++;
      } catch (error) {
        log(`could not import the draft of ${String(row.session_id)}`, error);
      }
    }
    return count;
  });
}

async function importReminders(
  store: HostStore,
  db: DatabaseSync,
  log: ImportLog,
): Promise<number> {
  if (!hasTable(db, "session_reminders")) return 0;
  await store.db.scope(() =>
    store.db.exec(`CREATE TABLE IF NOT EXISTS session_reminders (
      session_id TEXT PRIMARY KEY, due_at INTEGER NOT NULL CHECK (due_at > 0), fired_at INTEGER)`),
  );
  const rows = db
    .prepare("SELECT session_id, due_at, fired_at FROM session_reminders")
    .all() as Row[];
  return store.transaction(async () => {
    let count = 0;
    for (const row of rows) {
      try {
        const result = await store.db
          .prepare(
            "INSERT OR IGNORE INTO session_reminders(session_id,due_at,fired_at) VALUES(?,?,?)",
          )
          .run(
            String(row.session_id),
            Number(row.due_at),
            row.fired_at == null ? null : Number(row.fired_at),
          );
        if (Number(result.changes)) count++;
      } catch (error) {
        log(`could not import the reminder of ${String(row.session_id)}`, error);
      }
    }
    return count;
  });
}

/** Queued follow-ups come back paused: nothing is sent until the owner resumes the queue. */
async function importQueues(store: HostStore, db: DatabaseSync, log: ImportLog): Promise<number> {
  if (!hasTable(db, "session_queues")) return 0;
  await store.db.scope(() =>
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS session_queues (session_id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
    ),
  );
  const rows = db.prepare("SELECT session_id, queue_json FROM session_queues").all() as Row[];
  return store.transaction(async () => {
    let count = 0;
    for (const row of rows) {
      try {
        const parsed = parseJson(row.queue_json);
        // Older rows are the message array itself; newer ones may carry the whole queue object.
        const messages = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object" && Array.isArray((parsed as Row).messages)
            ? ((parsed as Row).messages as unknown[])
            : [];
        const usable = messages
          .filter(
            (message): message is Record<string, unknown> =>
              !!message && typeof message === "object",
          )
          .map((message) => ({
            ...message,
            attachments: Array.isArray(message.attachments) ? message.attachments : [],
          }));
        if (!usable.length) continue;
        const result = await store.db
          .prepare("INSERT OR IGNORE INTO session_queues(session_id,payload) VALUES(?,?)")
          .run(
            String(row.session_id),
            JSON.stringify({ messages: usable, status: "paused", revision: 1 }),
          );
        if (Number(result.changes)) count++;
      } catch (error) {
        log(`could not import the queue of ${String(row.session_id)}`, error);
      }
    }
    return count;
  });
}

/**
 * Unsaved editor text the old desktop store still retained. Text it had already reported as saved
 * is skipped. Per document the newest retained copy wins; its hidden state survives only when the
 * dismissed revision and digest are the ones being imported. A draft the Host already holds for
 * the document is newer than any desktop copy and stays.
 */
async function importEditorDrafts(
  store: HostStore,
  db: DatabaseSync,
  log: ImportLog,
): Promise<number> {
  if (!hasTable(db, "native_editor_drafts")) return 0;
  const rows = db
    .prepare(
      "SELECT owner_id, document_id, revision, payload_json, payload_digest, updated_at FROM native_editor_drafts WHERE state='retained' ORDER BY updated_at DESC, revision DESC",
    )
    .all() as Row[];
  const hidden = hasTable(db, "native_editor_draft_visibility")
    ? (db
        .prepare(
          "SELECT owner_id, document_id, hidden_revision, hidden_digest FROM native_editor_draft_visibility",
        )
        .all() as Row[])
    : [];
  const drafts = new EditorDrafts(store);
  const seen = new Set<string>();
  let count = 0;
  for (const row of rows) {
    const documentId = String(row.document_id);
    // Rows come newest first; an older copy of the same document is never imported.
    if (seen.has(documentId)) continue;
    seen.add(documentId);
    try {
      const raw = String(row.payload_json);
      if (createHash("sha256").update(raw, "utf8").digest("hex") !== row.payload_digest)
        throw new Error("the saved text does not match its digest");
      const parsed = EditorDraftPayloadSchema.parse(JSON.parse(raw));
      if (parsed.documentId !== documentId || parsed.revision !== Number(row.revision))
        throw new Error("the saved text belongs to another document or revision");
      const isHidden = hidden.some(
        (entry) =>
          entry.owner_id === row.owner_id &&
          entry.document_id === row.document_id &&
          Number(entry.hidden_revision) === parsed.revision &&
          entry.hidden_digest === row.payload_digest,
      );
      if (await drafts.adopt(parsed, { updatedAt: Number(row.updated_at), hidden: isHidden }))
        count++;
    } catch (error) {
      log(`could not import the unsaved editor text of ${documentId}`, error);
    }
  }
  return count;
}

function countPendingAutomations(db: DatabaseSync): number {
  if (!hasTable(db, "automations")) return 0;
  const migrated = hasTable(db, "automation_host_migrations")
    ? "AND id NOT IN (SELECT automation_id FROM automation_host_migrations)"
    : "";
  return Number(
    db.prepare(`SELECT count(*) AS count FROM automations WHERE 1=1 ${migrated}`).get()?.count ?? 0,
  );
}

/** Everything but the conversations themselves. Each table is independent and idempotent. */
export async function importDesktopRecords(input: {
  store: HostStore;
  db: DatabaseSync;
  desktopPath: string;
  hostDataDir: string;
  log: ImportLog;
}): Promise<RecordImportCounts> {
  const { store, db } = input;
  let recordsFailed = 0;
  const log: ImportLog = (message, detail) => {
    recordsFailed++;
    input.log(message, detail);
  };
  const notes = await importNotes(store, db, dirname(input.desktopPath), input.hostDataDir, log);
  const automationsPending = countPendingAutomations(db);
  if (automationsPending)
    input.log(
      `${automationsPending} desktop automation(s) are not on the Host and were not imported`,
    );
  const counts = {
    notes: notes.notes,
    noteImages: notes.images,
    composerDrafts: await importComposerDrafts(store, db, log),
    assistantDrafts: await importAssistantDrafts(store, db, log),
    editorDrafts: await importEditorDrafts(store, db, log),
    reminders: await importReminders(store, db, log),
    queues: await importQueues(store, db, log),
    automationsPending,
  };
  return { ...counts, recordsFailed };
}
