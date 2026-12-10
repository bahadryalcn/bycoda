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
const TOKEN_SOURCE = `
  CASE WHEN events.provider NOT IN ('claude', 'codex') THEN events.source = 'host_turn'
  WHEN events.source = 'cli_log' THEN 1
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
const ATTRIBUTED_EVENTS = `
  SELECT ${EVENT_COLUMNS.map((column) => {
    if (!ATTRIBUTED_COLUMNS.includes(column)) return `events.${column}`;
    const subagentParent =
      column === "parent_session_id"
        ? "WHEN host.event_key IS NOT NULL AND events.actor_kind = 'provider_subagent' THEN host.session_id"
        : "";
    return `CASE WHEN host.event_key IS NOT NULL AND events.actor_kind = 'main'
      THEN host.${column} ${subagentParent} ELSE events.${column} END AS ${column}`;
  }).join(", ")}, ${TOKEN_SOURCE} AS token_source
  FROM usage_events events
  LEFT JOIN usage_events host ON host.event_key = (
    SELECT candidate.event_key FROM usage_events candidate
    WHERE events.source = 'cli_log' AND events.provider_session_id IS NOT NULL
      AND candidate.source = 'host_turn' AND candidate.provider_session_id IS NOT NULL
      AND candidate.provider = events.provider AND candidate.account_id = events.account_id
      AND candidate.provider_session_id = events.provider_session_id
    ORDER BY candidate.timestamp_ms DESC, candidate.event_key LIMIT 1
  )
`;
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

/** Upgrade retained CLI events even when the original transcript is no longer available. */
export async function migrateCliUsageIdentities(db: LedgerDb, nowMs: number) {
  await withLedgerTransaction(db, async () => {
    const key = "cli_identity_v2";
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

export async function upsertUsageEvents(
  db: LedgerDb,
  events: readonly UsageEventInput[],
  nowMs = Date.now(),
): Promise<number> {
  const retained = events.filter((event) => event.timestampMs >= nowMs - RETENTION_MS);
  if (!retained.length) return 0;
  return withLedgerTransaction(db, async () => {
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
      JOIN usage_events related
        ON related.provider = sessions.provider
        AND related.account_id = sessions.account_id
        AND related.provider_session_id = sessions.provider_session_id
      WHERE sessions.source = 'cli_log'
        AND related.source = 'host_turn'
        AND related.provider_session_id IS NOT NULL
      UNION
      SELECT related.slot
      FROM sessions
      JOIN usage_events related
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
  return withLedgerTransaction(db, async () => {
    const related = await db
      .prepare(`
      WITH expired_sessions AS (
        SELECT DISTINCT source, provider, account_id, provider_session_id
        FROM usage_events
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
      .all(cutoff, cutoff, cutoff);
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
): Promise<UsageLedgerQueryResult> {
  const sinceMs = Math.max(params.sinceMs, nowMs - RETENTION_MS);
  const untilMs = params.untilMs ?? nowMs + 60_000;
  const window = "events.timestamp_ms >= ? AND events.timestamp_ms < ?";
  const sessionFilter = params.sessionId ? "WHERE session_id = ? OR parent_session_id = ?" : "";
  const bindings = params.sessionId
    ? [sinceMs, untilMs, params.sessionId, params.sessionId]
    : [sinceMs, untilMs];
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
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY provider, account_id, session_id ORDER BY timestamp_ms DESC, event_key
        ) AS latest FROM selected ${sessionFilter}
      ), summarized AS (
        SELECT provider, account_id, session_id,
          MAX(CASE WHEN latest = 1 THEN parent_session_id END) AS parentSessionId,
          MAX(CASE WHEN latest = 1 THEN subagent_label END) AS subagentLabel,
          MAX(CASE WHEN latest = 1 THEN title END) AS title,
          MAX(CASE WHEN latest = 1 THEN project END) AS project,
          MAX(CASE WHEN latest = 1 THEN account_label END) AS account_label,
          MAX(CASE WHEN latest = 1 THEN account_kind END) AS account_kind,
          MAX(CASE WHEN latest = 1 THEN actor_kind END) AS actor_kind,
          MAX(CASE WHEN latest = 1 THEN model END) AS model,
          MIN(timestamp_ms) AS startedAt, MAX(timestamp_ms) AS lastActivityAt,
          COUNT(CASE WHEN source = 'host_turn' AND duration_ms IS NOT NULL THEN 1 END) AS timedTurns,
          ${AGGREGATES}
        FROM ranked GROUP BY provider, account_id, session_id
      )
      SELECT session_id AS sessionId, parentSessionId, subagentLabel, title,
        startedAt, lastActivityAt, timedTurns, ${METRICS}
      FROM summarized ORDER BY lastActivityAt DESC, provider, accountId, sessionId LIMIT ?
    `)
            .all(...bindings, USAGE_LEDGER_MAX_SESSIONS + 1)) as UsageLedgerSessionRow[]);
    const meta = await db
      .prepare("SELECT value FROM usage_ledger_meta WHERE key = 'last_indexed_at'")
      .get();
    return {
      environmentId,
      sampledAt: nowMs,
      sinceMs,
      untilMs,
      rollups: rollups.slice(0, USAGE_LEDGER_MAX_ROLLUPS),
      sessions: sessions.slice(0, USAGE_LEDGER_MAX_SESSIONS),
      coverage: {
        retentionDays: USAGE_LEDGER_RETENTION_DAYS,
        lastIndexedAt: meta ? Number(meta.value) : null,
        truncatedRollups: rollups.length > USAGE_LEDGER_MAX_ROLLUPS,
        truncatedSessions: sessions.length > USAGE_LEDGER_MAX_SESSIONS,
      },
    };
  });
}
