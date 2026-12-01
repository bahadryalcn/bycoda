import { createHash } from "node:crypto";
import {
  ASSISTANT_DRAFT_BACKUP_PAGE,
  type AssistantDraftBackupsListResult,
  type AssistantDraftBackupsReadResult,
  type AssistantDraftBackupsSaveResult,
} from "../../src/shared/model/host-contracts/assistant-draft-backups";
import type { HostStore } from "../store";

type Thread = { environmentId: string; threadId: string };

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Replaced Assistant Room drafts, durable in host.db. Nothing here removes one. */
export class AssistantDraftBackups {
  declare private readonly store: HostStore;
  readonly ready: Promise<void>;
  constructor(store: HostStore) {
    this.store = store;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS assistant_draft_backups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, hash TEXT NOT NULL,
        text TEXT NOT NULL, bytes INTEGER NOT NULL, saved_at INTEGER,
        UNIQUE(environment_id, thread_id, hash)
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  async list(thread: Thread & { before?: number }): Promise<AssistantDraftBackupsListResult> {
    await this.ready;
    const rows = await this.store.db
      .prepare(
        "SELECT id, hash, bytes, saved_at FROM assistant_draft_backups WHERE environment_id=? AND thread_id=? AND id<? ORDER BY id DESC LIMIT ?",
      )
      .all(
        thread.environmentId,
        thread.threadId,
        thread.before ?? Number.MAX_SAFE_INTEGER,
        ASSISTANT_DRAFT_BACKUP_PAGE + 1,
      );
    const page = rows.slice(0, ASSISTANT_DRAFT_BACKUP_PAGE);
    return {
      backups: page.map((row) => ({
        hash: String(row.hash),
        bytes: Number(row.bytes),
        savedAt: row.saved_at == null ? null : Number(row.saved_at),
      })),
      ...(rows.length > page.length ? { next: Number(page[page.length - 1].id) } : {}),
    };
  }

  async read(thread: Thread & { hash: string }): Promise<AssistantDraftBackupsReadResult> {
    await this.ready;
    const row = await this.store.db
      .prepare(
        "SELECT text, saved_at FROM assistant_draft_backups WHERE environment_id=? AND thread_id=? AND hash=?",
      )
      .get(thread.environmentId, thread.threadId, thread.hash);
    if (!row) throw new Error("This saved draft is unavailable.");
    return {
      text: String(row.text),
      savedAt: row.saved_at == null ? null : Number(row.saved_at),
    };
  }

  /** The same text saved again becomes the newest backup instead of a second one. */
  async save(
    backup: Thread & { text: string; savedAt: number },
  ): Promise<AssistantDraftBackupsSaveResult> {
    const hash = digest(backup.text);
    await this.write("REPLACE", backup, hash);
    return { hash };
  }

  /** An imported draft; one the Host already holds stays as it is. Returns whether it was new. */
  async adopt(backup: Thread & { text: string; savedAt: number | null }): Promise<boolean> {
    return (await this.write("IGNORE", backup, digest(backup.text))) > 0;
  }

  private async write(
    conflict: "REPLACE" | "IGNORE",
    backup: Thread & { text: string; savedAt: number | null },
    hash: string,
  ): Promise<number> {
    await this.ready;
    return this.store.transaction(async () => {
      const result = await this.store.db
        .prepare(
          `INSERT OR ${conflict} INTO assistant_draft_backups(environment_id,thread_id,hash,text,bytes,saved_at) VALUES(?,?,?,?,?,?)`,
        )
        .run(
          backup.environmentId,
          backup.threadId,
          hash,
          backup.text,
          Buffer.byteLength(backup.text, "utf8"),
          backup.savedAt,
        );
      return Number(result.changes);
    }, "critical");
  }
}
