import type {
  SessionContentSession,
  SessionSearchHit,
  SessionsSearchContentResult,
  SessionsSearchResult,
} from "../../src/shared/model/host-contracts/session-search";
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
/** Raise when the indexed text changes, so every conversation is indexed again. */
const INDEX_VERSION = 2;
/**
 * Index work per database transaction. Each transaction holds the Host's one writer queue, and
 * a trigram row costs about a millisecond per few kilobytes: one long conversation written in a
 * single transaction held the queue for 2.5 s right after start, with every client request
 * waiting behind it. These bounds keep one step near the queue's 50 ms budget.
 */
const INDEX_CHUNK_CHARS = 32_000;
const INDEX_CHUNK_ROWS = 32;
/** Index rows removed per transaction when an old or abandoned range is cleared. */
const CLEAR_CHUNK_ROWS = 16;

const stampOf = (revision: unknown, updatedAt: unknown) =>
  `${INDEX_VERSION}:${revision}:${updatedAt}`;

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
 * user or assistant message; each conversation is (re)indexed when its revision moves, in the
 * background and at the start of a search, so a search never reads transcripts itself.
 *
 * A conversation's rows are the contiguous rowid range its `session_search_docs` row names;
 * searches only see rows inside that range. Indexing writes the new range in short
 * transactions, then swaps the doc row to it in one more, so a search sees the old or the new
 * index, never a mix. `session_search_garbage` records every range no doc names any more (an
 * old range, or a new one an interrupted run never swapped in); it is cleared in short steps.
 */
export class SessionSearch {
  declare private readonly store: HostStore;
  readonly ready: Promise<void>;
  private catchingUp?: Promise<void>;
  private failure?: { message: string; at: number };
  private closed = false;
  constructor(store: HostStore) {
    this.store = store;
    this.ready = store.db.scope(() =>
      store.db.exec(`CREATE TABLE IF NOT EXISTS session_search_docs (
        session_id TEXT PRIMARY KEY,
        stamp TEXT NOT NULL,
        cwd TEXT NOT NULL,
        cwd_key TEXT NOT NULL,
        harness TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        first_rowid INTEGER NOT NULL,
        last_rowid INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_search_docs_updated ON session_search_docs(updated_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS session_search_fts USING fts5(
        text, session_id UNINDEXED, block_id UNINDEXED, role UNINDEXED, tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS session_search_garbage (
        first_rowid INTEGER PRIMARY KEY,
        last_rowid INTEGER NOT NULL
      )`),
    );
    void this.ready.catch(() => undefined);
  }

  close(): void {
    this.closed = true;
  }

  /** Starts the background catch-up; failures are kept for the next search to report. */
  start(): void {
    void this.catchUp().catch(() => undefined);
  }

  private catchUp(): Promise<void> {
    this.catchingUp ??= this.indexPending()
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
    const ids: string[] = [];
    const live = new Set<string>();
    for (const row of state) {
      const id = String(row.id);
      live.add(id);
      if (docs.get(id) !== stampOf(row.revision, row.updated_at)) ids.push(id);
    }
    return { ids, gone: [...docs.keys()].filter((id) => !live.has(id)) };
  }

  private async indexPending(): Promise<void> {
    await this.ready;
    // Ranges an interrupted run (a stop, a crash, a failed step) left behind.
    await this.clearGarbage();
    const { ids, gone } = await this.pendingIds();
    for (const id of gone) {
      if (this.closed) return;
      await this.forget(id);
    }
    for (const id of ids) {
      if (this.closed) return;
      await this.indexOne(id);
    }
  }

  private async forget(id: string): Promise<void> {
    await this.store.transaction(async () => {
      const db = this.store.db;
      const doc = await db
        .prepare("SELECT first_rowid, last_rowid FROM session_search_docs WHERE session_id=?")
        .get(id);
      if (doc) await this.discard(doc.first_rowid, doc.last_rowid);
      await db.prepare("DELETE FROM session_search_docs WHERE session_id=?").run(id);
    });
    await this.clearGarbage();
  }

  /** Inside a transaction: hands a range no doc names any more to `clearGarbage`. */
  private async discard(first: unknown, last: unknown): Promise<void> {
    if (Number(last) < Number(first)) return;
    await this.store.db
      .prepare(
        "INSERT INTO session_search_garbage(first_rowid,last_rowid) VALUES(?,?) ON CONFLICT(first_rowid) DO UPDATE SET last_rowid=max(last_rowid, excluded.last_rowid)",
      )
      .run(Number(first), Number(last));
  }

  /** Deletes discarded index rows, `CLEAR_CHUNK_ROWS` per transaction. */
  private async clearGarbage(): Promise<void> {
    const db = this.store.db;
    for (let more = true; more && !this.closed;) {
      more = await this.store.transaction(async () => {
        const range = await db
          .prepare(
            "SELECT first_rowid, last_rowid FROM session_search_garbage ORDER BY first_rowid LIMIT 1",
          )
          .get();
        if (!range) return false;
        const first = Number(range.first_rowid);
        const last = Number(range.last_rowid);
        const end = Math.min(last, first + CLEAR_CHUNK_ROWS - 1);
        await db
          .prepare("DELETE FROM session_search_fts WHERE rowid BETWEEN ? AND ?")
          .run(first, end);
        await db.prepare("DELETE FROM session_search_garbage WHERE first_rowid=?").run(first);
        if (end < last)
          await db
            .prepare("INSERT INTO session_search_garbage(first_rowid,last_rowid) VALUES(?,?)")
            .run(end + 1, last);
        return true;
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
    const rows: { blockId: string; role: string; text: string }[] = [];
    for (const block of session.blocks ?? []) {
      if ((block.role !== "user" && block.role !== "assistant") || !block.text) continue;
      // Citations are stored as encoded links; search finds and shows their names. A second
      // opinion's prompt is not shown, so it is not found either.
      const text = shownMessageText(block);
      if (!text) continue;
      rows.push({ blockId: block.id, role: block.role, text: text.slice(0, BLOCK_TEXT_MAX) });
    }
    const stamp = stampOf(value.revision, value.updatedAt);
    const db = this.store.db;
    const chunks: (typeof rows)[] = [];
    for (let chunk: typeof rows = [], chars = 0, index = 0; index < rows.length; index++) {
      chunk.push(rows[index]!);
      chars += rows[index]!.text.length;
      if (
        chunk.length >= INDEX_CHUNK_ROWS ||
        chars >= INDEX_CHUNK_CHARS ||
        index === rows.length - 1
      ) {
        chunks.push(chunk);
        chunk = [];
        chars = 0;
      }
    }
    // The new range is garbage until the swap below names it, so a run that stops halfway
    // leaves nothing a search can see and nothing `clearGarbage` cannot find.
    let first = 0;
    let next = 0;
    for (const chunk of chunks) {
      if (this.closed) return;
      await this.store.transaction(async () => {
        if (!first) {
          const max = await db
            .prepare(
              "SELECT max((SELECT COALESCE(MAX(rowid),0) FROM session_search_fts), (SELECT COALESCE(MAX(last_rowid),0) FROM session_search_garbage)) AS top",
            )
            .get();
          first = next = Number(max?.top ?? 0) + 1;
          await db
            .prepare("INSERT INTO session_search_garbage(first_rowid,last_rowid) VALUES(?,?)")
            .run(first, first - 1);
        }
        await db
          .prepare(
            "INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(?,?,?,?,?)",
          )
          .runMany(
            chunk.map((row, offset) => [next + offset, row.text, id, row.blockId, row.role]),
          );
        next += chunk.length;
        await db
          .prepare("UPDATE session_search_garbage SET last_rowid=? WHERE first_rowid=?")
          .run(next - 1, first);
      });
    }
    if (this.closed) return;
    await this.store.transaction(async () => {
      const old = await db
        .prepare("SELECT first_rowid, last_rowid FROM session_search_docs WHERE session_id=?")
        .get(id);
      if (old) await this.discard(old.first_rowid, old.last_rowid);
      if (first)
        await db.prepare("DELETE FROM session_search_garbage WHERE first_rowid=?").run(first);
      else {
        // Nothing to index: an empty range that cannot overlap a later one.
        const max = await db
          .prepare("SELECT COALESCE(MAX(rowid),0) AS top FROM session_search_fts")
          .get();
        first = next = Number(max?.top ?? 0) + 1;
      }
      const rowid = next;
      const cwd = session.cwd ?? "";
      await db
        .prepare(
          `INSERT INTO session_search_docs(session_id,stamp,cwd,cwd_key,harness,title,created_at,updated_at,archived,first_rowid,last_rowid)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(session_id) DO UPDATE SET stamp=excluded.stamp, cwd=excluded.cwd, cwd_key=excluded.cwd_key,
             harness=excluded.harness, title=excluded.title, created_at=excluded.created_at,
             updated_at=excluded.updated_at, archived=excluded.archived,
             first_rowid=excluded.first_rowid, last_rowid=excluded.last_rowid`,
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
          first,
          rowid - 1,
        );
    });
    await this.clearGarbage();
  }

  /** Waits briefly for the index, then reports how many conversations are still unindexed. */
  private async prepare(retryIndex?: boolean): Promise<{ pending: number; indexError?: string }> {
    await this.ready;
    if (retryIndex) this.failure = undefined;
    const work = this.catchUp();
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, CATCH_UP_WAIT_MS))]);
    const pending = (await this.pendingIds()).ids.length;
    return { pending, ...(this.failure ? { indexError: this.failure.message } : {}) };
  }

  private words(query: string): string[] {
    return [...new Set(foldSearchText(query).split(/\s+/).filter(Boolean))].slice(0, 8);
  }

  /**
   * Trigram terms that must appear in a matching message. The index keeps the stored text as
   * written and its tokenizer does not fold `İ`, so no term may contain an `i`-like letter
   * (which could be `İ` or `ı` in the text); the exact, folded comparison happens afterwards.
   */
  private matchTerms(query: string, words: string[]): string[] {
    const terms: string[] = [];
    for (const raw of new Set(query.split(/\s+/).filter(Boolean))) {
      if (!words.includes(foldSearchText(raw))) continue;
      for (const part of raw.toLowerCase().split(/[iıİİ]/))
        if (Array.from(part).length >= 3) terms.push(part);
    }
    return [...new Set(terms)];
  }

  /** Messages (FTS rows) containing every word, with their conversation, newest first. */
  private async messageRows(query: string, words: string[], filters: Filters) {
    const db = this.store.db;
    const long = this.matchTerms(query, words);
    const where: string[] = [];
    const args: (string | number)[] = [];
    let sql: string;
    if (long.length) {
      const match = long.map((word) => `"${word.replaceAll('"', '""')}"`).join(" AND ");
      sql = `SELECT f.text AS text, f.block_id AS block_id, f.role AS role, d.* FROM session_search_fts f
        JOIN session_search_docs d ON d.session_id=f.session_id
          AND f.rowid BETWEEN d.first_rowid AND d.last_rowid WHERE session_search_fts MATCH ?`;
      args.push(match);
    } else {
      sql = `SELECT f.text AS text, f.block_id AS block_id, f.role AS role, d.* FROM session_search_fts f
        JOIN session_search_docs d ON d.session_id=f.session_id
          AND f.rowid BETWEEN d.first_rowid AND d.last_rowid WHERE 1=1`;
    }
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
    const rows = await db
      .prepare(
        `${sql}${where.length ? ` AND ${where.join(" AND ")}` : ""} ORDER BY d.updated_at DESC, f.rowid ASC LIMIT ${limit}`,
      )
      .all(...args);
    return {
      rows: rows.filter((row) => {
        const text = foldedOf(String(row.text));
        return words.every((word) => text.includes(word));
      }),
      // The cap cut the candidates off, so older conversations were not examined.
      capped: rows.length >= limit,
    };
  }

  private async titleDocs(words: string[], filters: Filters): Promise<Doc[]> {
    const where = ["1=1"];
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
    const titled = await this.titleDocs(words, filters);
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
    const { rows, capped } = await this.messageRows(input.query, words, filters);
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
  async searchContent(input: {
    query: string;
    cwds?: string[];
    harness?: string;
    includeArchived?: boolean;
    since?: number;
    until?: number;
    retryIndex?: boolean;
  }): Promise<SessionsSearchContentResult> {
    const state = await this.prepare(input.retryIndex);
    const words = this.words(input.query);
    const filters: Filters = {
      harness: input.harness,
      includeArchived: input.includeArchived,
      since: input.since,
      until: input.until,
      ...(input.cwds?.length ? { cwdKeys: new Set(input.cwds.map(pathKey)) } : {}),
    };
    const groups = new Map<string, SessionContentSession>();
    const { rows, capped } = await this.messageRows(input.query, words, filters);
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
    for (const doc of await this.titleDocs(words, filters))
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
