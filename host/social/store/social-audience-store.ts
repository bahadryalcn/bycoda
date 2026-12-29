import type { HostStore } from "../../store";
import { bindHold, recoverReservations } from "./outreach-recovery";
import type { StoreRow } from "../../store-db";
import type {
  SocialAccount,
  SocialCampaign,
  SocialContact,
  SocialPlatform,
  SocialSegment,
  SocialThread,
} from "../../../src/features/social/model/social";
import type {
  AudienceFilter,
  CaptureRule,
  ContactHandle,
  Interaction,
  SocialList,
  SocialPerson,
} from "../../../src/features/social/model/audience";
import type {
  EmailAccount,
  Sequence,
  SequenceEnrollment,
  Suppression,
} from "../../../src/features/social/model/outreach";
import type { AiAction, AutonomyPolicy } from "../../../src/features/social/model/autonomy";
import type { SocialAccountRequest } from "../../../src/features/social/model/accountRequests";
import type { SocialBrowserWorkflow } from "../../../src/features/social/model/socialBrowser";
import type { InstagramModerationRequest } from "../../../src/features/social/model/instagramModeration";
import type { InboxStatusRecord } from "../inbox/inbox-types";
import { readInstagramMentions } from "../inbox/instagram-mentions";
import type { YouTubeOperation } from "../../../src/features/social/model/youtubeManagement";
import type { LinkedInManagementReview } from "../../../src/integrations/social/adapters/linkedin-manage";
import type {
  BoostRule,
  ClipJob,
  LibraryItem,
  MetricSample,
  PostingSlots,
  PostSet,
  PostSignature,
  PreviewFeedback,
  PreviewLink,
  SocialFeed,
} from "../../../src/features/social/model/publishingKit";
import { utcDay } from "../../../src/shared/lib/time/timestamps";

/** Generic `social_records` kinds. Person and list have dedicated typed methods below. */
export type AudienceRecordKind =
  | "person"
  | "list"
  | "capture-rule"
  | "sequence"
  | "email-account"
  | "autonomy"
  | "inbox-status"
  | "account-request"
  | "youtube-operation"
  | "linkedin-management-review"
  | "instagram-moderation"
  // Publishing kit
  | "posting-slots"
  | "post-set"
  | "post-signature"
  | "library-item"
  | "feed"
  | "boost-rule"
  | "preview-link"
  | "clip-job";

export type AudienceRecordValue = {
  person: SocialPerson;
  list: SocialList;
  "capture-rule": CaptureRule;
  sequence: Sequence;
  "email-account": EmailAccount;
  autonomy: AutonomyPolicy;
  "inbox-status": InboxStatusRecord;
  "account-request": SocialAccountRequest;
  "youtube-operation": YouTubeOperation & {
    actorId: string;
    projectId?: string;
    channelId: string;
    fingerprint: string;
    submittedAt?: number;
  };
  "linkedin-management-review": LinkedInManagementReview;
  "instagram-moderation": InstagramModerationRequest;
  "posting-slots": PostingSlots;
  "post-set": PostSet;
  "post-signature": PostSignature;
  "library-item": LibraryItem;
  /** `seen` holds the newest item ids, so an item becomes a draft once. */
  feed: SocialFeed & { seen: string[] };
  "boost-rule": BoostRule;
  /** Only the token's hash is stored. */
  "preview-link": PreviewLink & {
    tokenHash: string;
    feedback: PreviewFeedback[];
    /** Answers the owner has not opened yet. */
    unreadFeedback?: number;
  };
  "clip-job": ClipJob;
};

export type Page<T> = { items: T[]; next?: string };

const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const MAX_BATCH = 1000;
const INTERACTION_PAGE = 100;

export const AUDIENCE_SCHEMA_KEY = "schema.audience";
export const AUDIENCE_SCHEMA_VERSION = "1";
/** Set once `social_person_emails` has been rebuilt from the stored people. */
export const PERSON_EMAIL_INDEX_KEY = "schema.audience.person-emails";
/** Bound variables per statement when a lookup takes a list of ids or addresses. */
const LOOKUP_CHUNK = 500;
export const SYSTEM_COMMENTERS_LIST_ID = "system-commenters";
export const SYSTEM_COMMENTERS_RULE_ID = "system-commenters-capture";

// Opaque IDs can land anywhere in these cursor lists. Invalidate the affected
// account on every write, including edits, deletes and account changes.
const decisionRevisions = ["INSERT", "UPDATE", "DELETE"]
  .map((event) => {
    const rows = event === "UPDATE" ? ["OLD", "NEW"] : [event === "DELETE" ? "OLD" : "NEW"];
    const relevant = (row: string) => `${row}.kind IN ('youtube-operation','instagram-moderation')`;
    const affected = rows.map(
      (row) =>
        `SELECT ${row}.kind AS kind, json_extract(${row}.value,'$.accountId') AS account_id WHERE ${relevant(row)}`,
    );
    return `CREATE TRIGGER IF NOT EXISTS social_decisions_${event} AFTER ${event} ON social_records
      WHEN ${rows.map(relevant).join(" OR ")}
      BEGIN
        INSERT INTO social_decision_revisions(kind,account_id,revision)
        SELECT kind,account_id,1 FROM (${affected.join(" UNION ")}) WHERE account_id IS NOT NULL
        ON CONFLICT(kind,account_id) DO UPDATE SET revision=revision+1;
      END;`;
  })
  .join("\n");

/** Idempotent DDL. social.ts also creates social_records and social_settings; repeating them is safe. */
const AUDIENCE_DDL = `
  CREATE TABLE IF NOT EXISTS social_records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id));
  CREATE TABLE IF NOT EXISTS social_decision_revisions (kind TEXT NOT NULL, account_id TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(kind,account_id)) WITHOUT ROWID;
  ${decisionRevisions}
  CREATE INDEX IF NOT EXISTS social_youtube_operations_account ON social_records(json_extract(value,'$.accountId'), id) WHERE kind='youtube-operation';
  CREATE INDEX IF NOT EXISTS social_youtube_operations_outcome ON social_records(json_extract(value,'$.fingerprint'), json_extract(value,'$.status')) WHERE kind='youtube-operation';
  CREATE INDEX IF NOT EXISTS social_preview_unread ON social_records(id) WHERE kind='preview-link' AND json_extract(value,'$.unreadFeedback')>0;
  CREATE TABLE IF NOT EXISTS social_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS social_person_handles (account_id TEXT NOT NULL, platform_id TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY(account_id, platform_id));
  CREATE INDEX IF NOT EXISTS social_person_handles_person ON social_person_handles(person_id);
  CREATE TABLE IF NOT EXISTS social_list_members (list_id TEXT NOT NULL, person_id TEXT NOT NULL, added_at INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY(list_id, person_id));
  CREATE INDEX IF NOT EXISTS social_list_members_person ON social_list_members(person_id);
  CREATE TABLE IF NOT EXISTS social_person_emails (address TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY(address, person_id)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS social_person_emails_person ON social_person_emails(person_id);
  CREATE TABLE IF NOT EXISTS social_interactions (id TEXT PRIMARY KEY, person_id TEXT NOT NULL, account_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS social_interactions_person ON social_interactions(person_id, at);
  CREATE INDEX IF NOT EXISTS social_interactions_post ON social_interactions(account_id,json_extract(value,'$.ref'),at DESC,id DESC)
    WHERE kind IN ('search','mention');
  CREATE TABLE IF NOT EXISTS social_enrollments (id TEXT PRIMARY KEY, sequence_id TEXT NOT NULL, person_id TEXT NOT NULL, status TEXT NOT NULL, next_at INTEGER, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS social_enrollments_due ON social_enrollments(status, next_at);
  CREATE INDEX IF NOT EXISTS social_enrollments_sequence ON social_enrollments(sequence_id, id);
  CREATE INDEX IF NOT EXISTS social_held_person ON social_enrollments(person_id) WHERE status='failed' AND json_extract(value,'$.reviewState')='pending';
  CREATE INDEX IF NOT EXISTS social_enrollments_sequence_person ON social_enrollments(sequence_id, person_id);
  CREATE TABLE IF NOT EXISTS social_suppressions (id TEXT PRIMARY KEY, person_id TEXT, platform TEXT, platform_id TEXT, email TEXT, channel TEXT NOT NULL, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS social_suppressions_person ON social_suppressions(person_id);
  CREATE INDEX IF NOT EXISTS social_suppressions_handle ON social_suppressions(platform, platform_id);
  CREATE INDEX IF NOT EXISTS social_suppressions_email ON social_suppressions(email);
  CREATE TABLE IF NOT EXISTS social_ai_actions (id TEXT PRIMARY KEY, at INTEGER NOT NULL, account_id TEXT NOT NULL, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS social_ai_actions_at ON social_ai_actions(at, id);
  CREATE TABLE IF NOT EXISTS social_autonomy_counters (account_id TEXT NOT NULL, action TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(account_id, action, day));
  CREATE INDEX IF NOT EXISTS social_autonomy_counters_day ON social_autonomy_counters(day);
  CREATE TABLE IF NOT EXISTS social_metric_samples (job_id TEXT NOT NULL, account_id TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(job_id, at)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS social_metric_samples_account ON social_metric_samples(account_id, at);
  CREATE INDEX IF NOT EXISTS social_metric_samples_at ON social_metric_samples(at);
  CREATE TABLE IF NOT EXISTS social_boost_firings (rule_id TEXT NOT NULL, job_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(rule_id, job_id)) WITHOUT ROWID;
`;

/** Metric rows removed per pass; the next pass continues a longer backlog. */
export const METRIC_PRUNE_BATCH = 1000;

/** Why a scheduled measurement stored no values. Such a row closes its checkpoint. */
export type MetricSkip = "unsupported" | "unavailable" | "failed";
/** One finished measurement: values, or the reason there are none. */
export type MetricCheck = MetricSample & { skipped?: MetricSkip };

function metricCheck(row: StoreRow): MetricCheck {
  return {
    ...parse<Partial<MetricCheck>>(row),
    jobId: String(row.job_id),
    accountId: String(row.account_id),
    at: Number(row.at),
  };
}

/**
 * Spent quota counters are kept this many UTC days. Every reader (autonomy gate, audience access,
 * browser limiter, outreach pacing, email) asks only for the key of the current instant, which in
 * any time zone is at most one UTC day away from today, so older day/hour rows can never be read
 * again. The margin absorbs host clock corrections. A limit that starts reading a longer window
 * (a weekly quota, a rolling count) must raise this first.
 */
export const SPENT_COUNTER_RETENTION_DAYS = 7;
/** Rows removed per pass; a full pass is followed by a quick second pass until the backlog clears. */
export const SPENT_COUNTER_PRUNE_BATCH = 1000;
const SPENT_COUNTER_IDLE_MS = 60 * 60_000;
const SPENT_COUNTER_BACKLOG_MS = 60_000;

function pageSize(limit: number | undefined, fallback = DEFAULT_PAGE, max = MAX_PAGE): number {
  if (limit === undefined) return fallback;
  if (!Number.isFinite(limit)) throw new Error("Invalid page limit.");
  return Math.min(max, Math.max(1, Math.floor(limit)));
}

function marks(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function parse<T>(row: StoreRow): T {
  return JSON.parse(String(row.value)) as T;
}

/**
 * Typed access to the audience tables. It owns no clock and no business rules: callers pass
 * timestamps and decide permissions. Every method is safe inside an outer store transaction.
 */
export class SocialAudienceStore {
  constructor(private readonly store: HostStore) {}

  get environmentId(): string {
    return this.store.environmentId;
  }

  async initialize(): Promise<void> {
    await this.store.ready;
    await this.store.db.scope(() => this.store.db.exec(AUDIENCE_DDL));
    await this.backfillPersonEmails();
  }

  /**
   * People saved before the e-mail index existed have no rows in it. One pass rebuilds the index
   * from the stored records together with its marker, so a failure leaves both unset and retries.
   */
  private async backfillPersonEmails(): Promise<void> {
    if ((await this.getSetting(PERSON_EMAIL_INDEX_KEY)) === "1") return;
    await this.store.transaction(async () => {
      await this.store.db.prepare("DELETE FROM social_person_emails").run();
      await this.store.db
        .prepare(
          `INSERT OR IGNORE INTO social_person_emails
           SELECT json_extract(e.value,'$.address'), r.id
           FROM social_records r, json_each(r.value,'$.emails') e
           WHERE r.kind='person' AND json_type(e.value,'$.address')='text'`,
        )
        .run();
      await this.putSetting(PERSON_EMAIL_INDEX_KEY, "1");
    });
  }

  // Generic records (social_records).

  async getRecord<K extends AudienceRecordKind>(
    kind: K,
    id: string,
  ): Promise<AudienceRecordValue[K] | undefined> {
    const row = await this.store.db
      .prepare("SELECT value FROM social_records WHERE kind=? AND id=?")
      .get(kind, id);
    return row ? parse<AudienceRecordValue[K]>(row) : undefined;
  }

  /** Stored signup progress only. Reading it never opens or inspects a browser. */
  async latestBrowserSignup(accountId: string): Promise<SocialBrowserWorkflow | undefined> {
    const row = await this.store.db
      .prepare(
        "SELECT value FROM social_records WHERE kind='browser-workflow' AND json_extract(value,'$.accountId')=? AND json_extract(value,'$.intent')='signup' ORDER BY json_extract(value,'$.createdAt') DESC,rowid DESC LIMIT 1",
      )
      .get(accountId);
    return row ? parse<SocialBrowserWorkflow>(row) : undefined;
  }

  async putRecord<K extends AudienceRecordKind>(
    kind: K,
    id: string,
    value: AudienceRecordValue[K],
  ): Promise<AudienceRecordValue[K]> {
    await this.store.db
      .prepare(
        "INSERT INTO social_records VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
      )
      .run(kind, id, JSON.stringify(value));
    if (kind === "sequence") await this.refreshHolds(value as Sequence);
    if (kind === "person" || kind === "email-account") await this.refreshPendingText(kind, id);
    return value;
  }

  async deleteRecord(kind: AudienceRecordKind, id: string): Promise<boolean> {
    const result = await this.store.db
      .prepare("DELETE FROM social_records WHERE kind=? AND id=?")
      .run(kind, id);
    return Number(result.changes) > 0;
  }

  // Read before the first page so a concurrent write can never stamp stale rows
  // with a newer revision. Continuation pages need no extra lookup.
  private async decisionRevision(
    kind: "youtube-operation" | "instagram-moderation",
    accountId: string,
  ) {
    const row = await this.store.db
      .prepare("SELECT revision FROM social_decision_revisions WHERE kind=? AND account_id=?")
      .get(kind, accountId);
    return Number(row?.revision ?? 0);
  }

  async listYouTubeOperations(accountId: string, cursor = "") {
    const revision = cursor
      ? undefined
      : await this.decisionRevision("youtube-operation", accountId);
    const rows = await this.store.db
      .prepare(
        "SELECT id,value FROM social_records WHERE kind='youtube-operation' AND json_extract(value,'$.accountId')=? AND id>? ORDER BY id LIMIT ?",
      )
      .all(accountId, cursor, DEFAULT_PAGE + 1);
    const page = pageOf(rows, DEFAULT_PAGE, (row) =>
      parse<AudienceRecordValue["youtube-operation"]>(row),
    );
    return { ...page, revision };
  }

  async unresolvedYouTubeOperation(fingerprint: string) {
    const row = await this.store.db
      .prepare(
        "SELECT value FROM social_records WHERE kind='youtube-operation' AND json_extract(value,'$.fingerprint')=? AND json_extract(value,'$.status') IN ('submitted','unknown') LIMIT 1",
      )
      .get(fingerprint);
    return row ? parse<AudienceRecordValue["youtube-operation"]>(row) : undefined;
  }

  /** Keyset page ordered by id. The cursor is the last id of the previous page. */
  async listRecords<K extends AudienceRecordKind>(
    kind: K,
    input: { cursor?: string; limit?: number } = {},
  ): Promise<Page<AudienceRecordValue[K]>> {
    const limit = pageSize(input.limit);
    const rows = await this.store.db
      .prepare("SELECT id, value FROM social_records WHERE kind=? AND id>? ORDER BY id LIMIT ?")
      .all(kind, input.cursor ?? "", limit + 1);
    return pageOf(rows, limit, (row) => parse<AudienceRecordValue[K]>(row));
  }

  /** Preview links with unread answers, newest answer first. The partial index keeps idle polls free. */
  async unreadPreviewLinks(
    limit: number,
  ): Promise<{ link: AudienceRecordValue["preview-link"]; campaign: SocialCampaign }[]> {
    const rows = await this.store.db
      .prepare(
        "SELECT link.value AS link, campaign.value AS campaign FROM social_records link JOIN social_records campaign ON campaign.kind='campaign' AND campaign.id=json_extract(link.value,'$.campaignId') WHERE link.kind='preview-link' AND json_extract(link.value,'$.unreadFeedback')>0 ORDER BY json_extract(link.value,'$.feedback[#-1].at') DESC LIMIT ?",
      )
      .all(limit);
    return rows.map((row) => ({
      link: JSON.parse(String(row.link)) as AudienceRecordValue["preview-link"],
      campaign: JSON.parse(String(row.campaign)) as SocialCampaign,
    }));
  }

  /** Account-specific Instagram mention notifications, paged by delivery order. */
  async instagramMentions(accountId: string, cursor?: string) {
    return readInstagramMentions(this.store, accountId, cursor);
  }

  async instagramModerationForAccount(accountId: string, before?: string) {
    const revision = before
      ? undefined
      : await this.decisionRevision("instagram-moderation", accountId);
    const rows = await this.store.db
      .prepare(`
      SELECT r.value,t.value AS thread FROM social_records r
      LEFT JOIN social_records t ON t.kind='thread' AND t.id=json_extract(r.value,'$.threadId')
      AND json_extract(t.value,'$.accountId')=json_extract(r.value,'$.accountId')
      WHERE r.kind='instagram-moderation' AND json_extract(r.value,'$.accountId')=?
      AND json_extract(r.value,'$.status') IN ('pending','attempting','uncertain') AND r.id<?
      ORDER BY r.id DESC LIMIT 26
    `)
      .all(accountId, before ?? "\uffff");
    const items = rows.slice(0, 25).map((row) => ({
      request: parse<InstagramModerationRequest>(row),
      thread: row.thread ? (JSON.parse(String(row.thread)) as SocialThread) : undefined,
    }));
    return { items, revision, ...(rows.length > 25 ? { next: items.at(-1)?.request.id } : {}) };
  }

  async instagramModerationRequests(threadId: string, before?: string) {
    const prefix = `${encodeURIComponent(threadId)}/`;
    if (before !== undefined && !before.startsWith(prefix))
      throw new Error("Invalid Instagram moderation cursor.");
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM social_records WHERE kind='instagram-moderation' AND id>=? AND id<? " +
          "AND json_extract(value,'$.status') IN ('pending','attempting','uncertain') ORDER BY id DESC LIMIT 26",
      )
      .all(prefix, before ?? `${prefix}\uffff`);
    const requests = rows.slice(0, 25).map((row) => parse<InstagramModerationRequest>(row));
    return { requests, ...(rows.length > 25 ? { next: requests.at(-1)?.id } : {}) };
  }

  async activeInstagramModeration(threadId: string, commentId: string, action: string) {
    const prefix = `${encodeURIComponent(threadId)}/`;
    const row = await this.store.db
      .prepare(
        "SELECT value FROM social_records WHERE kind='instagram-moderation' AND id>=? AND id<? " +
          "AND json_extract(value,'$.commentId')=? AND json_extract(value,'$.action')=? " +
          "AND json_extract(value,'$.status') IN ('pending','attempting','uncertain') LIMIT 1",
      )
      .get(prefix, `${prefix}\uffff`, commentId, action);
    return row ? parse<InstagramModerationRequest>(row) : undefined;
  }

  // People and handles.

  async getPerson(id: string): Promise<SocialPerson | undefined> {
    return this.getRecord("person", id);
  }

  /** Replaces the person and its platform handles. A handle may belong to only one person. */
  async putPerson(person: SocialPerson): Promise<SocialPerson> {
    return this.store.transaction(async () => {
      for (const handle of person.handles) {
        const owner = await this.store.db
          .prepare(
            "SELECT person_id FROM social_person_handles WHERE account_id=? AND platform_id=?",
          )
          .get(handle.accountId, handle.platformId);
        if (owner && owner.person_id !== person.id)
          throw new Error("Platform handle already belongs to another person.");
      }
      await this.store.db
        .prepare("DELETE FROM social_person_handles WHERE person_id=?")
        .run(person.id);
      for (const handle of person.handles)
        await this.store.db
          .prepare(
            "INSERT INTO social_person_handles VALUES (?,?,?) ON CONFLICT(account_id,platform_id) DO UPDATE SET person_id=excluded.person_id",
          )
          .run(handle.accountId, handle.platformId, person.id);
      await this.store.db
        .prepare("DELETE FROM social_person_emails WHERE person_id=?")
        .run(person.id);
      for (const email of new Set(person.emails.map((item) => item.address)))
        await this.store.db
          .prepare("INSERT INTO social_person_emails VALUES (?,?)")
          .run(email, person.id);
      return this.putRecord("person", person.id, person);
    });
  }

  /** Removes the person, handles, list memberships, interactions and enrollments. Suppressions stay. */
  async deletePerson(id: string): Promise<boolean> {
    return this.store.transaction(async () => {
      if (!(await this.getPerson(id))) return false;
      for (const sql of [
        "DELETE FROM social_person_handles WHERE person_id=?",
        "DELETE FROM social_person_emails WHERE person_id=?",
        "DELETE FROM social_list_members WHERE person_id=?",
        "DELETE FROM social_interactions WHERE person_id=?",
        "DELETE FROM social_enrollments WHERE person_id=?",
      ])
        await this.store.db.prepare(sql).run(id);
      return this.deleteRecord("person", id);
    });
  }

  /** Runs `fn` in one database transaction; a throw rolls back every write made inside it. */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.store.transaction(fn);
  }

  async findPersonByHandle(
    accountId: string,
    platformId: string,
  ): Promise<SocialPerson | undefined> {
    const row = await this.store.db
      .prepare("SELECT person_id FROM social_person_handles WHERE account_id=? AND platform_id=?")
      .get(accountId, platformId);
    return row ? this.getPerson(String(row.person_id)) : undefined;
  }

  /**
   * Ids of every person holding any of the given addresses (exact match on the stored address),
   * from the e-mail index. Ordered by id; never reads the person records.
   */
  async findPersonIdsByEmail(addresses: string[]): Promise<string[]> {
    const ids = new Set<string>();
    const unique = [...new Set(addresses)];
    for (let start = 0; start < unique.length; start += LOOKUP_CHUNK) {
      const chunk = unique.slice(start, start + LOOKUP_CHUNK);
      const rows = await this.store.db
        .prepare(
          `SELECT person_id FROM social_person_emails WHERE address IN (${marks(chunk.length)})`,
        )
        .all(...chunk);
      for (const row of rows) ids.add(String(row.person_id));
    }
    return [...ids].sort();
  }

  /** Adds a handle to an existing person. An identical handle is a no-op. */
  async linkHandle(personId: string, handle: ContactHandle, now: number): Promise<SocialPerson> {
    const person = await this.getPerson(personId);
    if (!person) throw new Error("Person not found.");
    if (
      person.handles.some(
        (item) => item.accountId === handle.accountId && item.platformId === handle.platformId,
      )
    )
      return person;
    return this.putPerson({ ...person, handles: [...person.handles, handle], updatedAt: now });
  }

  /**
   * Filtered keyset page of people, at most 200 rows. With `listId` only that list's members are
   * read; dynamic lists are evaluated by passing the list's own `filter` as well.
   */
  async listPeople(input: {
    filter?: AudienceFilter;
    listId?: string;
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<SocialPerson>> {
    const limit = pageSize(input.limit);
    const clauses = ["r.kind='person'", "r.id>?"];
    const values: (string | number)[] = [input.cursor ?? ""];
    let from = "social_records r";
    if (input.listId) {
      from += " JOIN social_list_members m ON m.person_id=r.id";
      clauses.push("m.list_id=?");
      values.push(input.listId);
    }
    const filter = input.filter ?? {};
    if (filter.stages?.length) {
      clauses.push(`json_extract(r.value,'$.stage') IN (${marks(filter.stages.length)})`);
      values.push(...filter.stages);
    }
    if (filter.language) {
      clauses.push("json_extract(r.value,'$.language')=?");
      values.push(filter.language);
    }
    if (filter.minScore !== undefined) {
      clauses.push("json_extract(r.value,'$.score.value')>=?");
      values.push(filter.minScore);
    }
    if (filter.tags?.length) {
      // Every listed tag must be present, matching saved segment semantics.
      clauses.push(
        "NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE NOT EXISTS (SELECT 1 FROM json_each(r.value,'$.tags') c WHERE c.value=t.value))",
      );
      values.push(JSON.stringify(filter.tags));
    }
    if (filter.platforms?.length) {
      clauses.push(
        `EXISTS (SELECT 1 FROM json_each(r.value,'$.handles') h WHERE json_extract(h.value,'$.platform') IN (${marks(filter.platforms.length)}))`,
      );
      values.push(...filter.platforms);
    }
    if (filter.sources?.length) {
      clauses.push(`json_extract(r.value,'$.source') IN (${marks(filter.sources.length)})`);
      values.push(...filter.sources);
    }
    for (const query of [filter.query, input.search]) {
      if (!query?.trim()) continue;
      // shortcut: SQLite LOWER is ASCII-only, so non-ASCII names match case-sensitively; upgrade with a normalized search column.
      clauses.push("LOWER(json_extract(r.value,'$.name')) LIKE ? ESCAPE '\\'");
      values.push(`%${escapeLike(query.trim().toLowerCase())}%`);
    }
    const rows = await this.store.db
      .prepare(
        `SELECT r.id, r.value FROM ${from} WHERE ${clauses.join(" AND ")} ORDER BY r.id LIMIT ?`,
      )
      .all(...values, limit + 1);
    return pageOf(rows, limit, (row) => parse<SocialPerson>(row), "id");
  }

  // Lists and membership.

  async getList(id: string): Promise<SocialList | undefined> {
    return this.getRecord("list", id);
  }

  async putList(list: SocialList): Promise<SocialList> {
    return this.putRecord("list", list.id, list);
  }

  /** Deletes the list and its memberships. People are not deleted. */
  async deleteList(id: string): Promise<boolean> {
    return this.store.transaction(async () => {
      await this.store.db.prepare("DELETE FROM social_list_members WHERE list_id=?").run(id);
      return this.deleteRecord("list", id);
    });
  }

  async listLists(): Promise<SocialList[]> {
    return (
      await this.store.db
        .prepare("SELECT value FROM social_records WHERE kind='list' ORDER BY rowid")
        .all()
    ).map((row) => parse<SocialList>(row));
  }

  /** Ids of the static lists that hold any of the given people, in one indexed query per chunk. */
  async staticListIdsHolding(personIds: string[]): Promise<string[]> {
    const ids = new Set<string>();
    const unique = [...new Set(personIds)];
    for (let start = 0; start < unique.length; start += LOOKUP_CHUNK) {
      const chunk = unique.slice(start, start + LOOKUP_CHUNK);
      const rows = await this.store.db
        .prepare(
          `SELECT DISTINCT m.list_id FROM social_list_members m
           JOIN social_records l ON l.kind='list' AND l.id=m.list_id
           WHERE m.person_id IN (${marks(chunk.length)}) AND json_extract(l.value,'$.kind')='static'`,
        )
        .all(...chunk);
      for (const row of rows) ids.add(String(row.list_id));
    }
    return [...ids].sort();
  }

  async addMembers(
    listId: string,
    personIds: string[],
    input: { source: string; at: number },
  ): Promise<number> {
    if (personIds.length > MAX_BATCH) throw new Error("Too many list members in one call.");
    return this.store.transaction(async () => {
      let added = 0;
      for (const personId of personIds) {
        const result = await this.store.db
          .prepare(
            "INSERT INTO social_list_members VALUES (?,?,?,?) ON CONFLICT(list_id,person_id) DO NOTHING",
          )
          .run(listId, personId, input.at, input.source);
        added += Number(result.changes);
      }
      return added;
    });
  }

  async removeMembers(listId: string, personIds: string[]): Promise<number> {
    if (personIds.length > MAX_BATCH) throw new Error("Too many list members in one call.");
    return this.store.transaction(async () => {
      let removed = 0;
      for (const personId of personIds) {
        await this.store.db
          .prepare(`UPDATE social_enrollments SET status='stopped',next_at=NULL,value=json_remove(json_set(value,'$.status','stopped'),'$.nextAt','$.reviewId','$.reviewReason','$.deliveryUncertain','$.reviewVersion','$.reviewStepId','$.reviewMessage','$.reviewState','$.reviewPersonalize','$.dispatchMessage')
         WHERE (status='active' OR (status='failed' AND json_extract(value,'$.reviewId') IS NOT NULL)) AND person_id=? AND sequence_id IN
         (SELECT id FROM social_records WHERE kind='sequence' AND json_extract(value,'$.listId')=?)`)
          .run(personId, listId);
        removed += Number(
          (
            await this.store.db
              .prepare("DELETE FROM social_list_members WHERE list_id=? AND person_id=?")
              .run(listId, personId)
          ).changes,
        );
      }
      return removed;
    });
  }

  async listMembers(
    listId: string,
    input: { cursor?: string; limit?: number } = {},
  ): Promise<{ personIds: string[]; next?: string }> {
    const limit = pageSize(input.limit);
    const rows = await this.store.db
      .prepare(
        "SELECT person_id FROM social_list_members WHERE list_id=? AND person_id>? ORDER BY person_id LIMIT ?",
      )
      .all(listId, input.cursor ?? "", limit + 1);
    const page = pageOf(rows, limit, (row) => String(row.person_id), "person_id");
    return { personIds: page.items, ...(page.next ? { next: page.next } : {}) };
  }

  // Interactions.

  /** Returns false when an interaction with the same id already exists. */
  async addInteraction(interaction: Interaction): Promise<boolean> {
    const result = await this.store.db
      .prepare("INSERT INTO social_interactions VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
      .run(
        interaction.id,
        interaction.personId,
        interaction.accountId,
        interaction.kind,
        interaction.at,
        JSON.stringify(interaction),
      );
    return Number(result.changes) > 0;
  }

  /** Newest first, at most 100 rows. */
  async listInteractions(personId: string, limit = INTERACTION_PAGE): Promise<Interaction[]> {
    const rows = await this.store.db
      .prepare(
        "SELECT value FROM social_interactions WHERE person_id=? ORDER BY at DESC, id DESC LIMIT ?",
      )
      .all(personId, pageSize(limit, INTERACTION_PAGE, INTERACTION_PAGE));
    return rows.map((row) => parse<Interaction>(row));
  }

  /**
   * One timeline window: the person's newest interactions on `accountIds`, newest first. With
   * `before`, only rows older than (at, id); without an id, every row at `at` counts as older.
   */
  async listTimelineInteractions(
    personId: string,
    accountIds: string[],
    limit: number,
    before?: { at: number; id?: string },
  ): Promise<Interaction[]> {
    if (!accountIds.length) return [];
    const bound = !before
      ? ""
      : before.id === undefined
        ? " AND at<=?"
        : " AND (at<? OR (at=? AND id<?))";
    const values = !before
      ? []
      : before.id === undefined
        ? [before.at]
        : [before.at, before.at, before.id];
    const rows = await this.store.db
      .prepare(
        `SELECT value FROM social_interactions WHERE person_id=? AND account_id IN (SELECT value FROM json_each(?))${bound} ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(
        personId,
        JSON.stringify(accountIds),
        ...values,
        pageSize(limit, INTERACTION_PAGE, MAX_PAGE + 1),
      );
    return rows.map((row) => parse<Interaction>(row));
  }

  /**
   * Reply counts for the given people in one query. Contacted: has an outbound at or after `since`.
   * Replied: has an inbound after that first outbound. Reads each person's full history, not the newest page.
   */
  async replyStats(
    personIds: string[],
    since: number,
  ): Promise<{ contacted: number; replied: number }> {
    if (!personIds.length) return { contacted: 0, replied: 0 };
    const row = await this.store.db
      .prepare(
        `WITH firsts AS (
           SELECT person_id, MIN(at) AS first_at FROM social_interactions
           WHERE person_id IN (${marks(personIds.length)}) AND at>=?
             AND json_extract(value,'$.direction')='outbound'
           GROUP BY person_id
         )
         SELECT COUNT(*) AS contacted,
           COALESCE(SUM(EXISTS (
             SELECT 1 FROM social_interactions i
             WHERE i.person_id=firsts.person_id AND i.at>firsts.first_at
               AND json_extract(i.value,'$.direction')='inbound'
           )), 0) AS replied
         FROM firsts`,
      )
      .get(...personIds, since);
    return { contacted: Number(row?.contacted ?? 0), replied: Number(row?.replied ?? 0) };
  }

  async capturePostLabel(accountId: string, ref: string): Promise<string> {
    if (/^https?:\/\//i.test(ref)) return ref;
    const job = await this.store.db
      .prepare(`SELECT json_extract(value,'$.url') AS url, json_extract(value,'$.payload.youtube.title') AS title
      FROM social_jobs_all WHERE account_id=? AND status='succeeded' AND json_extract(value,'$.kind')='publish'
      AND json_extract(value,'$.platformId')=? LIMIT 1`)
      .get(accountId, ref);
    const link = typeof job?.url === "string" && job.url ? job.url : ref;
    return typeof job?.title === "string" && job.title ? job.title + " · " + link : link;
  }

  /** An opaque platform id or an exact, unique link to this account's published job. */
  async resolveCapturePost(accountId: string, ref: string): Promise<string | undefined> {
    if (/^[a-zA-Z0-9_:-]+$/.test(ref)) return ref;
    if (!/^https?:\/\//i.test(ref)) return;
    const rows = await this.store.db
      .prepare(`SELECT DISTINCT json_extract(value,'$.platformId') AS post FROM social_jobs_all
     WHERE account_id=? AND status='succeeded' AND json_extract(value,'$.kind')='publish'
     AND json_extract(value,'$.url')=? LIMIT 2`)
      .all(accountId, ref);
    if (rows.length === 1 && typeof rows[0].post === "string") return rows[0].post;
  }
  // Sequence enrollments.
  /** Close all still-open enrollments in one write, including the last queued step. */
  async closeRecipient(
    personId: string,
    status: "suppressed" | "replied",
    now: number,
    eventAt?: number,
  ) {
    const rows = await this.store.db
      .prepare(`UPDATE social_enrollments
     SET status=?,next_at=NULL,value=json_remove(json_set(value,'$.status',?,'$.updatedAt',?),'$.nextAt','$.reviewId','$.reviewReason','$.deliveryUncertain','$.reviewVersion','$.reviewStepId','$.reviewMessage','$.reviewState','$.reviewPersonalize','$.dispatchMessage')
     WHERE person_id=? AND (status='active' OR (status='failed' AND json_extract(value,'$.reviewId') IS NOT NULL))
     AND (? IS NULL OR COALESCE(json_extract(value,'$.joinedAt'),json_extract(value,'$.updatedAt'),0)<=?)
     RETURNING sequence_id`)
      .all(status, status, now, personId, eventAt ?? null, eventAt ?? null);
    return rows.map((row) => String(row.sequence_id));
  }
  async pauseEnrollments(sequenceId: string, now: number) {
    const pending = await this.store.db
      .prepare(
        "SELECT 1 FROM social_enrollments WHERE sequence_id=? AND status='active' AND next_at IS NULL LIMIT 1",
      )
      .get(sequenceId);
    if (pending) await recoverReservations(this.store, this, now, sequenceId);
  }
  async stopEnrollments(sequenceId: string, now: number) {
    await this.store.db
      .prepare(`UPDATE social_enrollments SET status='stopped', next_at=NULL,
    value=json_remove(json_set(value,'$.status','stopped','$.updatedAt',?), '$.nextAt','$.reviewId','$.reviewReason','$.deliveryUncertain','$.reviewVersion','$.reviewStepId','$.reviewMessage','$.reviewState','$.reviewPersonalize','$.dispatchMessage')
    WHERE sequence_id=? AND (status='active' OR (status='failed' AND json_extract(value,'$.reviewId') IS NOT NULL))`)
      .run(now, sequenceId);
  }

  async heldJobText(row: SequenceEnrollment): Promise<string | undefined> {
    const job = await this.store.db
      .prepare(`SELECT json_extract(value,'$.payload.text') AS text FROM social_jobs_all
    WHERE id=? AND json_extract(value,'$.outreach.enrollmentId')=? AND json_extract(value,'$.outreach.sequenceId')=?
      AND json_extract(value,'$.outreach.stepIndex')=?`)
      .get(row.lastJobId!, row.id, row.sequenceId, row.stepIndex);
    return typeof job?.text === "string" ? job.text : undefined;
  }

  /** A name, handle or email footer can change a pending message without editing the series. */
  private async refreshPendingText(kind: "person" | "email-account", id: string) {
    const rows = await this.store.db
      .prepare(`SELECT value FROM social_enrollments
      WHERE status='failed' AND json_extract(value,'$.reviewState')='pending'
      ${kind === "person" ? "AND person_id=?" : ""}`)
      .all(...(kind === "person" ? [id] : []));
    for (const item of rows) {
      const row = parse<SequenceEnrollment>(item);
      const series = await this.getRecord("sequence", row.sequenceId);
      if (!series) continue;
      const step = series.steps[row.stepIndex];
      if (kind === "email-account" && (step?.channel !== "email" || step.accountId !== id))
        continue;
      await this.persistEnrollment(row, String(item.value), series);
    }
  }

  async refreshHolds(series: Sequence) {
    const held = await this.store.db
      .prepare(
        "SELECT value FROM social_enrollments WHERE sequence_id=? AND status='failed' AND json_extract(value,'$.reviewId') IS NOT NULL AND (json_extract(value,'$.reviewVersion') IS NOT ? OR json_extract(value,'$.reviewState') IS NULL OR (json_extract(value,'$.reviewState') != 'missing' AND json_extract(value,'$.reviewStepId') IS NULL))",
      )
      .all(series.id, series.version ?? 0);
    for (const item of held) {
      const row = parse<SequenceEnrollment>(item);
      await this.persistEnrollment(row, String(item.value), series);
    }
  }

  /** One binding point for new rows, conditional delivery outcomes and older holds. */
  private async persistEnrollment(
    enrollment: SequenceEnrollment,
    expectedValue?: string,
    refreshSeries?: Sequence,
  ): Promise<SequenceEnrollment | undefined> {
    if (enrollment.status === "failed" && enrollment.reviewId) {
      const series = refreshSeries ?? (await this.getRecord("sequence", enrollment.sequenceId));
      if (!series) throw new Error("Message series not found.");
      const bound = await bindHold(this, enrollment, series, !!refreshSeries);
      if (
        refreshSeries &&
        bound.reviewVersion === enrollment.reviewVersion &&
        bound.reviewStepId === enrollment.reviewStepId &&
        bound.reviewState === enrollment.reviewState &&
        bound.reviewMessage === enrollment.reviewMessage &&
        bound.reviewPersonalize === enrollment.reviewPersonalize
      )
        return enrollment;
      enrollment = bound;
    }
    if (expectedValue !== undefined) {
      const result = await this.store.db
        .prepare(
          "UPDATE social_enrollments SET status=?, next_at=?, value=? WHERE id=? AND value=?",
        )
        .run(
          enrollment.status,
          enrollment.nextAt ?? null,
          JSON.stringify(enrollment),
          enrollment.id,
          expectedValue,
        );
      return Number(result.changes) > 0 ? enrollment : undefined;
    }
    await this.store.db
      .prepare(
        `INSERT INTO social_enrollments VALUES (?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET sequence_id=excluded.sequence_id, person_id=excluded.person_id,
           status=excluded.status, next_at=excluded.next_at, value=excluded.value`,
      )
      .run(
        enrollment.id,
        enrollment.sequenceId,
        enrollment.personId,
        enrollment.status,
        enrollment.nextAt ?? null,
        JSON.stringify(enrollment),
      );
    return enrollment;
  }

  async putEnrollment(enrollment: SequenceEnrollment): Promise<SequenceEnrollment> {
    return (await this.persistEnrollment(enrollment))!;
  }

  async getEnrollment(id: string): Promise<SequenceEnrollment | undefined> {
    const row = await this.store.db
      .prepare("SELECT value FROM social_enrollments WHERE id=?")
      .get(id);
    return row ? parse<SequenceEnrollment>(row) : undefined;
  }

  /** Any existing enrollment for this person in this sequence, regardless of id format. */
  async findEnrollment(
    sequenceId: string,
    personId: string,
  ): Promise<SequenceEnrollment | undefined> {
    const row = await this.store.db
      .prepare(
        "SELECT value FROM social_enrollments WHERE sequence_id=? AND person_id=? ORDER BY id LIMIT 1",
      )
      .get(sequenceId, personId);
    return row ? parse<SequenceEnrollment>(row) : undefined;
  }

  /** Update an enrollment only if its persisted snapshot is still current. */
  async updateEnrollmentIfCurrent(
    expected: SequenceEnrollment,
    update: Partial<SequenceEnrollment> & Pick<SequenceEnrollment, "status" | "updatedAt">,
  ): Promise<boolean> {
    return !!(await this.persistEnrollment(
      { ...expected, ...update, id: expected.id },
      JSON.stringify(expected),
    ));
  }

  /** Active enrollments whose next step is due. Oldest due first, at most 200. */
  async dueEnrollments(now: number, limit = DEFAULT_PAGE): Promise<SequenceEnrollment[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT value FROM social_enrollments WHERE status='active' AND next_at IS NOT NULL AND next_at<=?
         AND NOT EXISTS (SELECT 1 FROM social_records WHERE kind='sequence' AND id=sequence_id
           AND json_extract(value,'$.status')!='active') ORDER BY next_at, id LIMIT ?`,
      )
      .all(now, pageSize(limit));
    return rows.map((row) => parse<SequenceEnrollment>(row));
  }

  async listEnrollments(input: {
    sequenceId: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<SequenceEnrollment>> {
    const limit = pageSize(input.limit);
    const rows = await this.store.db
      .prepare(
        "SELECT id, value FROM social_enrollments WHERE sequence_id=? AND id>? ORDER BY id LIMIT ?",
      )
      .all(input.sequenceId, input.cursor ?? "", limit + 1);
    return pageOf(rows, limit, (row) => parse<SequenceEnrollment>(row));
  }

  /** Every enrollment of one person, any sequence. Capped at 200 rows, oldest id first. */
  async listEnrollmentsForPerson(personId: string): Promise<SequenceEnrollment[]> {
    const rows = await this.store.db
      .prepare("SELECT value FROM social_enrollments WHERE person_id=? ORDER BY id LIMIT 200")
      .all(personId);
    return rows.map((row) => parse<SequenceEnrollment>(row));
  }

  // Suppressions.

  async putSuppression(suppression: Suppression): Promise<Suppression> {
    await this.store.db
      .prepare(
        `INSERT INTO social_suppressions VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET person_id=excluded.person_id, platform=excluded.platform,
           platform_id=excluded.platform_id, email=excluded.email, channel=excluded.channel, value=excluded.value`,
      )
      .run(
        suppression.id,
        suppression.personId ?? null,
        suppression.handle?.platform ?? null,
        suppression.handle?.platformId ?? null,
        suppression.email?.trim().toLowerCase() ?? null,
        suppression.channel,
        JSON.stringify(suppression),
      );
    return suppression;
  }

  async deleteSuppression(id: string): Promise<boolean> {
    const result = await this.store.db
      .prepare("DELETE FROM social_suppressions WHERE id=?")
      .run(id);
    return Number(result.changes) > 0;
  }

  /**
   * Indexed lookup. Returns every suppression matching any given key: person, platform handle
   * (platform and platformId together) or email. At least one key is required so that a send
   * check can never scan the whole table.
   */
  async findSuppressions(query: {
    personId?: string;
    platform?: SocialPlatform;
    platformId?: string;
    email?: string;
  }): Promise<Suppression[]> {
    const clauses: string[] = [];
    const values: string[] = [];
    if (query.personId !== undefined) {
      clauses.push("person_id=?");
      values.push(query.personId);
    }
    if (query.platform !== undefined || query.platformId !== undefined) {
      if (query.platform === undefined || query.platformId === undefined)
        throw new Error("Handle lookup needs both platform and platformId.");
      clauses.push("platform=? AND platform_id=?");
      values.push(query.platform, query.platformId);
    }
    if (query.email !== undefined) {
      clauses.push("email=?");
      values.push(query.email.trim().toLowerCase());
    }
    if (!clauses.length) throw new Error("Suppression lookup needs a person, handle or email.");
    const rows = await this.store.db
      .prepare(`SELECT value FROM social_suppressions WHERE ${clauses.join(" OR ")}`)
      .all(...values);
    return rows.map((row) => parse<Suppression>(row));
  }

  async listSuppressions(
    input: { cursor?: string; limit?: number } = {},
  ): Promise<Page<Suppression>> {
    const limit = pageSize(input.limit);
    const rows = await this.store.db
      .prepare("SELECT id, value FROM social_suppressions WHERE id>? ORDER BY id LIMIT ?")
      .all(input.cursor ?? "", limit + 1);
    return pageOf(rows, limit, (row) => parse<Suppression>(row));
  }

  // AI action log.

  async putAiAction(action: AiAction): Promise<AiAction> {
    await this.store.db
      .prepare(
        `INSERT INTO social_ai_actions VALUES (?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET at=excluded.at, account_id=excluded.account_id, value=excluded.value`,
      )
      .run(action.id, action.at, action.accountId ?? "", JSON.stringify(action));
    return action;
  }

  /** Newest first. The cursor is "<at>:<id>" of the last row of the previous page. `since` keeps rows with `at >= since`. */
  async listAiActions(
    input: {
      cursor?: string;
      accountId?: string;
      since?: number;
      limit?: number;
    } = {},
  ): Promise<Page<AiAction>> {
    const limit = pageSize(input.limit);
    const clauses: string[] = [];
    const values: (string | number)[] = [];
    if (input.accountId !== undefined) {
      clauses.push("account_id=?");
      values.push(input.accountId);
    }
    if (input.since !== undefined) {
      clauses.push("at>=?");
      values.push(input.since);
    }
    if (input.cursor !== undefined) {
      const separator = input.cursor.indexOf(":");
      const at = Number(input.cursor.slice(0, separator));
      if (separator < 1 || !Number.isFinite(at)) throw new Error("Invalid AI action cursor.");
      const id = input.cursor.slice(separator + 1);
      clauses.push("(at<? OR (at=? AND id<?))");
      values.push(at, at, id);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await this.store.db
      .prepare(
        `SELECT id, at, value FROM social_ai_actions ${where} ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(...values, limit + 1);
    return pageOf(
      rows,
      limit,
      (row) => parse<AiAction>(row),
      undefined,
      (row) => `${row.at}:${row.id}`,
    );
  }

  // Autonomy counters.

  async getCounter(accountId: string, action: string, day: string): Promise<number> {
    const row = await this.store.db
      .prepare(
        "SELECT count FROM social_autonomy_counters WHERE account_id=? AND action=? AND day=?",
      )
      .get(accountId, action, day);
    return row ? Number(row.count) : 0;
  }

  async incrementCounter(accountId: string, action: string, day: string, by = 1): Promise<number> {
    if (!Number.isSafeInteger(by) || by < 1) throw new Error("Counter increment must be positive.");
    return this.store.transaction(async () => {
      await this.store.db
        .prepare(
          `INSERT INTO social_autonomy_counters VALUES (?,?,?,?)
           ON CONFLICT(account_id,action,day) DO UPDATE SET count=count+excluded.count`,
        )
        .run(accountId, action, day, by);
      return this.getCounter(accountId, action, day);
    });
  }

  private nextCounterPruneAt = 0;

  /**
   * Deletes day/hour counters older than the retention window, at most `limit` rows. Cumulative
   * counters (day "total", e.g. outreach stats) and any key that is not a UTC-date-shaped day or
   * hour are never touched; rows inside the window keep their exact counts, so quotas stand.
   * Returns the number of rows removed.
   */
  async pruneSpentCounters(now: number, limit = SPENT_COUNTER_PRUNE_BATCH): Promise<number> {
    const cutoff = utcDay(now - SPENT_COUNTER_RETENTION_DAYS * 86_400_000);
    if (!cutoff || !Number.isInteger(limit) || limit < 1) return 0;
    const removed = await this.store.db
      .prepare(
        `DELETE FROM social_autonomy_counters WHERE rowid IN (
           SELECT rowid FROM social_autonomy_counters
           WHERE day<? AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
           LIMIT ?)`,
      )
      .run(cutoff, limit);
    return Number(removed.changes);
  }

  /** Throttled entry for the Host tick: hourly, or every minute while a backlog drains. */
  async pruneSpentCountersIfDue(now: number): Promise<void> {
    const at = performance.now();
    if (at < this.nextCounterPruneAt) return;
    this.nextCounterPruneAt = at + SPENT_COUNTER_IDLE_MS;
    const removed = await this.pruneSpentCounters(now);
    if (removed >= SPENT_COUNTER_PRUNE_BATCH)
      this.nextCounterPruneAt = at + SPENT_COUNTER_BACKLOG_MS;
  }

  // Post metrics.

  /** Stores one finished measurement, with values or with the reason there are none. */
  async addMetricCheck(check: MetricCheck): Promise<void> {
    const { jobId, accountId, at, ...value } = check;
    await this.store.db
      .prepare(
        "INSERT INTO social_metric_samples VALUES (?,?,?,?) ON CONFLICT(job_id,at) DO UPDATE SET value=excluded.value",
      )
      .run(jobId, accountId, at, JSON.stringify(value));
  }

  /** The newest measurement of each job, including skipped ones. Jobs without one are absent. */
  async latestMetricChecks(jobIds: string[]): Promise<Map<string, MetricCheck>> {
    const rows = await this.store.db
      .prepare(
        `SELECT s.job_id, s.account_id, s.at, s.value FROM json_each(?) ids
         JOIN social_metric_samples s ON s.job_id=ids.value
         WHERE s.at=(SELECT MAX(at) FROM social_metric_samples WHERE job_id=ids.value)`,
      )
      .all(JSON.stringify(jobIds));
    return new Map(rows.map((row) => [String(row.job_id), metricCheck(row)]));
  }

  /** Measured samples of the given jobs, oldest first. */
  async metricSamplesOf(jobIds: string[]): Promise<MetricSample[]> {
    const rows = await this.store.db
      .prepare(
        `SELECT job_id, account_id, at, value FROM social_metric_samples
         WHERE job_id IN (SELECT value FROM json_each(?)) AND json_extract(value,'$.skipped') IS NULL
         ORDER BY at, job_id`,
      )
      .all(JSON.stringify(jobIds));
    return rows.map(metricCheck);
  }

  /**
   * The newest `limit` measured samples in the range, returned oldest first, and the time of the
   * first one ever stored in the same scope. Callers pass the accounts the principal may read;
   * `projectId` keeps only posts of that project.
   */
  async listMetricSamples(input: {
    accountIds: string[];
    projectId?: string;
    jobId?: string;
    from: number;
    to: number;
    limit: number;
  }): Promise<{ samples: MetricSample[]; since?: number; truncated: boolean }> {
    const clauses = [
      "account_id IN (SELECT value FROM json_each(?))",
      "json_extract(value,'$.skipped') IS NULL",
    ];
    const values: (string | number)[] = [JSON.stringify(input.accountIds)];
    if (input.jobId !== undefined) {
      clauses.push("job_id=?");
      values.push(input.jobId);
    }
    if (input.projectId !== undefined) {
      // Each table is asked by primary key; the combined view would be scanned per sample.
      const inProject = (table: string) =>
        `EXISTS (SELECT 1 FROM ${table} j WHERE j.id=social_metric_samples.job_id
           AND EXISTS (SELECT 1 FROM json_each(j.value,'$.projectIds') p WHERE p.value=?))`;
      clauses.push(`(${inProject("social_jobs")} OR ${inProject("social_jobs_cold")})`);
      values.push(input.projectId, input.projectId);
    }
    const scope = clauses.join(" AND ");
    const rows = await this.store.db
      .prepare(
        `SELECT job_id, account_id, at, value FROM social_metric_samples
         WHERE ${scope} AND at>=? AND at<=? ORDER BY at DESC, job_id DESC LIMIT ?`,
      )
      .all(...values, input.from, input.to, input.limit + 1);
    const first = await this.store.db
      .prepare(`SELECT at FROM social_metric_samples WHERE ${scope} ORDER BY at LIMIT 1`)
      .get(...values);
    return {
      samples: rows.slice(0, input.limit).reverse().map(metricCheck),
      ...(first ? { since: Number(first.at) } : {}),
      truncated: rows.length > input.limit,
    };
  }

  /** Deletes at most `limit` measurements taken before `before`. Returns the number removed. */
  async pruneMetricSamples(before: number, limit = METRIC_PRUNE_BATCH): Promise<number> {
    const removed = await this.store.db
      .prepare(
        `DELETE FROM social_metric_samples WHERE (job_id, at) IN (
           SELECT job_id, at FROM social_metric_samples WHERE at<? ORDER BY at LIMIT ?)`,
      )
      .run(before, limit);
    return Number(removed.changes);
  }

  // Follow-up rule firings.

  /** Which of the given jobs this rule already acted on. */
  async boostFiredJobs(ruleId: string, jobIds: string[]): Promise<Set<string>> {
    const rows = await this.store.db
      .prepare(
        "SELECT job_id FROM social_boost_firings WHERE rule_id=? AND job_id IN (SELECT value FROM json_each(?))",
      )
      .all(ruleId, JSON.stringify(jobIds));
    return new Set(rows.map((row) => String(row.job_id)));
  }

  async boostFiringsSince(ruleId: string, since: number): Promise<number> {
    const row = await this.store.db
      .prepare("SELECT COUNT(*) AS n FROM social_boost_firings WHERE rule_id=? AND at>?")
      .get(ruleId, since);
    return Number(row?.n ?? 0);
  }

  /** Records the firing and the rule's own counters together. A repeat changes nothing. */
  async recordBoostFiring(ruleId: string, jobId: string, at: number): Promise<void> {
    await this.store.transaction(async () => {
      const added = await this.store.db
        .prepare(
          "INSERT INTO social_boost_firings VALUES (?,?,?) ON CONFLICT(rule_id,job_id) DO NOTHING",
        )
        .run(ruleId, jobId, at);
      const rule = Number(added.changes) ? await this.getRecord("boost-rule", ruleId) : undefined;
      if (!rule) return;
      await this.putRecord("boost-rule", ruleId, {
        ...rule,
        fired: rule.fired + 1,
        lastFiredAt: at,
      });
    });
  }

  async deleteBoostRule(ruleId: string): Promise<boolean> {
    return this.store.transaction(async () => {
      await this.store.db.prepare("DELETE FROM social_boost_firings WHERE rule_id=?").run(ruleId);
      return this.deleteRecord("boost-rule", ruleId);
    });
  }

  // Settings and legacy reads.

  async getSetting(key: string): Promise<string | undefined> {
    const row = await this.store.db
      .prepare("SELECT value FROM social_settings WHERE key=?")
      .get(key);
    return row ? String(row.value) : undefined;
  }

  async putSetting(key: string, value: string): Promise<void> {
    await this.store.db
      .prepare(
        "INSERT INTO social_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }

  /** Every legacy `social_records` value of one kind, in insertion order. Migration only. */
  /** One conversation by id, with its full event history. Callers apply account and project access. */
  async getThread(id: string): Promise<SocialThread | undefined> {
    const row = await this.store.db
      .prepare("SELECT value FROM social_records WHERE kind='thread' AND id=?")
      .get(id);
    return row ? parse<SocialThread>(row) : undefined;
  }

  /** One contact by id. Callers apply account and project access. */
  async getContact(id: string): Promise<SocialContact | undefined> {
    const row = await this.store.db
      .prepare("SELECT value FROM social_records WHERE kind='contact' AND id=?")
      .get(id);
    return row ? parse<SocialContact>(row) : undefined;
  }

  /**
   * Conversations on one account whose contact has one of `platformIds`, each with that contact.
   * Reads only those rows through the account index, never the whole thread kind.
   */
  async threadsForHandles(
    accountId: string,
    platformIds: string[],
  ): Promise<{ thread: SocialThread; contact: SocialContact }[]> {
    if (!platformIds.length) return [];
    const rows = await this.store.db
      .prepare(
        `SELECT t.value AS thread, c.value AS contact FROM social_records t
         JOIN social_records c ON c.kind='contact' AND c.id=json_extract(t.value,'$.contactId')
         WHERE t.kind='thread' AND json_extract(t.value,'$.accountId')=?
           AND json_extract(c.value,'$.platformId') IN (SELECT value FROM json_each(?))
         ORDER BY t.rowid`,
      )
      .all(accountId, JSON.stringify(platformIds));
    return rows.map((row) => ({
      thread: JSON.parse(String(row.thread)) as SocialThread,
      contact: JSON.parse(String(row.contact)) as SocialContact,
    }));
  }

  async legacyRecords<T>(kind: string): Promise<T[]> {
    return (
      await this.store.db
        .prepare("SELECT value FROM social_records WHERE kind=? ORDER BY rowid")
        .all(kind)
    ).map((row) => parse<T>(row));
  }
}

/** Builds a page from up to limit+1 rows; the extra row only proves another page exists. */
function pageOf<T>(
  rows: StoreRow[],
  limit: number,
  read: (row: StoreRow) => T,
  keyColumn = "id",
  keyOf?: (row: StoreRow) => string,
): Page<T> {
  const visible = rows.slice(0, limit);
  const items = visible.map(read);
  if (rows.length <= limit) return { items };
  const last = visible[visible.length - 1];
  return { items, next: keyOf ? keyOf(last) : String(last[keyColumn]) };
}

export type LegacyAudienceRecords = {
  accounts: SocialAccount[];
  contacts: SocialContact[];
  segments: SocialSegment[];
};

export type AudienceMigrationResult = {
  migrated: boolean;
  people: number;
  lists: number;
  suppressions: number;
};

/**
 * One-time conversion of legacy contacts, opt-outs and segments. Old records are never deleted,
 * and a second run is a no-op once `schema.audience` is set. Everything commits in one transaction.
 */
export async function migrateAudience(
  store: SocialAudienceStore,
  records?: LegacyAudienceRecords,
  now = Date.now(),
): Promise<AudienceMigrationResult> {
  const done: AudienceMigrationResult = { migrated: false, people: 0, lists: 0, suppressions: 0 };
  if ((await store.getSetting(AUDIENCE_SCHEMA_KEY)) === AUDIENCE_SCHEMA_VERSION) return done;
  const source = records ?? {
    accounts: await store.legacyRecords<SocialAccount>("account"),
    contacts: await store.legacyRecords<SocialContact>("contact"),
    segments: await store.legacyRecords<SocialSegment>("segment"),
  };
  const platforms = new Map(source.accounts.map((account) => [account.id, account.platform]));
  return store.transaction(async () => {
    const result: AudienceMigrationResult = { ...done, migrated: true };
    for (const contact of source.contacts) {
      const platform = platforms.get(contact.accountId);
      const handle: ContactHandle | undefined = platform
        ? {
            accountId: contact.accountId,
            platform,
            platformId: contact.platformId,
            contactId: contact.id,
            ...(contact.profileUrl ? { profileUrl: contact.profileUrl } : {}),
          }
        : undefined;
      // A contact whose platform handle already exists was converted before; skip it.
      if (handle && (await store.findPersonByHandle(handle.accountId, handle.platformId))) continue;
      const personId = `person-${contact.id}`;
      const person: SocialPerson = {
        id: personId,
        name: contact.name,
        handles: handle ? [handle] : [],
        emails: [],
        tags: [...contact.tags],
        notes: "",
        stage: contact.optedOut ? "opted_out" : "new",
        source: "migration",
        ...(contact.language ? { language: contact.language } : {}),
        projectIds: [...contact.projectIds],
        consent: contact.consent?.allowed ? { basis: "explicit" } : { basis: "none" },
        createdAt: now,
        updatedAt: now,
      };
      await store.putPerson(person);
      result.people++;
      if (contact.optedOut) {
        await store.putSuppression({
          id: `suppression-${contact.id}`,
          personId,
          ...(handle
            ? { handle: { platform: handle.platform, platformId: handle.platformId } }
            : {}),
          channel: "all",
          reason: "opt_out",
          source: "migration",
          at: now,
        });
        result.suppressions++;
      }
    }
    for (const segment of source.segments) {
      if (await store.getList(segment.id)) continue;
      await store.putList({
        id: segment.id,
        name: segment.name,
        kind: "dynamic",
        filter: {
          tags: [...segment.tags],
          ...(segment.language ? { language: segment.language } : {}),
        },
        projectIds: [...segment.projectIds],
        createdAt: now,
      });
      result.lists++;
    }
    if (!(await store.getList(SYSTEM_COMMENTERS_LIST_ID)))
      await store.putList({
        id: SYSTEM_COMMENTERS_LIST_ID,
        name: "Commenters",
        kind: "static",
        projectIds: [],
        system: "commenters",
        createdAt: now,
      });
    if (!(await store.getRecord("capture-rule", SYSTEM_COMMENTERS_RULE_ID)))
      await store.putRecord("capture-rule", SYSTEM_COMMENTERS_RULE_ID, {
        id: SYSTEM_COMMENTERS_RULE_ID,
        name: "Commenters",
        enabled: false,
        source: { kind: "own_post_comments", accountId: "" },
        filter: {},
        targetListId: SYSTEM_COMMENTERS_LIST_ID,
        system: "commenters",
        createdAt: now,
      });
    await store.putSetting(AUDIENCE_SCHEMA_KEY, AUDIENCE_SCHEMA_VERSION);
    return result;
  });
}

/** Reads one `social_records` row of any kind, without a principal check. Callers authorize. */
export async function readSocialRecord<T>(
  store: HostStore,
  kind: string,
  id: string,
): Promise<T | undefined> {
  const row = await store.db
    .prepare("SELECT value FROM social_records WHERE kind=? AND id=?")
    .get(kind, id);
  return row ? (JSON.parse(String(row.value)) as T) : undefined;
}
