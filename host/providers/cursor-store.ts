import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  StoredCursorSubagentRun,
  StoredCursorToolCall,
} from "../../src/integrations/harness/providers/cursor/cursorStore";

/**
 * Reads Cursor's own per-session `store.db` files, read-only. Cursor's ACP stream omits the
 * arguments of some tool calls and every step a subagent takes; the store has both. This is the
 * Host-side twin of the desktop's `cursor_store.rs`: providers run in the Host, so the Host reads.
 * shortcut: node:sqlite is synchronous, so a very large store holds the Host loop while it is
 * scanned; upgrade to a worker thread if a profile shows it.
 */

/** Skip huge blobs (reasoning dumps); everything else is scanned newest-first. */
const MAX_BLOB_BYTES = 256 * 1024;
const MAX_IDS = 256;
const MAX_ID_LENGTH = 240;
/** How long the store index is trusted before the directories are listed again. */
const CHILD_SWEEP_INTERVAL_MS = 3_000;
const MAX_INDEXED_ROOTS = 8;
const MAX_CHILD_STORES = 256;

type FileStamp = string;
type IndexedStore = { signature: string; parent: string | undefined };
type StoreIndex = { stores: Map<string, IndexedStore>; sweptAt: number };

const storePaths = new Map<string, string>();
const storeIndexes = new Map<string, StoreIndex>();

function validateId(value: string, label: string): void {
  const trimmed = value.trim();
  // Cursor composites ACP ids as `call-…\nfc_…`. Reject path-like junk only.
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || /[/\\\0]/.test(trimmed))
    throw new Error(`Invalid ${label} id`);
}

function validateIds(sessionId: string, toolCallIds: readonly string[]): void {
  validateId(sessionId, "session");
  if (toolCallIds.length > MAX_IDS) throw new Error("Too many tool call ids");
  for (const id of toolCallIds) validateId(id, "tool call");
}

/** Opens a store another program owns, read-only and without creating sidecar files. */
function openReadOnly(path: string): DatabaseSync {
  // A live WAL must stay visible, so a store with one is never opened immutable.
  if (existsSync(`${path}-wal`)) return new DatabaseSync(path, { readOnly: true });
  const name = path
    .split("\\")
    .join("/")
    .replace(/%/g, "%25")
    .replace(/\?/g, "%3F")
    .replace(/#/g, "%23");
  const uri = `file:${name.startsWith("/") ? "" : "/"}${name}?immutable=1`;
  return new DatabaseSync(uri, { readOnly: true });
}

function withStore<T>(path: string, read: (database: DatabaseSync) => T): T {
  const database = openReadOnly(path);
  try {
    database.exec("PRAGMA busy_timeout = 100");
    return read(database);
  } finally {
    database.close();
  }
}

/** Cursor serializes the metadata JSON as hex; plain JSON is tolerated. */
function readMetadata(database: DatabaseSync): Record<string, unknown> | undefined {
  const row = database.prepare("SELECT value FROM meta WHERE key = '0'").get() as
    | { value?: unknown }
    | undefined;
  const raw = typeof row?.value === "string" ? row.value : undefined;
  if (!raw || raw.length > 64 * 1024) return undefined;
  try {
    if (raw.startsWith("{")) return JSON.parse(raw) as Record<string, unknown>;
    if (raw.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(raw)) return undefined;
    return JSON.parse(Buffer.from(raw, "hex").toString("utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cursor stores `call-<uuid>-N\nfc_<uuid>_N`. ACP often sends only one half. */
function idParts(value: string): string[] {
  return value
    .split(/\s/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8);
}

function idsMatch(stored: string, wanted: string): boolean {
  if (stored === wanted) return true;
  const storedParts = idParts(stored);
  const wantedParts = idParts(wanted);
  return (
    storedParts.includes(wanted) ||
    wantedParts.includes(stored) ||
    storedParts.some((part) => wantedParts.includes(part))
  );
}

function jsonBlob(data: unknown): Record<string, unknown> | undefined {
  if (!(data instanceof Uint8Array)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(data).toString("utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function cursorDirectory(): string {
  return join(homedir(), ".cursor");
}

function findSessionStore(sessionId: string, root: string): string {
  const key = `${root}\n${sessionId}`;
  const cached = storePaths.get(key);
  if (cached && existsSync(cached)) return cached;
  storePaths.delete(key);
  const candidates = [join(root, "acp-sessions", sessionId, "store.db")];
  try {
    for (const entry of readdirSync(join(root, "chats")))
      candidates.push(join(root, "chats", entry, sessionId, "store.db"));
  } catch {
    // No chats folder: only the ACP location can hold the session.
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    storePaths.set(key, candidate);
    return candidate;
  }
  throw new Error(`Cursor session ${sessionId} was not found`);
}

/** Tool-call arguments Cursor persisted but left out of its ACP events. */
export function readCursorToolCalls(
  sessionId: string,
  toolCallIds: readonly string[],
  directory: string = cursorDirectory(),
): StoredCursorToolCall[] {
  validateIds(sessionId, toolCallIds);
  const wanted = [...new Set(toolCallIds)];
  if (wanted.length === 0) return [];
  return withStore(findSessionStore(sessionId, directory), (database) => {
    const found = new Map<string, StoredCursorToolCall>();
    // Filter in SQL so oversized and non-JSON rows are never copied out.
    const statement = database.prepare(
      "SELECT data FROM blobs WHERE length(data) <= ? AND substr(data, 1, 1) = x'7b' ORDER BY rowid DESC",
    );
    for (const row of statement.iterate(MAX_BLOB_BYTES) as Iterable<{ data: unknown }>) {
      const content = jsonBlob(row.data)?.content;
      if (!Array.isArray(content)) continue;
      for (const item of content) {
        if (!isRecord(item) || item.type !== "tool-call") continue;
        const storedId = item.toolCallId;
        if (typeof storedId !== "string") continue;
        const requested = wanted.find((id) => idsMatch(storedId, id));
        if (requested === undefined || found.has(requested)) continue;
        if (typeof item.toolName !== "string" || item.args === undefined) continue;
        // The ACP id the client asked for, so its map lookup hits.
        found.set(requested, { toolCallId: requested, toolName: item.toolName, args: item.args });
        if (found.size === wanted.length) return [...found.values()];
      }
    }
    return [...found.values()];
  });
}

function stamp(path: string): FileStamp | undefined {
  try {
    const info = statSync(path);
    return info.isFile() ? `${info.size}:${info.mtimeMs}` : undefined;
  } catch {
    return undefined;
  }
}

function parentOf(path: string): string | undefined {
  try {
    const parent = withStore(path, (database) => {
      const info = readMetadata(database)?.subagentInfo;
      return isRecord(info) ? info.parentAgentId : undefined;
    });
    return typeof parent === "string" ? parent : undefined;
  } catch {
    return undefined;
  }
}

/** Lists every store and re-reads only the metadata of stores that are new or changed. */
function sweepStores(cursorDir: string, known: Map<string, IndexedStore>, now: number): StoreIndex {
  const roots = [join(cursorDir, "acp-sessions")];
  try {
    for (const project of readdirSync(join(cursorDir, "chats")))
      roots.push(join(cursorDir, "chats", project));
  } catch {
    // No chats folder.
  }
  const stores = new Map<string, IndexedStore>();
  for (const root of roots) {
    let sessions: string[];
    try {
      sessions = readdirSync(root);
    } catch {
      continue;
    }
    for (const session of sessions) {
      const path = join(root, session, "store.db");
      const db = stamp(path);
      if (db === undefined) continue;
      // Stamp before reading so a write during the read is seen next sweep.
      const signature = `${db}|${stamp(`${path}-wal`) ?? ""}`;
      const previous = known.get(path);
      stores.set(path, {
        signature,
        parent: previous?.signature === signature ? previous.parent : parentOf(path),
      });
    }
  }
  return { stores, sweptAt: now };
}

function childStores(cursorDir: string, sessionId: string, now: number): string[] {
  const known = storeIndexes.get(cursorDir);
  const index =
    known && now - known.sweptAt < CHILD_SWEEP_INTERVAL_MS
      ? known
      : sweepStores(cursorDir, known?.stores ?? new Map(), now);
  if (index !== known) {
    if (storeIndexes.size >= MAX_INDEXED_ROOTS && !storeIndexes.has(cursorDir))
      storeIndexes.clear();
    storeIndexes.set(cursorDir, index);
  }
  return [...index.stores]
    .filter(([, store]) => store.parent === sessionId)
    .map(([path]) => path)
    .slice(0, MAX_CHILD_STORES);
}

function capText(value: string, limit: number): string {
  return [...value].slice(0, limit).join("");
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : undefined))
      .filter((text): text is string => text !== undefined)
      .join("\n");
  return isRecord(value) && typeof value.text === "string" ? value.text : "";
}

type SubagentStep = StoredCursorSubagentRun["steps"][number];

function readSubagentSteps(
  database: DatabaseSync,
  agentId: string,
): { prompt: string | null; steps: SubagentStep[]; model: string | null } {
  // Filter before reading bytes: stores also contain large binary snapshots.
  const rows = database
    .prepare(
      "SELECT id, data FROM blobs WHERE length(data) <= ? AND substr(data, 1, 1) = x'7b' ORDER BY rowid DESC LIMIT 600",
    )
    .all(MAX_BLOB_BYTES) as { id: string; data: unknown }[];
  const messages = rows
    .map((row) => ({ blobId: String(row.id), message: jsonBlob(row.data) }))
    .filter(
      (entry): entry is { blobId: string; message: Record<string, unknown> } => !!entry.message,
    )
    .reverse();
  const steps: SubagentStep[] = [];
  const tools = new Map<string, number>();
  let prompt: string | null = null;
  let model: string | null = null;
  for (const { blobId, message } of messages) {
    const role = message.role;
    const content = message.content;
    if (role === "assistant") {
      const options = message.providerOptions;
      const cursor = isRecord(options) ? options.cursor : undefined;
      const fingerprint = isRecord(cursor) ? cursor.systemPromptFingerprint : undefined;
      const id = isRecord(fingerprint) ? fingerprint.model : undefined;
      if (typeof id === "string" && id.trim()) model = capText(id.trim(), 200);
    }
    if (role === "user" && prompt === null) {
      const [, query] = contentText(content).split("<user_query>", 2);
      if (query !== undefined)
        prompt = capText((query.split("</user_query>")[0] ?? query).trim(), 2_000);
    }
    if (!Array.isArray(content)) continue;
    content.forEach((part: unknown, index) => {
      if (!isRecord(part)) return;
      const kind = part.type;
      if (role === "assistant" && (kind === "text" || kind === "reasoning")) {
        const text = typeof part.text === "string" ? part.text.trim() : "";
        if (!text) return;
        steps.push({
          id: `${agentId}:${blobId}:${index}`,
          kind: kind === "reasoning" ? "reasoning" : "message",
          text: capText(text, 2_000),
        });
      } else if (role === "assistant" && kind === "tool-call") {
        const callId = part.toolCallId;
        if (typeof callId !== "string" || tools.has(callId)) return;
        tools.set(callId, steps.length);
        steps.push({
          id: `${agentId}:tool:${callId}`,
          kind: "tool",
          text: "",
          ...(typeof part.toolName === "string" ? { toolName: part.toolName } : {}),
          ...(part.args === undefined ? {} : { args: part.args }),
          status: "in_progress",
        });
      } else if (role === "tool" && kind === "tool-result") {
        const callId = part.toolCallId;
        const at = typeof callId === "string" ? tools.get(callId) : undefined;
        const step = at === undefined ? undefined : steps[at];
        if (!step) return;
        step.status = part.isError === true ? "failed" : "completed";
        const output = contentText(part.result);
        if (output.trim()) step.output = capText(output, 8_000);
      }
    });
  }
  return { prompt, steps: steps.slice(-300), model };
}

/** A subagent's own steps, found through its store's exact parent and spawn-call ids. */
export function readCursorSubagentRuns(
  sessionId: string,
  toolCallIds: readonly string[],
  knownRevisions: Readonly<Record<string, string>> = {},
  directory: string = cursorDirectory(),
  now: number = Date.now(),
): StoredCursorSubagentRun[] {
  validateIds(sessionId, toolCallIds);
  if (toolCallIds.length === 0) return [];
  const runs: StoredCursorSubagentRun[] = [];
  const seen = new Set<string>();
  for (const path of childStores(directory, sessionId, now)) {
    try {
      const run = withStore(path, (database): StoredCursorSubagentRun | undefined => {
        const metadata = readMetadata(database);
        const info = metadata?.subagentInfo;
        // Never pair by creation order, description, or a shared workspace.
        if (!metadata || !isRecord(info) || info.parentAgentId !== sessionId) return undefined;
        const storedCall = info.toolCallId;
        const callId =
          typeof storedCall === "string"
            ? toolCallIds.find((id) => idsMatch(storedCall, id))
            : undefined;
        const agentId = metadata.agentId;
        if (callId === undefined || typeof agentId !== "string" || seen.has(agentId))
          return undefined;
        seen.add(agentId);
        const row = database
          .prepare("SELECT COALESCE(MAX(rowid), 0) AS revision FROM blobs")
          .get() as {
          revision: number | bigint;
        };
        const revision = String(row.revision);
        if (knownRevisions[agentId] === revision) return undefined;
        const { prompt, steps, model } = readSubagentSteps(database, agentId);
        return {
          toolCallId: callId,
          agentId,
          revision,
          agentType: typeof info.typeName === "string" ? info.typeName : null,
          model,
          prompt,
          steps,
        };
      });
      if (run) runs.push(run);
    } catch {
      // An unreadable store is skipped; the next refresh tries it again.
    }
  }
  return runs;
}
