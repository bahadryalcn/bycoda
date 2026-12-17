import { randomBytes } from "node:crypto";
import {
  COMPOSER_DRAFT_MAX_BYTES,
  type ComposerDraftEntry,
  type ComposerDraftsListParams,
  type ComposerDraftsListResult,
  type ComposerDraftsWriteResult,
} from "../../src/shared/model/host-contracts/composer-drafts";
import type { HostStore } from "../store";

// Keep pasted bytes out of orphan checks. Imports, direct SQL edits and downgraded Hosts
// rely on these triggers; normal ComposerDrafts.set() writes bypass them inside their
// transaction via composer_draft_index_guard and write derived ids directly.
// NULL means unreadable, never an empty list of retained references.
const fileIds = (source: "NEW.draft_json" | "d.draft_json") => `CASE
  WHEN NOT json_valid(${source}) THEN NULL
  WHEN json_type(${source}) <> 'object' THEN NULL
  WHEN json_type(${source}, '$.attachments') IS NULL THEN '[]'
  WHEN json_type(${source}, '$.attachments') = 'array' THEN (
    SELECT json_group_array(CASE WHEN item.type='object' THEN
      CASE WHEN json_type(item.value,'$.id')='text' THEN json_extract(item.value,'$.id') END
    END) FROM json_each(${source}, '$.attachments') item
  ) END`;

const updateInventory = `
  INSERT INTO composer_draft_files(session_id,ids) VALUES(NEW.session_id,${fileIds("NEW.draft_json")})
    ON CONFLICT(session_id) DO UPDATE SET ids=excluded.ids WHERE ids IS NOT excluded.ids;`;

const WRITE_VIEW_SQL = `CREATE VIEW composer_draft_write(session_id,draft_json,updated_at,ids)
  AS SELECT NULL,NULL,NULL,NULL WHERE 0`;

const INVENTORY_TRIGGERS = {
  // One statement across the worker boundary. A failed index or guard write
  // rolls back the entire statement, even inside a caller-owned transaction.
  composer_draft_save: `CREATE TRIGGER composer_draft_save INSTEAD OF INSERT ON composer_draft_write
  BEGIN
    INSERT INTO composer_draft_index_guard(session_id) VALUES(NEW.session_id);
    INSERT INTO composer_drafts(session_id,draft_json,updated_at)
      VALUES(NEW.session_id,NEW.draft_json,NEW.updated_at)
      ON CONFLICT(session_id) DO UPDATE SET draft_json=excluded.draft_json, updated_at=excluded.updated_at;
    INSERT INTO composer_draft_files(session_id,ids) VALUES(NEW.session_id,NEW.ids)
      ON CONFLICT(session_id) DO UPDATE SET ids=excluded.ids WHERE ids IS NOT excluded.ids;
    DELETE FROM composer_draft_index_guard WHERE session_id=NEW.session_id;
  END`,
  composer_draft_insert: `CREATE TRIGGER composer_draft_insert AFTER INSERT ON composer_drafts
  WHEN NOT EXISTS (SELECT 1 FROM composer_draft_index_guard WHERE session_id=NEW.session_id)
  BEGIN
    ${updateInventory}
  END`,
  composer_draft_update: `CREATE TRIGGER composer_draft_update AFTER UPDATE OF session_id,draft_json ON composer_drafts
  WHEN NOT EXISTS (SELECT 1 FROM composer_draft_index_guard WHERE session_id=NEW.session_id)
  BEGIN
    DELETE FROM composer_draft_files WHERE OLD.session_id<>NEW.session_id AND session_id=OLD.session_id;
    ${updateInventory}
  END`,
  composer_draft_delete: `CREATE TRIGGER composer_draft_delete AFTER DELETE ON composer_drafts
  BEGIN
    DELETE FROM composer_draft_files WHERE session_id=OLD.session_id;
  END`,
} as const;

const schemaSql = `
  CREATE TABLE IF NOT EXISTS composer_drafts (
    session_id TEXT PRIMARY KEY,
    draft_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS composer_drafts_updated ON composer_drafts(updated_at DESC);
  CREATE TABLE IF NOT EXISTS composer_draft_files(session_id TEXT PRIMARY KEY, ids TEXT);
  CREATE TABLE IF NOT EXISTS composer_draft_index_guard(session_id TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS composer_draft_stamps(session_id TEXT PRIMARY KEY, stamp TEXT NOT NULL) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS draft_stamp_insert AFTER INSERT ON composer_drafts BEGIN
    INSERT INTO composer_draft_stamps VALUES(NEW.session_id, hex(randomblob(16)))
      ON CONFLICT(session_id) DO UPDATE SET stamp=excluded.stamp;
  END;
  CREATE TRIGGER IF NOT EXISTS draft_stamp_update AFTER UPDATE OF session_id,draft_json ON composer_drafts BEGIN
    DELETE FROM composer_draft_stamps WHERE session_id=OLD.session_id AND OLD.session_id<>NEW.session_id;
    INSERT INTO composer_draft_stamps VALUES(NEW.session_id, hex(randomblob(16)))
      ON CONFLICT(session_id) DO UPDATE SET stamp=excluded.stamp;
  END;
  CREATE TRIGGER IF NOT EXISTS draft_stamp_delete AFTER DELETE ON composer_drafts BEGIN
    DELETE FROM composer_draft_stamps WHERE session_id=OLD.session_id;
  END;`;

const backfillSql = `
  INSERT INTO composer_draft_files(session_id,ids)
    SELECT d.session_id,${fileIds("d.draft_json")} FROM composer_drafts d
    WHERE NOT EXISTS(SELECT 1 FROM composer_draft_files f WHERE f.session_id=d.session_id);`;

const writeDraftSql =
  "INSERT INTO composer_draft_write(session_id,draft_json,updated_at,ids) VALUES(?,?,?,?)";
// A legacy writer can replace the end of a file without changing its
// length, id, timestamp or prefix. Read the stamp in the same snapshot.
const stampSql =
  "(SELECT stamp FROM composer_draft_stamps s WHERE s.session_id=composer_drafts.session_id)";
const fullListSelectSql = `SELECT session_id, draft_json, updated_at, octet_length(draft_json) AS row_bytes, ${stampSql} AS stamp FROM composer_drafts`;
// CASE is lazy. Only fetch overflow pages on a miss, with stamps and bodies
// checked in one SQLite snapshot, including writes made by older Hosts.
const warmListSelectSql = `SELECT d.session_id, d.updated_at, s.stamp,
  octet_length(d.draft_json) AS row_bytes,
  CASE WHEN (d.session_id, s.stamp) IN (SELECT key, value FROM json_each(?))
    THEN NULL ELSE d.draft_json END AS draft_json
  FROM composer_drafts d LEFT JOIN composer_draft_stamps s ON s.session_id=d.session_id`;
type ListedBodies = Map<string, { stamp: string; raw: string }>;
const LIST_BODY_BUDGET = 8 * 1024 * 1024;
const peekLayoutSql =
  "SELECT octet_length(draft_json) AS row_bytes, substr(draft_json, 1, 1) AS first_ch FROM composer_drafts WHERE session_id=?";
const insertIndexGuardSql = "INSERT INTO composer_draft_index_guard(session_id) VALUES(?)";
const deleteIndexGuardSql = "DELETE FROM composer_draft_index_guard WHERE session_id=?";
const compactPatchDraftSql = `UPDATE composer_drafts
  SET draft_json = CAST(CAST(? AS BLOB) || substr(CAST(draft_json AS BLOB), ?) AS TEXT),
      updated_at = ?
  WHERE session_id = ?
    AND updated_at = ?
    AND ${stampSql} IS ?
    AND typeof(draft_json) = 'text'
    AND octet_length(draft_json) = ?
    AND substr(draft_json, 1, ?) = ?
    AND EXISTS (
      SELECT 1 FROM composer_draft_files f
      WHERE f.session_id = ? AND f.ids IS ?
    )`;

const MIN_PADDED_DRAFT_BYTES = 16_384;
/**
 * Always reserve a full 8 KiB typing cushion when creating or growing a padded slot so
 * edits near any page boundary (such as 4093/4094 ASCII chars) keep the row size constant
 * and let SQLite reuse unmodified overflow pages in place.
 */
const DRAFT_TEXT_HEADROOM_BYTES = 8_192;
/**
 * Keep an existing padded slot across text shrinkage until unused padding exceeds 64 KiB,
 * preventing boundary oscillation from rewriting megabyte attachment chains to the WAL.
 */
const DRAFT_TEXT_SHRINK_THRESHOLD_BYTES = 65_536;
const MAX_COMPACT_PREFIX_BYTES = 131_072;
const MAX_TRACKED_DRAFT_SESSIONS = 64;
const TAIL_HEAD_CHARS = 64;
const TEXT_PREFIX = '{"text":';
const TEXT_PREFIX_BYTES = Buffer.byteLength(TEXT_PREFIX, "utf8");

type PadSide = "start" | "end";

type DraftPaddingLayout = {
  padSide: PadSide;
  /** Exact UTF-8 byte length of everything in the unpadded JSON except the encoded `text` value. */
  restBytes: number;
  /** Reserved UTF-8 bytes for `JSON.stringify(text)` + whitespace padding. */
  textSlotBytes: number;
};

type CompactTextBaseline = {
  token: string;
  stamp: string | null;
  rowBytes: number;
  prefixBytes: number;
  prefix: string;
  tailBytes: number;
  tailHead: string;
  expectedHead: string;
  expectedHeadChars: number;
  updatedAt: number;
  ids: string;
};

type DraftPaddingCandidate = {
  padSide: PadSide;
  textJson: string;
  textBytes: number;
  restBytes: number;
};

function boundedMapSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function safeSliceHead(text: string, start: number, maxChars: number): string {
  const end = Math.min(text.length, start + maxChars);
  let slice = text.slice(start, end);
  if (slice.length > 0) {
    const last = slice.charCodeAt(slice.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      slice = slice.slice(0, -1);
    }
  }
  return slice;
}

function codePointLength(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    count += 1;
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
  }
  return count;
}

function hasDynamicSerialization(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== "object") return false;
  if (depth > 32) return true;
  if (Array.isArray(value)) {
    if ("toJSON" in value) return true;
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) return true;
      if (hasDynamicSerialization(value[index], depth + 1)) return true;
    }
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return true;
  if ("toJSON" in value) return true;
  for (const name of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, name);
    if (!desc || !desc.enumerable || desc.get || desc.set) return true;
    if (hasDynamicSerialization(desc.value, depth + 1)) return true;
  }
  return false;
}

function paddingCandidateFor(jsonBytes: number, value: unknown): DraftPaddingCandidate | null {
  if (
    jsonBytes < MIN_PADDED_DRAFT_BYTES ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    return null;
  const { text, attachments } = value as Record<string, unknown>;
  if (!Array.isArray(attachments) || !attachments.length || typeof text !== "string") return null;
  const textJson = JSON.stringify(text);
  const textBytes = Buffer.byteLength(textJson, "utf8");
  const restBytes = jsonBytes - textBytes;
  if (restBytes < MIN_PADDED_DRAFT_BYTES) return null;
  // Composer writes text first. Other writers can put the attachment array first.
  const keys = Object.keys(value);
  const padSide: PadSide = keys.indexOf("text") < keys.indexOf("attachments") ? "start" : "end";
  return { padSide, textJson, textBytes, restBytes };
}

function choosePaddingSpace(
  textBytes: number,
  maxSpace: number,
  existingTextSlotBytes: number | undefined,
): number {
  if (existingTextSlotBytes !== undefined && textBytes <= existingTextSlotBytes) {
    const reusedSpace = existingTextSlotBytes - textBytes;
    if (reusedSpace <= maxSpace && reusedSpace <= DRAFT_TEXT_SHRINK_THRESHOLD_BYTES) {
      return reusedSpace;
    }
  }
  return Math.min(DRAFT_TEXT_HEADROOM_BYTES, maxSpace);
}

// SQLite can reuse unmodified overflow pages for a same-size row. Reserve an
// 8 KiB cushion with shrink hysteresis so edits across any page boundary keep
// following attachments at the same byte offset. Use JSON whitespace outside
// the value, leaving the single authoritative row readable by older Hosts.
function formatPaddedStorageJson(
  json: string,
  jsonBytes: number,
  candidate: DraftPaddingCandidate,
  existingLayout: DraftPaddingLayout | undefined,
  onDiskPeek: { rowBytes: number; firstCh: string } | undefined,
): {
  row: string;
  rowBytes: number;
  space: number;
  layout: DraftPaddingLayout;
} {
  let existingTextSlotBytes: number | undefined;
  if (
    existingLayout &&
    existingLayout.padSide === candidate.padSide &&
    existingLayout.restBytes === candidate.restBytes
  ) {
    existingTextSlotBytes = existingLayout.textSlotBytes;
  } else if (!existingLayout && onDiskPeek && onDiskPeek.rowBytes >= jsonBytes) {
    const existingSpace = onDiskPeek.rowBytes - jsonBytes;
    if (
      existingSpace <= DRAFT_TEXT_SHRINK_THRESHOLD_BYTES &&
      ((candidate.padSide === "start" && (existingSpace === 0 || onDiskPeek.firstCh === " ")) ||
        (candidate.padSide === "end" && onDiskPeek.firstCh === "{"))
    ) {
      existingTextSlotBytes = candidate.textBytes + existingSpace;
    }
  }
  const maxSpace = COMPOSER_DRAFT_MAX_BYTES - jsonBytes;
  const space = choosePaddingSpace(candidate.textBytes, maxSpace, existingTextSlotBytes);
  const row =
    space === 0
      ? json
      : candidate.padSide === "start"
        ? " ".repeat(space) + json
        : json + " ".repeat(space);
  return {
    row,
    rowBytes: jsonBytes + space,
    space,
    layout: {
      padSide: candidate.padSide,
      restBytes: candidate.restBytes,
      textSlotBytes: candidate.textBytes + space,
    },
  };
}

function buildCompactBaseline(
  token: string,
  json: string,
  jsonBytes: number,
  leadingSpaces: number,
  textJson: string,
  textBytes: number,
  updatedAt: number,
  ids: string | null,
): CompactTextBaseline | null {
  if (ids === null || !Number.isSafeInteger(updatedAt)) return null;
  const unpaddedPrefix = `${TEXT_PREFIX}${textJson}`;
  const prefixBytes = leadingSpaces + TEXT_PREFIX_BYTES + textBytes;
  if (prefixBytes > MAX_COMPACT_PREFIX_BYTES) return null;
  if (
    !json.startsWith(unpaddedPrefix) ||
    json.charCodeAt(unpaddedPrefix.length) !== 0x2c // ','
  ) {
    return null;
  }
  const tailBytes = jsonBytes - TEXT_PREFIX_BYTES - textBytes;
  if (tailBytes < MIN_PADDED_DRAFT_BYTES) return null;
  const tailHead = safeSliceHead(json, unpaddedPrefix.length, TAIL_HEAD_CHARS);
  if (tailHead.length === 0) return null;
  const prefix = " ".repeat(leadingSpaces) + unpaddedPrefix;
  const expectedHead = prefix + tailHead;
  return {
    token,
    stamp: null,
    rowBytes: leadingSpaces + jsonBytes,
    prefixBytes,
    prefix,
    tailBytes,
    tailHead,
    expectedHead,
    expectedHeadChars: codePointLength(expectedHead),
    updatedAt,
    ids,
  };
}

// Index the exact bytes being stored, including any changes made by a getter or toJSON.
// Plain objects skip the extra megabyte JSON.parse; exotic inputs still parse once outside
// the writer queue. SQLite keeps the fallback trigger for older writers.
function serializedAttachmentIds(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const files = (value as { attachments?: unknown }).attachments;
  if (files === undefined) return "[]";
  if (!Array.isArray(files)) return null;
  const ids: string[] = [];
  for (const file of files) {
    const id: unknown = file?.id;
    if (!id || typeof id !== "string") return null;
    ids.push(id);
  }
  return JSON.stringify(ids);
}

function sortTimestamp(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  if (typeof value === "bigint") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : Number.NEGATIVE_INFINITY;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : Number.NEGATIVE_INFINITY;
  }
  return Number.NEGATIVE_INFINITY;
}

function compareDraftRowsNewestFirst(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): number {
  const aTime = sortTimestamp(a.updated_at);
  const bTime = sortTimestamp(b.updated_at);
  if (aTime === bTime) return 0;
  return bTime > aTime ? 1 : -1;
}

/** Unsent composer text per conversation, durable in host.db. */
export class ComposerDrafts {
  declare private readonly store: HostStore;
  declare private readonly now: typeof Date.now;
  readonly ready: Promise<void>;
  // Distinguishes a new host instance from an older instance with the same write count.
  private version = Date.now();
  private readonly instanceId = randomBytes(8).toString("hex");
  private compactTokenSequence = 0;
  private readonly layouts = new Map<string, DraftPaddingLayout>();
  private readonly compactBaselines = new Map<string, CompactTextBaseline>();
  private listedBodies?: ListedBodies;
  private expireBodies?: NodeJS.Timeout;
  constructor(store: HostStore, now = Date.now) {
    this.store = store;
    this.now = now;
    this.ready = store.transaction(async () => {
      await store.db.exec(schemaSql);
      const schemaRows = await store.db
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE (type='view' AND name='composer_draft_write') OR (type='trigger' AND name IN ('composer_draft_insert','composer_draft_update','composer_draft_delete','composer_draft_save'))",
        )
        .all();
      const existingView = schemaRows.find(
        (row) => row.type === "view" && row.name === "composer_draft_write",
      );
      const viewStale = String(existingView?.sql ?? "") !== WRITE_VIEW_SQL;
      const existingTriggers = new Map(
        schemaRows
          .filter((row) => row.type === "trigger")
          .map((row) => [String(row.name), String(row.sql ?? "")]),
      );
      const statements: string[] = [];
      if (viewStale) {
        statements.push(`DROP VIEW IF EXISTS composer_draft_write;\n${WRITE_VIEW_SQL};`);
      }
      for (const [name, sql] of Object.entries(INVENTORY_TRIGGERS)) {
        // Dropping composer_draft_write also drops its INSTEAD OF trigger.
        const needsRebuild =
          existingTriggers.get(name) !== sql || (viewStale && name === "composer_draft_save");
        if (needsRebuild) {
          statements.push(`DROP TRIGGER IF EXISTS ${name};\n${sql};`);
        }
      }
      if (statements.length) {
        await store.db.exec(statements.join("\n"));
      }
      await store.db.exec(backfillSql);
    });
    void this.ready.catch(() => undefined);
  }
  get revision() {
    return this.version;
  }

  private replaceListedBodies(bodies?: ListedBodies) {
    clearTimeout(this.expireBodies);
    // Replace rather than mutate: a pending read still owns its stamp set.
    this.listedBodies = bodies?.size ? bodies : undefined;
    this.expireBodies = this.listedBodies
      ? setTimeout(() => {
          this.listedBodies = undefined;
          this.expireBodies = undefined;
        }, 5000).unref()
      : undefined;
  }

  private advanceRevision(sessionId: string) {
    if (this.listedBodies?.has(sessionId)) {
      const unchanged = new Map(this.listedBodies);
      unchanged.delete(sessionId);
      this.replaceListedBodies(unchanged);
    }
    return ++this.version;
  }

  private nextCompactToken(): string {
    return `cdt:${this.instanceId}:${++this.compactTokenSequence}`;
  }

  private async readStamp(sessionId: string): Promise<string> {
    const row = await this.store.db
      .prepare("SELECT stamp FROM composer_draft_stamps WHERE session_id=?")
      .get(sessionId);
    if (typeof row?.stamp !== "string") throw new Error("Missing saved draft stamp");
    return row.stamp;
  }
  private seedListedRow(
    sessionId: string,
    raw: string,
    rowBytes: number,
    updatedAt: unknown,
    stamp: string | null,
    draft: Record<string, unknown>,
  ): string | undefined {
    if (
      !Number.isSafeInteger(rowBytes) ||
      rowBytes < MIN_PADDED_DRAFT_BYTES ||
      raw.length < MIN_PADDED_DRAFT_BYTES
    ) {
      return undefined;
    }
    let leadingSpaces = 0;
    while (leadingSpaces < raw.length && raw.charCodeAt(leadingSpaces) === 0x20) {
      leadingSpaces += 1;
    }
    let trailingSpaces = 0;
    if (leadingSpaces === 0) {
      while (
        trailingSpaces < raw.length &&
        raw.charCodeAt(raw.length - 1 - trailingSpaces) === 0x20
      ) {
        trailingSpaces += 1;
      }
    }
    const unpaddedBytes = rowBytes - leadingSpaces - trailingSpaces;
    const candidate = paddingCandidateFor(unpaddedBytes, draft);
    if (!candidate) return undefined;
    const existingSpace = candidate.padSide === "start" ? leadingSpaces : trailingSpaces;
    boundedMapSet(
      this.layouts,
      sessionId,
      {
        padSide: candidate.padSide,
        restBytes: candidate.restBytes,
        textSlotBytes: candidate.textBytes + existingSpace,
      },
      MAX_TRACKED_DRAFT_SESSIONS,
    );
    if (
      candidate.padSide !== "start" ||
      trailingSpaces !== 0 ||
      typeof updatedAt !== "number" ||
      !Number.isSafeInteger(updatedAt)
    ) {
      return undefined;
    }
    const ids = serializedAttachmentIds(draft);
    if (ids === null) return undefined;
    const unpaddedPrefix = `${TEXT_PREFIX}${candidate.textJson}`;
    const prefixBytes = leadingSpaces + TEXT_PREFIX_BYTES + candidate.textBytes;
    if (
      prefixBytes > MAX_COMPACT_PREFIX_BYTES ||
      !raw.startsWith(unpaddedPrefix, leadingSpaces) ||
      raw.charCodeAt(leadingSpaces + unpaddedPrefix.length) !== 0x2c
    ) {
      return undefined;
    }
    const tailBytes = rowBytes - prefixBytes;
    if (tailBytes < MIN_PADDED_DRAFT_BYTES) return undefined;
    const tailHead = safeSliceHead(raw, leadingSpaces + unpaddedPrefix.length, TAIL_HEAD_CHARS);
    if (tailHead.length === 0) return undefined;
    const prefix = " ".repeat(leadingSpaces) + unpaddedPrefix;
    const expectedHead = prefix + tailHead;
    const token = this.nextCompactToken();
    boundedMapSet(
      this.compactBaselines,
      sessionId,
      {
        token,
        stamp,
        rowBytes,
        prefixBytes,
        prefix,
        tailBytes,
        tailHead,
        expectedHead,
        expectedHeadChars: codePointLength(expectedHead),
        updatedAt,
        ids,
      },
      MAX_TRACKED_DRAFT_SESSIONS,
    );
    return token;
  }

  private async attachments(sessionId?: string): Promise<ComposerDraftsListResult> {
    // Start from the authoritative keys. A missing index row must block cleanup.
    const query = `SELECT d.session_id, f.ids FROM composer_drafts d
      LEFT JOIN composer_draft_files f ON f.session_id=d.session_id`;
    const rows = await this.store.db.readScope(() =>
      sessionId === undefined
        ? this.store.db.prepare(query).all()
        : this.store.db
            .prepare(query + " WHERE d.session_id GLOB 'unsent:*' OR d.session_id=?")
            .all(sessionId),
    );
    const drafts = rows.map((row) => {
      if (typeof row.ids !== "string") throw new Error("Invalid saved attachment inventory");
      let ids: unknown;
      try {
        ids = JSON.parse(row.ids);
      } catch {
        throw new Error("Invalid saved attachment inventory");
      }
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id))
        throw new Error("Invalid saved attachment inventory");
      return {
        sessionId: String(row.session_id),
        draft: { attachments: ids.map((id) => ({ id })) },
      };
    });
    return { drafts, revision: this.version };
  }

  /** Full drafts newest first. Presence and ownership only need keys. */
  async list(params: ComposerDraftsListParams = {}): Promise<ComposerDraftsListResult> {
    await this.ready;
    if (params.scope === "attachments") return this.attachments(params.sessionId);
    // Keep SQLite out of body sorts: sort full and unsent rows by updated_at in JS so
    // SQLite never spills draft_json to a temp B-tree, while unsent still uses a PK range.
    const idsOnly = params.scope === "ids";
    const fullRead = params.scope === undefined;
    const revisionBeforeRead = this.version;
    const cached = fullRead ? this.listedBodies : undefined;
    const { db } = this.store;
    const rows = await db.readScope(() => {
      if (idsOnly) return db.prepare("SELECT session_id FROM composer_drafts").all();
      if (params.scope === "unsent") {
        return db
          .prepare(`${fullListSelectSql} WHERE composer_drafts.session_id GLOB 'unsent:*'`)
          .all();
      }
      if (!cached) return db.prepare(fullListSelectSql).all();
      const stamps = Object.fromEntries(Array.from(cached, ([id, body]) => [id, body.stamp]));
      return db.prepare(warmListSelectSql).all(JSON.stringify(stamps));
    });
    if (!idsOnly) rows.sort(compareDraftRowsNewestFirst);
    const drafts: ComposerDraftEntry[] = [];
    const next: ListedBodies | undefined =
      fullRead && this.version === revisionBeforeRead ? new Map() : undefined;
    let remaining = LIST_BODY_BUDGET;
    let compactTextTokens: Record<string, string> | undefined;
    for (const row of rows) {
      const sessionId = String(row.session_id);
      if (idsOnly) {
        drafts.push({ sessionId, draft: {} });
        continue;
      }
      try {
        const raw = row.draft_json === null ? cached?.get(sessionId)?.raw : String(row.draft_json);
        if (raw === undefined) continue;
        const draft: unknown = JSON.parse(raw);
        if (draft && typeof draft === "object" && !Array.isArray(draft)) {
          const objectDraft = draft as Record<string, unknown>;
          drafts.push({ sessionId, draft: objectDraft });
          if (next) {
            const bytes = Number(row.row_bytes);
            if (
              typeof row.stamp === "string" &&
              bytes >= MIN_PADDED_DRAFT_BYTES &&
              bytes <= remaining &&
              next.size < MAX_TRACKED_DRAFT_SESSIONS
            ) {
              next.set(sessionId, { stamp: row.stamp, raw });
              remaining -= bytes;
            }
            const token = this.seedListedRow(
              sessionId,
              raw,
              bytes,
              row.updated_at,
              typeof row.stamp === "string" ? row.stamp : null,
              objectDraft,
            );
            if (token) {
              compactTextTokens ??= {};
              compactTextTokens[sessionId] = token;
            }
          }
        }
      } catch {
        /* an unreadable row is skipped */
      }
    }
    if (next) this.replaceListedBodies(next);
    return compactTextTokens
      ? { drafts, revision: this.version, compactTextTokens }
      : { drafts, revision: this.version };
  }

  async set(sessionId: string, draft: Record<string, unknown>): Promise<ComposerDraftsWriteResult> {
    const json = JSON.stringify(draft);
    const jsonBytes = Buffer.byteLength(json, "utf8");
    if (jsonBytes > COMPOSER_DRAFT_MAX_BYTES) throw new Error("draft is too large");
    const value: unknown = hasDynamicSerialization(draft) ? JSON.parse(json) : draft;
    const ids = serializedAttachmentIds(value);
    const candidate = paddingCandidateFor(jsonBytes, value);
    await this.ready;
    let compactTextToken: string | undefined;
    try {
      await this.store.transaction(async () => {
        let row = json;
        let nextLayout: DraftPaddingLayout | undefined;
        let nextBaseline: CompactTextBaseline | null = null;
        const updatedAt = this.now();
        if (candidate) {
          const existingLayout = this.layouts.get(sessionId);
          let onDiskPeek: { rowBytes: number; firstCh: string } | undefined;
          if (!existingLayout) {
            const peek = await this.store.db.prepare(peekLayoutSql).get(sessionId);
            if (peek && typeof peek.row_bytes === "number" && Number.isFinite(peek.row_bytes)) {
              onDiskPeek = { rowBytes: peek.row_bytes, firstCh: String(peek.first_ch ?? "") };
            }
          }
          const padded = formatPaddedStorageJson(
            json,
            jsonBytes,
            candidate,
            existingLayout,
            onDiskPeek,
          );
          row = padded.row;
          nextLayout = padded.layout;
          if (candidate.padSide === "start") {
            const token = this.nextCompactToken();
            nextBaseline = buildCompactBaseline(
              token,
              json,
              jsonBytes,
              padded.space,
              candidate.textJson,
              candidate.textBytes,
              updatedAt,
              ids,
            );
          }
        }
        await this.store.db.prepare(writeDraftSql).run(sessionId, row, updatedAt, ids);
        if (nextLayout) {
          boundedMapSet(this.layouts, sessionId, nextLayout, MAX_TRACKED_DRAFT_SESSIONS);
        } else {
          this.layouts.delete(sessionId);
        }
        if (nextBaseline) {
          nextBaseline.stamp = await this.readStamp(sessionId);
          boundedMapSet(this.compactBaselines, sessionId, nextBaseline, MAX_TRACKED_DRAFT_SESSIONS);
          compactTextToken = nextBaseline.token;
        } else {
          this.compactBaselines.delete(sessionId);
        }
      });
    } catch (error) {
      this.layouts.delete(sessionId);
      this.compactBaselines.delete(sessionId);
      throw error;
    }
    const revision = this.advanceRevision(sessionId);
    return compactTextToken ? { revision, compactTextToken } : { revision };
  }

  /**
   * Guarded text-only update against an identical Host-confirmed non-text tail.
   * Writes full authoritative JSON directly into `composer_drafts` in place without
   * sending, stringifying, parsing or binding megabyte inline attachment payloads.
   * Returns `{ applied: false }` on any missing/stale baseline, external row edit,
   * missing attachment index row, or size cap overflow so callers fall back safely.
   */
  async patchText(
    sessionId: string,
    text: string,
    baseToken: string,
  ): Promise<ComposerDraftsWriteResult> {
    await this.ready;
    const precheck = this.compactBaselines.get(sessionId);
    if (!precheck || precheck.token !== baseToken) {
      return { revision: this.version, applied: false };
    }
    const newTextJson = JSON.stringify(text);
    const newTextBytes = Buffer.byteLength(newTextJson, "utf8");
    const unpaddedPrefixBytes = TEXT_PREFIX_BYTES + newTextBytes;
    if (unpaddedPrefixBytes + precheck.tailBytes > COMPOSER_DRAFT_MAX_BYTES) {
      return { revision: this.version, applied: false };
    }

    let applied = false;
    let compactTextToken: string | undefined;
    try {
      await this.store.transaction(async () => {
        const current = this.compactBaselines.get(sessionId);
        if (!current || current.token !== baseToken) return;
        const newUnpaddedRowBytes = unpaddedPrefixBytes + current.tailBytes;
        if (newUnpaddedRowBytes > COMPOSER_DRAFT_MAX_BYTES) return;
        const maxSpace = COMPOSER_DRAFT_MAX_BYTES - newUnpaddedRowBytes;
        const existingTextSlotBytes = current.prefixBytes - TEXT_PREFIX_BYTES;
        const newLeadingSpaces = choosePaddingSpace(newTextBytes, maxSpace, existingTextSlotBytes);
        const newPrefix = " ".repeat(newLeadingSpaces) + `${TEXT_PREFIX}${newTextJson}`;
        const newPrefixBytes = newLeadingSpaces + unpaddedPrefixBytes;
        const newRowBytes = newPrefixBytes + current.tailBytes;
        const updatedAt = this.now();

        await this.store.db.prepare(insertIndexGuardSql).run(sessionId);
        const result = await this.store.db
          .prepare(compactPatchDraftSql)
          .run(
            newPrefix,
            current.prefixBytes + 1,
            updatedAt,
            sessionId,
            current.updatedAt,
            current.stamp,
            current.rowBytes,
            current.expectedHeadChars,
            current.expectedHead,
            sessionId,
            current.ids,
          );
        await this.store.db.prepare(deleteIndexGuardSql).run(sessionId);

        if (Number(result.changes) !== 1) {
          this.compactBaselines.delete(sessionId);
          this.layouts.delete(sessionId);
          return;
        }

        applied = true;
        boundedMapSet(
          this.layouts,
          sessionId,
          {
            padSide: "start",
            restBytes: current.tailBytes + TEXT_PREFIX_BYTES,
            textSlotBytes: newLeadingSpaces + newTextBytes,
          },
          MAX_TRACKED_DRAFT_SESSIONS,
        );
        if (newPrefixBytes <= MAX_COMPACT_PREFIX_BYTES) {
          const nextToken = this.nextCompactToken();
          const nextExpectedHead = newPrefix + current.tailHead;
          boundedMapSet(
            this.compactBaselines,
            sessionId,
            {
              ...current,
              token: nextToken,
              stamp: await this.readStamp(sessionId),
              rowBytes: newRowBytes,
              prefixBytes: newPrefixBytes,
              prefix: newPrefix,
              expectedHead: nextExpectedHead,
              expectedHeadChars: codePointLength(nextExpectedHead),
              updatedAt,
            },
            MAX_TRACKED_DRAFT_SESSIONS,
          );
          compactTextToken = nextToken;
        } else {
          this.compactBaselines.delete(sessionId);
        }
      });
    } catch (error) {
      this.layouts.delete(sessionId);
      this.compactBaselines.delete(sessionId);
      throw error;
    }

    if (!applied) {
      return { revision: this.version, applied: false };
    }
    const revision = this.advanceRevision(sessionId);
    return compactTextToken
      ? { revision, applied: true, compactTextToken }
      : { revision, applied: true };
  }

  async clear(sessionId: string): Promise<ComposerDraftsWriteResult> {
    await this.ready;
    try {
      await this.store.transaction(async () => {
        await this.store.db
          .prepare("DELETE FROM composer_drafts WHERE session_id=?")
          .run(sessionId);
        this.layouts.delete(sessionId);
        this.compactBaselines.delete(sessionId);
      });
    } catch (error) {
      this.layouts.delete(sessionId);
      this.compactBaselines.delete(sessionId);
      throw error;
    }
    return { revision: this.advanceRevision(sessionId) };
  }
}
