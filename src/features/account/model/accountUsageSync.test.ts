// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { localHostRequest } from "../../connections/model/localHost";
import type { UsageLedgerQueryResult } from "../../../shared/model/host-contracts/usage-ledger";
import { dataTransfers } from "../../data-sharing";
import { createUsagePricing } from "../../providers/public/providerUsage";
import type { UsageTurn } from "../../usage/public/usageAnalytics";
import {
  startAccountUsageSync,
  summarizeUserUsage,
  summarizeUserUsageFromLedger,
} from "./accountUsageSync";
import { setAnonymousUsageEnabled, setTokensMode } from "./anonymousUsage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../connections/model/localHost", () => ({ localHostRequest: vi.fn() }));

const midnight = Date.parse("2026-11-08T00:00:00Z");
const hour14 = Date.parse("2026-11-07T14:20:00Z");
const hour23 = Date.parse("2026-11-07T23:59:59Z");

const sample: UsageTurn = {
  sessionId: "private-session",
  title: "private-title",
  project: "private-folder",
  provider: "codex",
  accountId: "private-account",
  model: "test-model",
  startedAt: hour23,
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

it("summarizes daily provider+model and UTC hourly provider rollups without private fields", () => {
  const pricing = createUsagePricing([
    { id: "openai/test-model", input: 0.000001, output: 0.000002, cacheRead: 0.0000005 },
  ]);
  const summary = summarizeUserUsage(
    {
      truncated: false,
      turns: [
        { ...sample, startedAt: hour14, durationMs: 1_200 },
        { ...sample, startedAt: hour14 + 5_000, durationMs: 800, model: "unknown-model" },
        {
          ...sample,
          provider: "Claude Code",
          model: "claude-sonnet-4-5",
          startedAt: hour23,
          durationMs: 600,
          inputTokens: 200,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        // Unfinished/out-of-window turns are ignored.
        { ...sample, startedAt: midnight - 100, durationMs: 500 },
        { ...sample, durationMs: null },
      ],
    },
    Date.parse("2026-11-07T00:00:00Z"),
    midnight,
    "dev_abc",
    pricing,
  );

  expect(summary.days).toEqual([
    {
      date: "2026-11-07",
      deviceId: "dev_abc",
      provider: "claude-code",
      model: "claude-sonnet-4-5",
      tokens: 250,
      inputTokens: 200,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 1350,
      pricedTurns: 1,
      unpricedTurns: 0,
      durationMs: 600,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_abc",
      provider: "codex",
      model: "test-model",
      tokens: 125,
      inputTokens: 60,
      outputTokens: 25,
      cacheReadTokens: 40,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 130,
      pricedTurns: 1,
      unpricedTurns: 0,
      durationMs: 1_200,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_abc",
      provider: "codex",
      model: "unknown-model",
      tokens: 125,
      inputTokens: 60,
      outputTokens: 25,
      cacheReadTokens: 40,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 1,
      durationMs: 800,
    },
  ]);

  expect(summary.hours).toEqual([
    {
      date: "2026-11-07",
      deviceId: "dev_abc",
      hour: 14,
      provider: "codex",
      tokens: 250,
      estimatedUsdMicros: 130,
      turns: 2,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_abc",
      hour: 23,
      provider: "claude-code",
      tokens: 250,
      estimatedUsdMicros: 1350,
      turns: 1,
    },
  ]);
  expect(JSON.stringify(summary)).not.toContain("private-");
});

it("uploads automatically in auto mode and stays inert when tokens sharing is off", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 2_000);
  const uploadUsageDays = vi.fn().mockResolvedValue({ acceptedDays: 1, acceptedHours: 1 });
  vi.mocked(localHostRequest).mockResolvedValue({ truncated: false, turns: [sample] });
  vi.mocked(invoke).mockResolvedValue({
    models: [{ id: "openai/test-model", input: 0.000001, output: 0.000002, cacheRead: 0.0000005 }],
  });

  const stop = startAccountUsageSync({
    userId: "usr_1",
    deviceId: "dev_1",
    getApi: () => ({ uploadUsageDays }),
    getDestination: async () => "https://api.example.test",
    isCurrentAccount: () => true,
    review: true,
  });

  try {
    // Still off before consent.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(uploadUsageDays).not.toHaveBeenCalled();

    // Opt in with "auto" before midnight, then roll past midnight.
    vi.setSystemTime(midnight - 2_000);
    setTokensMode("auto");
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(uploadUsageDays).toHaveBeenCalledTimes(1);
    const call = uploadUsageDays.mock.calls[0]![0];
    expect(call.body).toEqual({
      days: [
        {
          date: "2026-11-07",
          deviceId: "dev_1",
          provider: "codex",
          model: "test-model",
          tokens: 125,
          inputTokens: 60,
          outputTokens: 25,
          cacheReadTokens: 40,
          cacheWriteTokens: 0,
          estimatedUsdMicros: 130,
          pricedTurns: 1,
          unpricedTurns: 0,
          durationMs: 500,
        },
      ],
      hours: [
        {
          date: "2026-11-07",
          deviceId: "dev_1",
          hour: 23,
          provider: "codex",
          tokens: 125,
          estimatedUsdMicros: 130,
          turns: 1,
        },
      ],
    });
    expect(JSON.stringify(call.body)).not.toContain("private-");

    // Turning sharing off prevents future uploads.
    setTokensMode("off");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(uploadUsageDays).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it("queues an account-linked review in ask mode and respects user decline", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 2_000);
  const uploadUsageDays = vi.fn().mockResolvedValue({ acceptedDays: 1, acceptedHours: 1 });
  vi.mocked(localHostRequest).mockResolvedValue({ truncated: false, turns: [sample] });
  vi.mocked(invoke).mockResolvedValue({ models: [] });

  setAnonymousUsageEnabled(true);
  const stop = startAccountUsageSync({
    userId: "usr_1",
    deviceId: "dev_1",
    getApi: () => ({ uploadUsageDays }),
    getDestination: async () => "https://api.example.test",
    isCurrentAccount: () => true,
    review: true,
  });

  try {
    await vi.advanceTimersByTimeAsync(25_000);
    const pending = dataTransfers.pending();
    expect(pending?.kind).toBe("tokens");
    expect(pending?.linkedToAccount).toBe(true);
    expect(pending?.destination).toBe("https://api.example.test/v1/usage/days");

    pending!.decide(false, "user");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(dataTransfers.pending()).toBeNull();
    expect(uploadUsageDays).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("summarizes Host ledger rollups into daily and UTC hourly user usage with exact cache-write pricing", () => {
  const dayStart = Date.parse("2026-11-07T00:00:00Z");
  const slot14 = Math.floor(Date.parse("2026-11-07T14:15:00Z") / 1000);
  const slot23 = Math.floor(Date.parse("2026-11-07T23:30:00Z") / 1000);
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
        accountId: "private-account",
        accountLabel: "Private Account",
        accountKind: "work",
        model: "claude-sonnet-4-5",
        project: "/private/folder",
        actorKind: "main",
        input: 100_000,
        output: 20_000,
        cacheRead: 50_000,
        cacheWrite5m: 40_000,
        cacheWrite1h: 10_000,
        durationMs: 3_200,
        turns: 3,
        meteredTurns: 3,
      },
      {
        slot: slot23,
        provider: "antigravity",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "google/gemini-2.5-pro",
        project: "/private/folder",
        actorKind: "main",
        input: 20_000,
        output: 10_000,
        cacheRead: 40_000,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 1_400,
        turns: 2,
        meteredTurns: 2,
      },
      {
        slot: slot23,
        provider: "codex",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "unknown-model",
        project: "/private/folder",
        actorKind: "main",
        input: 1_000,
        output: 500,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 500,
        turns: 1,
        meteredTurns: 1,
      },
      // Out-of-window row is ignored.
      {
        slot: Math.floor(midnight / 1000),
        provider: "claude",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "claude-sonnet-4-5",
        project: "",
        actorKind: "main",
        input: 10_000,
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

  const summary = summarizeUserUsageFromLedger(
    ledger,
    dayStart,
    midnight,
    "dev_ledger",
    createUsagePricing(),
  );

  // Claude Sonnet 4.5: 100k*3 + 20k*15 + 50k*0.3 + 40k*3.75 + 10k*6 = 825_000 micros.
  // Gemini 2.5 Pro ($1.25 in, $10 out, $0.125 cacheRead): 20k*1.25 + 10k*10 + 40k*0.125 = 130_000 micros.
  expect(summary.days).toEqual([
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      provider: "antigravity",
      model: "google/gemini-2.5-pro",
      tokens: 70_000,
      inputTokens: 20_000,
      outputTokens: 10_000,
      cacheReadTokens: 40_000,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 130_000,
      pricedTurns: 2,
      unpricedTurns: 0,
      durationMs: 1_400,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      provider: "claude",
      model: "claude-sonnet-4-5",
      tokens: 220_000,
      inputTokens: 100_000,
      outputTokens: 20_000,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 50_000,
      estimatedUsdMicros: 825_000,
      pricedTurns: 3,
      unpricedTurns: 0,
      durationMs: 3_200,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      provider: "codex",
      model: "unknown-model",
      tokens: 1_500,
      inputTokens: 1_000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 1,
      durationMs: 500,
    },
  ]);

  expect(summary.hours).toEqual([
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      hour: 14,
      provider: "claude",
      tokens: 220_000,
      estimatedUsdMicros: 825_000,
      turns: 3,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      hour: 23,
      provider: "antigravity",
      tokens: 70_000,
      estimatedUsdMicros: 130_000,
      turns: 2,
    },
    {
      date: "2026-11-07",
      deviceId: "dev_ledger",
      hour: 23,
      provider: "codex",
      tokens: 1_500,
      estimatedUsdMicros: 0,
      turns: 1,
    },
  ]);
  expect(JSON.stringify(summary)).not.toContain("private");
});

it("prefers the Host ledger over legacy recorded turns during account usage upload", async () => {
  vi.useFakeTimers();
  const dayStart = Date.parse("2026-11-07T00:00:00Z");
  vi.setSystemTime(dayStart + 1_000);
  setTokensMode("auto");
  vi.setSystemTime(midnight + 1_000);

  const uploadUsageDays = vi.fn().mockResolvedValue({ acceptedDays: 1, acceptedHours: 1 });
  const slot = Math.floor(Date.parse("2026-11-07T16:45:00Z") / 1000);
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

  const stop = startAccountUsageSync({
    userId: "usr_1",
    deviceId: "dev_1",
    getApi: () => ({ uploadUsageDays }),
    getDestination: async () => "https://api.example.test",
    isCurrentAccount: () => true,
    review: true,
  });

  try {
    await vi.advanceTimersByTimeAsync(25_000);
    expect(uploadUsageDays).toHaveBeenCalledTimes(1);
    expect(localHostRequest).toHaveBeenCalledWith(
      "usage.ledger.query",
      expect.objectContaining({ includeSessions: false }),
    );
    expect(localHostRequest).not.toHaveBeenCalledWith("usage.turns.read", expect.anything());
    expect(uploadUsageDays.mock.calls[0]![0].body).toEqual({
      days: [
        {
          date: "2026-11-07",
          deviceId: "dev_1",
          provider: "claude",
          model: "claude-sonnet-4-5",
          tokens: 18_000,
          inputTokens: 10_000,
          outputTokens: 2_000,
          cacheReadTokens: 0,
          cacheWriteTokens: 6_000,
          estimatedUsdMicros: 87_000,
          pricedTurns: 2,
          unpricedTurns: 0,
          durationMs: 1_500,
        },
      ],
      hours: [
        {
          date: "2026-11-07",
          deviceId: "dev_1",
          hour: 16,
          provider: "claude",
          tokens: 18_000,
          estimatedUsdMicros: 87_000,
          turns: 2,
        },
      ],
    });
  } finally {
    stop();
  }
});
