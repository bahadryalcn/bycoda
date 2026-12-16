import { createHash } from "node:crypto";
import { unwrapShellCommand } from "../../src/integrations/harness/core/shellIntent";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { BykitSessionUsage } from "../../src/shared/model/host-contracts/usage-ledger";
import type { LedgerDb } from "./ledger-schema";
import { readAntigravityRewrites } from "../providers/antigravity-usage";
import { EFFECTIVE_BLOCKS_SQL } from "./turns-read";

const SESSION_LIMIT = 256;
const SESSION_BYTES = 16 * 1024 * 1024;
const ROW_LIMIT = 512;
const TIME_LIMIT_MS = 5_000;

// Antigravity marks completed processes as "completed" even for nonzero exits.
// Inspect only its fixed header. Never forward tool output to the audit.
const CHANGE_NOTICE =
  "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.";
const EXIT_NOTICE = "Command exited with code ";

// Associate each call with its preceding submitted user block in journal order.
const ACTIVITY_SQL = `${EFFECTIVE_BLOCKS_SQL}, blocks AS (
    SELECT ordinal, json_extract(payload,'$.role') AS role, json_extract(payload,'$.id') AS id,
      json_extract(payload,'$.startedAt') AS started, json_extract(payload,'$.continuationOf') AS continuation,
      json_extract(payload,'$.tool.callId') AS call_id, json_extract(payload,'$.tool.kind') AS kind,
      json_extract(payload,'$.tool.status') AS status, substr(json_extract(payload,'$.tool.title'),1,2049) AS title,
      CASE WHEN json_extract(payload,'$.tool.kind')='execute' THEN
        replace(substr(json_extract(payload,'$.tool.detail'),1,160),char(13),'')
      END AS header,
      json_extract(payload,'$.tool.preview.inspection.truncated') AS truncated,
      CASE WHEN json_extract(payload,'$.tool.preview.inspection.kind')='command'
        AND NOT COALESCE(json_extract(payload,'$.tool.preview.inspection.truncated'),0)
        THEN substr(json_extract(payload,'$.tool.preview.inspection.text'),1,2049) END AS command
    FROM effective WHERE json_extract(payload,'$.role') IN ('tool','user') AND NOT COALESCE(json_extract(payload,'$.draft'),0)
  ), ordered AS (
    SELECT *, header LIKE '${CHANGE_NOTICE}%' AS changed,
      CASE WHEN header LIKE '${CHANGE_NOTICE}\n\n%' THEN substr(header,${CHANGE_NOTICE.length + 3})
        ELSE header END AS process_header,
      MAX(CASE WHEN role='user' AND continuation IS NULL THEN ordinal END) OVER (ORDER BY ordinal) AS owner
    FROM blocks
  )
  SELECT t.call_id, t.kind, t.title, t.command, t.truncated, t.status, e.event_key, e.provider, e.model,
    t.changed, e.provider_session_id, e.account_id,
    CASE WHEN e.provider='antigravity' AND t.process_header LIKE '${EXIT_NOTICE}%.%'
      THEN CAST(substr(t.process_header,${EXIT_NOTICE.length + 1}) AS INTEGER) END AS exit_code,
    e.input_tokens + e.output_tokens + e.cache_read_tokens + e.cache_write_5m + e.cache_write_1h AS tokens
  FROM ordered t JOIN blocks b ON b.ordinal=t.owner
  -- Keep the primary-key lookup inside the call loop instead of scanning a day of events per session.
  CROSS JOIN usage_events e ON e.event_key='host_turn:' || ? || ':' || b.id AND e.timestamp_ms=b.started
  WHERE t.role='tool' AND e.source='host_turn' AND e.timestamp_ms>=? AND e.timestamp_ms<?
    AND (instr(lower(t.title),'bykit') OR instr(lower(t.command),'bykit') OR (t.changed AND e.provider='antigravity'))
  ORDER BY t.ordinal LIMIT ?`;

const CLI =
  /^(?:&\s+)?(?:"[^"\r\n]*[\\/]bykit(?:\.exe)?"|'[^'\r\n]*[\\/]bykit(?:\.exe)?'|(?:[^\s"';&|]*[\\/])?bykit(?:\.exe)?)\s+(batch|mcp|doctor|capabilities|diff|json|page|port|serve|wait|http|check|run|edit|mv|ask|replace|find|rg|symbol|refs|deps|impact|context|history|log|diagnose|sql|shot|read|init|hook|setup|env|map|stats|help)(?=\s|$)/i;
const MCP =
  /^(?:MCP Tool\s+)?(?:mcp__bykit__|bykit:|mcp__)?(bykit_(?:batch|diff|find|json|log|read|sql|symbol))$/i;

function identify(tool: Record<string, unknown>) {
  const title = String(tool.title ?? "").trim();
  // ACP also sends some MCP calls as "execute" with a fixed MCP title.
  const labeledMcp =
    tool.provider === "antigravity" &&
    tool.kind === "execute" &&
    !tool.command &&
    !tool.truncated &&
    title.startsWith("MCP Tool ");
  if (labeledMcp || (tool.kind !== "execute" && tool.kind !== "shell")) {
    // Native Antigravity exposes "Run mcp_bykit_bykit_json". Normalize the
    // server prefix only, then enforce the same exact read-only tool list.
    const candidate =
      tool.provider === "antigravity" && tool.kind === "other"
        ? title.replace(/^Run mcp_bykit_(?=bykit_)/, "")
        : title;
    const name = MCP.exec(candidate)?.[1]?.toLowerCase();
    return name ? { name, command: undefined } : undefined;
  }
  const raw = String(tool.command || title);
  const command = unwrapShellCommand(raw);
  const name = CLI.exec(command)?.[1]?.toLowerCase();
  if (!name) return;
  return {
    name: "bykit " + name,
    command:
      !tool.truncated && raw.length <= 2048 && !/…|\.\.\./.test(command) ? command : undefined,
  };
}

/** This is an on-demand audit of recorded calls, never an estimate of tokens charged to one tool. */
export async function readBykitActivity(db: LedgerDb, until: number) {
  const since = until - 86_400_000;
  const started = monotonicNow();
  return db.readScope(async () => {
    const sessions = await db
      .prepare(`SELECT e.session_id, octet_length(s.snapshot) + COALESCE((
        SELECT SUM(octet_length(jb.payload)) FROM session_journal j
        JOIN session_journal_blocks jb ON jb.session_id=j.session_id
        WHERE j.session_id=e.session_id AND j.revision>s.revision
      ),0) AS bytes
      FROM (SELECT session_id,MAX(timestamp_ms) AS latest FROM usage_events
        WHERE source='host_turn' AND timestamp_ms>=? AND timestamp_ms<?
        GROUP BY session_id ORDER BY latest DESC,session_id LIMIT ?) e
      LEFT JOIN sessions s ON s.id=e.session_id ORDER BY latest DESC,e.session_id`)
      .all(since, until, SESSION_LIMIT + 1);
    const rows = new Map<string, BykitSessionUsage>();
    let partial = sessions.length > SESSION_LIMIT;
    const query = db.prepare(ACTIVITY_SQL);
    for (const session of sessions.slice(0, SESSION_LIMIT)) {
      if (elapsedSince(started) > TIME_LIMIT_MS || rows.size >= ROW_LIMIT) {
        partial = true;
        break;
      }
      const id = String(session.session_id);
      if (!session.bytes || Number(session.bytes) > SESSION_BYTES) {
        partial = true;
        continue;
      }
      const events = await query.all(id, id, id, since, until, ROW_LIMIT + 1);
      if (events.length > ROW_LIMIT) partial = true;
      const changed = events.filter((e) => e.changed && e.provider === "antigravity");
      const rewrites = new Map<string, Map<string, string>>();
      let turn: unknown;
      const seen = new Set<string>();
      const previous = new Map<string, boolean>();
      for (const event of events.slice(0, ROW_LIMIT)) {
        if (event.changed && event.provider === "antigravity") {
          const key = JSON.stringify([event.provider_session_id, event.account_id]);
          if (!rewrites.has(key) && elapsedSince(started) < TIME_LIMIT_MS) {
            const ids = changed
              .filter(
                (e) =>
                  e.provider_session_id === event.provider_session_id &&
                  e.account_id === event.account_id &&
                  typeof e.call_id === "string",
              )
              .map((e) => String(e.call_id));
            const names = await readAntigravityRewrites(
              String(event.provider_session_id),
              String(event.account_id),
              ids,
            );
            rewrites.set(key, names ?? new Map());
          }
          const actual = rewrites.get(key)?.get(String(event.call_id));
          if (actual === undefined) partial = true;
          if (!actual) continue;
          // The actual subcommand is known, but the arguments are deliberately unavailable.
          event.command = actual;
          event.truncated = 1;
        }
        const tool = identify(event);
        if (!tool) continue;
        const newTurn = turn !== event.event_key;
        if (newTurn) {
          turn = event.event_key;
          seen.clear();
          previous.clear();
        }
        if (typeof event.call_id === "string" && event.call_id) {
          if (seen.has(event.call_id)) continue;
          seen.add(event.call_id);
        }
        const model = String(event.model);
        const provider = String(event.provider);
        const key = JSON.stringify([id, provider, model]);
        let row = rows.get(key);
        if (!row) {
          if (rows.size === ROW_LIMIT) {
            partial = true;
            break;
          }
          row = {
            sessionId: /^[a-f0-9-]{36}$/i.test(id)
              ? id
              : createHash("sha256").update(id).digest("hex"),
            model,
            provider,
            calls: {},
            turns: 0,
            failed: 0,
            repeated: 0,
            repeatedAfterFailure: 0,
            tokens: 0,
          };
          rows.set(key, row);
        }
        if (newTurn) {
          row.turns++;
          const tokens = event.tokens;
          row.tokens =
            row.tokens !== null &&
            typeof tokens === "number" &&
            tokens >= 0 &&
            Number.isSafeInteger(row.tokens + tokens)
              ? row.tokens + tokens
              : null;
        }
        row.calls[tool.name] = (row.calls[tool.name] ?? 0) + 1;
        const failed =
          event.status === "failed" || event.status === "error" || Boolean(event.exit_code);
        if (failed) row.failed++;
        if (tool.command) {
          if (previous.has(tool.command)) row.repeated++;
          if (previous.get(tool.command)) row.repeatedAfterFailure++;
          previous.set(tool.command, failed);
        }
      }
    }
    return { rows: [...rows.values()], partial };
  });
}
