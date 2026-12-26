import { createReadStream, type Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createGunzip, createZstdDecompress } from "node:zlib";
import {
  USAGE_LEDGER_RETENTION_DAYS,
  USAGE_LEDGER_SLOT_SECONDS,
  type UsageAccountKind,
} from "../../src/shared/model/host-contracts/usage-ledger";
import {
  parseClaudeLine,
  parseCodexLine,
  parsePiLine,
  sessionOf,
  type CodexCarry,
} from "./cost-scan";
import { withLedgerTransaction, type LedgerDb } from "./ledger-schema";
import {
  createUsageProjectResolver,
  migrateCliUsageIdentities,
  migrateUsageProjects,
  pruneUsageLedger,
  upsertUsageEvents,
  type UsageEventInput,
  type UsageProjectResolver,
} from "./ledger-store";

export type CliAccountRoot = {
  provider: "claude" | "codex" | "pi" | "omp";
  accountId: string;
  label: string;
  kind: UsageAccountKind;
  roots: string[];
};

type Checkpoint = {
  file_path: string;
  provider: string;
  account_id: string;
  size: number;
  mtime_ms: number;
  byte_offset: number;
  carry_json: string;
};
type ScanCarry = {
  codex: CodexCarry;
  identity: string;
  label: string;
  kind: UsageAccountKind;
};

const running = new WeakMap<LedgerDb, Promise<IndexResult>>();
type IndexResult = { filesScanned: number; eventsUpserted: number };
const RETENTION_MS = USAGE_LEDGER_RETENTION_DAYS * 86_400_000;
const STAT_CONCURRENCY = 64;
const CHECKPOINT_BATCH_SIZE = 512;
const INDEX_BATCH_SIZE = 500;
const CHECKPOINT_WRITE_BATCH = 32;

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function disappeared(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function* logPaths(root: string): AsyncGenerator<string> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) yield* logPaths(path);
      else if (entry.isFile() && /\.jsonl(?:\.(?:gz|zst))?$/.test(entry.name)) yield path;
    }
  } catch (error) {
    if (!disappeared(error)) throw error;
  }
}

function checkpointCarry(checkpoint: Checkpoint | undefined): ScanCarry | undefined {
  if (!checkpoint) return undefined;
  try {
    const carry = JSON.parse(checkpoint.carry_json) as ScanCarry | null;
    if (
      carry?.codex &&
      typeof carry.codex.model === "string" &&
      typeof carry.codex.project === "string" &&
      (carry.codex.lastTotal === null || typeof carry.codex.lastTotal === "number")
    )
      return carry;
  } catch {
    // Replay files with unreadable checkpoint state.
  }
}

async function readEvents(
  path: string,
  account: CliAccountRoot,
  codex: CodexCarry,
  start: number,
  size: number,
  projects: UsageProjectResolver,
) {
  const events: UsageEventInput[] = [];
  const compressed = !path.endsWith(".jsonl");
  let offset = start;
  if (size <= start) return { events, offset };

  const transcript = compressed ? path.replace(/\.(?:gz|zst)$/, "") : path;
  const parent =
    account.provider === "claude" && basename(dirname(transcript)) === "subagents"
      ? sessionOf(transcript)
      : null;
  const agent = parent ? basename(transcript, ".jsonl") : null;
  const name = basename(transcript, ".jsonl");
  const pi = account.provider === "pi" || account.provider === "omp";
  // Pi names a transcript `<time>_<session id>`.
  const ownId = pi ? name.slice(name.lastIndexOf("_") + 1) : name;
  const sessionId = agent ? `${parent}/subagent/${agent}` : ownId;
  function consume(line: Buffer, position: number, state: CodexCarry) {
    const text = line.toString("utf8");
    const parsed =
      account.provider === "claude"
        ? parseClaudeLine(text)
        : pi
          ? parsePiLine(text, state)
          : parseCodexLine(text, state);
    if (!parsed) return;
    const [key, { ts, model, project, input, output, cacheRead, cacheWrite5m, cacheWrite1h }] =
      parsed;
    events.push({
      eventKey:
        account.provider === "claude" && key
          ? `cli_log:${account.provider}:${account.accountId}:${key}`
          : JSON.stringify([
              "cli_log",
              account.provider,
              account.accountId,
              sessionId,
              key ? ["request", key] : ["offset", position],
            ]),
      source: "cli_log",
      slot: Math.floor(ts / USAGE_LEDGER_SLOT_SECONDS) * USAGE_LEDGER_SLOT_SECONDS,
      timestampMs: ts * 1000,
      provider: account.provider,
      accountId: account.accountId,
      accountLabel: account.label,
      accountKind: account.kind,
      model,
      project: projects.resolve(project),
      sessionId,
      providerSessionId: parent ?? sessionId,
      parentSessionId: parent,
      actorKind: agent ? "provider_subagent" : "main",
      subagentId: agent,
      subagentLabel: agent,
      title: agent ?? sessionId,
      durationMs: null,
      input,
      output,
      cacheRead,
      cacheWrite5m,
      cacheWrite1h,
    });
  }

  const source = createReadStream(path, { start, end: size - 1 });
  const decoder = path.endsWith(".gz")
    ? createGunzip()
    : path.endsWith(".zst")
      ? createZstdDecompress()
      : undefined;
  if (decoder) source.on("error", (error) => decoder.destroy(error));
  const stream = decoder ? source.pipe(decoder) : source;
  let parts: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let startOfLine = 0;
      for (
        let newline = chunk.indexOf(10);
        newline !== -1;
        newline = chunk.indexOf(10, startOfLine)
      ) {
        const last = chunk.subarray(startOfLine, newline);
        consume(
          parts.length ? Buffer.concat([...parts, last], length + last.length) : last,
          offset,
          codex,
        );
        offset += length + last.length + 1;
        parts = [];
        length = 0;
        startOfLine = newline + 1;
      }
      if (startOfLine < chunk.length) {
        const tail = chunk.subarray(startOfLine);
        parts.push(tail);
        length += tail.length;
      }
    }
    // A complete final record may omit its newline. Replay that tail on append with pre-tail carry.
    if (length) consume(Buffer.concat(parts, length), offset, { ...codex });
    return { events, offset: compressed ? size : offset };
  } finally {
    source.destroy();
    decoder?.destroy();
  }
}

async function readChangedFile(
  path: string,
  account: CliAccountRoot,
  nowMs: number,
  projects: UsageProjectResolver,
  checkpoint: Checkpoint | undefined,
  file: Stats,
) {
  const previous = checkpointCarry(checkpoint);
  const identity = `${file.dev}:${file.ino}:${file.birthtimeMs}`;
  const sameFile =
    checkpoint?.provider === account.provider &&
    checkpoint.account_id === account.accountId &&
    previous?.identity === identity &&
    previous.label === account.label &&
    previous.kind === account.kind;
  if (sameFile && checkpoint.size === file.size && checkpoint.mtime_ms === file.mtimeMs)
    return null;

  const append = sameFile && path.endsWith(".jsonl") && file.size > checkpoint.size;
  const codex = append ? previous.codex : { project: "", model: "", lastTotal: null };
  const { events, offset } = await readEvents(
    path,
    account,
    codex,
    append ? checkpoint.byte_offset : 0,
    file.size,
    projects,
  );
  const after = await stat(path);
  if (
    after.dev !== file.dev ||
    after.ino !== file.ino ||
    after.birthtimeMs !== file.birthtimeMs ||
    after.size < file.size ||
    (after.size === file.size && after.mtimeMs !== file.mtimeMs)
  )
    return null;

  const retained = events.filter((event) => event.timestampMs >= nowMs - RETENTION_MS);
  const distinctCount = new Set(retained.map((event) => event.eventKey)).size;
  const carry: ScanCarry = { codex, identity, label: account.label, kind: account.kind };
  return {
    retained,
    distinctCount,
    checkpoint: [
      path,
      account.provider,
      account.accountId,
      file.size,
      file.mtimeMs,
      offset,
      JSON.stringify(carry),
      nowMs,
    ],
  };
}

async function writeBatch(
  db: LedgerDb,
  events: UsageEventInput[],
  checkpoints: (string | number)[][],
  nowMs: number,
) {
  if (!checkpoints.length) return;
  await withLedgerTransaction(db, async () => {
    if (events.length) await upsertUsageEvents(db, events, nowMs);
    await db
      .prepare(`
      INSERT INTO usage_scan_checkpoints
        (file_path, provider, account_id, size, mtime_ms, byte_offset, carry_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET
        provider = excluded.provider, account_id = excluded.account_id, size = excluded.size,
        mtime_ms = excluded.mtime_ms, byte_offset = excluded.byte_offset,
        carry_json = excluded.carry_json, updated_at = excluded.updated_at
    `)
      .runMany(checkpoints);
  });
  await yieldToEventLoop();
}

async function indexAccounts(
  db: LedgerDb,
  accounts: readonly CliAccountRoot[],
  nowMs: number,
  projects: UsageProjectResolver,
): Promise<IndexResult> {
  await migrateCliUsageIdentities(db, nowMs);
  await migrateUsageProjects(db, projects, nowMs);
  const seen = new Set<string>();
  const result = { filesScanned: 0, eventsUpserted: 0 };
  for (const account of accounts) {
    // Bound filesystem concurrency and release the database before opening changed logs.
    const scan = async (paths: string[]) => {
      const files: { path: string; file: Stats }[] = [];
      for (let offset = 0; offset < paths.length; offset += STAT_CONCURRENCY) {
        const chunk = await Promise.all(
          paths.slice(offset, offset + STAT_CONCURRENCY).map(async (path) => {
            try {
              const file = await stat(path);
              return file.mtimeMs < nowMs - RETENTION_MS ? null : { path, file };
            } catch (error) {
              if (!disappeared(error)) throw error;
              return null;
            }
          }),
        );
        for (const entry of chunk) if (entry) files.push(entry);
      }
      if (!files.length) return;
      const rows = await db.readScope(() =>
        db
          .prepare(
            "SELECT * FROM usage_scan_checkpoints WHERE file_path IN (SELECT value FROM json_each(?))",
          )
          .all(JSON.stringify(files.map(({ path }) => path))),
      );
      const checkpoints = new Map((rows as Checkpoint[]).map((row) => [row.file_path, row]));
      const pendingEvents: UsageEventInput[] = [];
      const pendingFiles: (string | number)[][] = [];
      const flush = () => writeBatch(db, pendingEvents.splice(0), pendingFiles.splice(0), nowMs);
      for (const { path, file } of files) {
        const changed = await readChangedFile(
          path,
          account,
          nowMs,
          projects,
          checkpoints.get(path),
          file,
        ).catch((error: unknown) => {
          if (!disappeared(error)) throw error;
          return null;
        });
        if (!changed) continue;
        const { retained, distinctCount, checkpoint } = changed;
        if (pendingEvents.length + retained.length > INDEX_BATCH_SIZE) await flush();
        // Large files commit in bounded chunks. Advance their checkpoint only with the
        // final events, so an interruption can replay the file idempotently.
        let index = 0;
        for (; index + INDEX_BATCH_SIZE < retained.length; index += INDEX_BATCH_SIZE) {
          await upsertUsageEvents(db, retained.slice(index, index + INDEX_BATCH_SIZE), nowMs);
          await yieldToEventLoop();
        }
        pendingEvents.push(...retained.slice(index));
        pendingFiles.push(checkpoint);
        if (pendingFiles.length >= CHECKPOINT_WRITE_BATCH) await flush();
        result.filesScanned++;
        result.eventsUpserted += distinctCount;
      }
      await flush();
    };
    const batch: string[] = [];
    for (const root of account.roots) {
      for await (const path of logPaths(resolve(root))) {
        if (seen.has(path)) continue;
        seen.add(path);
        batch.push(path);
        if (batch.length === CHECKPOINT_BATCH_SIZE) await scan(batch.splice(0));
      }
    }
    if (batch.length) await scan(batch);
  }
  const pruned = await db
    .prepare("SELECT value FROM usage_ledger_meta WHERE key = 'last_pruned_at'")
    .get();
  const shouldPrune = !pruned || nowMs - Number(pruned.value) >= 3_600_000;
  if (shouldPrune) await pruneUsageLedger(db, nowMs);
  await withLedgerTransaction(db, async () => {
    const meta = db.prepare(`
      INSERT INTO usage_ledger_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    if (shouldPrune) await meta.run("last_pruned_at", String(nowMs));
    await meta.run("last_indexed_at", String(nowMs));
  });
  return result;
}

export async function indexCliLogsIncremental(
  db: LedgerDb,
  accounts: readonly CliAccountRoot[],
  nowMs = Date.now(),
  /** Folds worktree and sub-folder working directories into their repository. */
  projects: UsageProjectResolver = createUsageProjectResolver([]),
): Promise<IndexResult> {
  const previous = running.get(db);
  // Serialize file checkpoints without holding the Host writer scope across filesystem work.
  const scan = previous
    ? previous.catch(() => undefined).then(() => indexAccounts(db, accounts, nowMs, projects))
    : indexAccounts(db, accounts, nowMs, projects);
  running.set(db, scan);
  try {
    return await scan;
  } finally {
    if (running.get(db) === scan) running.delete(db);
  }
}
