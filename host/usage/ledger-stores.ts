import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  USAGE_LEDGER_RETENTION_DAYS,
  USAGE_LEDGER_SLOT_SECONDS,
  type UsageAccountKind,
} from "../../src/shared/model/host-contracts/usage-ledger";
import { scanProviderStore } from "../providers/antigravity-usage";
import type { LedgerDb } from "./ledger-schema";
import type { ProviderAccountStyles } from "../providers/provider-account-styles";
import type { CliAccountRoot } from "./ledger-indexer";
import {
  usageAccountLabel,
  upsertUsageEvents,
  type UsageEventInput,
  type UsageProjectResolver,
} from "./ledger-store";

/**
 * Usage of the providers that keep no append-only log: Grok writes one `usage.json` per session,
 * Antigravity and OpenCode a SQLite store. Turns run outside Bycoda exist only there.
 */
export type UsageStoreRoot = {
  provider: "antigravity" | "grok" | "opencode";
  accountId: string;
  label: string;
  kind: UsageAccountKind;
  /** Grok home, the `.gemini` folder, or OpenCode's data folder. */
  path: string;
};

const RETENTION_MS = USAGE_LEDGER_RETENTION_DAYS * 86_400_000;
const CONVERSATION_BATCH = 24;
/** OpenCode finishes a message after creating it, so each pass re-reads the last day. */
const OPENCODE_OVERLAP_MS = 86_400_000;
const ANTIGRAVITY_PROFILES = ["antigravity-cli", "antigravity-acp", "antigravity"];

const ACCOUNT_ID = /^(?!terminal-)[A-Za-z0-9_-]{1,80}$/;

/**
 * Each provider's own profile plus the account profiles kept in the app's data folders, signed in
 * or not: past usage stays after a sign-out.
 */
export async function usageStoreRoots(
  dataDirs: readonly string[],
  styles: ProviderAccountStyles,
  env: NodeJS.ProcessEnv = process.env,
): Promise<UsageStoreRoot[]> {
  const home = homedir();
  const own = {
    grok: env.GROK_HOME?.trim() || join(home, ".grok"),
    antigravity: env.GEMINI_HOME?.trim() || join(home, ".gemini"),
    opencode: join(env.XDG_DATA_HOME?.trim() || join(home, ".local", "share"), "opencode"),
  };
  const root = (
    provider: UsageStoreRoot["provider"],
    accountId: string,
    path: string,
  ): UsageStoreRoot => {
    const style = provider === "opencode" ? undefined : styles[provider]?.[accountId];
    return {
      provider,
      accountId,
      label: usageAccountLabel(accountId, style?.label),
      kind: style?.kind ?? style?.derivedKind ?? "personal",
      path,
    };
  };
  const roots = [
    root("grok", "default", own.grok),
    root("antigravity", "default", own.antigravity),
    root("opencode", "default", own.opencode),
  ];
  const seen = new Set<string>();
  for (const provider of ["grok", "antigravity"] as const) {
    for (const dataDir of dataDirs.slice(0, 16)) {
      for (const profile of await folders(join(dataDir, "provider-accounts", provider))) {
        const id = basename(profile);
        if (id === "default" || !ACCOUNT_ID.test(id) || seen.has(`${provider}:${id}`)) continue;
        seen.add(`${provider}:${id}`);
        roots.push(root(provider, id, provider === "grok" ? profile : join(profile, ".gemini")));
      }
    }
  }
  return roots;
}

/** Pi and Oh My Pi append to transcripts, so the log indexer reads them. */
export function piLogRoots(env: NodeJS.ProcessEnv = process.env): CliAccountRoot[] {
  const agent = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const account = (provider: "pi" | "omp", folder: string): CliAccountRoot => ({
    provider,
    accountId: "default",
    label: usageAccountLabel("default", null),
    kind: "personal",
    roots: [join(folder, "sessions")],
  });
  return [account("pi", agent), account("omp", join(homedir(), ".omp", "agent"))];
}

type StoreFile = { path: string; size: number; mtimeMs: number };
type StoreEvent = Pick<
  UsageEventInput,
  "timestampMs" | "model" | "project" | "title" | "input" | "output" | "cacheRead"
> & {
  /** Stable identity of the call inside its session. */
  key: string;
  sessionId: string;
  parentId?: string | null;
  cacheWrite?: number;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** A store with its write-ahead log: SQLite can leave the main file untouched for a long time. */
async function storeFile(path: string): Promise<StoreFile | null> {
  const main = await stat(path).catch(() => null);
  if (!main?.isFile()) return null;
  const wal = await stat(`${path}-wal`).catch(() => null);
  return {
    path,
    size: main.size + (wal?.size ?? 0),
    mtimeMs: Math.max(main.mtimeMs, wal?.size ? wal.mtimeMs : 0),
  };
}

/** Files changed since their checkpoint and still inside the retention window. */
async function changedFiles(
  db: LedgerDb,
  root: UsageStoreRoot,
  files: readonly StoreFile[],
  nowMs: number,
): Promise<StoreFile[]> {
  const recent = files.filter((file) => file.mtimeMs >= nowMs - RETENTION_MS);
  if (!recent.length) return [];
  const rows = await db.readScope(() =>
    db
      .prepare(
        "SELECT * FROM usage_scan_checkpoints WHERE file_path IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(recent.map(({ path }) => path))),
  );
  const known = new Map(rows.map((row) => [String(row.file_path), row]));
  const identity = checkpointCarry(root);
  return recent.filter((file) => {
    const row = known.get(file.path);
    return (
      !row ||
      row.size !== file.size ||
      row.mtime_ms !== file.mtimeMs ||
      row.account_id !== root.accountId ||
      row.carry_json !== identity
    );
  });
}

/** A renamed or re-typed account rewrites its rows. */
const checkpointCarry = (root: UsageStoreRoot) =>
  JSON.stringify({ label: root.label, kind: root.kind });

/** Events first, then the checkpoint: an interrupted pass replays the same keys. */
async function save(
  db: LedgerDb,
  root: UsageStoreRoot,
  file: StoreFile,
  events: readonly StoreEvent[],
  projects: UsageProjectResolver,
  nowMs: number,
): Promise<number> {
  const rows = events.map((event): UsageEventInput => {
    const parent = event.parentId || null;
    return {
      eventKey: JSON.stringify([
        "cli_log",
        root.provider,
        root.accountId,
        event.sessionId,
        event.key,
      ]),
      source: "cli_log",
      slot:
        Math.floor(event.timestampMs / 1000 / USAGE_LEDGER_SLOT_SECONDS) *
        USAGE_LEDGER_SLOT_SECONDS,
      timestampMs: event.timestampMs,
      provider: root.provider,
      accountId: root.accountId,
      accountLabel: root.label,
      accountKind: root.kind,
      model: event.model,
      project: projects.resolve(event.project),
      sessionId: event.sessionId,
      providerSessionId: parent ?? event.sessionId,
      parentSessionId: parent,
      actorKind: parent ? "provider_subagent" : "main",
      subagentId: parent ? event.sessionId : null,
      subagentLabel: parent ? event.title || event.sessionId : null,
      title: event.title || event.sessionId,
      durationMs: null,
      input: event.input,
      output: event.output,
      cacheRead: event.cacheRead,
      cacheWrite5m: event.cacheWrite ?? 0,
      cacheWrite1h: 0,
    };
  });
  let saved = 0;
  for (let index = 0; index < rows.length; index += 500) {
    saved += await upsertUsageEvents(db, rows.slice(index, index + 500), nowMs);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await db
    .prepare(`
    INSERT INTO usage_scan_checkpoints
      (file_path, provider, account_id, size, mtime_ms, byte_offset, carry_json, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(file_path) DO UPDATE SET
      provider = excluded.provider, account_id = excluded.account_id, size = excluded.size,
      mtime_ms = excluded.mtime_ms, carry_json = excluded.carry_json,
      updated_at = excluded.updated_at
  `)
    .run(
      file.path,
      root.provider,
      root.accountId,
      file.size,
      file.mtimeMs,
      checkpointCarry(root),
      nowMs,
    );
  return saved;
}

const folders = async (path: string) =>
  (await readdir(path, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(path, entry.name));

const json = async (path: string) => {
  try {
    return record(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
};

/** Grok counts cached and cache-written input inside `inputTokens`; the ledger keeps them apart. */
export function grokTurnEvents(
  sessionId: string,
  usage: Record<string, unknown>,
  summary: Record<string, unknown>,
): StoreEvent[] {
  const project = text(record(summary.info).cwd);
  const title = text(summary.generated_title) || text(summary.session_summary);
  return (Array.isArray(usage.turns) ? usage.turns : []).flatMap((value) => {
    const turn = record(value);
    const timestampMs = Date.parse(text(turn.endedAt));
    if (!Number.isFinite(timestampMs)) return [];
    // A turn stopped before its first model answer has no model usage.
    return Object.entries(record(turn.modelUsage)).map(([model, value]) => {
      const counts = record(value);
      const cacheRead = count(counts.cachedReadTokens);
      const cacheWrite = count(counts.cacheCreationTokens);
      return {
        key: `turn:${count(turn.turnNumber)}:${model}`,
        sessionId,
        timestampMs,
        model,
        project,
        title,
        input: Math.max(0, count(counts.inputTokens) - cacheRead - cacheWrite),
        output: count(counts.outputTokens),
        cacheRead,
        cacheWrite,
      };
    });
  });
}

async function indexGrok(
  db: LedgerDb,
  root: UsageStoreRoot,
  nowMs: number,
  projects: UsageProjectResolver,
) {
  const result = { filesScanned: 0, eventsUpserted: 0 };
  for (const project of await folders(join(root.path, "sessions"))) {
    const sessions = await folders(project);
    const files = await Promise.all(
      sessions.map((session) => storeFile(join(session, "usage.json"))),
    );
    const found = files.filter((file) => file !== null);
    for (const file of await changedFiles(db, root, found, nowMs)) {
      const session = dirname(file.path);
      const usage = await json(file.path);
      // Grok can be replacing the file right now; the next pass reads it.
      if (!usage) continue;
      const summary = (await json(join(session, "summary.json"))) ?? {};
      const events = grokTurnEvents(basename(session), usage, summary);
      result.eventsUpserted += await save(db, root, file, events, projects, nowMs);
      result.filesScanned++;
    }
  }
  return result;
}

type ConversationScan = {
  usage: ({
    uri: string;
    calls: {
      idx: number;
      at: number;
      model: string;
      input: number;
      output: number;
      cacheRead: number;
    }[];
  } | null)[];
  summaries: { id: string; title: string | null; parentId: string | null }[];
};

function folderOf(uri: string): string {
  try {
    return uri ? fileURLToPath(uri) : "";
  } catch {
    return "";
  }
}

async function indexAntigravity(
  db: LedgerDb,
  root: UsageStoreRoot,
  nowMs: number,
  projects: UsageProjectResolver,
) {
  const result = { filesScanned: 0, eventsUpserted: 0 };
  for (const profile of ANTIGRAVITY_PROFILES) {
    const folder = join(root.path, profile, "conversations");
    const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".db"));
    for (let index = 0; index < names.length; index += 256) {
      const files = await Promise.all(
        names.slice(index, index + 256).map((name) => storeFile(join(folder, name))),
      );
      const found = files.filter((file) => file !== null);
      const changed = await changedFiles(db, root, found, nowMs);
      for (let start = 0; start < changed.length; start += CONVERSATION_BATCH) {
        const batch = changed.slice(start, start + CONVERSATION_BATCH);
        const ids = batch.map((file) => basename(file.path, ".db"));
        const scan = await scanProviderStore<ConversationScan>({
          conversations: batch.map((file, at) => ({ file: file.path, id: ids[at] })),
          summaries: join(root.path, profile, "conversation_summaries.db"),
        });
        const summaries = new Map(scan?.summaries.map((row) => [row.id, row]));
        for (const [at, file] of batch.entries()) {
          const usage = scan?.usage[at];
          // Locked or unreadable: no checkpoint, so the next pass tries again.
          if (!usage) continue;
          const sessionId = ids[at]!;
          const summary = summaries.get(sessionId);
          const events = usage.calls.map((call) => ({
            key: `call:${call.idx}`,
            sessionId,
            parentId: summary?.parentId,
            timestampMs: call.at,
            model: call.model,
            project: folderOf(usage.uri),
            title: summary?.title ?? "",
            input: call.input,
            output: call.output,
            cacheRead: call.cacheRead,
          }));
          result.eventsUpserted += await save(db, root, file, events, projects, nowMs);
          result.filesScanned++;
        }
      }
    }
  }
  return result;
}

async function indexOpencode(
  db: LedgerDb,
  root: UsageStoreRoot,
  nowMs: number,
  projects: UsageProjectResolver,
) {
  const result = { filesScanned: 0, eventsUpserted: 0 };
  const file = await storeFile(join(root.path, "opencode.db"));
  if (!file) return result;
  const [changed] = await changedFiles(db, root, [file], nowMs);
  if (!changed) return result;
  const previous = await db
    .prepare("SELECT updated_at, carry_json FROM usage_scan_checkpoints WHERE file_path = ?")
    .get(file.path);
  const since =
    previous && previous.carry_json === checkpointCarry(root)
      ? Number(previous.updated_at) - OPENCODE_OVERLAP_MS
      : nowMs - RETENTION_MS;
  const rows = await scanProviderStore<Record<string, unknown>[]>({
    opencode: file.path,
    sinceMs: since,
  });
  if (!rows) return result;
  const events = rows.map((row) => ({
    key: `message:${text(row.id)}`,
    sessionId: text(row.sessionId),
    parentId: text(row.parentId) || null,
    timestampMs: count(row.at),
    model: `${text(row.vendor)}/${text(row.model)}`,
    project: text(row.project),
    title: text(row.title),
    input: count(row.input),
    output: count(row.output) + count(row.reasoning),
    cacheRead: count(row.cacheRead),
    cacheWrite: count(row.cacheWrite),
  }));
  result.eventsUpserted = await save(db, root, file, events, projects, nowMs);
  result.filesScanned = 1;
  return result;
}

const INDEXERS = {
  grok: indexGrok,
  antigravity: indexAntigravity,
  opencode: indexOpencode,
} as const;

/** Adds usage from every store that changed since the last pass; one broken store never stops the others. */
export async function indexUsageStores(
  db: LedgerDb,
  roots: readonly UsageStoreRoot[],
  projects: UsageProjectResolver,
  nowMs = Date.now(),
): Promise<{ filesScanned: number; eventsUpserted: number }> {
  const total = { filesScanned: 0, eventsUpserted: 0 };
  for (const root of roots) {
    try {
      const result = await INDEXERS[root.provider](db, root, nowMs, projects);
      total.filesScanned += result.filesScanned;
      total.eventsUpserted += result.eventsUpserted;
    } catch (error) {
      console.warn(`[usage-ledger] ${root.provider} usage could not be read:`, error);
    }
  }
  return total;
}
