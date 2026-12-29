import { createHash } from "node:crypto";
import {
  EDITOR_DRAFT_CONFLICT,
  EDITOR_DRAFT_MAX_DOCUMENT_BYTES,
  EDITOR_DRAFT_MAX_RECORDS,
  EDITOR_DRAFT_MAX_TEXT_BYTES,
  EDITOR_DRAFT_MAX_TOTAL_BYTES,
  type EditorDraftPayload,
  type EditorDraftReceipt,
  type EditorDraftsInventoryResult,
} from "../../src/shared/model/host-contracts/editor-drafts";
import type { HostStore } from "../store";

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const bytes = (value: string) => Buffer.byteLength(value, "utf8");
const serialized = (payload: EditorDraftPayload) =>
  payload.serializedText ??
  payload.text.replace(/\n/g, payload.eol === "crlf" ? "\r\n" : payload.eol === "cr" ? "\r" : "\n");

/** The stored form of a draft and its digest; refuses one over the size limits. */
function measure(payload: EditorDraftPayload) {
  if (bytes(payload.text) > EDITOR_DRAFT_MAX_TEXT_BYTES) throw new Error("draft text is too large");
  const json = JSON.stringify(payload);
  const size = bytes(json);
  if (size > EDITOR_DRAFT_MAX_DOCUMENT_BYTES) throw new Error("draft is too large");
  return { json, size, payloadDigest: sha(json) };
}

/** Unsaved editor text per open document, durable in host.db for crash recovery. */
export class EditorDrafts {
  declare private readonly store: HostStore;
  declare private readonly now: typeof Date.now;
  readonly ready: Promise<void>;
  private pendingWrites = 0;
  constructor(store: HostStore, now = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS editor_drafts (
        document_id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        revision INTEGER NOT NULL,
        payload_digest TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  private async write<T>(work: () => Promise<T>): Promise<T> {
    this.pendingWrites++;
    try {
      return await this.store.transaction(work);
    } finally {
      this.pendingWrites--;
    }
  }

  private query<T>(work: () => Promise<T>): Promise<T> {
    // Recovery and worktree checks must still observe earlier queued draft edits.
    const { db } = this.store;
    return this.pendingWrites ? db.scope(work) : db.readScope(work);
  }

  async put(
    input: EditorDraftPayload & { expectedRevision: number | null },
  ): Promise<EditorDraftReceipt> {
    const { expectedRevision, ...payload } = input;
    const { json, size, payloadDigest } = measure(payload);
    await this.ready;
    await this.write(async () => {
      const db = this.store.db;
      const row = await db
        .prepare("SELECT revision, bytes FROM editor_drafts WHERE document_id=?")
        .get(payload.documentId);
      const current = row ? Number(row.revision) : null;
      if (current !== expectedRevision)
        throw new Error(`${EDITOR_DRAFT_CONFLICT}: stored ${current ?? "none"}`);
      if (payload.revision <= (current ?? -1))
        throw new Error(`${EDITOR_DRAFT_CONFLICT}: revision must increase`);
      const totals = await db
        .prepare(
          "SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS total FROM editor_drafts WHERE document_id<>?",
        )
        .get(payload.documentId);
      if (Number(totals?.n ?? 0) >= EDITOR_DRAFT_MAX_RECORDS)
        throw new Error("too many editor drafts");
      if (Number(totals?.total ?? 0) + size > EDITOR_DRAFT_MAX_TOTAL_BYTES)
        throw new Error("editor drafts are too large");
      await db
        .prepare(
          `INSERT INTO editor_drafts(document_id,path,payload_json,revision,payload_digest,bytes,hidden,updated_at)
           VALUES(?,?,?,?,?,?,0,?)
           ON CONFLICT(document_id) DO UPDATE SET path=excluded.path, payload_json=excluded.payload_json,
             revision=excluded.revision, payload_digest=excluded.payload_digest, bytes=excluded.bytes,
             hidden=0, updated_at=excluded.updated_at`,
        )
        .run(
          payload.documentId,
          payload.path,
          json,
          payload.revision,
          payloadDigest,
          size,
          this.now(),
        );
    });
    return {
      documentId: payload.documentId,
      revision: payload.revision,
      payloadDigest,
      textDigest: sha(payload.text),
      serializedTextDigest: sha(serialized(payload)),
      baselineDigest: sha(payload.diskBaseline),
    };
  }

  /**
   * Stores a draft kept from elsewhere (the old desktop store) under the same size limits as
   * `put`, keeping its own time and hidden state. A document the Host already has a draft for is
   * never replaced; returns whether the draft was stored.
   */
  async adopt(
    payload: EditorDraftPayload,
    kept: { updatedAt: number; hidden: boolean },
  ): Promise<boolean> {
    const { json, size, payloadDigest } = measure(payload);
    await this.ready;
    return await this.write(async () => {
      const db = this.store.db;
      if (
        await db.prepare("SELECT 1 FROM editor_drafts WHERE document_id=?").get(payload.documentId)
      )
        return false;
      const totals = await db
        .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS total FROM editor_drafts")
        .get();
      if (Number(totals?.n ?? 0) >= EDITOR_DRAFT_MAX_RECORDS)
        throw new Error("too many editor drafts");
      if (Number(totals?.total ?? 0) + size > EDITOR_DRAFT_MAX_TOTAL_BYTES)
        throw new Error("editor drafts are too large");
      await db
        .prepare(
          `INSERT INTO editor_drafts(document_id,path,payload_json,revision,payload_digest,bytes,hidden,updated_at)
           VALUES(?,?,?,?,?,?,?,?)`,
        )
        .run(
          payload.documentId,
          payload.path,
          json,
          payload.revision,
          payloadDigest,
          size,
          kept.hidden ? 1 : 0,
          kept.updatedAt,
        );
      return true;
    });
  }

  async read(documentId: string): Promise<EditorDraftPayload | null> {
    await this.ready;
    const row = await this.query(() =>
      this.store.db
        .prepare("SELECT payload_json FROM editor_drafts WHERE document_id=?")
        .get(documentId),
    );
    if (!row) return null;
    try {
      return JSON.parse(String(row.payload_json)) as EditorDraftPayload;
    } catch {
      return null;
    }
  }

  async clear(
    documentId: string,
    revision: number,
    payloadDigest: string,
  ): Promise<{ cleared: boolean }> {
    await this.ready;
    return await this.write(async () => {
      const result = await this.store.db
        .prepare(
          "DELETE FROM editor_drafts WHERE document_id=? AND revision=? AND payload_digest=?",
        )
        .run(documentId, revision, payloadDigest);
      return { cleared: Number(result.changes) > 0 };
    });
  }

  async inventory(options?: { hidden?: boolean }): Promise<EditorDraftsInventoryResult> {
    await this.ready;
    const hidden = options?.hidden ? 1 : 0;
    const rows = await this.query(() =>
      this.store.db
        .prepare(
          "SELECT document_id, path, payload_json, revision, payload_digest, bytes, updated_at FROM editor_drafts WHERE hidden=? ORDER BY updated_at DESC",
        )
        .all(hidden),
    );
    return {
      drafts: rows.map((row) => {
        // An unreadable row stays listed as unsaved: worktree removal relies on seeing it.
        let serializedTextDigest = String(row.payload_digest);
        let baselineDigest = sha("");
        try {
          const payload = JSON.parse(String(row.payload_json)) as EditorDraftPayload;
          const text = sha(serialized(payload));
          baselineDigest = sha(payload.diskBaseline);
          serializedTextDigest = text;
        } catch {
          // Keep the unsaved digests above.
        }
        return {
          documentId: String(row.document_id),
          path: String(row.path),
          revision: Number(row.revision),
          payloadDigest: String(row.payload_digest),
          serializedTextDigest,
          baselineDigest,
          bytes: Number(row.bytes),
          updatedAt: Number(row.updated_at),
        };
      }),
    };
  }

  async hide(
    documentId: string,
    revision: number,
    payloadDigest: string,
  ): Promise<{ hidden: boolean }> {
    await this.ready;
    return await this.write(async () => {
      const result = await this.store.db
        .prepare(
          "UPDATE editor_drafts SET hidden=1 WHERE document_id=? AND revision=? AND payload_digest=?",
        )
        .run(documentId, revision, payloadDigest);
      return { hidden: Number(result.changes) > 0 };
    });
  }
}
