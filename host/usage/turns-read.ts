import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  USAGE_TURNS_MAX,
  type UsageTurnsParams,
  type UsageTurnsResult,
  type UsageTurnsRow,
} from "../../src/shared/model/host-contracts/usage-turns";
import type { HostStore } from "../store";

/** A window that finds more work than this is cut and reported as truncated. */
const READ_BUDGET_MS = 20_000;
const SLACK_AFTER_MS = 15 * 60_000;

/**
 * Projects each session's effective blocks (the snapshot, or the newer journal over it) inside
 * SQLite, so no transcript is parsed in JavaScript. Draft turns are left out; a turn counts while
 * its `[startedAt, startedAt + durationMs]` overlaps the window.
 */
export const EFFECTIVE_BLOCKS_SQL = `WITH base AS MATERIALIZED (
    SELECT key AS ordinal, json_extract(value,'$.id') AS block_id, value AS payload
    FROM sessions, json_each(snapshot,'$.session.blocks') WHERE sessions.id=?
  ), current_journal AS (
    SELECT j.* FROM session_journal j JOIN sessions s ON s.id=j.session_id
    WHERE j.session_id=? AND j.revision>s.revision
  ), effective AS (
    SELECT ids.key AS ordinal, COALESCE(d.payload,b.payload) AS payload FROM current_journal j, json_each(j.block_ids) ids
    LEFT JOIN session_journal_blocks d ON d.session_id=j.session_id AND d.block_id=ids.value
    LEFT JOIN base b ON b.block_id=ids.value
    UNION ALL SELECT ordinal, payload FROM base WHERE NOT EXISTS(SELECT 1 FROM current_journal)
  )`;

const TURNS_SQL = `${EFFECTIVE_BLOCKS_SQL} SELECT json_extract(payload,'$.startedAt') AS startedAt, json_extract(payload,'$.durationMs') AS durationMs,
      json_extract(payload,'$.turnModel.harness') AS turnHarness, json_extract(payload,'$.turnModel.id') AS turnModel,
      json_extract(payload,'$.turnMetrics.inputTokens') AS inputTokens, json_extract(payload,'$.turnMetrics.outputTokens') AS outputTokens,
      json_extract(payload,'$.turnMetrics.cacheReadTokens') AS cacheReadTokens, json_extract(payload,'$.turnMetrics.cacheWriteTokens') AS cacheWriteTokens
    FROM effective
    WHERE json_extract(payload,'$.role')='user' AND COALESCE(json_extract(payload,'$.draft'),0)=0
      AND json_type(payload,'$.startedAt') IN ('integer','real')
      AND json_extract(payload,'$.startedAt') < ?
      AND json_extract(payload,'$.startedAt') + MAX(0, COALESCE(json_extract(payload,'$.durationMs'),0)) >= ?`;

const SESSION_SQL = `SELECT json_extract(m,'$.session.title') AS title, json_extract(m,'$.session.harness') AS harness,
    json_extract(m,'$.session.model') AS model, json_extract(m,'$.session.providerAccountId') AS accountId, project
  FROM (SELECT CASE WHEN j.revision>s.revision THEN j.metadata ELSE s.snapshot END AS m,
      (SELECT p.cwd FROM projects p WHERE p.id=s.project_id) AS project
    FROM sessions s LEFT JOIN session_journal j ON j.session_id=s.id WHERE s.id=?)`;

const counter = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Per-turn usage of this Host's conversations, newest turn first. */
export async function readUsageTurns(
  store: HostStore,
  params: UsageTurnsParams,
  now = Date.now(),
): Promise<UsageTurnsResult> {
  const since = params.sinceMs ?? 0;
  const until = params.untilMs ?? now + SLACK_AFTER_MS;
  if (until <= since) throw new Error("Invalid usage interval");
  return store.readScope(() => readWindow(store, params.sessionId, since, until));
}

async function readWindow(
  store: HostStore,
  sessionId: string | undefined,
  since: number,
  until: number,
): Promise<UsageTurnsResult> {
  const startedRead = monotonicNow();
  const turns: UsageTurnsRow[] = [];
  let truncated = false;
  const pending = new Map(store.pendingSessionValues().map((value) => [value.session.id, value]));

  // Unwritten state first: it is newer than anything SQLite holds for the same session.
  for (const value of pending.values()) {
    if (sessionId && value.session.id !== sessionId) continue;
    const project = (await store.project(value.projectId).catch(() => undefined))?.cwd ?? "";
    for (const block of value.session.blocks) {
      const started = block.startedAt;
      if (
        block.role !== "user" ||
        block.draft ||
        typeof started !== "number" ||
        !Number.isFinite(started)
      )
        continue;
      const duration = counter(block.durationMs);
      if (started >= until || started + (duration ?? 0) < since) continue;
      turns.push({
        sessionId: value.session.id,
        title: value.session.title ?? "",
        project,
        provider: block.turnModel?.harness ?? value.session.harness ?? "",
        accountId: value.session.providerAccountId ?? null,
        model: block.turnModel?.id ?? value.session.model ?? "",
        startedAt: started,
        durationMs: duration,
        inputTokens: counter(block.turnMetrics?.inputTokens),
        outputTokens: counter(block.turnMetrics?.outputTokens),
        cacheReadTokens: counter(block.turnMetrics?.cacheReadTokens),
        cacheWriteTokens: counter(block.turnMetrics?.cacheWriteTokens),
      });
    }
  }

  // A turn inside the window leaves its conversation updated at or after the window start.
  const rows = sessionId
    ? await store.db
        .prepare("SELECT id FROM session_state WHERE id=? AND updated_at>=?")
        .all(sessionId, since)
    : await store.db
        .prepare("SELECT id FROM session_state WHERE updated_at>=? ORDER BY updated_at DESC")
        .all(since);
  for (const row of rows) {
    const id = String(row.id);
    if (pending.has(id)) continue;
    if (elapsedSince(startedRead) > READ_BUDGET_MS) {
      truncated = true;
      break;
    }
    const stored = await store.db.prepare(TURNS_SQL).all(id, id, until, since);
    if (!stored.length) continue;
    const session = await store.db.prepare(SESSION_SQL).get(id);
    for (const turn of stored)
      turns.push({
        sessionId: id,
        title: text(session?.title),
        project: text(session?.project),
        provider: text(turn.turnHarness) || text(session?.harness),
        accountId: typeof session?.accountId === "string" ? session.accountId : null,
        model: text(turn.turnModel) || text(session?.model),
        startedAt: Number(turn.startedAt),
        durationMs: counter(turn.durationMs),
        inputTokens: counter(turn.inputTokens),
        outputTokens: counter(turn.outputTokens),
        cacheReadTokens: counter(turn.cacheReadTokens),
        cacheWriteTokens: counter(turn.cacheWriteTokens),
      });
  }

  turns.sort((a, b) => b.startedAt - a.startedAt || a.sessionId.localeCompare(b.sessionId));
  if (turns.length > USAGE_TURNS_MAX) {
    truncated = true;
    turns.length = USAGE_TURNS_MAX;
  }
  return { turns, truncated };
}
