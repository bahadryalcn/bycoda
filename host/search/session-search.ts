import type {
  SessionContentSession,
  SessionSearchHit,
  SessionsSearchContentResult,
  SessionsSearchResult,
} from "../../src/shared/model/host-contracts/session-search";
import type { HostStore } from "../store";
import { shownMessageText } from "../../src/features/sessions/model/messageText";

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

/** Case-insensitive `[start, end)` ranges of every word occurrence inside `text`. */
function rangesOf(text: string, words: string[]): [number, number][] {
  const lower = text.toLowerCase();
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
    const { ids, gone } = await this.pendingIds();
    for (const id of gone) await this.forget(id);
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
      if (doc)
        await db
          .prepare("DELETE FROM session_search_fts WHERE rowid BETWEEN ? AND ?")
          .run(doc.first_rowid, doc.last_rowid);
      await db.prepare("DELETE FROM session_search_docs WHERE session_id=?").run(id);
    });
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
    await this.store.transaction(async () => {
      const db = this.store.db;
      const old = await db
        .prepare("SELECT first_rowid, last_rowid FROM session_search_docs WHERE session_id=?")
        .get(id);
      if (old)
        await db
          .prepare("DELETE FROM session_search_fts WHERE rowid BETWEEN ? AND ?")
          .run(old.first_rowid, old.last_rowid);
      const max = await db
        .prepare("SELECT COALESCE(MAX(rowid),0) AS top FROM session_search_fts")
        .get();
      let rowid = Number(max?.top ?? 0) + 1;
      const first = rowid;
      for (const row of rows)
        await db
          .prepare(
            "INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(?,?,?,?,?)",
          )
          .run(rowid++, row.text, id, row.blockId, row.role);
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
    return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
  }

  /** Messages (FTS rows) containing every word, with their conversation, newest first. */
  private async messageRows(words: string[], filters: Filters) {
    const db = this.store.db;
    const long = words.filter((word) => Array.from(word).length >= 3);
    const where: string[] = [];
    const args: (string | number)[] = [];
    let sql: string;
    if (long.length) {
      const match = long.map((word) => `"${word.replaceAll('"', '""')}"`).join(" AND ");
      sql = `SELECT f.text AS text, f.block_id AS block_id, f.role AS role, d.* FROM session_search_fts f
        JOIN session_search_docs d ON d.session_id=f.session_id WHERE session_search_fts MATCH ?`;
      args.push(match);
    } else {
      sql = `SELECT f.text AS text, f.block_id AS block_id, f.role AS role, d.* FROM session_search_fts f
        JOIN session_search_docs d ON d.session_id=f.session_id WHERE 1=1`;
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
    const rows = await db
      .prepare(
        `${sql}${where.length ? ` AND ${where.join(" AND ")}` : ""} ORDER BY d.updated_at DESC, f.rowid ASC LIMIT ${long.length ? MATCH_ROW_LIMIT : SCAN_ROW_LIMIT}`,
      )
      .all(...args);
    return rows.filter((row) => {
      const text = String(row.text).toLowerCase();
      return words.every((word) => text.includes(word));
    });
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
      const title = doc.title.toLowerCase();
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
    const rows = await this.messageRows(words, filters);
    let truncated = false;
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
    for (const row of await this.messageRows(words, filters)) {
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
      truncated: sessions.length > SESSION_LIMIT,
      pending: state.pending,
      ...(state.indexError ? { indexError: state.indexError } : {}),
    };
  }
}
