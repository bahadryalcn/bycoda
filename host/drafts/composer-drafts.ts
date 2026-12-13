import {
  COMPOSER_DRAFT_MAX_BYTES,
  type ComposerDraftEntry,
  type ComposerDraftsListResult,
  type ComposerDraftsWriteResult,
} from "../../src/shared/model/host-contracts/composer-drafts";
import type { HostStore } from "../store";

/** Unsent composer text per conversation, durable in host.db. */
export class ComposerDrafts {
  declare private readonly store: HostStore;
  declare private readonly now: typeof Date.now;
  readonly ready: Promise<void>;
  // Distinguishes a new host instance from an older instance with the same write count.
  private version = Date.now();
  constructor(store: HostStore, now = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS composer_drafts (
        session_id TEXT PRIMARY KEY,
        draft_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`),
    );
    void this.ready.catch(() => undefined);
  }
  get revision() {
    return this.version;
  }

  /** Newest first. A row that no longer parses is skipped rather than failing the list. */
  async list(): Promise<ComposerDraftsListResult> {
    await this.ready;
    const rows = await this.store.db.readScope(() =>
      this.store.db
        .prepare("SELECT session_id, draft_json FROM composer_drafts ORDER BY updated_at DESC")
        .all(),
    );
    const drafts: ComposerDraftEntry[] = [];
    for (const row of rows) {
      try {
        const draft: unknown = JSON.parse(String(row.draft_json));
        if (draft && typeof draft === "object" && !Array.isArray(draft))
          drafts.push({
            sessionId: String(row.session_id),
            draft: draft as Record<string, unknown>,
          });
      } catch {
        /* an unreadable row is skipped */
      }
    }
    return { drafts, revision: this.version };
  }

  async set(sessionId: string, draft: Record<string, unknown>): Promise<ComposerDraftsWriteResult> {
    const json = JSON.stringify(draft);
    if (Buffer.byteLength(json, "utf8") > COMPOSER_DRAFT_MAX_BYTES)
      throw new Error("draft is too large");
    await this.ready;
    await this.store.transaction(async () => {
      await this.store.db
        .prepare(
          "INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET draft_json=excluded.draft_json, updated_at=excluded.updated_at",
        )
        .run(sessionId, json, this.now());
    });
    return { revision: ++this.version };
  }

  async clear(sessionId: string): Promise<ComposerDraftsWriteResult> {
    await this.ready;
    await this.store.transaction(async () => {
      await this.store.db.prepare("DELETE FROM composer_drafts WHERE session_id=?").run(sessionId);
    });
    return { revision: ++this.version };
  }
}
