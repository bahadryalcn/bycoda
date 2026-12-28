import { projectKey } from "../../../shared/lib/paths";
import {
  countSessions,
  listSessionPage,
  sessionListRevision,
  watchSessionListFeed,
  SESSION_LIST_MAX_LIMIT,
  type SessionListCursor,
  type SessionListQuery,
  type SettledMark,
} from "./sessionListFeed";
import type { SessionSummary } from "./sessionStore";

export const CATALOG_PAGE_SIZE = 30;
/** Initial rows shown on the Settled shelf before the owner asks for more. */
export const SETTLED_INITIAL_COUNT = 10;
/** Rows added each time the owner expands the Settled shelf. */
export const SETTLED_LOAD_MORE_COUNT = 25;
const DEBOUNCE_MS = 500;
const PINNED = "pinned";
const FLAT = "flat";
const SETTLED = "settled";

/** `project:<projectKey(cwd)>` is one project group; "flat" is everything unpinned and unsettled. */
export type CatalogSegmentKey = "flat" | "settled" | `project:${string}`;
export type CatalogSegmentState = {
  status: "idle" | "loading" | "done" | "error";
  loaded: number;
};
export type CatalogQuery = { since?: number; title?: string; archived?: boolean };
export type CatalogGroup = { cwd: string; count: number; latestActivityAt: number };
export type CatalogSnapshot = {
  /** The loaded segments. */
  stored: SessionSummary[];
  /** Local groups per stored cwd (unpinned, not settled, since and title applied). Counts here
   * and below are zero while the Host cannot list every project; lists then count loaded rows. */
  groups: CatalogGroup[];
  settledCount: number;
  segments: ReadonlyMap<string, CatalogSegmentState>;
  /** True until the first (or first after a query change) load finished. */
  loading: boolean;
};

export const EMPTY_CATALOG: CatalogSnapshot = {
  stored: [],
  groups: [],
  settledCount: 0,
  segments: new Map(),
  loading: false,
};

type Segment = {
  rows: SessionSummary[];
  cursor: SessionListCursor | null;
  status: CatalogSegmentState["status"];
  // A started segment is re-queried by every refresh; a version bump drops older in-flight results.
  started: boolean;
  version: number;
};

// Summaries contain only small wire metadata, never transcript bodies. Compare
// nested metadata too: updatedAt alone does not cover pin or provider changes.
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameValue(value, b[index]))
    );
  }
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.prototype.hasOwnProperty.call(right, key) && sameValue(left[key], right[key]),
    )
  );
}

export function sameSummaryRows(previous: SessionSummary[], next: SessionSummary[]): boolean {
  return (
    previous.length === next.length && previous.every((row, index) => sameValue(row, next[index]))
  );
}

function sameSnapshot(a: CatalogSnapshot, b: CatalogSnapshot): boolean {
  if (a.loading !== b.loading || a.settledCount !== b.settledCount) return false;
  if (!sameValue(a.groups, b.groups) || a.segments.size !== b.segments.size) return false;
  for (const [key, state] of a.segments) {
    const other = b.segments.get(key);
    if (!other || other.status !== state.status || other.loaded !== state.loaded) return false;
  }
  return a.stored === b.stored;
}

type Listeners = {
  onChange: (snapshot: CatalogSnapshot) => void;
  onError: (cause: unknown | null) => void;
};

/**
 * Paged, change-fed view of the Host session list: the pinned rows, a flat list, the Settled
 * shelf and one segment per project, each a loaded prefix of the keyset-ordered Host list.
 * The list feed says when the lists changed; the loaded prefixes are then re-queried from the top.
 */
export class SessionCatalog {
  private query: CatalogQuery;
  private marks: SettledMark[];
  private marksKey: string;
  private readonly segments = new Map<string, Segment>([
    [PINNED, newSegment(true)],
    [FLAT, newSegment(true)],
    [SETTLED, newSegment(true)],
  ]);
  private groups: CatalogGroup[] = [];
  private settledCount = 0;
  private countsReady = false;
  private loading = false;
  private failed = false;
  private reported = false;
  private knownRevision: number | undefined;
  private last: CatalogSnapshot = EMPTY_CATALOG;
  private started = false;
  private running = false;
  private dirty = false;
  private gen = 0;
  private stopFeed: (() => void) | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly listeners: Listeners,
    query: CatalogQuery,
    marks: SettledMark[],
    marksKey: string,
  ) {
    this.query = query;
    this.marks = marks;
    this.marksKey = marksKey;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.loading = true;
    this.stopFeed = watchSessionListFeed(this.onFeed);
    this.publish();
    this.requestRefresh();
  }

  stop(): void {
    this.started = false;
    this.gen++;
    this.stopFeed?.();
    this.stopFeed = undefined;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
  }

  /** Changing the query resets every segment; the owner loads the ones it shows again. */
  setQuery(query: CatalogQuery): void {
    if (
      query.since === this.query.since &&
      query.title === this.query.title &&
      !!query.archived === !!this.query.archived
    )
      return;
    this.query = query;
    if (!this.started) return;
    for (const key of this.segments.keys())
      if (key !== PINNED && key !== FLAT && key !== SETTLED) this.segments.delete(key);
    for (const key of [PINNED, FLAT, SETTLED]) {
      const segment = this.segments.get(key)!;
      segment.rows = [];
      segment.cursor = null;
      segment.status = "idle";
      segment.started = true;
      segment.version++;
    }
    this.countsReady = false;
    this.loading = true;
    this.publish(true);
    this.requestRefresh();
  }

  /** Settled marks are not segment identity: a change re-queries the loaded segments. */
  setMarks(marks: SettledMark[], key: string): void {
    if (key === this.marksKey) return;
    this.marks = marks;
    this.marksKey = key;
    if (this.started) this.scheduleRefresh();
  }

  refresh(): void {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    this.requestRefresh();
  }

  loadMore(key: CatalogSegmentKey): void {
    if (!this.started) return;
    if (key.startsWith("project:remote://")) {
      let segment = this.segments.get(key);
      if (!segment) this.segments.set(key, (segment = newSegment(false)));
      if (segment.status !== "done") {
        segment.status = "done";
        this.publish();
      }
      return;
    }
    let segment = this.segments.get(key);
    if (!segment) this.segments.set(key, (segment = newSegment(false)));
    if (segment.status === "loading" || segment.status === "done") return;
    segment.started = true;
    segment.status = "loading";
    this.publish();
    // Groups tell a project segment its cwd variants: the running refresh loads it once they exist.
    // After a failed first read nothing is running, so a retry starts one.
    if (!this.countsReady) {
      if (!this.running) this.requestRefresh();
      return;
    }
    const target = segment;
    const gen = this.gen;
    const version = target.version;
    const alive = () => gen === this.gen && version === target.version;
    const pageSize = key === SETTLED ? SETTLED_LOAD_MORE_COUNT : CATALOG_PAGE_SIZE;
    void this.fetchRows(key, target.cursor, pageSize, alive)
      .then((page) => {
        if (!page) return;
        const loadedIds = new Set(target.rows.map((row) => row.id));
        target.rows = [...target.rows, ...page.rows.filter((row) => !loadedIds.has(row.id))];
        target.cursor = page.cursor;
        target.status = page.cursor ? "idle" : "done";
        this.failed = false;
        this.report(null);
        this.publish();
      })
      .catch((cause: unknown) => {
        if (!alive()) return;
        target.status = "error";
        this.failed = true;
        this.report(cause);
        this.publish();
      });
  }

  // Tell the owner only when the error state changes, so a quiet refresh renders nothing.
  private report(cause: unknown | null): void {
    if (cause === null && !this.reported) return;
    this.reported = cause !== null;
    this.listeners.onError(cause);
  }

  // A failed read retries with every word from the feed. A first read still in flight has no
  // revision yet and already reads the newest lists.
  private readonly onFeed = () => {
    if (!this.started) return;
    if (
      this.failed ||
      (this.knownRevision !== undefined && sessionListRevision() !== this.knownRevision)
    )
      this.scheduleRefresh();
  };

  private scheduleRefresh(): void {
    if (this.debounceTimer !== undefined) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.requestRefresh();
    }, DEBOUNCE_MS);
  }

  private requestRefresh(): void {
    if (!this.started) return;
    this.gen++;
    this.dirty = true;
    if (this.running) return;
    void this.drain();
  }

  // One refresh in flight at a time: a request during a run supersedes it and reruns after it.
  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.dirty && this.started) {
        this.dirty = false;
        const gen = this.gen;
        try {
          await this.refreshAll(gen);
        } catch (cause) {
          if (gen === this.gen) this.fail(cause);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private fail(cause: unknown): void {
    for (const segment of this.segments.values())
      if (segment.status === "loading") segment.status = "error";
    this.failed = true;
    this.loading = false;
    this.report(cause);
    this.publish();
  }

  private async refreshAll(gen: number): Promise<void> {
    const alive = () => gen === this.gen;
    const [counts, settled] = await Promise.all([
      countSessions(this.listQuery("project", undefined)),
      countSessions(this.listQuery("settled", undefined)),
    ]);
    if (!alive()) return;
    this.groups = counts.incomplete
      ? counts.groups.map((group) => ({ ...group, count: 0 }))
      : counts.groups;
    this.settledCount = settled.incomplete ? 0 : settled.total;
    this.knownRevision = counts.revision;
    this.countsReady = true;
    const errors: unknown[] = [];
    await Promise.all(
      [...this.segments].map(async ([key, segment]) => {
        if (!segment.started) return;
        const version = segment.version;
        const segmentAlive = () => alive() && version === segment.version;
        const want =
          key === PINNED || key === FLAT
            ? Infinity
            : key === SETTLED
              ? Math.max(segment.rows.length, SETTLED_INITIAL_COUNT)
              : Math.max(segment.rows.length, CATALOG_PAGE_SIZE);
        try {
          const page = await this.fetchRows(key, null, want, segmentAlive);
          if (!page || !segmentAlive()) return;
          segment.rows = page.rows;
          segment.cursor = page.cursor;
          segment.status = page.cursor ? "idle" : "done";
          segment.version++;
        } catch (cause) {
          errors.push(cause);
        }
      }),
    );
    if (!alive()) return;
    if (errors.length) {
      this.fail(errors[0]);
      return;
    }
    this.failed = false;
    this.loading = false;
    this.report(null);
    this.publish();
  }

  /** Pages until `want` visible rows are collected or the list ends; null when superseded. */
  private async fetchRows(
    key: string,
    start: SessionListCursor | null,
    want: number,
    alive: () => boolean,
  ): Promise<{ rows: SessionSummary[]; cursor: SessionListCursor | null } | null> {
    if (key.startsWith("project:") && !this.projectCwds(key).length)
      return { rows: [], cursor: null };
    const rows: SessionSummary[] = [];
    const rowIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor = start;
    for (;;) {
      const limit = Math.min(SESSION_LIST_MAX_LIMIT, Math.max(1, want - rows.length));
      const page = await listSessionPage(this.listQuery(key, limit), cursor);
      if (!alive()) return null;
      for (const row of page.rows) {
        if (rowIds.has(row.id)) continue;
        rowIds.add(row.id);
        rows.push(row);
      }
      cursor = page.nextCursor;
      if (!cursor || rows.length >= want) return { rows, cursor };
      const id = `${cursor.activityAt}:${cursor.id}`;
      if (seenCursors.has(id)) throw new Error("Session-list cursor did not advance.");
      seenCursors.add(id);
    }
  }

  private projectCwds(key: string): string[] {
    const wanted = key.slice("project:".length);
    return this.groups.filter((group) => projectKey(group.cwd) === wanted).map((g) => g.cwd);
  }

  /** `project` and `settled` with no limit are the count queries. */
  private listQuery(key: string, limit: number | undefined): SessionListQuery {
    const { since, title, archived } = this.query;
    const common = {
      ...(since === undefined ? {} : { since }),
      ...(title ? { title } : {}),
      ...(archived ? { archived: true } : {}),
      ...(limit === undefined ? {} : { limit }),
    };
    if (key === PINNED) return { pinned: true, ...common };
    if (key === "settled")
      return { pinned: false, settled: this.marks, settledMode: "only", ...common };
    const unsettled = { pinned: false, settled: this.marks, settledMode: "exclude" as const };
    if (key === "project" || key === "flat") return { ...unsettled, ...common };
    return { ...unsettled, ...common, cwds: this.projectCwds(key) };
  }

  private publish(keepStored = false): void {
    const segments = new Map<string, CatalogSegmentState>();
    const rows: SessionSummary[] = [];
    const ids = new Set<string>();
    for (const [key, segment] of this.segments) {
      if (key !== PINNED)
        segments.set(key, { status: segment.status, loaded: segment.rows.length });
      for (const row of segment.rows) {
        if (ids.has(row.id)) continue;
        ids.add(row.id);
        rows.push(row);
      }
    }
    let stored = rows;
    if (keepStored) stored = this.last.stored;
    else if (sameSummaryRows(this.last.stored, stored)) stored = this.last.stored;
    const next: CatalogSnapshot = {
      stored,
      groups: this.groups,
      settledCount: this.settledCount,
      segments,
      loading: this.loading,
    };
    if (sameSnapshot(this.last, next)) return;
    this.last = next;
    this.listeners.onChange(next);
  }
}

function newSegment(started: boolean): Segment {
  return { rows: [], cursor: null, status: "idle", started, version: 0 };
}
