import {
  USAGE_LEDGER_MAX_ROLLUPS,
  USAGE_LEDGER_MAX_SESSIONS,
  USAGE_LEDGER_RETENTION_DAYS,
  USAGE_LEDGER_SLOT_SECONDS,
  type UsageAccountKind,
  type UsageActorKind,
  type UsageLedgerQueryParams,
  type UsageLedgerQueryResult,
  type UsageLedgerRollupRow,
  type UsageLedgerSessionRow,
} from "../../src/shared/model/host-contracts/usage-ledger";
import { createHash } from "node:crypto";
import { withLedgerTransaction, type LedgerDb } from "./ledger-schema";

export type UsageEventInput = {
  eventKey: string;
  source: "host_turn" | "cli_log";
  slot: number;
  timestampMs: number;
  provider: string;
  accountId: string;
  accountLabel: string;
  accountKind: UsageAccountKind;
  model: string;
  project: string;
  sessionId: string;
  providerSessionId?: string | null;
  parentSessionId: string | null;
  actorKind: UsageActorKind;
  subagentId: string | null;
  subagentLabel: string | null;
  title: string;
  durationMs: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
};

const RETENTION_MS = USAGE_LEDGER_RETENTION_DAYS * 86_400_000;
const SLOT_MS = USAGE_LEDGER_SLOT_SECONDS * 1000;
const DIMENSIONS = "slot, provider, account_id, account_kind, model, project, actor_kind";
const TOKEN_COLUMNS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_5m",
  "cache_write_1h",
];
const EVENT_COLUMNS = [
  "event_key",
  "source",
  "slot",
  "timestamp_ms",
  "provider",
  "account_id",
  "account_label",
  "account_kind",
  "model",
  "project",
  "session_id",
  "provider_session_id",
  "parent_session_id",
  "actor_kind",
  "subagent_id",
  "subagent_label",
  "title",
  "duration_ms",
  ...TOKEN_COLUMNS,
  "updated_at",
];
/**
 * Provider session id of a turn whose provider the chat has since left: its account and conversation
 * are no longer known, so any record of that provider in the same slot and project stands for it.
 */
export const EARLIER_PROVIDER_SESSION = "";
const TOKEN_SOURCE = `
  CASE WHEN events.source = 'cli_log' THEN 1
  WHEN events.provider_session_id = '${EARLIER_PROVIDER_SESSION}' THEN NOT EXISTS (
    SELECT 1 FROM usage_events cli
    WHERE cli.slot = events.slot AND cli.provider = events.provider AND cli.source = 'cli_log'
      AND (cli.project = events.project OR cli.project = '' OR events.project = '')
  )
  WHEN events.provider_session_id IS NOT NULL THEN NOT EXISTS (
    SELECT 1 FROM usage_events cli
    WHERE cli.source = 'cli_log' AND cli.provider_session_id IS NOT NULL
      AND cli.provider = events.provider AND cli.account_id = events.account_id
      AND cli.provider_session_id = events.provider_session_id
  ) ELSE NOT EXISTS (
    SELECT 1 FROM usage_events cli
    WHERE cli.slot = events.slot AND cli.provider = events.provider
      AND cli.account_id = events.account_id AND cli.source = 'cli_log'
      AND (cli.project = events.project OR cli.project = '' OR events.project = '')
  ) END
`;
const ATTRIBUTED_COLUMNS = [
  "session_id",
  "title",
  "actor_kind",
  "parent_session_id",
  "subagent_id",
  "subagent_label",
  "account_label",
  "account_kind",
];
function attributedEvents(timestampLookup = false) {
  return `
  SELECT ${EVENT_COLUMNS.map((column) => {
    if (!ATTRIBUTED_COLUMNS.includes(column)) return `events.${column}`;
    const subagentParent =
      column === "parent_session_id"
        ? "WHEN host.event_key IS NOT NULL AND events.actor_kind = 'provider_subagent' THEN host.session_id"
        : "";
    return `CASE WHEN host.event_key IS NOT NULL AND events.actor_kind = 'main'
      THEN host.${column} ${subagentParent} ELSE events.${column} END AS ${column}`;
  }).join(", ")}, ${TOKEN_SOURCE} AS token_source
  FROM usage_events events ${timestampLookup ? "INDEXED BY usage_events_timestamp" : ""}
  LEFT JOIN usage_events host ON host.event_key = (
    SELECT candidate.event_key FROM usage_events candidate
    WHERE events.source = 'cli_log' AND events.provider_session_id IS NOT NULL
      AND candidate.source = 'host_turn' AND candidate.provider_session_id IS NOT NULL
      AND candidate.provider = events.provider AND candidate.account_id = events.account_id
      AND candidate.provider_session_id = events.provider_session_id
    ORDER BY candidate.timestamp_ms DESC, candidate.event_key LIMIT 1
  )
`;
}
const ATTRIBUTED_EVENTS = attributedEvents();
const AGGREGATES = `
  ${TOKEN_COLUMNS.map((column) => `COALESCE(SUM(CASE WHEN token_source THEN ${column} END), 0) AS ${column}`).join(", ")},
  COALESCE(SUM(CASE WHEN source = 'host_turn' THEN duration_ms END), 0) AS duration_ms,
  SUM(token_source) AS turns,
  SUM(CASE WHEN token_source AND (${TOKEN_COLUMNS.map((column) => `${column} IS NOT NULL`).join(" OR ")})
    THEN 1 ELSE 0 END) AS metered_turns
`;
const ROLLUP_COLUMNS = `${DIMENSIONS}, account_label, ${TOKEN_COLUMNS.join(", ")},
  duration_ms, turns, metered_turns`;
const METRICS = `
  provider, account_id AS accountId, account_label AS accountLabel, account_kind AS accountKind,
  project, actor_kind AS actorKind, model, duration_ms AS durationMs, turns,
  metered_turns AS meteredTurns, input_tokens AS input, output_tokens AS output,
  cache_read_tokens AS cacheRead, cache_write_5m AS cacheWrite5m, cache_write_1h AS cacheWrite1h
`;

function aggregateRollups(where: string, sessionFilter = "") {
  return `
    WITH selected AS (
      ${ATTRIBUTED_EVENTS} WHERE ${where}
    )
    SELECT ${DIMENSIONS}, MAX(account_label) AS account_label, ${AGGREGATES}
    FROM selected ${sessionFilter} GROUP BY ${DIMENSIONS}
    HAVING SUM(token_source) > 0 OR COUNT(CASE WHEN source = 'host_turn' AND duration_ms IS NOT NULL THEN 1 END) > 0
  `;
}

async function rebuildSlots(db: LedgerDb, slots: readonly number[], nowMs: number) {
  const filter = "slot IN (SELECT value FROM json_each(?))";
  const selected = JSON.stringify(slots);
  await db.prepare(`DELETE FROM usage_rollups_15m WHERE ${filter}`).run(selected);
  await db
    .prepare(`
    INSERT INTO usage_rollups_15m (${ROLLUP_COLUMNS}, updated_at)
    SELECT ${ROLLUP_COLUMNS}, ? FROM (${aggregateRollups(`events.${filter}`)})
  `)
    .run(nowMs, selected);
}

const projectRootsVerified = new WeakMap<LedgerDb, string>();

/** Upgrade retained CLI events even when the original transcript is no longer available. */
export async function migrateCliUsageIdentities(db: LedgerDb, nowMs: number) {
  const key = "cli_identity_v2";
  const alreadyDone = await db.readScope(() =>
    db.prepare("SELECT 1 FROM usage_ledger_meta WHERE key = ?").get(key),
  );
  if (alreadyDone) return;
  await withLedgerTransaction(db, async () => {
    if (await db.prepare("SELECT 1 FROM usage_ledger_meta WHERE key = ?").get(key)) return;
    const legacy = await db
      .prepare(`
      SELECT 1 FROM usage_events WHERE source = 'cli_log' AND provider_session_id IS NULL LIMIT 1
    `)
      .get();
    if (legacy) {
      // Capture slots before collapsing requests so stale rollups are removed as well.
      const slots = await db.prepare("SELECT DISTINCT slot FROM usage_events").all();
      await db.exec(`
        UPDATE usage_events SET provider_session_id =
          CASE WHEN actor_kind = 'provider_subagent' THEN parent_session_id ELSE session_id END
        WHERE source = 'cli_log' AND provider_session_id IS NULL;
        CREATE TEMP TABLE ledger_claude_requests AS
          WITH requests AS (
            SELECT *, 'cli_log:claude:' || account_id || ':' || json_extract(event_key, '$[4][1]') AS request_key
            FROM usage_events
            WHERE source = 'cli_log' AND provider = 'claude' AND json_valid(event_key)
              AND json_extract(event_key, '$[4][0]') = 'request'
          )
          SELECT event_key, request_key,
            ROW_NUMBER() OVER (PARTITION BY request_key ORDER BY timestamp_ms DESC, event_key) AS latest,
            ${TOKEN_COLUMNS.map((column) => `MAX(${column}) OVER (PARTITION BY request_key) AS ${column}`).join(", ")}
          FROM requests;
        CREATE UNIQUE INDEX ledger_claude_requests_event_key ON ledger_claude_requests(event_key);
        DELETE FROM usage_events WHERE event_key IN (
          SELECT event_key FROM ledger_claude_requests WHERE latest > 1
        );
        UPDATE usage_events SET
          (${["event_key", ...TOKEN_COLUMNS].join(", ")}) =
          (SELECT ${["request_key", ...TOKEN_COLUMNS].join(", ")} FROM ledger_claude_requests
           WHERE ledger_claude_requests.event_key = usage_events.event_key)
        WHERE event_key IN (SELECT event_key FROM ledger_claude_requests WHERE latest = 1);
        DROP TABLE ledger_claude_requests;
      `);
      await rebuildSlots(
        db,
        slots.map((row) => Number(row.slot)),
        nowMs,
      );
    }
    await db.prepare("INSERT INTO usage_ledger_meta (key, value) VALUES (?, ?)").run(key, "1");
  });
}

/** Bumped when the project folding rules change so stored projects are folded again. */
const PROJECT_RULES_VERSION = "1";
const PROJECT_ROOTS_KEY = "project_roots";
const PROJECT_MIGRATION_SLOTS = 96;
/**
 * Folders that belong to the repository around them. A working directory inside one of them (or a
 * registered "project" that is one) counts as its repository, so `src` or `src-tauri` never
 * becomes a project of its own. Nested repositories such as `mobile` stay separate.
 */
const REPO_SUBDIRS = new Set([
  "src",
  "src-tauri",
  "host",
  "apps",
  "packages",
  "crates",
  "lib",
  "scripts",
  "docs",
  "test",
  "tests",
  "public",
  "temp",
  "tmp",
  "node_modules",
  "dist",
  "build",
  "target",
  ".claude",
  ".agents",
  ".github",
]);

type ProjectPath = { parts: string[]; windows: boolean; key: string };

function projectPath(path: string): ProjectPath {
  const forward = path.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
  const windows = path.includes("\\") || /^[A-Za-z]:/.test(forward) || forward.startsWith("//");
  return { parts: forward.split("/"), windows, key: windows ? forward.toLowerCase() : forward };
}

function fromParts(parts: readonly string[], windows: boolean): ProjectPath {
  const joined = parts.join("/");
  return { parts: [...parts], windows, key: windows ? joined.toLowerCase() : joined };
}

function displayOf(path: ProjectPath) {
  const joined = path.parts.join("/");
  return path.windows ? joined.replace(/\//g, "\\") : joined;
}

const inside = (path: ProjectPath, root: ProjectPath) =>
  path.key === root.key || path.key.startsWith(`${root.key}/`);

/**
 * Folds a working directory inside a worktree to its repository: Claude Code's
 * `<repo>/.claude/worktrees/<name>`, app stores `~/.<app>/worktrees/<project>/<name>` (or
 * `<hash>/<project>`), `<repo>/.worktrees/<name>`, `<repo>-worktrees/<name>` and a registered
 * repository's `<repo>-wt-<name>` sibling. Returns null when the path is no worktree.
 */
function foldWorktree(
  path: ProjectPath,
  byName: ReadonlyMap<string, ProjectPath | null>,
  roots: ReadonlySet<string>,
): ProjectPath | null {
  const { parts, windows } = path;
  const named = (name: string | undefined) => (name ? byName.get(name.toLowerCase()) : undefined);
  for (let index = 1; index < parts.length; index++) {
    const segment = parts[index].toLowerCase();
    const rest = (from: number) => parts.slice(from);
    if (segment === "worktrees" && parts[index - 1].startsWith(".") && index + 1 < parts.length) {
      if (parts[index - 1].toLowerCase() === ".claude")
        return fromParts([...parts.slice(0, index - 1), ...rest(index + 2)], windows);
      const project = named(parts[index + 1]);
      if (project && index + 2 < parts.length)
        return fromParts([...project.parts, ...rest(index + 3)], project.windows);
      const nested = named(parts[index + 2]);
      if (nested) return fromParts([...nested.parts, ...rest(index + 3)], nested.windows);
      if (index + 2 >= parts.length) return null;
      // Unregistered repository: `<project>/<name>` or `<hash>/<project>` names it.
      const hashed = /^[0-9a-f]{4,}$/i.test(parts[index + 1]);
      return fromParts(parts.slice(0, index + (hashed ? 3 : 2)), windows);
    }
    if (segment === ".worktrees" && index + 1 < parts.length)
      return fromParts([...parts.slice(0, index), ...rest(index + 2)], windows);
    const base = /^(.+)-worktrees$/i.exec(parts[index]);
    if (base && index + 1 < parts.length)
      return fromParts([...parts.slice(0, index), base[1], ...rest(index + 2)], windows);
    const sibling = /^(.+?)-wt-./i.exec(parts[index]);
    if (sibling) {
      const owner = fromParts([...parts.slice(0, index), sibling[1]], windows);
      if (roots.has(owner.key)) return fromParts([...owner.parts, ...rest(index + 1)], windows);
    }
  }
  return null;
}

export type UsageProjectResolver = {
  /** Repository a recorded working directory belongs to, in native separators. */
  resolve(path: string): string;
  /** Changes whenever the folding of stored projects could change. */
  fingerprint: string;
};

/**
 * Resolves working directories to the repository they belong to, using the Host's registered
 * project folders as anchors. Worktrees (also deleted ones, by path layout) fold into their
 * repository and repository sub-folders such as `src` into the repository around them.
 */
export function createUsageProjectResolver(knownRoots: readonly string[]): UsageProjectResolver {
  const candidates = new Map<string, ProjectPath>();
  for (const root of knownRoots) {
    if (!root.trim()) continue;
    const path = projectPath(root);
    if (!candidates.has(path.key)) candidates.set(path.key, path);
  }
  const keys = new Set(candidates.keys());
  const canonical: ProjectPath[] = [];
  for (const path of [...candidates.values()].sort((a, b) => a.parts.length - b.parts.length)) {
    if (foldWorktree(path, new Map(), keys)) continue;
    const owner = canonical
      .filter((root) => root.key !== path.key && inside(path, root))
      .sort((a, b) => b.parts.length - a.parts.length)[0];
    if (owner && REPO_SUBDIRS.has(path.parts[owner.parts.length].toLowerCase())) continue;
    canonical.push(path);
  }
  const byName = new Map<string, ProjectPath | null>();
  for (const root of canonical) {
    const name = root.parts.at(-1)?.toLowerCase();
    if (name) byName.set(name, byName.has(name) ? null : root);
  }
  const canonicalKeys = new Set(canonical.map((root) => root.key));
  const cache = new Map<string, string>();

  function fold(path: ProjectPath): ProjectPath {
    const owner = canonical
      .filter((root) => inside(path, root))
      .sort((a, b) => b.parts.length - a.parts.length)[0];
    if (owner) {
      const next = path.parts[owner.parts.length];
      if (next === undefined || REPO_SUBDIRS.has(next.toLowerCase())) return owner;
    }
    let parts = path.parts;
    while (parts.length > 2 && REPO_SUBDIRS.has(parts[parts.length - 1].toLowerCase()))
      parts = parts.slice(0, -1);
    const stripped = fromParts(parts, path.windows);
    return canonical.find((root) => root.key === stripped.key) ?? stripped;
  }

  return {
    fingerprint: createHash("sha1")
      .update([PROJECT_RULES_VERSION, ...canonical.map((root) => root.key).sort()].join("\n"))
      .digest("hex"),
    resolve(raw) {
      if (!raw.includes("/") && !raw.includes("\\")) return raw;
      const hit = cache.get(raw);
      if (hit !== undefined) return hit;
      const path = projectPath(raw);
      const resolved = displayOf(fold(foldWorktree(path, byName, canonicalKeys) ?? path));
      if (cache.size >= 4096) cache.clear();
      cache.set(raw, resolved);
      return resolved;
    },
  };
}

/**
 * Re-folds stored projects whenever the Host's project folders or folding rules change, so
 * worktree and sub-folder rows written before are counted under their repository. Each slot
 * batch is its own bounded writer scope; an interrupted run resumes on the next index.
 */
export async function migrateUsageProjects(
  db: LedgerDb,
  resolver: UsageProjectResolver,
  nowMs: number,
): Promise<number> {
  if (projectRootsVerified.get(db) === resolver.fingerprint) return 0;
  const done = await db.readScope(() =>
    db.prepare("SELECT value FROM usage_ledger_meta WHERE key = ?").get(PROJECT_ROOTS_KEY),
  );
  if (done?.value === resolver.fingerprint) {
    projectRootsVerified.set(db, resolver.fingerprint);
    return 0;
  }
  const renames = (await db.prepare("SELECT DISTINCT project FROM usage_events").all())
    .map((row) => String(row.project))
    .map((project) => [project, resolver.resolve(project)] as const)
    .filter(([project, resolved]) => project !== resolved);
  let changed = 0;
  if (renames.length) {
    const pairs = JSON.stringify(renames);
    const olds = "SELECT json_extract(value, '$[0]') FROM json_each(?)";
    const slots = (
      await db
        .prepare(`SELECT DISTINCT slot FROM usage_events WHERE project IN (${olds}) ORDER BY slot`)
        .all(pairs)
    ).map((row) => Number(row.slot));
    for (let index = 0; index < slots.length; index += PROJECT_MIGRATION_SLOTS) {
      const batch = slots.slice(index, index + PROJECT_MIGRATION_SLOTS);
      changed += await withLedgerTransaction(db, async () => {
        const result = await db
          .prepare(`
          UPDATE usage_events SET updated_at = ?, project = (
            SELECT json_extract(value, '$[1]') FROM json_each(?)
            WHERE json_extract(value, '$[0]') = usage_events.project
          )
          WHERE slot IN (SELECT value FROM json_each(?)) AND project IN (${olds})
        `)
          .run(nowMs, pairs, JSON.stringify(batch), pairs);
        await rebuildSlots(db, batch, nowMs);
        return Number(result.changes);
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  await withLedgerTransaction(db, async () => {
    await db
      .prepare(`
      INSERT INTO usage_ledger_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `)
      .run(PROJECT_ROOTS_KEY, resolver.fingerprint);
  });
  projectRootsVerified.set(db, resolver.fingerprint);
  return changed;
}

/** Profile directory ids (`account-<uuid>`) are storage names, never a label to show. */
const RAW_ACCOUNT_ID = /^account-[0-9a-f]{8}-[0-9a-f-]{4,}$/i;

/** Display label of a ledger account: the current owner-given name, else a clean fallback. */
export function usageAccountLabel(
  accountId: string,
  label: string | null | undefined,
  current?: string,
): string {
  for (const candidate of [current, label])
    if (candidate && !RAW_ACCOUNT_ID.test(candidate)) return candidate;
  return accountId === "default" ? "Default" : "Account";
}

export async function upsertUsageEvents(
  db: LedgerDb,
  events: readonly UsageEventInput[],
  nowMs = Date.now(),
): Promise<number> {
  const retained = events.filter((event) => event.timestampMs >= nowMs - RETENTION_MS);
  if (!retained.length) return 0;
  return withLedgerTransaction(db, async () => {
    // Keep the small changed-session set on the outside of both joins. Otherwise SQLite
    // can walk every historical slot in UNION order twice for a single new event.
    const affected = db.prepare(`
      WITH changed AS (
        SELECT slot, source, provider, account_id, provider_session_id FROM usage_events
        WHERE event_key IN (SELECT value FROM json_each(?))
      ),
      sessions AS (
        SELECT DISTINCT source, provider, account_id, provider_session_id
        FROM changed
        WHERE provider_session_id IS NOT NULL
      )
      SELECT slot FROM changed
      UNION
      SELECT related.slot
      FROM sessions
      CROSS JOIN usage_events related
        ON related.provider = sessions.provider
        AND related.account_id = sessions.account_id
        AND related.provider_session_id = sessions.provider_session_id
      WHERE sessions.source = 'cli_log'
        AND related.source = 'host_turn'
        AND related.provider_session_id IS NOT NULL
      UNION
      SELECT related.slot
      FROM sessions
      CROSS JOIN usage_events related
        ON related.provider = sessions.provider
        AND related.account_id = sessions.account_id
        AND related.provider_session_id = sessions.provider_session_id
      WHERE sessions.source = 'host_turn'
        AND related.source = 'cli_log'
        AND related.provider_session_id IS NOT NULL
    `);
    const keys = JSON.stringify(retained.map((event) => event.eventKey));
    const previous = await affected.all(keys);
    await db
      .prepare(`
      INSERT INTO usage_events (${EVENT_COLUMNS.join(", ")})
      VALUES (${EVENT_COLUMNS.map(() => "?").join(", ")})
      ON CONFLICT(event_key) DO UPDATE SET
        ${EVENT_COLUMNS.slice(1)
          .map((column) => {
            if (!TOKEN_COLUMNS.includes(column)) return `${column} = excluded.${column}`;
            // Claude repeats requests with growing counters, including across scans.
            return `${column} = CASE WHEN excluded.provider = 'claude' AND excluded.source = 'cli_log'
            AND usage_events.source = 'cli_log' THEN MAX(usage_events.${column}, excluded.${column})
            ELSE excluded.${column} END`;
          })
          .join(", ")}
    `)
      .runMany(
        retained.map((event) => [
          event.eventKey,
          event.source,
          event.slot,
          event.timestampMs,
          event.provider,
          event.accountId,
          event.accountLabel,
          event.accountKind,
          event.model,
          event.project,
          event.sessionId,
          event.providerSessionId ?? null,
          event.parentSessionId,
          event.actorKind,
          event.subagentId,
          event.subagentLabel,
          event.title,
          event.durationMs,
          event.input,
          event.output,
          event.cacheRead,
          event.cacheWrite5m,
          event.cacheWrite1h,
          nowMs,
        ]),
      );
    const slots = new Set([
      ...retained.map((event) => event.slot),
      ...previous.map((row) => Number(row.slot)),
      ...(await affected.all(keys)).map((row) => Number(row.slot)),
    ]);
    await rebuildSlots(db, [...slots], nowMs);
    return new Set(retained.map((event) => event.eventKey)).size;
  });
}

export async function pruneUsageLedger(
  db: LedgerDb,
  nowMs = Date.now(),
): Promise<{ deletedEvents: number; deletedRollups: number }> {
  const cutoff = nowMs - RETENTION_MS;
  const boundarySlot = Math.floor(cutoff / SLOT_MS) * USAGE_LEDGER_SLOT_SECONDS;
  // Fast indexed check before taking the writer scope or joining across all retained events:
  // without an expired row, SQLite's planner otherwise scans idx_usage_events_cli_session.
  const hasExpiredEvent = await db
    .prepare("SELECT 1 FROM usage_events WHERE timestamp_ms < ? LIMIT 1")
    .get(cutoff);
  const hasExpiredRollup = hasExpiredEvent
    ? true
    : Boolean(
        await db
          .prepare("SELECT 1 FROM usage_rollups_15m WHERE slot < ? LIMIT 1")
          .get(boundarySlot),
      );
  if (!hasExpiredEvent && !hasExpiredRollup) return { deletedEvents: 0, deletedRollups: 0 };
  return withLedgerTransaction(db, async () => {
    const related = hasExpiredEvent
      ? await db
          .prepare(`
      WITH expired_sessions AS MATERIALIZED (
        SELECT DISTINCT source, provider, account_id, provider_session_id
        FROM usage_events INDEXED BY usage_events_timestamp
        WHERE timestamp_ms < ? AND provider_session_id IS NOT NULL
      )
      SELECT DISTINCT retained.slot
      FROM expired_sessions
      JOIN usage_events retained
        ON retained.provider = expired_sessions.provider
        AND retained.account_id = expired_sessions.account_id
        AND retained.provider_session_id = expired_sessions.provider_session_id
      WHERE expired_sessions.source = 'cli_log'
        AND retained.source = 'host_turn'
        AND retained.provider_session_id IS NOT NULL
        AND retained.timestamp_ms >= ?
      UNION
      SELECT DISTINCT retained.slot
      FROM expired_sessions
      JOIN usage_events retained
        ON retained.provider = expired_sessions.provider
        AND retained.account_id = expired_sessions.account_id
        AND retained.provider_session_id = expired_sessions.provider_session_id
      WHERE expired_sessions.source = 'host_turn'
        AND retained.source = 'cli_log'
        AND retained.provider_session_id IS NOT NULL
        AND retained.timestamp_ms >= ?
    `)
          .all(cutoff, cutoff, cutoff)
      : [];
    const partial = await db
      .prepare(`
      SELECT 1 FROM usage_events WHERE slot = ? AND timestamp_ms < ? LIMIT 1
    `)
      .get(boundarySlot, cutoff);
    const events = await db.prepare("DELETE FROM usage_events WHERE timestamp_ms < ?").run(cutoff);
    const rollups = await db
      .prepare("DELETE FROM usage_rollups_15m WHERE slot < ?")
      .run(boundarySlot);
    let deletedRollups = Number(rollups.changes);
    const changedSlots = new Set(related.map((row) => Number(row.slot)));
    if (partial) changedSlots.add(boundarySlot);
    if (changedSlots.size) {
      const count = db.prepare(
        "SELECT COUNT(*) AS total FROM usage_rollups_15m WHERE slot IN (SELECT value FROM json_each(?))",
      );
      const slots = [...changedSlots];
      const selected = JSON.stringify(slots);
      const before = Number((await count.get(selected))?.total);
      await rebuildSlots(db, slots, nowMs);
      deletedRollups += Math.max(0, before - Number((await count.get(selected))?.total));
    }
    return { deletedEvents: Number(events.changes), deletedRollups };
  });
}

export async function queryUsageLedger(
  db: LedgerDb,
  environmentId: string,
  params: UsageLedgerQueryParams,
  nowMs = Date.now(),
  /** Current account labels by `provider:accountId`; renamed accounts show their new name. */
  accountLabels?: ReadonlyMap<string, string>,
): Promise<UsageLedgerQueryResult> {
  const labelled = <Row extends UsageLedgerRollupRow | UsageLedgerSessionRow>(row: Row): Row => {
    const accountLabel = usageAccountLabel(
      row.accountId,
      row.accountLabel,
      accountLabels?.get(`${row.provider}:${row.accountId}`),
    );
    return accountLabel === row.accountLabel ? row : { ...row, accountLabel };
  };
  const sinceMs = Math.max(params.sinceMs, nowMs - RETENTION_MS);
  const untilMs = params.untilMs ?? nowMs + 60_000;
  const window = "events.timestamp_ms >= ? AND events.timestamp_ms < ?";
  const sessionPredicate = "session_id = ? OR parent_session_id = ?";
  const sessionFilter = params.sessionId ? `WHERE ${sessionPredicate}` : "";
  const sessionBindings = params.sessionId ? [params.sessionId, params.sessionId] : [];
  const bindings = [sinceMs, untilMs, ...sessionBindings];
  // Complete slots use the persisted rollups. Reaggregate boundary slots and session filters.
  const firstFull = Math.ceil(sinceMs / SLOT_MS) * USAGE_LEDGER_SLOT_SECONDS;
  const afterFull = Math.floor(untilMs / SLOT_MS) * USAGE_LEDGER_SLOT_SECONDS;
  return db.readScope(async () => {
    const rollupSource = params.sessionId
      ? aggregateRollups(window, sessionFilter)
      : `
        SELECT ${ROLLUP_COLUMNS} FROM usage_rollups_15m WHERE slot >= ? AND slot < ?
        UNION ALL SELECT ${ROLLUP_COLUMNS} FROM (
          ${aggregateRollups(`${window} AND events.slot IN (?, ?)`)}
        )
      `;
    const rollupBindings = params.sessionId
      ? bindings
      : [
          firstFull,
          afterFull,
          sinceMs,
          untilMs,
          sinceMs % SLOT_MS === 0 ? null : firstFull - USAGE_LEDGER_SLOT_SECONDS,
          untilMs % SLOT_MS === 0 ? null : afterFull,
        ];
    const rollups = (await db
      .prepare(`
      SELECT slot, ${METRICS} FROM (${rollupSource})
      ORDER BY slot DESC, provider, accountId, accountKind, model, project, actorKind LIMIT ?
    `)
      .all(...rollupBindings, USAGE_LEDGER_MAX_ROLLUPS + 1)) as UsageLedgerRollupRow[];
    const sessions =
      params.includeSessions === false
        ? []
        : ((await db
            .prepare(`
      WITH selected AS (
        ${ATTRIBUTED_EVENTS} WHERE ${window}
      ), grouped AS (
        SELECT provider, account_id, session_id,
          MIN(timestamp_ms) AS startedAt, MAX(timestamp_ms) AS lastActivityAt,
          COUNT(CASE WHEN source = 'host_turn' AND duration_ms IS NOT NULL THEN 1 END) AS timedTurns,
          ${AGGREGATES}
        FROM selected ${sessionFilter} GROUP BY provider, account_id, session_id
        ORDER BY lastActivityAt DESC, provider, account_id, session_id LIMIT ?
      ), summarized AS (
        SELECT grouped.*, latest.parent_session_id AS parentSessionId,
          latest.subagent_label AS subagentLabel, latest.title, latest.project,
          latest.account_label, latest.account_kind, latest.actor_kind, latest.model
        -- Resolve metadata only for returned groups. Probe the timestamp index first:
        -- provider/account alone can scan the entire account once per session.
        FROM grouped JOIN (${ATTRIBUTED_EVENTS}) latest ON latest.event_key = (
          SELECT tied.event_key FROM (
            ${attributedEvents(true)}
            WHERE events.timestamp_ms = grouped.lastActivityAt
              AND events.provider = grouped.provider AND events.account_id = grouped.account_id
          ) tied
          WHERE tied.session_id = grouped.session_id
            ${params.sessionId ? `AND (${sessionPredicate})` : ""}
          ORDER BY tied.event_key LIMIT 1
        )
      )
      SELECT session_id AS sessionId, parentSessionId, subagentLabel, title,
        startedAt, lastActivityAt, timedTurns, ${METRICS}
      FROM summarized ORDER BY lastActivityAt DESC, provider, accountId, sessionId
    `)
            .all(
              ...bindings,
              USAGE_LEDGER_MAX_SESSIONS + 1,
              ...sessionBindings,
            )) as UsageLedgerSessionRow[]);
    const meta = await db
      .prepare("SELECT value FROM usage_ledger_meta WHERE key = 'last_indexed_at'")
      .get();
    return {
      environmentId,
      sampledAt: nowMs,
      sinceMs,
      untilMs,
      rollups: rollups.slice(0, USAGE_LEDGER_MAX_ROLLUPS).map(labelled),
      sessions: sessions.slice(0, USAGE_LEDGER_MAX_SESSIONS).map(labelled),
      coverage: {
        retentionDays: USAGE_LEDGER_RETENTION_DAYS,
        lastIndexedAt: meta ? Number(meta.value) : null,
        truncatedRollups: rollups.length > USAGE_LEDGER_MAX_ROLLUPS,
        truncatedSessions: sessions.length > USAGE_LEDGER_MAX_SESSIONS,
      },
    };
  });
}
