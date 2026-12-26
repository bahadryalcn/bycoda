import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_LEDGER_RETENTION_DAYS } from "../../src/shared/model/host-contracts/usage-ledger";
import { StoreDatabase } from "../store-db";
import { indexCliLogsIncremental, type CliAccountRoot } from "./ledger-indexer";
import { initUsageLedgerTables } from "./ledger-schema";
import { createUsageProjectResolver, queryUsageLedger, upsertUsageEvents } from "./ledger-store";

const now = Date.parse("2026-12-10T12:00:00Z");
const timestamp = new Date(now - 1000).toISOString();
const window = { sinceMs: now - 60_000 };
const line = (entry: unknown) => JSON.stringify(entry) + "\n";

function codexTokens(total: number) {
  return line({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: 15, cached_input_tokens: 5, output_tokens: 2 },
      },
    },
  });
}

function claudeTokens(id: string, output: number) {
  return line({
    timestamp,
    type: "assistant",
    cwd: "/project",
    message: {
      id,
      model: "opus",
      usage: {
        input_tokens: 5,
        output_tokens: output,
        cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 30 },
      },
    },
  });
}

describe("incremental CLI usage indexer", () => {
  let db: StoreDatabase;
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "usage-ledger-"));
    db = new StoreDatabase(":memory:");
    await initUsageLedgerTables(db);
  });
  afterEach(async () => {
    await db.close();
    await rm(root, { recursive: true, force: true });
  });

  function account(provider: CliAccountRoot["provider"]): CliAccountRoot {
    return { provider, roots: [root, root], accountId: "work", kind: "work", label: "Work" };
  }

  it("reads checkpoints in bounded batches instead of one database scope per file", async () => {
    await Promise.all(
      Array.from({ length: 70 }, (_, i) => writeFile(join(root, i + ".jsonl"), "")),
    );
    const prepare = vi.spyOn(db, "prepare");
    expect((await indexCliLogsIncremental(db, [account("codex")], now)).filesScanned).toBe(70);
    expect(
      prepare.mock.calls.filter(([sql]) => /INSERT INTO usage_scan_checkpoints/.test(sql)),
    ).toHaveLength(3);
    prepare.mockClear();
    expect((await indexCliLogsIncremental(db, [account("codex")], now)).filesScanned).toBe(0);
    expect(
      prepare.mock.calls.filter(([sql]) => /FROM usage_scan_checkpoints/.test(sql)).length,
    ).toBe(1);
  });

  it("reads Pi transcripts under the session id in their file name", async () => {
    await writeFile(
      join(root, "2026-12-10T11-59-59-000Z_pi-session.jsonl"),
      line({ type: "session", id: "pi-session", timestamp, cwd: "/project" }) +
        line({ type: "message", id: "u", timestamp, message: { role: "user", content: "hi" } }) +
        line({
          type: "message",
          id: "a",
          timestamp,
          message: {
            role: "assistant",
            model: "claude-opus-5-6",
            usage: { input: 5, output: 7, cacheRead: 11, cacheWrite: 13 },
          },
        }),
    );
    await indexCliLogsIncremental(db, [account("pi")], now);
    expect((await queryUsageLedger(db, "host", window, now)).sessions).toEqual([
      expect.objectContaining({
        provider: "pi",
        sessionId: "pi-session",
        project: "/project",
        model: "claude-opus-5-6",
        input: 5,
        output: 7,
        cacheRead: 11,
        cacheWrite5m: 13,
      }),
    ]);
  });

  it("counts the messages a Pi fork copied only in the transcript they came from", async () => {
    const reply = (id: string, at: string, input: number) =>
      line({
        type: "message",
        id,
        timestamp: at,
        message: { role: "assistant", model: "claude-opus-5-6", usage: { input, output: 1 } },
      });
    const later = (ms: number) => new Date(Date.parse(timestamp) + ms).toISOString();
    const fork = join(root, "2026-12-10T12-00-01-000Z_fork.jsonl");
    await writeFile(
      join(root, "2026-12-10T11-59-59-000Z_original.jsonl"),
      line({ type: "session", id: "original", timestamp, cwd: "/project" }) +
        reply("a", timestamp, 5),
    );
    const copied =
      line({
        type: "session",
        id: "fork",
        timestamp: later(500),
        cwd: "/project",
        parentSession: "original.jsonl",
      }) + reply("a", timestamp, 5);
    await writeFile(fork, copied);
    await indexCliLogsIncremental(db, [account("pi")], now);
    await writeFile(fork, copied + reply("b", later(600), 8));
    await indexCliLogsIncremental(db, [account("pi")], now);
    const { sessions } = await queryUsageLedger(db, "host", window, now);
    expect(sessions.map(({ sessionId, input }) => [sessionId, input]).sort()).toEqual([
      ["fork", 8],
      ["original", 5],
    ]);
  });

  it("does not fetch checkpoints for expired files", async () => {
    const path = join(root, "expired.jsonl");
    await writeFile(path, "");
    const expired = new Date(now - (USAGE_LEDGER_RETENTION_DAYS + 1) * 86_400_000);
    await utimes(path, expired, expired);
    const prepare = vi.spyOn(db, "prepare");
    expect((await indexCliLogsIncremental(db, [account("codex")], now)).filesScanned).toBe(0);
    expect(
      prepare.mock.calls.some(([sql]) => sql.includes("SELECT * FROM usage_scan_checkpoints")),
    ).toBe(false);
  });

  it("skips unchanged logs and resumes Codex with byte offsets and parser carry", async () => {
    const path = join(root, "codex-session.jsonl");
    const prefix = line({ type: "turn_context", payload: { cwd: "/café", model: "gpt-example" } });
    const first = codexTokens(100);
    const next = codexTokens(200);
    await writeFile(path, prefix + first + next.slice(0, 47));
    expect(await indexCliLogsIncremental(db, [account("codex")], now)).toEqual({
      filesScanned: 1,
      eventsUpserted: 1,
    });
    expect(await indexCliLogsIncremental(db, [account("codex")], now)).toEqual({
      filesScanned: 0,
      eventsUpserted: 0,
    });
    expect(await db.prepare("SELECT byte_offset FROM usage_scan_checkpoints").get()).toEqual({
      byte_offset: Buffer.byteLength(prefix + first),
    });
    await appendFile(path, next.slice(47) + next);
    const results = await Promise.all([
      indexCliLogsIncremental(db, [account("codex")], now + 1000),
      indexCliLogsIncremental(db, [account("codex")], now + 2000),
    ]);
    expect(results).toEqual([
      { filesScanned: 1, eventsUpserted: 1 },
      { filesScanned: 0, eventsUpserted: 0 },
    ]);
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toEqual([
      expect.objectContaining({
        sessionId: "codex-session",
        model: "gpt-example",
        project: "/café",
        turns: 2,
        input: 20,
        cacheRead: 10,
      }),
    ]);
    expect(result.coverage.lastIndexedAt).toBe(now + 2000);
  });

  it("attributes Claude subagents independently and merges repeated requests across appends", async () => {
    const dir = join(root, "parent", "subagents");
    await mkdir(dir, { recursive: true });
    const path = join(dir, "agent-one.jsonl");
    await writeFile(path, claudeTokens("request", 19));
    await writeFile(join(root, "parent.jsonl"), claudeTokens("parent-request", 17));
    await indexCliLogsIncremental(db, [account("claude")], now);
    await appendFile(path, claudeTokens("request", 29) + claudeTokens("request", 11).trimEnd());
    expect(await indexCliLogsIncremental(db, [account("claude")], now)).toEqual({
      filesScanned: 1,
      eventsUpserted: 1,
    });
    const result = await queryUsageLedger(db, "host", { ...window, sessionId: "parent" }, now);
    expect(await db.prepare("SELECT DISTINCT provider_session_id FROM usage_events").all()).toEqual(
      [{ provider_session_id: "parent" }],
    );
    expect(result.sessions).toEqual([
      expect.objectContaining({ sessionId: "parent", actorKind: "main", output: 17 }),
      expect.objectContaining({
        sessionId: "parent/subagent/agent-one",
        parentSessionId: "parent",
        actorKind: "provider_subagent",
        subagentLabel: "agent-one",
        turns: 1,
        output: 29,
        cacheWrite5m: 20,
        cacheWrite1h: 30,
        accountKind: "work",
        accountLabel: "Work",
      }),
    ]);
  });

  it("counts a Claude request once across resumed transcript files", async () => {
    await writeFile(join(root, "first.jsonl"), claudeTokens("repeated", 5));
    await indexCliLogsIncremental(db, [account("claude")], now);
    await writeFile(join(root, "resumed.jsonl"), claudeTokens("repeated", 20));
    await indexCliLogsIncremental(db, [account("claude")], now);
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toEqual([expect.objectContaining({ output: 20, turns: 1 })]);
  });

  it("collapses legacy Claude requests and preserves their counters without log files", async () => {
    const path = join(root, "first.jsonl");
    const resumed = join(root, "resumed.jsonl");
    await writeFile(path, claudeTokens("repeated", 20));
    await writeFile(resumed, claudeTokens("placeholder", 5));
    await indexCliLogsIncremental(db, [account("claude")], now);
    await db.exec(`
      DELETE FROM usage_ledger_meta WHERE key = 'cli_identity_v2';
      UPDATE usage_events SET provider_session_id = NULL,
        event_key = json_array('cli_log', 'claude', 'work', session_id,
          json_array('request', 'repeated'));
    `);
    await Promise.all([rm(path), rm(resumed)]);
    await indexCliLogsIncremental(db, [account("claude")], now);
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toEqual([expect.objectContaining({ output: 20, turns: 1 })]);
    expect(await db.prepare("SELECT provider_session_id FROM usage_events").all()).toEqual([
      { provider_session_id: "first" },
    ]);
  });

  it("skips pre-retention files before reading the compressed stream", async () => {
    const path = join(root, "expired.jsonl.gz");
    await writeFile(path, "invalid gzip");
    const expired = new Date(now - (USAGE_LEDGER_RETENTION_DAYS + 1) * 86_400_000);
    await utimes(path, expired, expired);
    expect(await indexCliLogsIncremental(db, [account("claude")], now)).toEqual({
      filesScanned: 0,
      eventsUpserted: 0,
    });
  });

  it("replays changed compressed logs and throttles pruning", async () => {
    const path = join(root, "compressed.jsonl.gz");
    const first = claudeTokens("one", 1);
    await writeFile(path, gzipSync(first));
    await indexCliLogsIncremental(db, [account("claude")], now);
    await writeFile(path, gzipSync(first + claudeTokens("two", 2)));
    expect(await indexCliLogsIncremental(db, [account("claude")], now + 10_000)).toEqual({
      filesScanned: 1,
      eventsUpserted: 2,
    });
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toEqual([
      expect.objectContaining({ sessionId: "compressed", output: 3, turns: 2 }),
    ]);
    const pruned = db.prepare("SELECT value FROM usage_ledger_meta WHERE key = 'last_pruned_at'");
    expect(await pruned.get()).toEqual({ value: String(now) });
    await indexCliLogsIncremental(db, [account("claude")], now + 3_600_000);
    expect(await pruned.get()).toEqual({ value: String(now + 3_600_000) });
  });

  it("rolls back events and rollups when saving a file checkpoint fails", async () => {
    await writeFile(join(root, "session.jsonl"), claudeTokens("request", 19));
    await db.exec(`
      CREATE TRIGGER fail_checkpoint BEFORE INSERT ON usage_scan_checkpoints
      BEGIN SELECT RAISE(ABORT, 'checkpoint failure'); END;
    `);
    await expect(indexCliLogsIncremental(db, [account("claude")], now)).rejects.toThrow(
      "checkpoint failure",
    );
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.rollups).toEqual([]);
    expect(result.sessions).toEqual([]);
    expect(result.coverage.lastIndexedAt).toBeNull();
    await db.exec("DROP TRIGGER fail_checkpoint");
    expect(await indexCliLogsIncremental(db, [account("claude")], now)).toEqual({
      filesScanned: 1,
      eventsUpserted: 1,
    });
  });

  it("chunks large files across multiple writer scopes while preserving checkpoints and idempotency", async () => {
    const path = join(root, "large-session.jsonl");
    const uniqueRequests = 1_250;
    const lines: string[] = [];
    for (let i = 0; i < uniqueRequests; i++) {
      lines.push(claudeTokens(`req-${i}`, 2));
    }
    // Repeat a request from the first chunk in the final chunk with a higher output counter.
    lines.push(claudeTokens("req-0", 7));
    const initialContent = lines.join("");
    await writeFile(path, initialContent);

    // Simulate a checkpoint failure on the final chunk, then verify retry is idempotent.
    await db.exec(`
      CREATE TRIGGER fail_large_checkpoint BEFORE INSERT ON usage_scan_checkpoints
      BEGIN SELECT RAISE(ABORT, 'large checkpoint failure'); END;
    `);
    await expect(indexCliLogsIncremental(db, [account("claude")], now)).rejects.toThrow(
      "large checkpoint failure",
    );
    await db.exec("DROP TRIGGER fail_large_checkpoint");

    expect(await indexCliLogsIncremental(db, [account("claude")], now)).toEqual({
      filesScanned: 1,
      eventsUpserted: uniqueRequests,
    });
    expect(await indexCliLogsIncremental(db, [account("claude")], now)).toEqual({
      filesScanned: 0,
      eventsUpserted: 0,
    });
    expect(await db.prepare("SELECT byte_offset FROM usage_scan_checkpoints").get()).toEqual({
      byte_offset: Buffer.byteLength(initialContent),
    });

    // Appending after a large chunked file resumes from the saved checkpoint cleanly.
    await appendFile(path, claudeTokens("req-append", 11));
    expect(await indexCliLogsIncremental(db, [account("claude")], now + 1000)).toEqual({
      filesScanned: 1,
      eventsUpserted: 1,
    });

    const result = await queryUsageLedger(db, "host", window, now + 1000);
    // req-0 has MAX(2, 7) = 7, the other 1,249 requests have 2 each, plus appended 11.
    const expectedOutput = 7 + (uniqueRequests - 1) * 2 + 11;
    expect(result.sessions).toEqual([
      expect.objectContaining({
        sessionId: "large-session",
        turns: uniqueRequests + 1,
        output: expectedOutput,
      }),
    ]);
  });

  it("indexes worktree and sub-folder working directories under their repository", async () => {
    const logs = (cwd: string, id: string) =>
      line({
        timestamp,
        type: "assistant",
        cwd,
        message: { id, model: "opus", usage: { input_tokens: 5, output_tokens: 1 } },
      });
    await writeFile(
      join(root, "worktree.jsonl"),
      logs("/home/me/.bycoda/worktrees/app/feat-studio-zoom-lane-abebb87900cd8a3a", "a"),
    );
    await writeFile(join(root, "subdir.jsonl"), logs("/code/app/src-tauri", "b"));
    // A row stored before the rules existed is folded by the migration as well.
    await upsertUsageEvents(
      db,
      [
        {
          eventKey: "legacy",
          source: "cli_log",
          slot: Math.floor((now - 1000) / 900_000) * 900,
          timestampMs: now - 1000,
          provider: "claude",
          accountId: "other",
          accountLabel: "Other",
          accountKind: "personal",
          model: "opus",
          project: "/code/app/src",
          sessionId: "legacy",
          parentSessionId: null,
          actorKind: "main",
          subagentId: null,
          subagentLabel: null,
          title: "",
          durationMs: null,
          input: 1,
          output: 1,
          cacheRead: null,
          cacheWrite5m: null,
          cacheWrite1h: null,
        },
      ],
      now,
    );
    await indexCliLogsIncremental(
      db,
      [account("claude")],
      now,
      createUsageProjectResolver(["/code/app"]),
    );
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toHaveLength(3);
    expect(new Set(result.sessions.map((row) => row.project))).toEqual(new Set(["/code/app"]));
    expect(new Set(result.rollups.map((row) => row.project))).toEqual(new Set(["/code/app"]));
  });
});
