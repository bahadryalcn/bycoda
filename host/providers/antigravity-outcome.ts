import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AntigravityOutcomeWatcher,
  AntigravityTurnOutcome,
} from "../../src/integrations/harness/providers/antigravity/antigravity";

/**
 * Read-only inspector for Antigravity's native SQLite session log (`steps` table).
 *
 * Antigravity reports some upstream API errors (quota exhaustion, 502s, Google account
 * verification) as a normal `end_turn`, and can occasionally finish a reply without
 * answering `session/prompt`. Comparing `steps` added after the prompt started lets
 * the Host recover silent completions and surface real upstream failures.
 */

const ERROR_STEP_TYPE = 17; // CORTEX_STEP_TYPE_ERROR_MESSAGE
const PLANNER_RESPONSE_STEP_TYPE = 15; // CORTEX_STEP_TYPE_PLANNER_RESPONSE
const DONE_STEP_STATUS = 3; // CORTEX_STEP_STATUS_DONE
const MAX_ERROR_PAYLOAD_BYTES = 16_384;
const NATIVE_SESSION_ID = /^[\w-]+$/;

const API_ERROR =
  /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
// oxlint-disable-next-line eslint/no-control-regex -- End the error detail before a control character in the stored payload.
const STATUS_ERROR = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): ([^\x00-\x1f\x7f]+)/u;
const INVALID_THINKING_SIGNATURE =
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/;
const VALIDATION_REQUIRED = /VALIDATION_REQUIRED/;
const VALIDATION_URL = /"validation_url"\s*:\s*"(https:\/\/[^"]+)"/;

type LastStep = {
  type: number;
  status: number | null;
  payload: Uint8Array | null;
  reachedModel: boolean;
};

function candidateDbPaths(sessionId: string, profileRoot?: string): string[] {
  const base = profileRoot ?? process.env.GEMINI_HOME?.trim() ?? join(homedir(), ".gemini");
  const filename = `${sessionId}.db`;
  return [
    join(base, "antigravity-acp", "conversations", filename),
    join(base, "antigravity-cli", "conversations", filename),
    join(base, "antigravity", "conversations", filename),
  ];
}

async function resolveSessionDb(sessionId: string, profileRoot?: string): Promise<string | null> {
  if (!NATIVE_SESSION_ID.test(sessionId)) return null;
  for (const candidate of candidateDbPaths(sessionId, profileRoot)) {
    try {
      const info = await lstat(candidate);
      if (info.isFile() && !info.isSymbolicLink()) return candidate;
    } catch {
      // Missing or inaccessible candidate — try the next profile folder.
    }
  }
  return null;
}

function readSteps<T>(file: string, read: (db: DatabaseSync) => T): T | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
    const hasSteps =
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get() !==
      undefined;
    return hasSteps ? read(db) : undefined;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on read-only handles.
    }
  }
}

function lastStepIndex(db: DatabaseSync): number {
  const row = db.prepare("SELECT max(idx) AS idx FROM steps").get() as
    | { idx?: unknown }
    | undefined;
  return typeof row?.idx === "number" ? row.idx : -1;
}

function lastStepAfter(index: number): (db: DatabaseSync) => LastStep | undefined {
  return (db) => {
    const hasStatus =
      db.prepare("SELECT 1 FROM pragma_table_info('steps') WHERE name = 'status'").get() !==
      undefined;
    const row = db
      .prepare(
        `SELECT step_type AS type, ${hasStatus ? "status" : "NULL"} AS status,
           substr(step_payload, 1, ?) AS payload
         FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1`,
      )
      .get(MAX_ERROR_PAYLOAD_BYTES, index) as
      | { type?: unknown; status?: unknown; payload?: unknown }
      | undefined;
    if (typeof row?.type !== "number") return undefined;
    const reachedModel =
      db
        .prepare("SELECT 1 FROM steps WHERE idx > ? AND step_type = ? LIMIT 1")
        .get(index, PLANNER_RESPONSE_STEP_TYPE) !== undefined;
    return {
      type: row.type,
      status: typeof row.status === "number" ? row.status : null,
      payload: row.payload instanceof Uint8Array ? row.payload : null,
      reachedModel,
    };
  };
}

/** Extracts a concise human-readable error from a raw Antigravity `ERROR_MESSAGE` step payload. */
export function parseAntigravityErrorPayload(payload: Uint8Array | null): string | null {
  if (!payload || payload.byteLength === 0) return null;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(payload);
  if (INVALID_THINKING_SIGNATURE.test(text)) {
    return "Antigravity rejected a corrupted thinking signature in this conversation. Start a new conversation to continue.";
  }
  if (VALIDATION_REQUIRED.test(text)) {
    const url = VALIDATION_URL.exec(text)?.[1];
    return url
      ? `Verify your Google account (${url}), then retry this turn.`
      : "Verify your Google account, then retry this turn.";
  }
  const api = API_ERROR.exec(text);
  if (api) {
    const [, httpStatus, message, status] = api;
    const clean = message.trim();
    if (httpStatus === "429" || status === "RESOURCE_EXHAUSTED") {
      return clean || "Antigravity rate limit or quota reached. Try again shortly.";
    }
    return clean || `Antigravity error (${httpStatus} ${status}).`;
  }
  const statusMatch = STATUS_ERROR.exec(text);
  if (statusMatch) {
    const [, status, code, message] = statusMatch;
    return message.trim() || `Antigravity error (${code} ${status}).`;
  }
  return "Antigravity stopped this turn because of an error.";
}

export function classifyAntigravityStep(
  step: LastStep | undefined,
  retired: boolean,
): AntigravityTurnOutcome | undefined {
  if (!step) return undefined;
  if (step.type === ERROR_STEP_TYPE) {
    const message =
      parseAntigravityErrorPayload(step.payload) ??
      "Antigravity stopped this turn because of an error.";
    return { kind: "error", message };
  }
  if (retired && step.type === PLANNER_RESPONSE_STEP_TYPE && step.status === DONE_STEP_STATUS) {
    return { kind: "completed" };
  }
  return undefined;
}

/** Creates an Antigravity outcome watcher bound to an optional profile root (defaults to `$GEMINI_HOME` / `~/.gemini`). */
export function createAntigravityOutcomeWatcher(profileRoot?: string): AntigravityOutcomeWatcher {
  return async (acpSessionId: string) => {
    if (!NATIVE_SESSION_ID.test(acpSessionId)) return null;
    const beforePath = await resolveSessionDb(acpSessionId, profileRoot);
    const startIndex = beforePath ? (readSteps(beforePath, lastStepIndex) ?? -1) : -1;
    return async ({ retired }) => {
      const dbPath = beforePath ?? (await resolveSessionDb(acpSessionId, profileRoot));
      if (!dbPath) return undefined;
      const step = readSteps(dbPath, lastStepAfter(startIndex));
      return classifyAntigravityStep(step, retired);
    };
  };
}
