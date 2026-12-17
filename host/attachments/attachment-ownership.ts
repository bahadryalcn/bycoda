import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { HostStore } from "../store";
import { attachmentPath, collectAttachmentGarbage, type AttachmentScanResume } from "./attachments";
export const ATTACHMENT_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
/** Renew incomplete-file claim timestamps once per hour (well inside the 7-day grace). */
const CLAIM_REFRESH_WINDOW_MS = 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** The first sweep waits out start-up: on a cold page cache one slice held the queue 3 s. */
const STARTUP_SWEEP_DELAY_MS = 5 * 60 * 1000;
/** Pause between slices of one sweep, so queued database requests run first. */
const SLICE_PAUSE_MS = 25;
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
/** Complete offline drafts retain non-expiring claims. Only explicitly managed
 * uploads are candidates; files made by older clients remain unknown/pinned. */
export class AttachmentOwnership {
  private timer?: ReturnType<typeof setInterval>;
  private firstSweep?: ReturnType<typeof setTimeout>;
  private sweeping?: Promise<string[]>;
  private closed = false;
  private cursor = "";
  /** The sweep in progress: its candidate page and where the reference scan stopped. */
  private pass?: { eligible: Set<string>; resume: AttachmentScanResume };
  readonly ready: Promise<void>;
  constructor(
    private readonly store: HostStore,
    private readonly now = Date.now,
  ) {
    this.ready = this.store.db.scope(async () => await this.initialize());
    void this.ready.catch(() => undefined);
  }
  private async initialize(): Promise<void> {
    await this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS attachment_ownership_files (
        id TEXT PRIMARY KEY, legacy INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attachment_ownership_claims (
        id TEXT NOT NULL, principal TEXT NOT NULL, owner_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL, claim_id TEXT NOT NULL DEFAULT '', PRIMARY KEY(id, principal, owner_id, claim_id)
      );
      CREATE INDEX IF NOT EXISTS attachment_ownership_claim_expiry
        ON attachment_ownership_claims(id, updated_at);
      CREATE INDEX IF NOT EXISTS attachment_ownership_claim_owner
        ON attachment_ownership_claims(principal, owner_id, id, claim_id);
      CREATE TABLE IF NOT EXISTS attachment_question_claims (
        id TEXT PRIMARY KEY, principal TEXT NOT NULL, session_id TEXT NOT NULL,
        run_id TEXT NOT NULL, request_id INTEGER NOT NULL, occurrence_id TEXT NOT NULL
      );
    `);
  }
  async bindQuestion(
    principal: string,
    id: string,
    sessionId: string,
    runId: string,
    requestId: number,
    occurrenceId: string,
  ): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      const path = attachmentPath(this.store, id);
      if (id !== id.toLowerCase()) throw new Error("Question attachment ID must be lowercase");
      await this.store.transaction(async () => {
        const old = await this.store.db
          .prepare("SELECT * FROM attachment_question_claims WHERE id=?")
          .get(id);
        if (old) {
          if (
            old.principal !== principal ||
            old.session_id !== sessionId ||
            old.run_id !== runId ||
            old.request_id !== requestId ||
            old.occurrence_id !== occurrenceId
          )
            throw new Error("Attachment belongs to another question");
          return;
        }
        if (lstatSync(path, { throwIfNoEntry: false }))
          throw new Error("Existing attachment cannot be bound to a question");
        await this.store.db
          .prepare("INSERT INTO attachment_question_claims VALUES(?,?,?,?,?,?)")
          .run(id, principal, sessionId, runId, requestId, occurrenceId);
      });
    });
  }
  async assertQuestion(
    principal: string,
    ids: string[],
    sessionId: string,
    runId: string,
    requestId: number,
    occurrenceId: string,
  ): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      for (const id of ids) {
        attachmentPath(this.store, id);
        const row = await this.store.db
          .prepare("SELECT * FROM attachment_question_claims WHERE id=?")
          .get(id);
        if (
          !row ||
          row.principal !== principal ||
          row.session_id !== sessionId ||
          row.run_id !== runId ||
          row.request_id !== requestId ||
          row.occurrence_id !== occurrenceId
        )
          throw new Error("Attachment does not belong to this question");
      }
    });
  }
  async assertUnboundUpload(id: string): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      attachmentPath(this.store, id);
      if (
        await this.store.db
          .prepare("SELECT id FROM attachment_question_claims WHERE id=?")
          .get(id.toLowerCase())
      )
        throw new Error("Question attachment requires its original binding");
    });
  }
  private validateIds(raw: readonly string[]): string[] {
    return [...new Set(raw)].map((id) => {
      attachmentPath(this.store, id);
      if (id !== id.toLowerCase())
        throw new Error("Managed attachment IDs must use lowercase UUIDs");
      return id;
    });
  }
  private parse(input: Record<string, unknown>): {
    ids: string[];
    ownerId: string;
    claimId: string;
  } {
    if (
      typeof input.ownerId !== "string" ||
      input.ownerId.length > 128 ||
      !input.ownerId.trim() ||
      hasControlCharacter(input.ownerId)
    )
      throw new Error("Invalid attachment owner ID");
    if (
      !Array.isArray(input.ids) ||
      input.ids.length > 20 ||
      input.ids.some((id) => typeof id !== "string")
    )
      throw new Error("Invalid attachment ownership IDs");
    if (
      input.claimId !== undefined &&
      (typeof input.claimId !== "string" ||
        input.claimId.length > 128 ||
        (input.claimId.length > 0 && !input.claimId.trim()) ||
        hasControlCharacter(input.claimId))
    )
      throw new Error("Invalid attachment claim ID");
    const ids = this.validateIds(input.ids as string[]);
    return {
      ids,
      ownerId: input.ownerId,
      claimId: typeof input.claimId === "string" ? input.claimId : "",
    };
  }
  private async claimValidated(
    principal: string,
    ids: readonly string[],
    ownerId: string,
    claimId: string,
  ): Promise<void> {
    if (!ids.length) return;
    const actor = createHash("sha256").update(principal).digest("hex");
    const now = this.now();
    const existing = await this.store.db
      .prepare(
        `SELECT
          req.value AS id,
          file.id AS file_exists,
          file.complete AS file_complete,
          file.updated_at AS file_updated_at,
          claim.updated_at AS claim_updated_at
        FROM json_each(?) req
        LEFT JOIN attachment_ownership_files file ON file.id = req.value
        LEFT JOIN attachment_ownership_claims claim
          ON claim.id = req.value AND claim.principal = ? AND claim.owner_id = ? AND claim.claim_id = ?`,
      )
      .all(JSON.stringify(ids), actor, ownerId, claimId);
    const newFiles: Array<[string, number, number]> = [];
    const refreshFiles: Array<[number, string]> = [];
    const claimsToUpsert: Array<[string, string, string, number, string]> = [];
    for (const row of existing) {
      const id = String(row.id);
      const hasFile = row.file_exists !== null && row.file_exists !== undefined;
      const complete = Number(row.file_complete ?? 0) === 1;
      const fileUpdatedAt =
        row.file_updated_at === null || row.file_updated_at === undefined
          ? undefined
          : Number(row.file_updated_at);
      const claimUpdatedAt =
        row.claim_updated_at === null || row.claim_updated_at === undefined
          ? undefined
          : Number(row.claim_updated_at);
      const claimNeedsWrite =
        claimUpdatedAt === undefined ||
        (!complete && (now < claimUpdatedAt || now - claimUpdatedAt >= CLAIM_REFRESH_WINDOW_MS));
      if (!hasFile) {
        // A new ownership claim cannot retroactively establish the owners of an
        // existing legacy file, even when its bytes happen to match.
        const preexisting = !!lstatSync(attachmentPath(this.store, id), {
          throwIfNoEntry: false,
        });
        newFiles.push([id, preexisting ? 1 : 0, now]);
      } else if (
        !complete &&
        (fileUpdatedAt === undefined ||
          now < fileUpdatedAt ||
          now - fileUpdatedAt >= CLAIM_REFRESH_WINDOW_MS)
      ) {
        refreshFiles.push([now, id]);
      }
      if (claimNeedsWrite) claimsToUpsert.push([id, actor, ownerId, now, claimId]);
    }
    if (!newFiles.length && !refreshFiles.length && !claimsToUpsert.length) return;
    await this.store.transaction(async () => {
      if (newFiles.length)
        await this.store.db.runMany(
          "INSERT INTO attachment_ownership_files(id,legacy,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at",
          newFiles,
        );
      if (refreshFiles.length)
        await this.store.db.runMany(
          "UPDATE attachment_ownership_files SET updated_at=? WHERE id=?",
          refreshFiles,
        );
      if (claimsToUpsert.length)
        await this.store.db.runMany(
          "INSERT INTO attachment_ownership_claims VALUES(?,?,?,?,?) ON CONFLICT(id,principal,owner_id,claim_id) DO UPDATE SET updated_at=excluded.updated_at",
          claimsToUpsert,
        );
    });
  }
  async claim(principal: string, input: Record<string, unknown>): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      const { ids, ownerId, claimId } = this.parse(input);
      await this.claimValidated(principal, ids, ownerId, claimId);
    });
  }
  /** Called before status/upload; absent ownership is a permanent compatibility pin. */
  async touch(principal: string, input: Record<string, unknown>): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      const id = String(input.id ?? "");
      attachmentPath(this.store, id);
      if (input.ownerId !== undefined || input.claimId !== undefined)
        await this.claim(principal, { ids: [id], ownerId: input.ownerId, claimId: input.claimId });
      else
        await this.store.db
          .prepare(
            "INSERT INTO attachment_ownership_files(id,legacy,updated_at) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET legacy=1,updated_at=excluded.updated_at",
          )
          .run(id.toLowerCase(), this.now());
    });
  }
  async uploaded(input: Record<string, unknown>, offset: number): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      if (offset !== input.size) return;
      const id = String(input.id ?? "");
      const info = lstatSync(attachmentPath(this.store, id), { throwIfNoEntry: false });
      if (info?.isFile() && info.size === input.size)
        await this.store.db
          .prepare("UPDATE attachment_ownership_files SET complete=1,updated_at=? WHERE id=?")
          .run(this.now(), id.toLowerCase());
    });
  }
  async release(principal: string, input: Record<string, unknown>): Promise<void> {
    return this.store.db.scope(async () => {
      await this.ready;
      const { ids, ownerId, claimId } = this.parse(input);
      if (!ids.length) return;
      const actor = createHash("sha256").update(principal).digest("hex");
      const existing = (
        await this.store.db
          .prepare(
            `SELECT id FROM attachment_ownership_claims
             WHERE principal=? AND owner_id=? AND claim_id=?
               AND id IN (SELECT value FROM json_each(?))`,
          )
          .all(actor, ownerId, claimId, JSON.stringify(ids))
      ).map((row) => String(row.id));
      if (!existing.length) return;
      const now = this.now();
      const json = JSON.stringify(existing);
      await this.store.transaction(async () => {
        await this.store.db
          .prepare(
            `DELETE FROM attachment_ownership_claims
             WHERE principal=? AND owner_id=? AND claim_id=?
               AND id IN (SELECT value FROM json_each(?))`,
          )
          .run(actor, ownerId, claimId, json);
        await this.store.db
          .prepare(
            `UPDATE attachment_ownership_files SET updated_at=?
             WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .run(now, json);
      });
    });
  }
  /** Read-only recovery inventory for one authenticated device and owner. A
   * queue response can establish claims whose response never reached its client. */
  async claims(
    principal: string,
    input: Record<string, unknown>,
  ): Promise<{
    claims: Array<{
      id: string;
      claimId: string;
    }>;
    next?: {
      id: string;
      claimId: string;
    };
  }> {
    await this.ready;
    const db = this.store.db;
    // Nested reads reuse the existing lease without a new admission check.
    if (db.ownsReadScope && !db.ownsScope) await db.checkAuthorization();
    return db.readScope(async () => {
      const { ownerId } = this.parse({ ids: [], ownerId: input.ownerId });
      let afterId = "",
        afterClaimId = "";
      if (input.after !== undefined) {
        if (!input.after || typeof input.after !== "object" || Array.isArray(input.after))
          throw new Error("Invalid attachment claims cursor");
        const cursor = input.after as Record<string, unknown>;
        if (typeof cursor.id !== "string" || typeof cursor.claimId !== "string")
          throw new Error("Invalid attachment claims cursor");
        try {
          this.parse({ ids: [cursor.id], ownerId, claimId: cursor.claimId });
        } catch {
          throw new Error("Invalid attachment claims cursor");
        }
        afterId = cursor.id;
        afterClaimId = cursor.claimId;
      }
      const actor = createHash("sha256").update(principal).digest("hex");
      const rows = await this.store.db
        .prepare(`
      SELECT id,claim_id FROM attachment_ownership_claims
      WHERE principal=? AND owner_id=? AND (id,claim_id)>(?,?)
      ORDER BY id,claim_id LIMIT 201
    `)
        .all(actor, ownerId, afterId, afterClaimId);
      const claims = rows
        .slice(0, 200)
        .map((row) => ({ id: String(row.id), claimId: String(row.claim_id) }));
      return { claims, ...(rows.length > 200 ? { next: claims.at(-1)! } : {}) };
    });
  }
  async validateExposure(input: Record<string, unknown>): Promise<void> {
    await this.ready;
    const db = this.store.db;
    // Nested reads reuse the existing lease without a new admission check.
    if (db.ownsReadScope && !db.ownsScope) await db.checkAuthorization();
    return db.readScope(() => {
      if (input.ownerId !== undefined || input.claimId !== undefined)
        this.parse({ ids: [], ownerId: input.ownerId, claimId: input.claimId });
    });
  }
  /** A queue response may become an offline draft before its server row is
   * removed by another device. Establish that ownership before exposing IDs. */
  async expose(
    principal: string,
    ids: readonly string[],
    input: Record<string, unknown>,
  ): Promise<void> {
    if (ids.length === 0) return this.validateExposure(input);
    return this.store.db.scope(async () => {
      await this.ready;
      const managed = input.ownerId !== undefined || input.claimId !== undefined;
      const parsed = managed
        ? this.parse({ ids: [], ownerId: input.ownerId, claimId: input.claimId })
        : undefined;
      const unique = [...new Set(ids)];
      if (managed) {
        const validated = this.validateIds(unique);
        await this.claimValidated(principal, validated, parsed!.ownerId, parsed!.claimId);
      } else {
        // Older clients do not report when a cached queue becomes a local
        // draft. Their unknown references must conservatively pin known files.
        await this.store.transaction(async () => {
          const now = this.now();
          await this.store.db.runMany(
            "UPDATE attachment_ownership_files SET legacy=1,updated_at=? WHERE id=?",
            unique.map((id) => [now, id.toLowerCase()]),
          );
        });
      }
    });
  }
  /** Startup/hourly sweeps are bounded, non-overlapping and never touch legacy files. */
  async collect(): Promise<string[]> {
    if (this.closed) return [];
    if (this.sweeping) return this.sweeping;
    const operation = this.collectSliced();
    this.sweeping = operation;
    const clear = () => {
      if (this.sweeping === operation) this.sweeping = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }
  /** One sweep as several short database scopes, not one long one. */
  private async collectSliced(): Promise<string[]> {
    try {
      for (;;) {
        const removed = await this.collectScoped();
        if (!this.pass || this.closed) return removed;
        await new Promise<void>((resolve) => setTimeout(resolve, SLICE_PAUSE_MS));
      }
    } catch (error) {
      this.pass = undefined;
      throw error;
    }
  }
  private async collectScoped(): Promise<string[]> {
    await this.ready;
    if (this.closed) return [];
    const now = this.now();
    const current = this.pass ?? (await this.startPass(now));
    this.pass = current;
    const { eligible, resume } = current;
    const operation = await this.slice(now, eligible, resume);
    if (!resume.pending) this.pass = undefined;
    return operation;
  }
  /** The next page of candidate files, and the cursor to continue from. */
  private async startPass(
    now: number,
  ): Promise<{ eligible: Set<string>; resume: AttachmentScanResume }> {
    return this.store.db.readScope(async () => {
      const page = async (after: string) =>
        await this.store.db
          .prepare("SELECT id FROM attachment_ownership_files WHERE id>? ORDER BY id LIMIT 1000")
          .all(after);
      let after = this.cursor;
      let rows = await page(after);
      if (!rows.length && after) {
        after = "";
        rows = await page(after);
      }
      const end = rows.length ? String(rows.at(-1)!.id) : after;
      // Bound eligibility work as well as deletion: an archive of non-expiring
      // offline claims must not force a synchronous full-ledger query per hour.
      const eligible = new Set(
        (
          await this.store.db
            .prepare(`
    SELECT file.id FROM attachment_ownership_files file
    WHERE file.id>? AND file.id<=? AND file.legacy=0 AND file.updated_at<=? AND NOT EXISTS (
      SELECT 1 FROM attachment_ownership_claims claim WHERE claim.id=file.id
        AND (file.complete=1 OR claim.updated_at>?)
    ) ORDER BY file.id LIMIT 200
    `)
            .all(after, end, now - ATTACHMENT_GRACE_MS, now - ATTACHMENT_GRACE_MS)
        ).map((row) => String(row.id)),
      );
      this.cursor = eligible.size === 200 ? Array.from(eligible).at(-1)! : end;
      return { eligible, resume: {} };
    });
  }
  private slice(
    now: number,
    eligible: Set<string>,
    resume: AttachmentScanResume,
  ): Promise<string[]> {
    const operation = collectAttachmentGarbage(
      this.store,
      async () => {
        if (this.closed) return undefined;
        // Claims may have arrived while the reference scan yielded. Recheck
        // synchronously in the same final phase as reference scanning/deletion.
        // Only remove proven eligible IDs from protection. Missing rows stay protected.
        const protectedIds = new Set(eligible);
        const cutoff = now - ATTACHMENT_GRACE_MS;
        const rows = await this.store.db
          .prepare(`SELECT file.id FROM attachment_ownership_files file
            WHERE file.id IN (SELECT value FROM json_each(?))
              AND file.legacy=0 AND file.updated_at<=? AND NOT EXISTS (
                SELECT 1 FROM attachment_ownership_claims claim
                WHERE claim.id=file.id AND (file.complete=1 OR claim.updated_at>?)
              )`)
          .all(JSON.stringify([...eligible]), cutoff, cutoff);
        for (const row of rows) protectedIds.delete(String(row.id));
        return protectedIds;
      },
      now,
      ATTACHMENT_GRACE_MS,
      eligible,
      async (id) => {
        await this.store.db.prepare("DELETE FROM attachment_ownership_claims WHERE id=?").run(id);
        await this.store.db.prepare("DELETE FROM attachment_ownership_files WHERE id=?").run(id);
      },
      () => !this.closed,
      resume,
    );
    return operation;
  }
  async start(): Promise<void> {
    await this.ready;
    if (this.timer || this.closed) return;
    const sweep = () =>
      this.store.db.outsideScope(() => {
        void this.collect().catch(
          (error: unknown) =>
            !this.closed &&
            console.error(
              "Attachment maintenance deferred:",
              (error instanceof Error ? error.message : String(error)).slice(0, 300),
            ),
        );
      });
    this.timer = this.store.db.outsideScope(() => setInterval(sweep, SWEEP_INTERVAL_MS));
    this.timer.unref?.();
    this.firstSweep = this.store.db.outsideScope(() => setTimeout(sweep, STARTUP_SWEEP_DELAY_MS));
    this.firstSweep.unref?.();
  }
  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.firstSweep);
    this.timer = undefined;
    this.firstSweep = undefined;
  }
}
