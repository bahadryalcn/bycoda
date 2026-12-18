// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { localHostRequest } from "../../connections/model/localHost";
import type { UsageLedgerQueryResult } from "../../../shared/model/host-contracts/usage-ledger";
import type { UsageTurn } from "../../usage/public/usageAnalytics";
import { setStatsChoice } from "./accountPrivacy";
import {
  normalizeUsageProvider,
  setAnonymousUsageEnabled,
  startAnonymousUsage,
  summarizeAnonymousUsage,
  summarizeAnonymousUsageFromLedger,
} from "./anonymousUsage";
import { createUsagePricing } from "../../providers/public/providerUsage";
import { dataTransfers } from "../../data-sharing";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../connections/model/localHost", () => ({ localHostRequest: vi.fn() }));

const midnight = Date.parse("2026-11-08T00:00:00Z");
const sample: UsageTurn = {
  sessionId: "private-session",
  title: "private-title",
  project: "private-folder",
  provider: "codex",
  accountId: "private-account",
  model: "test-model",
  startedAt: midnight - 600,
  durationMs: 500,
  inputTokens: 100,
  outputTokens: 25,
  cacheReadTokens: 40,
  cacheWriteTokens: 0,
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("requires separate consent and sends only measured post-consent daily aggregates", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 1_000);
  setStatsChoice("on");
  const status = vi
    .fn()
    .mockResolvedValue({ configured: true, apiBaseUrl: "https://example.test" });
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  vi.mocked(localHostRequest).mockResolvedValue({
    truncated: false,
    turns: [
      { ...sample, startedAt: midnight - 1_500 },
      sample,
      { ...sample, model: "unknown-model" },
      { ...sample, startedAt: midnight - 100 },
    ],
  });
  vi.mocked(invoke).mockResolvedValue({
    models: [{ id: "openai/test-model", input: 0.000001, output: 0.000002, cacheRead: 0.0000005 }],
  });
  const stop = startAnonymousUsage({ status });
  try {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(status).not.toHaveBeenCalled();
    vi.setSystemTime(midnight - 1_000);
    setAnonymousUsageEnabled(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string);
    expect(body).toEqual({
      installId: expect.any(String),
      days: [
        {
          date: "2026-11-07",
          tokens: 250,
          estimatedUsdMicros: 130,
          pricedTurns: 1,
          unpricedTurns: 1,
          providers: [
            {
              provider: "codex",
              tokens: 250,
              estimatedUsdMicros: 130,
              pricedTurns: 1,
              unpricedTurns: 1,
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("private-");
    setAnonymousUsageEnabled(false);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it("does not ask again for a window the owner declined to send", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 1_000);
  setStatsChoice("on");
  const status = vi
    .fn()
    .mockResolvedValue({ configured: true, apiBaseUrl: "https://example.test" });
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  vi.mocked(localHostRequest).mockResolvedValue({ truncated: false, turns: [sample] });
  vi.mocked(invoke).mockResolvedValue({ models: [] });
  setAnonymousUsageEnabled(true);
  const stop = startAnonymousUsage({ status }, true);
  try {
    await vi.advanceTimersByTimeAsync(20_000);
    const review = dataTransfers.pending();
    expect(review?.kind).toBe("tokens");
    review!.decide(false, "user");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(dataTransfers.pending()).toBeNull();
    expect(status).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("aggregates normalized per-provider breakdowns inside each anonymous usage day", () => {
  expect(normalizeUsageProvider("  Claude Code ")).toBe("claude-code");
  expect(normalizeUsageProvider("Codex")).toBe("codex");
  expect(normalizeUsageProvider("---")).toBeNull();

  const pricing = createUsagePricing([
    { id: "openai/test-model", input: 0.000001, output: 0.000002, cacheRead: 0.0000005 },
  ]);
  const days = summarizeAnonymousUsage(
    {
      truncated: false,
      turns: [
        sample,
        {
          ...sample,
          provider: "Claude Code",
          model: "unknown-model",
          inputTokens: 300,
          outputTokens: 50,
          cacheReadTokens: 0,
        },
      ],
    },
    midnight - 2_000,
    midnight,
    pricing,
  );
  expect(days).toEqual([
    {
      date: "2026-11-07",
      tokens: 475,
      estimatedUsdMicros: 130,
      pricedTurns: 1,
      unpricedTurns: 1,
      providers: [
        {
          provider: "claude-code",
          tokens: 350,
          estimatedUsdMicros: 0,
          pricedTurns: 0,
          unpricedTurns: 1,
        },
        {
          provider: "codex",
          tokens: 125,
          estimatedUsdMicros: 130,
          pricedTurns: 1,
          unpricedTurns: 0,
        },
      ],
    },
  ]);
});

it("summarizes Host ledger rollups with exact Claude 5m and 1h cache-write pricing", () => {
  const dayStart = Date.parse("2026-11-07T00:00:00Z");
  const slot14 = Math.floor(Date.parse("2026-11-07T14:00:00Z") / 1000);
  const slot15 = Math.floor(Date.parse("2026-11-07T15:00:00Z") / 1000);
  const ledger: UsageLedgerQueryResult = {
    environmentId: "env-1",
    sampledAt: midnight,
    sinceMs: dayStart,
    untilMs: midnight,
    sessions: [],
    coverage: {
      retentionDays: 365,
      lastIndexedAt: midnight,
      truncatedRollups: false,
      truncatedSessions: false,
    },
    rollups: [
      {
        slot: slot14,
        provider: "claude",
        accountId: "private-acct",
        accountLabel: "Private Account",
        accountKind: "personal",
        model: "claude-sonnet-4-5-20250929",
        project: "/private/project",
        actorKind: "main",
        input: 100_000,
        output: 20_000,
        cacheRead: 50_000,
        cacheWrite5m: 40_000,
        cacheWrite1h: 10_000,
        durationMs: 2_500,
        turns: 3,
        meteredTurns: 3,
      },
      {
        slot: slot15,
        provider: "grok",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "x-ai/grok-4",
        project: "/private/project",
        actorKind: "main",
        input: 10_000,
        output: 5_000,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 1_000,
        turns: 1,
        meteredTurns: 1,
      },
      {
        slot: slot15,
        provider: "opencode",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "unknown-local-model",
        project: "/private/project",
        actorKind: "main",
        input: 500,
        output: 100,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 400,
        turns: 2,
        meteredTurns: 0,
      },
      // Zero-token and out-of-window rows are skipped.
      {
        slot: slot14,
        provider: "claude",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "claude-sonnet-4-5",
        project: "",
        actorKind: "main",
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 500,
        turns: 1,
        meteredTurns: 0,
      },
      {
        slot: Math.floor(midnight / 1000),
        provider: "claude",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "claude-sonnet-4-5",
        project: "",
        actorKind: "main",
        input: 1_000,
        output: 0,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 100,
        turns: 1,
        meteredTurns: 1,
      },
    ],
  };

  const days = summarizeAnonymousUsageFromLedger(ledger, dayStart, midnight, createUsagePricing());
  // Claude Sonnet 4.5 ($3 in, $15 out, $0.30 cacheRead, $3.75 5m write, $6 1h write):
  //   100k*3 + 20k*15 + 50k*0.3 + 40k*3.75 + 10k*6 = 300k + 300k + 15k + 150k + 60k = 825_000 micros ($0.825)
  // Grok 4 ($3 in, $15 out): 10k*3 + 5k*15 = 105_000 micros ($0.105)
  expect(days).toEqual([
    {
      date: "2026-11-07",
      tokens: 235_600,
      estimatedUsdMicros: 930_000,
      pricedTurns: 4,
      unpricedTurns: 2,
      providers: [
        {
          provider: "claude",
          tokens: 220_000,
          estimatedUsdMicros: 825_000,
          pricedTurns: 3,
          unpricedTurns: 0,
        },
        {
          provider: "grok",
          tokens: 15_000,
          estimatedUsdMicros: 105_000,
          pricedTurns: 1,
          unpricedTurns: 0,
        },
        {
          provider: "opencode",
          tokens: 600,
          estimatedUsdMicros: 0,
          pricedTurns: 0,
          unpricedTurns: 2,
        },
      ],
    },
  ]);
  expect(JSON.stringify(days)).not.toContain("private");
});

it("prefers the Host ledger over legacy recorded turns when sending anonymous usage", async () => {
  vi.useFakeTimers();
  const dayStart = Date.parse("2026-11-07T00:00:00Z");
  vi.setSystemTime(dayStart + 1_000);
  setStatsChoice("on");
  setAnonymousUsageEnabled(true);
  vi.setSystemTime(midnight + 1_000);

  const status = vi
    .fn()
    .mockResolvedValue({ configured: true, apiBaseUrl: "https://example.test" });
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);

  const slot = Math.floor(Date.parse("2026-11-07T12:00:00Z") / 1000);
  vi.mocked(localHostRequest).mockImplementation(async (method) => {
    if (method === "usage.ledger.query") {
      return {
        environmentId: "env-1",
        sampledAt: midnight,
        sinceMs: dayStart + 1_000,
        untilMs: midnight,
        sessions: [],
        coverage: {
          retentionDays: 365,
          lastIndexedAt: midnight,
          truncatedRollups: false,
          truncatedSessions: false,
        },
        rollups: [
          {
            slot,
            provider: "claude",
            accountId: "default",
            accountLabel: "Default",
            accountKind: "personal",
            model: "claude-sonnet-4-5",
            project: "/private/repo",
            actorKind: "main",
            input: 10_000,
            output: 2_000,
            cacheRead: 0,
            cacheWrite5m: 4_000,
            cacheWrite1h: 2_000,
            durationMs: 1_500,
            turns: 2,
            meteredTurns: 2,
          },
        ],
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  vi.mocked(invoke).mockResolvedValue({ models: [] });

  const stop = startAnonymousUsage({ status });
  try {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localHostRequest).toHaveBeenCalledWith(
      "usage.ledger.query",
      expect.objectContaining({ includeSessions: false }),
    );
    expect(localHostRequest).not.toHaveBeenCalledWith("usage.turns.read", expect.anything());
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string);
    // 10k*3 + 2k*15 + 4k*3.75 + 2k*6 = 30k + 30k + 15k + 12k = 87_000 micros.
    expect(body.days).toEqual([
      {
        date: "2026-11-07",
        tokens: 18_000,
        estimatedUsdMicros: 87_000,
        pricedTurns: 2,
        unpricedTurns: 0,
        providers: [
          {
            provider: "claude",
            tokens: 18_000,
            estimatedUsdMicros: 87_000,
            pricedTurns: 2,
            unpricedTurns: 0,
          },
        ],
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("private");
  } finally {
    stop();
  }
});
