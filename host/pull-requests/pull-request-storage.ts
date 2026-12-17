import { z } from "zod";
import {
  PullRequestWatchSchema,
  ReviewDraftSchema,
  ReviewGuideSchema,
  ReviewGuideSettingsSchema,
  SessionPullRequestLinkSchema,
  type PullRequestRef,
  type ReviewDraft,
  type ReviewGuide,
  type ReviewGuideSettings,
  type SessionPullRequestLink,
} from "../../src/shared/model/host-contracts/pull-requests";
import type { HostStore } from "../store";
import type { StoreRow } from "../store-db";
import { GITHUB_HOST } from "./pull-request-ref";

/**
 * Tables of the pull request feature in the Host store. Repository names compare without case,
 * as GitHub does, so `Acme/App#1` and `acme/app#1` are one link, one draft and one guide.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS pull_request_links (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL,
  url TEXT NOT NULL,
  source TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  watch_json TEXT,
  ended_json TEXT,
  UNIQUE(session_id, repo, number)
);
CREATE INDEX IF NOT EXISTS pull_request_links_project ON pull_request_links(project_id);
CREATE INDEX IF NOT EXISTS pull_request_links_ref ON pull_request_links(repo, number);
CREATE TABLE IF NOT EXISTS pull_request_cache (
  key TEXT PRIMARY KEY,
  part TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  etag TEXT,
  head_sha TEXT,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pull_request_cache_fetched ON pull_request_cache(fetched_at);
CREATE TABLE IF NOT EXISTS pull_request_review_drafts (
  repo TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(repo, number)
);
CREATE TABLE IF NOT EXISTS pull_request_review_guides (
  repo TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  guide_json TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  PRIMARY KEY(repo, number)
);
CREATE TABLE IF NOT EXISTS pull_request_settings (
  scope TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL
);`;

/** A stored link; the snapshot is decorated by the service from the read cache. */
export type StoredPullRequestLink = Omit<SessionPullRequestLink, "snapshot">;

export type CacheRow = {
  key: string;
  part: string;
  payload: unknown;
  etag?: string;
  headSha?: string;
  fetchedAt: number;
  expiresAt: number;
};

/** `global` or a project id. */
export type PullRequestSettingsScope = string;

const EndedSchema = SessionPullRequestLinkSchema.shape.endedWatch.unwrap();
const LinkCoreSchema = SessionPullRequestLinkSchema.omit({
  snapshot: true,
  watch: true,
  endedWatch: true,
});

function parseJson<T>(schema: z.ZodType<T>, raw: unknown): T | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A row whose core fields no longer parse is skipped. A watch or end record that no longer
 * parses is dropped from the link: the link stays visible and the user can watch again.
 */
function linkFromRow(row: StoreRow): StoredPullRequestLink | undefined {
  const core = LinkCoreSchema.safeParse({
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    ref: { host: GITHUB_HOST, repo: row.repo, number: Number(row.number) },
    url: row.url,
    source: row.source,
    linkedAt: Number(row.linked_at),
  });
  if (!core.success) return undefined;
  const watch = parseJson(PullRequestWatchSchema, row.watch_json);
  const endedWatch = parseJson(EndedSchema, row.ended_json);
  return {
    ...core.data,
    ...(watch ? { watch } : {}),
    ...(endedWatch ? { endedWatch } : {}),
  };
}

const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
const optionalText = (value: unknown) =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export type LinkFilter = { sessionId?: string; projectId?: string; ref?: PullRequestRef };

type PullRequestStorageStore = Pick<HostStore, "ready" | "db"> &
  Partial<Pick<HostStore, "readScope" | "sessionProjectMembership">>;

/** Typed row access for every pull request table. Callers own the semantics. */
export class PullRequestStorage {
  private prepared: Promise<void> | undefined;

  constructor(private readonly store: PullRequestStorageStore) {}

  /** Creates the tables once; a failed attempt is retried by the next call. */
  ready(): Promise<void> {
    this.prepared ??= (async () => {
      await this.store.ready;
      await this.store.db.exec(SCHEMA);
    })().catch((error: unknown) => {
      this.prepared = undefined;
      throw error;
    });
    return this.prepared;
  }

  /** Runs `work` as one writer scope: no other Host write interleaves with its statements. */
  async writeScope<T>(work: () => Promise<T>): Promise<T> {
    await this.ready();
    return this.store.db.scope(work);
  }

  /** Runs `work` on one committed read snapshot beside the writer queue. */
  async readScope<T>(work: () => Promise<T>): Promise<T> {
    await this.ready();
    return this.store.readScope ? this.store.readScope(work) : this.store.db.readScope(work);
  }

  /** Whether the backing store exposes narrow committed session membership reads. */
  get hasSessionProjectMembership(): boolean {
    return typeof this.store.sessionProjectMembership === "function";
  }

  /** Committed project membership of a session, without loading its transcript snapshot. */
  async sessionProjectMembership(sessionId: string): Promise<{ projectId: string } | undefined> {
    await this.store.ready;
    if (!this.store.sessionProjectMembership) return undefined;
    return this.store.sessionProjectMembership(sessionId);
  }

  private async read<T>(work: () => Promise<T>): Promise<T> {
    await this.ready();
    return this.store.db.readScope(work);
  }

  // Links

  async links(filter: LinkFilter = {}): Promise<StoredPullRequestLink[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.sessionId !== undefined) {
      where.push("session_id=?");
      params.push(filter.sessionId);
    }
    if (filter.projectId !== undefined) {
      where.push("project_id=?");
      params.push(filter.projectId);
    }
    if (filter.ref) {
      where.push("repo=? AND number=?");
      params.push(filter.ref.repo, filter.ref.number);
    }
    const sql = `SELECT * FROM pull_request_links${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY linked_at, id`;
    const rows = await this.read(() => this.store.db.prepare(sql).all(...params));
    return rows.flatMap((row) => linkFromRow(row) ?? []);
  }

  async link(id: string): Promise<StoredPullRequestLink | undefined> {
    const row = await this.read(() =>
      this.store.db.prepare("SELECT * FROM pull_request_links WHERE id=?").get(id),
    );
    return row ? linkFromRow(row) : undefined;
  }

  async linkFor(
    sessionId: string,
    ref: PullRequestRef,
  ): Promise<StoredPullRequestLink | undefined> {
    const row = await this.read(() =>
      this.store.db
        .prepare("SELECT * FROM pull_request_links WHERE session_id=? AND repo=? AND number=?")
        .get(sessionId, ref.repo, ref.number),
    );
    return row ? linkFromRow(row) : undefined;
  }

  async watchingCount(sessionId: string): Promise<number> {
    const row = await this.read(() =>
      this.store.db
        .prepare(
          "SELECT COUNT(*) AS count FROM pull_request_links WHERE session_id=? AND watch_json IS NOT NULL",
        )
        .get(sessionId),
    );
    return Number(row?.count ?? 0);
  }

  /** Inserts or replaces the row with this id. */
  async putLink(link: StoredPullRequestLink): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare(
          `INSERT INTO pull_request_links
            (id, session_id, project_id, repo, number, url, source, linked_at, watch_json, ended_json)
           VALUES (?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET url=excluded.url, source=excluded.source,
             watch_json=excluded.watch_json, ended_json=excluded.ended_json`,
        )
        .run(
          link.id,
          link.sessionId,
          link.projectId,
          link.ref.repo,
          link.ref.number,
          link.url,
          link.source,
          link.linkedAt,
          json(link.watch),
          json(link.endedWatch),
        ),
    );
  }

  async deleteLink(id: string): Promise<boolean> {
    const result = await this.writeScope(() =>
      this.store.db.prepare("DELETE FROM pull_request_links WHERE id=?").run(id),
    );
    return Number(result.changes) > 0;
  }

  // Read cache

  private parseCacheRow(row: StoreRow): CacheRow | undefined {
    let payload: unknown;
    try {
      payload = JSON.parse(String(row.payload_json));
    } catch {
      return undefined;
    }
    return {
      key: String(row.key),
      part: String(row.part),
      payload,
      etag: optionalText(row.etag),
      headSha: optionalText(row.head_sha),
      fetchedAt: Number(row.fetched_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async cacheRow(key: string): Promise<CacheRow | undefined> {
    const row = await this.read(() =>
      this.store.db.prepare("SELECT * FROM pull_request_cache WHERE key=?").get(key),
    );
    return row ? this.parseCacheRow(row) : undefined;
  }

  async cacheRows(keys: readonly string[]): Promise<Map<string, CacheRow>> {
    const unique = [...new Set(keys)];
    const found = new Map<string, CacheRow>();
    if (!unique.length) return found;
    await this.read(async () => {
      for (let offset = 0; offset < unique.length; offset += 200) {
        const batch = unique.slice(offset, offset + 200);
        const placeholders = batch.map(() => "?").join(",");
        const rows = await this.store.db
          .prepare(`SELECT * FROM pull_request_cache WHERE key IN (${placeholders})`)
          .all(...batch);
        for (const row of rows) {
          const parsed = this.parseCacheRow(row);
          if (parsed) found.set(parsed.key, parsed);
        }
      }
    });
    return found;
  }

  async putCacheRow(row: CacheRow): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare(
          `INSERT INTO pull_request_cache (key, part, payload_json, etag, head_sha, fetched_at, expires_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(key) DO UPDATE SET part=excluded.part, payload_json=excluded.payload_json,
             etag=excluded.etag, head_sha=excluded.head_sha, fetched_at=excluded.fetched_at,
             expires_at=excluded.expires_at`,
        )
        .run(
          row.key,
          row.part,
          JSON.stringify(row.payload),
          row.etag ?? null,
          row.headSha ?? null,
          row.fetchedAt,
          row.expiresAt,
        ),
    );
  }

  /** Marks every row whose key starts with `prefix` expired; the stale fallback keeps them. */
  async expireCache(prefix: string): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare("UPDATE pull_request_cache SET expires_at=0 WHERE substr(key, 1, ?)=?")
        .run(prefix.length, prefix),
    );
  }

  /** Deletes rows fetched before `before`; returns how many. */
  async pruneCache(before: number): Promise<number> {
    const result = await this.writeScope(() =>
      this.store.db.prepare("DELETE FROM pull_request_cache WHERE fetched_at<?").run(before),
    );
    return Number(result.changes);
  }

  // Review drafts

  async draft(ref: PullRequestRef): Promise<ReviewDraft | undefined> {
    const row = await this.read(() =>
      this.store.db
        .prepare("SELECT draft_json FROM pull_request_review_drafts WHERE repo=? AND number=?")
        .get(ref.repo, ref.number),
    );
    return parseJson(ReviewDraftSchema, row?.draft_json);
  }

  async putDraft(draft: ReviewDraft): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare(
          `INSERT INTO pull_request_review_drafts (repo, number, head_sha, draft_json, updated_at)
           VALUES (?,?,?,?,?)
           ON CONFLICT(repo, number) DO UPDATE SET repo=excluded.repo, head_sha=excluded.head_sha,
             draft_json=excluded.draft_json, updated_at=excluded.updated_at`,
        )
        .run(
          draft.ref.repo,
          draft.ref.number,
          draft.headSha,
          JSON.stringify(draft),
          draft.updatedAt,
        ),
    );
  }

  async deleteDraft(ref: PullRequestRef): Promise<boolean> {
    const result = await this.writeScope(() =>
      this.store.db
        .prepare("DELETE FROM pull_request_review_drafts WHERE repo=? AND number=?")
        .run(ref.repo, ref.number),
    );
    return Number(result.changes) > 0;
  }

  // Review guides

  async guide(ref: PullRequestRef): Promise<ReviewGuide | undefined> {
    const row = await this.read(() =>
      this.store.db
        .prepare("SELECT guide_json FROM pull_request_review_guides WHERE repo=? AND number=?")
        .get(ref.repo, ref.number),
    );
    return parseJson(ReviewGuideSchema, row?.guide_json);
  }

  async putGuide(ref: PullRequestRef, guide: ReviewGuide): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare(
          `INSERT INTO pull_request_review_guides (repo, number, head_sha, guide_json, generated_at)
           VALUES (?,?,?,?,?)
           ON CONFLICT(repo, number) DO UPDATE SET repo=excluded.repo, head_sha=excluded.head_sha,
             guide_json=excluded.guide_json, generated_at=excluded.generated_at`,
        )
        .run(ref.repo, ref.number, guide.headSha, JSON.stringify(guide), guide.generatedAt),
    );
  }

  async deleteGuide(ref: PullRequestRef): Promise<boolean> {
    const result = await this.writeScope(() =>
      this.store.db
        .prepare("DELETE FROM pull_request_review_guides WHERE repo=? AND number=?")
        .run(ref.repo, ref.number),
    );
    return Number(result.changes) > 0;
  }

  // Settings

  async settings(scope: PullRequestSettingsScope): Promise<ReviewGuideSettings | undefined> {
    const row = await this.read(() =>
      this.store.db
        .prepare("SELECT settings_json FROM pull_request_settings WHERE scope=?")
        .get(scope),
    );
    return parseJson(ReviewGuideSettingsSchema, row?.settings_json);
  }

  async putSettings(scope: PullRequestSettingsScope, settings: ReviewGuideSettings): Promise<void> {
    await this.writeScope(() =>
      this.store.db
        .prepare(
          `INSERT INTO pull_request_settings (scope, settings_json) VALUES (?,?)
           ON CONFLICT(scope) DO UPDATE SET settings_json=excluded.settings_json`,
        )
        .run(scope, JSON.stringify(settings)),
    );
  }

  async deleteSettings(scope: PullRequestSettingsScope): Promise<boolean> {
    const result = await this.writeScope(() =>
      this.store.db.prepare("DELETE FROM pull_request_settings WHERE scope=?").run(scope),
    );
    return Number(result.changes) > 0;
  }
}
