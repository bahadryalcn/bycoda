import { mkdtemp, mkdir, appendFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StoreDatabase } from "../store-db";
import { initUsageLedgerTables } from "./ledger-schema";
import {
  pruneUsageLedger,
  queryUsageLedger,
  upsertUsageEvents,
  type UsageEventInput,
} from "./ledger-store";
import { indexCliLogsIncremental } from "./ledger-indexer";
import {
  USAGE_ACCOUNT_KINDS,
  USAGE_ACTOR_KINDS,
  USAGE_LEDGER_SLOT_SECONDS,
  type UsageAccountKind,
  type UsageActorKind,
} from "../../src/shared/model/host-contracts/usage-ledger";
import {
  buildSessionTree,
  emptyUsageFilters,
  filterUsage,
  ledgerRollupSamples,
  usageBreakdown,
  usageBuckets,
} from "../../src/features/usage/model/usageAnalytics";
import { createUsagePricing } from "../../src/features/providers/model/usagePricing";

const ALL_PROVIDERS = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "acp",
] as const;

const MODELS: Record<(typeof ALL_PROVIDERS)[number], string[]> = {
  claude: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"],
  cursor: ["cursor-small"],
  grok: ["grok-4"],
  opencode: ["opencode-go"],
  pi: ["pi-default"],
  omp: ["omp-default"],
  fx: ["fx-default"],
  hermes: ["hermes-3"],
  antigravity: ["gemini-4-neon", "gemini-4-hydrogen"],
  acp: ["acp-agent"],
};

const PROJECTS = [
  "C:/dev/bycoda",
  "C:/dev/mobile",
  "C:/dev/bykit",
  "C:/dev/hukukai-platform",
  "C:/dev/bycoda-apple-film",
];

function buildDummyEvents(nowMs: number, count: number): UsageEventInput[] {
  const events: UsageEventInput[] = [];
  const dayMs = 86_400_000;
  const sessionCount = Math.max(200, Math.floor(count / 20));
  for (let i = 0; i < count; i++) {
    const provider = ALL_PROVIDERS[i % ALL_PROVIDERS.length]!;
    const models = MODELS[provider];
    const model = models[i % models.length]!;
    const accountIndex = i % 4;
    const accountId = accountIndex === 0 ? "default" : `acc-${accountIndex}`;
    const accountKind: UsageAccountKind = USAGE_ACCOUNT_KINDS[accountIndex % 3]!;
    const accountLabel =
      accountIndex === 0
        ? "Default account"
        : accountKind === "work"
          ? `Work ${accountIndex}`
          : accountKind === "shared"
            ? `Team ${accountIndex}`
            : `Personal ${accountIndex}`;
    const project = PROJECTS[i % PROJECTS.length]!;
    const parentIdx = Math.floor(i / 5) % Math.max(50, Math.floor(sessionCount / 3));
    const isSubagent = i % 5 !== 0;
    const actorKind: UsageActorKind = isSubagent
      ? USAGE_ACTOR_KINDS[1 + (i % (USAGE_ACTOR_KINDS.length - 1))]!
      : "main";
    const parentSessionId = isSubagent ? `sess-main-${parentIdx}` : null;
    const sessionId = isSubagent ? `sess-sub-${parentIdx}-${i % 5}` : `sess-main-${parentIdx}`;
    const daysAgo = (i * 360) / count;
    const timestampMs = Math.floor(nowMs - daysAgo * dayMs - (i % 3600) * 1000);
    const slot =
      Math.floor(timestampMs / 1000 / USAGE_LEDGER_SLOT_SECONDS) * USAGE_LEDGER_SLOT_SECONDS;
    const unmetered = provider === "cursor" || provider === "hermes";
    const source =
      (provider === "claude" || provider === "codex") && i % 2 === 0 ? "cli_log" : "host_turn";
    events.push({
      eventKey: `${source}:${provider}:${accountId}:ev-${i}`,
      source,
      slot,
      timestampMs,
      provider,
      accountId,
      accountLabel,
      accountKind,
      model,
      project,
      sessionId,
      parentSessionId,
      providerSessionId: provider === "claude" || provider === "codex" ? `prov-${sessionId}` : null,
      actorKind,
      subagentId: isSubagent ? sessionId : null,
      subagentLabel: isSubagent ? `Subagent ${actorKind} #${i % 6}` : null,
      title: isSubagent ? `Review ${actorKind} #${i % 6}` : `Main session #${parentIdx}`,
      durationMs: source === "host_turn" ? 4_500 + (i % 30_000) : null,
      input: unmetered ? null : 500 + (i % 8000),
      output: unmetered ? null : 200 + (i % 3000),
      cacheRead: unmetered ? null : 10_000 + (i % 50_000),
      cacheWrite5m: unmetered ? null : 1_000 + (i % 5000),
      cacheWrite1h: unmetered ? null : 0,
    });
  }
  return events;
}

describe("usage ledger performance & stress benchmark (all 11 providers, 365 days)", () => {
  it("stays fast under 30,000 events, 11 providers, multi-account, subagents, and CLI log scans", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-usage-perf-"));
    const db = new StoreDatabase(join(dir, "host.db"));
    try {
      await db.exec("PRAGMA journal_mode = WAL");
      await initUsageLedgerTables(db);
      const nowMs = Date.UTC(2026, 11, 10, 14, 0, 0);

      // 1. Seed 30,000 events across all 11 providers, 4 accounts each, 6 actor kinds, 365 days
      const events = buildDummyEvents(nowMs, 30_000);
      const tSeed0 = performance.now();
      for (let i = 0; i < events.length; i += 2000) {
        await upsertUsageEvents(db, events.slice(i, i + 2000), nowMs);
      }
      const seedMs = performance.now() - tSeed0;

      // 2. Single live turn write latency on a populated 30k-event DB (20 sequential turns)
      const writeTimes: number[] = [];
      for (let k = 0; k < 20; k++) {
        const provider = ALL_PROVIDERS[k % ALL_PROVIDERS.length]!;
        const ts = nowMs - k * 1000;
        const slot = Math.floor(ts / 1000 / USAGE_LEDGER_SLOT_SECONDS) * USAGE_LEDGER_SLOT_SECONDS;
        const t0 = performance.now();
        await upsertUsageEvents(
          db,
          [
            {
              eventKey: `host_turn:live-${k}`,
              source: "host_turn",
              slot,
              timestampMs: ts,
              provider,
              accountId: "work",
              accountLabel: "Work",
              accountKind: "work",
              model: MODELS[provider][0]!,
              project: PROJECTS[0]!,
              sessionId: `live-session-${k}`,
              parentSessionId: null,
              providerSessionId: null,
              actorKind: "main",
              subagentId: null,
              subagentLabel: null,
              title: `Live turn ${k}`,
              durationMs: 3200,
              input: 1200,
              output: 600,
              cacheRead: 8000,
              cacheWrite5m: 400,
              cacheWrite1h: 0,
            },
          ],
          nowMs,
        );
        writeTimes.push(performance.now() - t0);
      }
      const avgWriteMs = writeTimes.reduce((a, b) => a + b, 0) / writeTimes.length;
      const maxWriteMs = Math.max(...writeTimes);

      // 3. Query latency across 7d, 30d, 90d, 365d
      const queryStats: Record<
        string,
        { ms: number; rollups: number; sessions: number; jsonKb: number }
      > = {};
      let result30d!: Awaited<ReturnType<typeof queryUsageLedger>>;
      let result365d!: Awaited<ReturnType<typeof queryUsageLedger>>;
      for (const days of [7, 30, 90, 365]) {
        const sinceMs = nowMs - days * 86_400_000;
        const t0 = performance.now();
        const res = await queryUsageLedger(db, "env-perf", { sinceMs, untilMs: nowMs }, nowMs);
        const ms = performance.now() - t0;
        const jsonKb = Math.round(Buffer.byteLength(JSON.stringify(res), "utf8") / 1024);
        queryStats[`${days}d`] = {
          ms: Math.round(ms * 10) / 10,
          rollups: res.rollups.length,
          sessions: res.sessions.length,
          jsonKb,
        };
        if (days === 30) result30d = res;
        if (days === 365) result365d = res;
      }

      // 4. Frontend analytics latency on 30d and 365d payloads
      const pricing = createUsagePricing();
      const groupFor = () => null;
      const filters = emptyUsageFilters();

      const tFe30 = performance.now();
      const samples30 = ledgerRollupSamples(result30d.rollups, pricing, groupFor);
      const filtered30 = filterUsage(samples30, filters, {
        start: nowMs - 30 * 86_400_000,
        end: nowMs,
      });
      const buckets30 = usageBuckets(
        filtered30,
        { start: nowMs - 30 * 86_400_000, end: nowMs },
        "day",
        "account",
        "cost",
      );
      const providers30 = usageBreakdown(filtered30, "provider", "tokens");
      const tree30 = buildSessionTree(result30d.sessions, filters, pricing, groupFor);
      const fe30Ms = performance.now() - tFe30;

      const tFe365 = performance.now();
      const samples365 = ledgerRollupSamples(result365d.rollups, pricing, groupFor);
      const filtered365 = filterUsage(samples365, filters, {
        start: nowMs - 365 * 86_400_000,
        end: nowMs,
      });
      const buckets365 = usageBuckets(
        filtered365,
        { start: nowMs - 365 * 86_400_000, end: nowMs },
        "week",
        "account",
        "cost",
      );
      const tree365 = buildSessionTree(result365d.sessions, filters, pricing, groupFor);
      const fe365Ms = performance.now() - tFe365;

      // 5. Incremental CLI log indexing (40 Claude main + 40 Claude subagents + 20 Codex files = 100 files)
      const claudeRoot = join(dir, "claude-projects");
      const codexRoot = join(dir, "codex-sessions");
      await mkdir(claudeRoot, { recursive: true });
      await mkdir(codexRoot, { recursive: true });
      const tsIso = new Date(nowMs - 3600_000).toISOString();
      let sampleFileToAppend = "";
      for (let f = 0; f < 40; f++) {
        const projDir = join(claudeRoot, `proj-${f % 5}`);
        const subDir = join(projDir, `claude-sess-${f}`, "subagents");
        await mkdir(subDir, { recursive: true });
        const mainFile = join(projDir, `claude-sess-${f}.jsonl`);
        const lines: string[] = [];
        for (let l = 0; l < 15; l++) {
          lines.push(
            JSON.stringify({
              type: "assistant",
              timestamp: tsIso,
              cwd: PROJECTS[f % PROJECTS.length],
              requestId: `req-${f}-${l}`,
              message: {
                id: `msg-${f}-${l}`,
                model: "claude-opus-5-5",
                usage: {
                  input_tokens: 1000,
                  output_tokens: 400,
                  cache_read_input_tokens: 5000,
                  cache_creation_input_tokens: 300,
                },
              },
            }),
          );
        }
        await writeFile(mainFile, `${lines.join("\n")}\n`, "utf8");
        if (f === 0) sampleFileToAppend = mainFile;
        const subFile = join(subDir, `agent-${f}.jsonl`);
        await writeFile(
          subFile,
          `${JSON.stringify({
            type: "assistant",
            timestamp: tsIso,
            cwd: PROJECTS[f % PROJECTS.length],
            requestId: `subreq-${f}`,
            message: {
              id: `submsg-${f}`,
              model: "claude-haiku-5-5",
              usage: { input_tokens: 400, output_tokens: 150, cache_read_input_tokens: 1000 },
            },
          })}\n`,
          "utf8",
        );
      }
      for (let f = 0; f < 20; f++) {
        const file = join(codexRoot, `codex-sess-${f}.jsonl`);
        const lines = [
          JSON.stringify({
            type: "session_meta",
            timestamp: tsIso,
            payload: { cwd: PROJECTS[f % PROJECTS.length], model: "gpt-6.2-sol" },
          }),
          JSON.stringify({
            type: "event_msg",
            timestamp: tsIso,
            payload: {
              type: "token_count",
              info: {
                total_token_usage: { total_tokens: 5000 },
                last_token_usage: {
                  input_tokens: 4000,
                  cached_input_tokens: 3000,
                  output_tokens: 1000,
                },
              },
            },
          }),
        ];
        await writeFile(file, `${lines.join("\n")}\n`, "utf8");
      }

      const cliAccounts = [
        {
          provider: "claude" as const,
          accountId: "work",
          label: "Work",
          kind: "work" as const,
          roots: [claudeRoot],
        },
        {
          provider: "codex" as const,
          accountId: "default",
          label: "Default account",
          kind: "personal" as const,
          roots: [codexRoot],
        },
      ];

      // The first run also migrates and prunes the 30,000 seeded events once. Time that on its own,
      // so the bound on the file scan measures the scan.
      const tMaintenance0 = performance.now();
      await indexCliLogsIncremental(db, [], nowMs);
      const maintenanceMs = performance.now() - tMaintenance0;

      const tCold0 = performance.now();
      const coldScan = await indexCliLogsIncremental(db, cliAccounts, nowMs);
      const coldScanMs = performance.now() - tCold0;

      const tWarm0 = performance.now();
      const warmScan = await indexCliLogsIncremental(db, cliAccounts, nowMs);
      const warmScanMs = performance.now() - tWarm0;

      // Append 1 new line to 1 file and measure incremental delta scan
      await appendFile(
        sampleFileToAppend,
        `${JSON.stringify({
          type: "assistant",
          timestamp: new Date(nowMs - 60_000).toISOString(),
          cwd: PROJECTS[0],
          requestId: "req-delta-1",
          message: {
            id: "msg-delta-1",
            model: "claude-opus-5-5",
            usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 10000 },
          },
        })}\n`,
        "utf8",
      );
      const tDelta0 = performance.now();
      const deltaScan = await indexCliLogsIncremental(db, cliAccounts, nowMs);
      const deltaScanMs = performance.now() - tDelta0;

      // 6. Prune latency
      const tPrune0 = performance.now();
      await pruneUsageLedger(db, nowMs + 10 * 86_400_000);
      const pruneMs = performance.now() - tPrune0;

      // Assertions: all 11 providers present, all 55 accounts shown (no forced Top-5 Other),
      // parent->subagent trees populated, incremental CLI delta exact, and generous perf budgets.
      expect(providers30).toHaveLength(ALL_PROVIDERS.length);
      expect(buckets30.series.length).toBeGreaterThan(5);
      expect(buckets30.series.some((s) => s.key === "__other")).toBe(false);
      expect(tree30.some((node) => node.children.length > 0)).toBe(true);
      expect(tree365.some((node) => node.children.length > 0)).toBe(true);
      expect(coldScan.eventsUpserted).toBe(660);
      expect(warmScan.eventsUpserted).toBe(0);
      expect(deltaScan.eventsUpserted).toBe(1);
      // Generous upper bounds that catch O(N^2) regressions without flaking on slow CI runners.
      expect(avgWriteMs).toBeLessThan(100);
      expect(queryStats["30d"]!.ms).toBeLessThan(2_000);
      expect(queryStats["365d"]!.ms).toBeLessThan(5_000);
      expect(fe30Ms).toBeLessThan(1_000);
      expect(fe365Ms).toBeLessThan(3_000);
      expect(warmScanMs).toBeLessThan(1_000);
      expect(deltaScanMs).toBeLessThan(1_000);
      expect(pruneMs).toBeLessThan(2_000);
      expect(maxWriteMs).toBeLessThan(500);
      // Fifteen batches of 2,000 events; a loaded shared Windows runner has needed 67 seconds.
      expect(seedMs).toBeLessThan(120_000);
      expect(maintenanceMs).toBeLessThan(120_000);
      expect(coldScanMs).toBeLessThan(5_000);
      expect(buckets365.series.length).toBeGreaterThan(5);
    } finally {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
