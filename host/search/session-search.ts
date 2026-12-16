import type {
  SessionContentSession,
  SessionSearchHit,
  SessionsSearchContentResult,
  SessionsSearchResult,
} from "../../src/shared/model/host-contracts/session-search";
import { createHash } from "node:crypto";
import type { HostStore } from "../store";
import { shownMessageText } from "../../src/features/sessions/model/messageText";
import { foldSearchText } from "../../src/shared/lib/searchFold";

const BLOCK_TEXT_MAX = 50_000;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 140;
const SESSION_LIMIT = 50;
const HIT_LIMIT = 3;
const MESSAGE_HIT_LIMIT = 50;
const MATCH_ROW_LIMIT = 4_000;
const SCAN_ROW_LIMIT = 5_000;
/** One search call waits this long for the index to catch up before it answers. */
const CATCH_UP_WAIT_MS = 1_500;
/** Raise when the indexed text changes, so every message is indexed again. */
const INDEX_VERSION = 4;
/**
 * Index work per database transaction. Each transaction holds the Host's one writer queue, and
 * a trigram row costs about a millisecond per few kilobytes: one long conversation written in a
 * single transaction held the queue for 2.5 s right after start, with every client request
 * waiting behind it. These bounds keep one step near the queue's 50 ms budget.
 */
const INDEX_CHUNK_CHARS = 32_000;
const INDEX_CHUNK_ROWS = 32;
/** Index rows removed per transaction when messages changed or a conversation is gone. */
const CLEAR_CHUNK_ROWS = 16;
/** Message order updates per transaction; these touch the plain row table, not the index. */
const MOVE_CHUNK_ROWS = 256;

const stampOf = (revision: unknown, updatedAt: unknown) =>
  `${INDEX_VERSION}:${revision}:${updatedAt}`;

/** What an indexed message's row was written from; the index version replaces every row. */
const hashOf = (role: string, text: string) =>
  `${INDEX_VERSION}:${createHash("sha1").update(role).update("\0").update(text).digest("base64")}`;

type IndexRow = { blockId: string; role: string; text: string; hash: string; seq: number };

const pathKey = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

type Filters = {
  cwdKeys?: Set<string>;
  harness?: string;
  includeArchived?: boolean;
  since?: number;
  until?: number;
};

type Doc = {
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
};

const docOf = (row: Record<string, unknown>): Doc => ({
  sessionId: String(row.session_id),
  cwd: String(row.cwd),
  harness: String(row.harness),
  title: String(row.title),
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  archived: Number(row.archived) === 1,
});

/**
 * Search form of `text`: case-insensitive with the Turkish `I İ ı i` folded together. Every
 * fold keeps the string length, so offsets found in it are offsets into `text`.
 */
function foldedOf(text: string): string {
  const folded = foldSearchText(text);
  return folded.length === text.length ? folded : text.toLowerCase();
}

/** `searchFold`'s letter folds except ASCII `I`, which the case-insensitive tokenizer handles. */
const INDEX_FOLDS = /[İıîÎçÇğĞöÖşŞüÜûÛâÂ]/g;

/**
 * The form a message is indexed in: the trigram tokenizer folds case but not `İ`, `ı` or the
 * Turkish letters, so those are folded here exactly as the query words are. ASCII text is
 * unchanged, so only a message with such a letter also stores its shown text.
 */
const indexedFormOf = (text: string) => text.replace(INDEX_FOLDS, (char) => foldSearchText(char));

/** Case-insensitive `[start, end)` ranges of every word occurrence inside `text`. */
function rangesOf(text: string, words: string[]): [number, number][] {
  const lower = foldedOf(text);
  const found: [number, number][] = [];
  for (const word of words) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length))
      found.push([at, at + word.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of found) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

function snippetOf(text: string, words: string[]) {
  const first = rangesOf(text, words)[0]?.[0] ?? 0;
  const start = Math.max(0, first - SNIPPET_BEFORE);
  const end = Math.min(text.length, first + SNIPPET_AFTER);
  const snippet =
    `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`.replace(
      /\s+/g,
      " ",
    );
  return { snippet, ranges: rangesOf(snippet, words) };
}

/**
 * Full-text search over the transcripts in host.db. A trigram FTS5 table holds one row per
 * user or assistant message; each conversation is brought up to date when its revision moves,
 * in the background and at the start of a search, so a search never reads transcripts itself.
 *
 * Indexing is incremental: `session_search_rows` names every index row with its message id,
 * position and a hash of the text it holds, so only new, changed and removed messages touch
 * the index. A new message or a streamed flush writes one row, not the whole conversation.
 * Each short transaction keeps both tables in step, so a run that stops halfway leaves an
 * index the next run continues from; stale rows are removed before their replacements are
 * written, so a search never sees one message twice. A conversation's rows are searchable
 * once its `session_search_docs` row exists.
 */
export class SessionSearch {
  declare private readonly store: HostStore;
  readonly ready: Promise<void>;
  private catchingUp?: Promise<void>;
  private background = false;
  private inventory?: ReturnType<SessionSearch["pendingIds"]>;
  private scannedVersion?: number;
  private scannedAt = 0;
  /** Conversations the running or last catch-up has still to index; unset while it scans. */
  private remaining?: number;
  private failure?: { message: string; at: number };
  private closed = false;
  constructor(store: HostStore) {
    this.store = store;
    this.ready = store.db.scope(async () => {
      // The index before incremental indexing named contiguous rowid ranges and has no row
      // table: drop it, and every conversation is indexed again from its transcript.
      const ranged = await store.db
        .prepare(
          "SELECT 1 AS found FROM pragma_table_info('session_search_docs') WHERE name='first_rowid'",
        )
        .get();
      // An index without the `shown` column holds text as written, which the trigram index
      // cannot match against folded query words: index every conversation again.
      const unfolded = await store.db
        .prepare(
          `SELECT 1 AS found FROM sqlite_master WHERE name='session_search_fts'
           AND NOT EXISTS (SELECT 1 FROM pragma_table_info('session_search_fts') WHERE name='shown')`,
        )
        .get();
      if (ranged || unfolded)
        await store.db.exec(`DROP TABLE IF EXISTS session_search_garbage;
          DROP TABLE IF EXISTS session_search_fts;
          DROP TABLE IF EXISTS session_search_rows;
          DROP TABLE IF EXISTS session_search_docs`);
      await store.db.exec(`CREATE TABLE IF NOT EXISTS session_search_docs (
        session_id TEXT PRIMARY KEY,
        stamp TEXT NOT NULL,
        cwd TEXT NOT NULL,
        cwd_key TEXT NOT NULL,
        harness TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS session_search_docs_updated ON session_search_docs(updated_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS session_search_fts USING fts5(
        text, shown UNINDEXED, session_id UNINDEXED, block_id UNINDEXED, role UNINDEXED,
        tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS session_search_rows (
        fts_rowid INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL,
        block_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_search_rows_session ON session_search_rows(session_id)`);
    });
    void this.ready.catch(() => undefined);
  }

  close(): void {
    this.closed = true;
  }

  /** Starts the background catch-up; failures are kept for the next search to report. */
  start(): void {
    this.background = true;
    void this.catchUp().catch(() => undefined);
  }

  private catchUp(): Promise<void> {
    if (this.catchingUp) return this.catchingUp;
    this.remaining = undefined;
    this.inventory = this.ready.then(() => {
      this.scannedVersion = this.store.changeVersion;
      this.scannedAt = Date.now();
      return this.store.db.readScope(() => this.pendingIds());
    });
    this.catchingUp = this.inventory
      .then(({ ids, gone }) => this.indexPending(ids, gone))
      .then(() => {
        this.failure = undefined;
      })
      .catch((error: unknown) => {
        this.failure = {
          message: error instanceof Error ? error.message : String(error),
          at: Date.now(),
        };
      })
      .finally(() => {
        this.catchingUp = undefined;
        this.inventory = undefined;
      });
    return this.catchingUp;
  }

  private async pendingIds(): Promise<{ ids: string[]; gone: string[] }> {
    const state = await this.store.db
      .prepare("SELECT id, revision, updated_at FROM session_state")
      .all();
    const docs = new Map(
      (await this.store.db.prepare("SELECT session_id, stamp FROM session_search_docs").all()).map(
        (row) => [String(row.session_id), String(row.stamp)] as const,
      ),
    );
    // Rows of a conversation whose first index run stopped before its doc row was written.
    const indexed = new Set(docs.keys());
    for (const row of await this.store.db
      .prepare("SELECT DISTINCT session_id FROM session_search_rows")
      .all())
      indexed.add(String(row.session_id));
    const ids: string[] = [];
    const live = new Set<string>();
    for (const row of state) {
      const id = String(row.id);
      live.add(id);
      if (docs.get(id) !== stampOf(row.revision, row.updated_at)) ids.push(id);
    }
    return { ids, gone: [...indexed].filter((id) => !live.has(id)) };
  }

  private async indexPending(ids: string[], gone: string[]): Promise<void> {
    this.remaining = ids.length;
    for (const id of gone) {
      if (this.closed) return;
      await this.forget(id);
    }
    for (const id of ids) {
      if (this.closed) return;
      await this.indexOne(id);
      this.remaining -= 1;
    }
  }

  private async forget(id: string): Promise<void> {
    const db = this.store.db;
    // Hidden from searches first; its rows then go in short steps.
    await this.store.transaction(() =>
      db.prepare("DELETE FROM session_search_docs WHERE session_id=?").run(id),
    );
    const rows = await db
      .prepare("SELECT fts_rowid FROM session_search_rows WHERE session_id=?")
      .all(id);
    await this.removeRows(rows.map((row) => Number(row.fts_rowid)));
  }

  /** Deletes index rows and their row records, `CLEAR_CHUNK_ROWS` per transaction. */
  private async removeRows(rowids: number[]): Promise<void> {
    const db = this.store.db;
    for (let at = 0; at < rowids.length && !this.closed; at += CLEAR_CHUNK_ROWS) {
      const chunk = rowids.slice(at, at + CLEAR_CHUNK_ROWS);
      const marks = chunk.map(() => "?").join(",");
      await this.store.transaction(async () => {
        await db.prepare(`DELETE FROM session_search_fts WHERE rowid IN (${marks})`).run(...chunk);
        await db
          .prepare(`DELETE FROM session_search_rows WHERE fts_rowid IN (${marks})`)
          .run(...chunk);
      });
    }
  }

  private async indexOne(id: string): Promise<void> {
    let value;
    try {
      value = await this.store.session(id);
    } catch (error) {
      // A conversation deleted meanwhile has nothing to index.
      if (error instanceof Error && /not found/i.test(error.message)) return;
      throw error;
    }
    const session = value.session;
    const rows: IndexRow[] = [];
    for (const block of session.blocks ?? []) {
      if ((block.role !== "user" && block.role !== "assistant") || !block.text) continue;
      // Citations are stored as encoded links; search finds and shows their names. A second
      // opinion's prompt is not shown, so it is not found either.
      const shown = shownMessageText(block);
      if (!shown) continue;
      const text = shown.slice(0, BLOCK_TEXT_MAX);
      rows.push({
        blockId: block.id,
        role: block.role,
        text,
        hash: hashOf(block.role, text),
        seq: rows.length,
      });
    }
    const stamp = stampOf(value.revision, value.updatedAt);
    const db = this.store.db;
    // Compare with what is indexed: an unchanged message keeps its row, so the work follows
    // the new text, not the length of the conversation.
    const indexed = new Map<string, { rowid: number; seq: number }[]>();
    for (const row of await db
      .prepare("SELECT fts_rowid, block_id, seq, hash FROM session_search_rows WHERE session_id=?")
      .all(id)) {
      const key = `${row.block_id}\0${row.hash}`;
      const list = indexed.get(key) ?? [];
      list.push({ rowid: Number(row.fts_rowid), seq: Number(row.seq) });
      indexed.set(key, list);
    }
    const added: IndexRow[] = [];
    const moved: [number, number][] = [];
    for (const row of rows) {
      const kept = indexed.get(`${row.blockId}\0${row.hash}`)?.shift();
      if (!kept) added.push(row);
      else if (kept.seq !== row.seq) moved.push([row.seq, kept.rowid]);
    }
    // Stale rows go before their replacements are written: a search between two steps may
    // miss a message that is changing, never show it twice.
    await this.removeRows([...indexed.values()].flat().map((row) => row.rowid));
    for (let at = 0; at < moved.length; at += MOVE_CHUNK_ROWS) {
      if (this.closed) return;
      const chunk = moved.slice(at, at + MOVE_CHUNK_ROWS);
      await this.store.transaction(() =>
        db.prepare("UPDATE session_search_rows SET seq=? WHERE fts_rowid=?").runMany(chunk),
      );
    }
    const chunks: IndexRow[][] = [];
    for (let chunk: IndexRow[] = [], chars = 0, index = 0; index < added.length; index++) {
      chunk.push(added[index]!);
      chars += added[index]!.text.length;
      if (
        chunk.length >= INDEX_CHUNK_ROWS ||
        chars >= INDEX_CHUNK_CHARS ||
        index === added.length - 1
      ) {
        chunks.push(chunk);
        chunk = [];
        chars = 0;
      }
    }
    for (const chunk of chunks) {
      if (this.closed) return;
      await this.store.transaction(async () => {
        const max = await db
          .prepare(
            "SELECT max((SELECT COALESCE(MAX(rowid),0) FROM session_search_fts), (SELECT COALESCE(MAX(fts_rowid),0) FROM session_search_rows)) AS top",
          )
          .get();
        const first = Number(max?.top ?? 0) + 1;
        await db
          .prepare(
            "INSERT INTO session_search_fts(rowid,text,shown,session_id,block_id,role) VALUES(?,?,?,?,?,?)",
          )
          .runMany(
            chunk.map((row, offset) => {
              const indexed = indexedFormOf(row.text);
              const shown = indexed === row.text ? null : row.text;
              return [first + offset, indexed, shown, id, row.blockId, row.role];
            }),
          );
        await db
          .prepare(
            "INSERT INTO session_search_rows(fts_rowid,session_id,block_id,seq,hash) VALUES(?,?,?,?,?)",
          )
          .runMany(
            chunk.map((row, offset) => [first + offset, id, row.blockId, row.seq, row.hash]),
          );
      });
    }
    if (this.closed) return;
    await this.store.transaction(async () => {
      const cwd = session.cwd ?? "";
      await db
        .prepare(
          `INSERT INTO session_search_docs(session_id,stamp,cwd,cwd_key,harness,title,created_at,updated_at,archived)
           VALUES(?,?,?,?,?,?,?,?,?)
           ON CONFLICT(session_id) DO UPDATE SET stamp=excluded.stamp, cwd=excluded.cwd, cwd_key=excluded.cwd_key,
             harness=excluded.harness, title=excluded.title, created_at=excluded.created_at,
             updated_at=excluded.updated_at, archived=excluded.archived`,
        )
        .run(
          id,
          stamp,
          cwd,
          pathKey(cwd),
          session.harness ?? "",
          session.title ?? "",
          value.createdAt ?? value.updatedAt,
          value.updatedAt,
          value.archived ? 1 : 0,
        );
    });
  }

  /**
   * Polling clients only need the inventory. Callers without partial-result support
   * retain the bounded wait. Count only the current pass, not subsequent streamed edits.
   */
  private async prepare(
    retryIndex?: boolean,
    partial = false,
  ): Promise<{ pending: number; indexError?: string }> {
    await this.ready;
    if (retryIndex) this.failure = undefined;
    if (partial && this.background) {
      // Share one inventory across keystrokes. Periodically reconcile external writes.
      if (
        !this.catchingUp &&
        (retryIndex ||
          this.scannedVersion !== this.store.changeVersion ||
          Date.now() - this.scannedAt >= 3000)
      ) {
        this.start();
      }
      if (this.remaining === undefined && this.inventory) {
        await this.inventory.catch(() => this.catchingUp);
      }
      return {
        pending: this.remaining ?? 0,
        ...(this.failure ? { indexError: this.failure.message } : {}),
      };
    }
    const work = this.catchUp();
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, CATCH_UP_WAIT_MS))]);
    const pending =
      this.remaining ??
      (await (this.inventory ?? this.store.db.readScope(() => this.pendingIds()))).ids.length;
    return { pending, ...(this.failure ? { indexError: this.failure.message } : {}) };
  }

  private words(query: string): string[] {
    return [...new Set(foldSearchText(query).split(/\s+/).filter(Boolean))].slice(0, 8);
  }

  /** Messages (FTS rows) containing every word, with their conversation, newest first. */
  private async messageRows(words: string[], filters: Filters) {
    const db = this.store.db;
    // The index holds the folded form (`indexedFormOf`), so folded words match it directly;
    // a trigram term needs three characters, and the exact comparison happens afterwards.
    const long = words.filter((word) => Array.from(word).length >= 3);
    const where: string[] = this.background ? [this.currentDoc("d")] : [];
    const args: (string | number)[] = [];
    let sql = `SELECT COALESCE(f.shown, f.text) AS text, f.block_id AS block_id, f.role AS role, d.* FROM session_search_fts f
        JOIN session_search_rows r ON r.fts_rowid=f.rowid
        JOIN session_search_docs d ON d.session_id=r.session_id`;
    if (long.length) {
      const match = long.map((word) => `"${word.replaceAll('"', '""')}"`).join(" AND ");
      sql += " WHERE session_search_fts MATCH ?";
      args.push(match);
    } else sql += " WHERE 1=1";
    if (!filters.includeArchived) where.push("d.archived=0");
    if (filters.harness) {
      where.push("d.harness=?");
      args.push(filters.harness);
    }
    if (filters.since !== undefined) {
      where.push("d.updated_at>=?");
      args.push(filters.since);
    }
    if (filters.until !== undefined) {
      where.push("d.updated_at<=?");
      args.push(filters.until);
    }
    if (filters.cwdKeys?.size) {
      where.push(`d.cwd_key IN (${[...filters.cwdKeys].map(() => "?").join(",")})`);
      args.push(...filters.cwdKeys);
    }
    const limit = long.length ? MATCH_ROW_LIMIT : SCAN_ROW_LIMIT;
    const conditions = where.length ? ` AND ${where.join(" AND ")}` : "";
    const order = "ORDER BY d.updated_at DESC, r.session_id, r.seq ASC";
    // Short words have no trigrams. Limit lightweight row IDs before reading message bodies.
    const statement = long.length
      ? `${sql}${conditions} ${order} LIMIT ${limit}`
      : `WITH candidates AS MATERIALIZED (
        SELECT r.fts_rowid AS id FROM session_search_docs d
        JOIN session_search_rows r ON r.session_id=d.session_id
        WHERE 1=1 ${conditions} ${order} LIMIT ${limit}
      )
      SELECT COALESCE(f.shown, f.text) AS text, f.block_id, f.role, d.*
      FROM candidates c CROSS JOIN session_search_fts f ON f.rowid=c.id
      JOIN session_search_rows r ON r.fts_rowid=c.id
      JOIN session_search_docs d ON d.session_id=r.session_id ${order}`;
    const rows = await db.prepare(statement).all(...args);
    return {
      rows: rows.filter((row) => {
        const text = foldedOf(String(row.text));
        return words.every((word) => text.includes(word));
      }),
      // The cap cut the candidates off, so older conversations were not examined.
      capped: rows.length >= limit,
    };
  }

  // A background rebuild can leave old rows visible until its final transaction.
  private currentDoc(alias: string) {
    return `EXISTS (SELECT 1 FROM session_state s WHERE s.id=${alias}.session_id
      AND ${alias}.stamp='${INDEX_VERSION}:'||s.revision||':'||s.updated_at)`;
  }

  private async titleDocs(words: string[], filters: Filters): Promise<Doc[]> {
    const where = ["1=1"];
    if (this.background) where.push(this.currentDoc("session_search_docs"));
    const args: (string | number)[] = [];
    if (!filters.includeArchived) where.push("archived=0");
    if (filters.harness) {
      where.push("harness=?");
      args.push(filters.harness);
    }
    if (filters.since !== undefined) {
      where.push("updated_at>=?");
      args.push(filters.since);
    }
    if (filters.until !== undefined) {
      where.push("updated_at<=?");
      args.push(filters.until);
    }
    if (filters.cwdKeys?.size) {
      where.push(`cwd_key IN (${[...filters.cwdKeys].map(() => "?").join(",")})`);
      args.push(...filters.cwdKeys);
    }
    const rows = await this.store.db
      .prepare(
        `SELECT * FROM session_search_docs WHERE ${where.join(" AND ")} ORDER BY updated_at DESC`,
      )
      .all(...args);
    return rows.map(docOf).filter((doc) => {
      const title = foldedOf(doc.title);
      return words.every((word) => title.includes(word));
    });
  }

  private matches(words: string[], filters: Filters, signal?: AbortSignal) {
    // Keep FTS and titles on the same committed snapshot, outside the writer queue.
    return this.store.db.readScope(async () => {
      const messages = await this.messageRows(words, filters);
      signal?.throwIfAborted();
      const titled = await this.titleDocs(words, filters);
      return { ...messages, titled };
    }, signal);
  }

  /** Conversation titles and messages that match, as flat hits. */
  async search(input: {
    query: string;
    cwd?: string;
    includeArchived?: boolean;
  }): Promise<SessionsSearchResult> {
    await this.prepare();
    const words = this.words(input.query);
    const filters: Filters = {
      includeArchived: input.includeArchived,
      ...(input.cwd ? { cwdKeys: new Set([pathKey(input.cwd)]) } : {}),
    };
    const hits: SessionSearchHit[] = [];
    const { rows, capped, titled } = await this.matches(words, filters);
    for (const doc of titled)
      hits.push({
        kind: "conversation",
        sessionId: doc.sessionId,
        cwd: doc.cwd,
        harness: doc.harness,
        title: doc.title,
        updatedAt: doc.updatedAt,
        preview: doc.title,
      });
    let truncated = capped;
    for (const row of rows) {
      if (hits.length >= MESSAGE_HIT_LIMIT + titled.length) {
        truncated = true;
        break;
      }
      const doc = docOf(row);
      hits.push({
        kind: "message",
        sessionId: doc.sessionId,
        cwd: doc.cwd,
        harness: doc.harness,
        title: doc.title,
        updatedAt: doc.updatedAt,
        blockId: String(row.block_id),
        role: String(row.role),
        preview: snippetOf(String(row.text), words).snippet,
      });
    }
    return { hits, truncated };
  }

  /** Conversations with matching messages, grouped, newest first. */
  async searchContent(
    input: {
      query: string;
      cwds?: string[];
      harness?: string;
      includeArchived?: boolean;
      since?: number;
      until?: number;
      retryIndex?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<SessionsSearchContentResult> {
    signal?.throwIfAborted();
    const state = await this.prepare(input.retryIndex, true);
    signal?.throwIfAborted();
    const words = this.words(input.query);
    const filters: Filters = {
      harness: input.harness,
      includeArchived: input.includeArchived,
      since: input.since,
      until: input.until,
      ...(input.cwds?.length ? { cwdKeys: new Set(input.cwds.map(pathKey)) } : {}),
    };
    const groups = new Map<string, SessionContentSession>();
    const { rows, capped, titled } = await this.matches(words, filters, signal);
    signal?.throwIfAborted();
    for (const row of rows) {
      const doc = docOf(row);
      let group = groups.get(doc.sessionId);
      if (!group) {
        group = {
          sessionId: doc.sessionId,
          cwd: doc.cwd,
          harness: doc.harness,
          title: doc.title,
          titleRanges: rangesOf(doc.title, words),
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          archived: doc.archived,
          hitCount: 0,
          hits: [],
        };
        groups.set(doc.sessionId, group);
      }
      group.hitCount += 1;
      if (group.hits.length < HIT_LIMIT)
        group.hits.push({
          blockId: String(row.block_id),
          role: String(row.role),
          ...snippetOf(String(row.text), words),
        });
    }
    // A conversation whose title matches is listed even without a matching message.
    for (const doc of titled)
      if (!groups.has(doc.sessionId))
        groups.set(doc.sessionId, {
          sessionId: doc.sessionId,
          cwd: doc.cwd,
          harness: doc.harness,
          title: doc.title,
          titleRanges: rangesOf(doc.title, words),
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          archived: doc.archived,
          hitCount: 0,
          hits: [],
        });
    const sessions = [...groups.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      sessions: sessions.slice(0, SESSION_LIMIT),
      truncated: sessions.length > SESSION_LIMIT || capped,
      pending: state.pending,
      ...(state.indexError ? { indexError: state.indexError } : {}),
    };
  }
}
