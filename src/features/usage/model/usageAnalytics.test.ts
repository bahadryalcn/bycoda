import { describe, expect, it } from "vitest";
import type {
  UsageLedgerRollupRow,
  UsageLedgerSessionRow,
} from "../../../shared/model/host-contracts/usage-ledger";
import {
  breakdownMetricAvailable,
  buildSessionTree,
  durationSamples,
  bucketStart,
  nextBucket,
  effectiveResolution,
  automaticResolution,
  emptyUsageFilters,
  filterUsage,
  hasBreakdownActivity,
  ledgerRollupSamples,
  meteredTurnUsage,
  previousUsageWindow,
  sessionUsage,
  usageBreakdown,
  usageBuckets,
  usageCsv,
  usageSamples,
  usageTotals,
  type UsageTurn,
} from "./usageAnalytics";
import { createUsagePricing } from "../../providers/model/usagePricing";
import type { AccountUsage } from "../../providers/model/providerUsage";
const start = new Date(2026, 9, 18, 14).getTime();
const window = { start, end: start + 3_600_000 };
const pricing = (model: string) =>
  model === "known" ? { input: 1, output: 5, cacheRead: 0.1 } : null;
const groupFor = () => null;
function accounts(): AccountUsage[] {
  return [
    {
      account: { id: "work", provider: "codex", label: "Work", color: "blue", isDefault: false },
      rows: [
        {
          slot: start / 1000,
          model: "known",
          project: "/work/app",
          input: 100,
          output: 20,
          cacheRead: 30,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
        {
          slot: (start + 900_000) / 1000,
          model: "unknown",
          project: "/work/app",
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
        {
          slot: window.end / 1000,
          model: "known",
          project: "/work/other",
          input: 999,
          output: 0,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
      ],
    },
  ];
}
const turn: UsageTurn = {
  sessionId: "s",
  title: "Session",
  project: "/work/app",
  provider: "codex",
  accountId: "work",
  model: "known",
  startedAt: start,
  durationMs: 900_000,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 0,
};

describe("usage analysis contracts", () => {
  it("filters exact same-day intervals with an exclusive end and preserves unpriced tokens", () => {
    const samples = filterUsage(
      usageSamples(accounts(), pricing, groupFor),
      emptyUsageFilters(),
      window,
    );
    expect(samples).toHaveLength(2);
    expect(usageTotals(samples)).toMatchObject({
      tokens: 165,
      input: 110,
      output: 25,
      cacheRead: 30,
    });
    expect(samples[1].priced).toBe(false);
    expect(
      usageTotals(
        usageBuckets(
          usageSamples(accounts(), pricing, groupFor),
          window,
          "day",
          "provider",
          "tokens",
        ).buckets,
      ).tokens,
    ).toBe(165);
    expect(
      sessionUsage(
        [{ ...turn, startedAt: start - 1000, durationMs: 1000 }],
        window,
        emptyUsageFilters(),
        pricing,
        groupFor,
      ),
    ).toHaveLength(0);
    expect(usageBreakdown(samples, "project", "tokens")[0].unpricedTokens).toBe(15);
    // A model row shows its readable name and keeps the raw id as its key.
    const dated = samples.map((sample) => ({
      ...sample,
      provider: "claude",
      model: "claude-haiku-4-5-20251001",
    }));
    expect(usageBreakdown(dated, "model", "tokens")[0]).toMatchObject({
      key: "claude-haiku-4-5-20251001",
      label: "Claude Haiku 4.5",
      provider: "claude",
    });
    const filters = { ...emptyUsageFilters(), account: ["codex:personal"] };
    expect(filterUsage(samples, filters, window)).toHaveLength(0);
  });
  it("reconciles buckets, ranked series, categories and totals, including other models", () => {
    const usage = accounts();
    usage[0].rows.push(
      ...Array.from({ length: 8 }, (_, n) => ({ ...usage[0].rows[0], model: `model-${n}` })),
    );
    const samples = filterUsage(
      usageSamples(usage, pricing, groupFor),
      emptyUsageFilters(),
      window,
    );
    const chart = usageBuckets(samples, window, "15m", "model", "tokens");
    expect(chart.buckets).toHaveLength(4);
    expect(chart.series).toHaveLength(10);
    expect(chart.series).toEqual(usageBreakdown(samples, "model", "tokens"));
    expect(usageTotals(chart.buckets)).toEqual(usageTotals(samples));
    for (const bucket of chart.buckets)
      expect(usageTotals(Object.values(bucket.series))).toMatchObject({
        tokens: bucket.tokens,
        cost: bucket.cost,
      });
    const capped = usageBuckets(samples, window, "15m", "model", "tokens", 5);
    expect(capped.series).toHaveLength(6);
    expect(capped.series[5]?.key).toBe("__other");
    expect(usageTotals(capped.buckets)).toEqual(usageTotals(samples));
  });
  it("clips runtime across quarter-hour boundaries without losing overlapping agent time", () => {
    const turns = [
      { ...turn, startedAt: start - 1000, durationMs: 901_001 },
      { ...turn, sessionId: "parallel", durationMs: 1000 },
      { ...turn, sessionId: "live", durationMs: null },
    ];
    const samples = durationSamples(turns, window, emptyUsageFilters(), groupFor);
    expect(usageTotals(samples).duration).toBe(901_001);
    expect(samples.every((s) => s.at >= window.start && s.at < window.end)).toBe(true);
    expect(
      usageTotals(usageBuckets(samples, window, "15m", "provider", "duration").buckets).duration,
    ).toBe(901_001);
  });
  it("normalizes Codex inclusive cached input, keeps session totals separate and excludes partial turns", () => {
    const rows = sessionUsage([turn], window, emptyUsageFilters(), pricing, groupFor);
    expect(rows[0]).toMatchObject({
      input: 70,
      cacheRead: 30,
      output: 20,
      tokens: 120,
      timedTurns: 1,
      meteredTurns: 1,
    });
    expect(
      sessionUsage(
        [{ ...turn, provider: "claude" }],
        window,
        emptyUsageFilters(),
        pricing,
        groupFor,
      )[0].tokens,
    ).toBe(150);
    expect(
      sessionUsage(
        [{ ...turn, startedAt: start - 1000 }],
        window,
        emptyUsageFilters(),
        pricing,
        groupFor,
      )[0],
    ).toMatchObject({ duration: 899_000, meteredTurns: 0 });
    expect(
      sessionUsage(
        [{ ...turn, durationMs: null }],
        window,
        emptyUsageFilters(),
        pricing,
        groupFor,
      )[0],
    ).toMatchObject({ timedTurns: 0, meteredTurns: 0 });
  });
  it("bounds chronological chart density without changing the interval and compares equal periods", () => {
    expect(effectiveResolution(window, "15m")).toBe("15m");
    expect(effectiveResolution({ start, end: start + 90 * 86_400_000 }, "15m")).toBe("day");
    expect(previousUsageWindow(window)).toEqual({ start: start - 3_600_000, end: start });
  });
  it("draws a short interval in steps that fit it and keeps buckets inside the interval", () => {
    expect(automaticResolution(window)).toBe("15m");
    expect(automaticResolution({ start, end: start + 86_400_000 })).toBe("hour");
    expect(automaticResolution({ start, end: start + 30 * 86_400_000 })).toBe("day");
    expect(automaticResolution({ start, end: start + 365 * 86_400_000 })).toBe("week");
    const { buckets } = usageBuckets([], window, "day", "provider", "cost");
    expect(buckets.map((bucket) => [bucket.start, bucket.end])).toEqual([
      [window.start, window.end],
    ]);
  });
  it("joins one model and one default account that sources name differently", () => {
    const row: UsageLedgerRollupRow = {
      slot: start / 1000,
      provider: "claude",
      accountId: "default",
      accountLabel: "Default",
      accountKind: "personal",
      model: "claude:opus",
      project: "",
      actorKind: "main",
      input: 100,
      output: 0,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      durationMs: 0,
      turns: 1,
      meteredTurns: 1,
    };
    const samples = ledgerRollupSamples(
      [row, { ...row, model: "claude-opus-5-6", accountLabel: "Host default" }],
      createUsagePricing(),
      groupFor,
    );
    expect(usageBreakdown(samples, "model", "tokens")).toMatchObject([
      { key: "claude-opus-5-6", tokens: 200, unpricedTokens: 0 },
    ]);
    expect(usageBreakdown(samples, "account", "tokens")).toMatchObject([
      { label: "Default account", tokens: 200 },
    ]);
  });
  it("keeps repeated daylight-saving hours separate and advances calendar days correctly", () => {
    const original = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const first = Date.parse("2026-11-01T05:15:00Z");
      const repeated = Date.parse("2026-11-01T06:15:00Z");
      expect(bucketStart(repeated, "hour") - bucketStart(first, "hour")).toBe(3_600_000);
      const day = new Date(2026, 2, 8).getTime();
      expect(nextBucket(day, "day") - day).toBe(23 * 3_600_000);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
  it("combines long chart histories without dropping values and distinguishes missing token sources", () => {
    const broad = { start: new Date(2010, 0, 1).getTime(), end: window.end };
    const logs = filterUsage(
      usageSamples(accounts(), pricing, groupFor),
      emptyUsageFilters(),
      window,
    );
    const runtime = durationSamples([turn], window, emptyUsageFilters(), groupFor);
    const chart = usageBuckets([...logs, ...runtime], broad, "week", "provider", "cost");
    expect(chart.buckets.length).toBeLessThanOrEqual(181);
    expect(usageTotals(chart.buckets)).toEqual(usageTotals([...logs, ...runtime]));
    expect(usageBreakdown(runtime, "provider", "duration")[0]).toMatchObject({
      logSamples: 0,
      timedSamples: 1,
    });
    expect(
      sessionUsage(
        [{ ...turn, provider: "claude", cacheWriteTokens: 20 }],
        window,
        emptyUsageFilters(),
        pricing,
        groupFor,
      )[0],
    ).toMatchObject({ unpricedTurns: 1, cacheWrite: 20 });
  });
  it.each([
    ["America/New_York", 2026, 2, 8, 23],
    ["America/New_York", 2026, 10, 1, 25],
    ["Australia/Lord_Howe", 2026, 9, 4, 23.5],
    ["Australia/Lord_Howe", 2026, 3, 5, 24.5],
  ] as const)(
    "conserves every sample across %s %s/%s/%s (%s hours)",
    (zone, year, month, day, hours) => {
      const original = process.env.TZ;
      process.env.TZ = zone;
      try {
        const window = {
          start: new Date(year, month, day).getTime(),
          end: new Date(year, month, day + 1).getTime(),
        };
        expect(window.end - window.start).toBe(hours * 3_600_000);
        const template = { ...usageSamples(accounts(), pricing, groupFor)[0], cost: 1 };
        const samples = Array.from({ length: hours * 60 }, (_, n) => ({
          ...template,
          at: window.start + n * 60_000 + 123,
        }));
        const { buckets } = usageBuckets(samples, window, "hour", "provider", "tokens");
        expect(usageTotals(buckets)).toEqual(usageTotals(samples));
        expect(buckets[0].start).toBe(window.start);
        expect(buckets.at(-1)?.end).toBe(window.end);
        for (const [index, bucket] of buckets.entries()) {
          expect(bucket.end).toBeGreaterThan(bucket.start);
          if (index) expect(bucket.start).toBe(buckets[index - 1].end);
          expect(usageTotals(Object.values(bucket.series))).toEqual(usageTotals([bucket]));
          const contained = samples.filter((s) => s.at >= bucket.start && s.at < bucket.end);
          expect(usageTotals(contained)).toEqual(usageTotals([bucket]));
          expect(contained.every((s) => bucketStart(s.at, "hour") === bucket.start)).toBe(true);
        }
      } finally {
        if (original === undefined) delete process.env.TZ;
        else process.env.TZ = original;
      }
    },
  );
  it("retains the reported 123-token Lord Howe sample in a partial chart window", () => {
    const original = process.env.TZ;
    process.env.TZ = "Australia/Lord_Howe";
    try {
      const window = {
        start: Date.parse("2026-04-04T13:00:00Z"),
        end: Date.parse("2026-04-04T18:00:00Z"),
      };
      const sample = {
        ...usageSamples(accounts(), pricing, groupFor)[0],
        at: Date.parse("2026-04-04T15:15:00Z"),
        tokens: 123,
      };
      const chart = usageBuckets([sample], window, "hour", "provider", "tokens");
      expect(usageTotals(chart.buckets).tokens).toBe(123);
      const row = chart.buckets.find((bucket) => bucket.tokens > 0)!;
      expect(row.start).toBe(Date.parse("2026-04-04T15:00:00Z"));
      expect(row.end).toBe(Date.parse("2026-04-04T15:30:00Z"));
      expect(usageTotals(chart.series).tokens).toBe(123);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
  it("quotes CSV names and prevents spreadsheet formula evaluation", () => {
    const rows = usageBreakdown(usageSamples(accounts(), pricing, groupFor), "model", "tokens");
    rows[0].label = '=HYPERLINK("private")';
    expect(usageCsv(rows)).toContain('"\'=HYPERLINK(""private"")"');
  });

  it("keeps each machine apart and filters by machine; unset means this computer", () => {
    const [local] = accounts();
    const remote: AccountUsage = {
      ...local,
      account: { ...local.account, id: "office/work", label: "Office, Work" },
      machine: { id: "office", label: "Office" },
    };
    const samples = usageSamples([local, remote], pricing, groupFor);
    const byMachine = usageBreakdown(
      filterUsage(samples, emptyUsageFilters(), window),
      "machine",
      "tokens",
    );
    expect(byMachine.map((row) => [row.key, row.label, row.tokens]).sort()).toEqual([
      ["local", "This machine", 165],
      ["office", "Office", 165],
    ]);
    const officeOnly = filterUsage(
      samples,
      { ...emptyUsageFilters(), machine: ["office"] },
      window,
    );
    expect(officeOnly.every((sample) => sample.account === "codex:office/work")).toBe(true);
    expect(usageTotals(officeOnly).tokens).toBe(165);
  });

  it("converts ledger rollups with tokens, cost, duration, and machine-scoped account labels", () => {
    const rollups: UsageLedgerRollupRow[] = [
      {
        slot: start / 1000,
        provider: "grok",
        accountId: "work-prof",
        accountLabel: "Work Grok",
        accountKind: "work",
        model: "known",
        project: "/work/app",
        actorKind: "delegated",
        input: 100,
        output: 20,
        cacheRead: 10,
        cacheWrite5m: 5,
        cacheWrite1h: 0,
        durationMs: 42_000,
        turns: 2,
        meteredTurns: 2,
      },
      {
        slot: (start + 900_000) / 1000,
        provider: "opencode",
        accountId: "default",
        accountLabel: "Shared OpenCode",
        accountKind: "shared",
        model: "unknown",
        project: "/work/app",
        actorKind: "crew",
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 18_000,
        turns: 1,
        meteredTurns: 0,
      },
    ];
    expect(
      ledgerRollupSamples(
        [
          {
            ...rollups[0],
            provider: "antigravity",
            model: "antigravity:gemini-4-hydrogen",
            input: 120,
            output: 15,
            cacheRead: 200,
            cacheWrite5m: 0,
          },
        ],
        createUsagePricing(),
        groupFor,
      )[0],
    ).toMatchObject({ tokens: 335, priced: true, cost: expect.closeTo(0.0003075, 10) });
    const localSamples = ledgerRollupSamples([rollups[0]], pricing, groupFor);
    expect(localSamples[0]).toMatchObject({
      source: "logs",
      provider: "grok",
      account: "grok:work-prof",
      accountLabel: "Work Grok",
      accountKind: "work",
      accountKindLabel: "Work",
      actorKind: "delegated",
      actorKindLabel: "Delegated",
      tokens: 135,
      cacheWrite: 5,
      duration: 42_000,
      machine: "local",
      priced: true,
    });
    const remoteSamples = ledgerRollupSamples(rollups, pricing, groupFor, {
      id: "lab",
      label: "Lab",
    });
    expect(remoteSamples[0]).toMatchObject({
      account: "grok:lab/work-prof",
      accountLabel: "Lab, Work Grok",
      machine: "lab",
      machineLabel: "Lab",
    });
    expect(remoteSamples[1]).toMatchObject({
      source: "duration",
      account: "opencode:lab/default",
      accountLabel: "Lab, Shared OpenCode",
      accountKind: "shared",
      accountKindLabel: "Shared",
      actorKind: "crew",
      actorKindLabel: "Crew",
      tokens: 0,
      duration: 18_000,
      priced: true,
    });
    const byProvider = usageBreakdown(remoteSamples, "provider", "duration");
    expect(byProvider.find((r) => r.key === "grok")).toMatchObject({
      logSamples: 1,
      timedSamples: 1,
      duration: 42_000,
      tokens: 135,
    });
    expect(byProvider.find((r) => r.key === "opencode")).toMatchObject({
      logSamples: 0,
      timedSamples: 1,
      duration: 18_000,
      tokens: 0,
    });
  });

  it("filters and groups by accountKind and actorKind", () => {
    const rollups: UsageLedgerRollupRow[] = [
      {
        slot: start / 1000,
        provider: "claude",
        accountId: "personal",
        accountLabel: "Personal",
        accountKind: "personal",
        model: "known",
        project: "/work/app",
        actorKind: "main",
        input: 100,
        output: 10,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 5_000,
        turns: 1,
        meteredTurns: 1,
      },
      {
        slot: start / 1000,
        provider: "claude",
        accountId: "corp",
        accountLabel: "Corp",
        accountKind: "work",
        model: "known",
        project: "/work/app",
        actorKind: "provider_subagent",
        input: 200,
        output: 20,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 12_000,
        turns: 2,
        meteredTurns: 2,
      },
      {
        slot: start / 1000,
        provider: "antigravity",
        accountId: "default",
        accountLabel: "Team",
        accountKind: "shared",
        model: "known",
        project: "/work/app",
        actorKind: "automation",
        input: 50,
        output: 5,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 3_000,
        turns: 1,
        meteredTurns: 1,
      },
    ];
    const samples = ledgerRollupSamples(rollups, pricing, groupFor);
    expect(
      usageTotals(filterUsage(samples, { ...emptyUsageFilters(), accountKind: ["work"] }, window))
        .tokens,
    ).toBe(220);
    expect(
      usageTotals(
        filterUsage(samples, { ...emptyUsageFilters(), actorKind: ["automation"] }, window),
      ).tokens,
    ).toBe(55);
    expect(
      usageBreakdown(samples, "accountKind", "tokens").map((row) => [
        row.key,
        row.label,
        row.tokens,
      ]),
    ).toEqual([
      ["work", "Work", 220],
      ["personal", "Personal", 110],
      ["shared", "Shared", 55],
    ]);
    expect(
      usageBreakdown(samples, "actorKind", "tokens").map((row) => [row.key, row.label, row.tokens]),
    ).toEqual([
      ["provider_subagent", "Provider subagent", 220],
      ["main", "Main", 110],
      ["automation", "Automation", 55],
    ]);
  });

  it("prices measured Hydrogen turns and leaves missing cache reads unpriced", () => {
    const sample = {
      ...turn,
      provider: "antigravity",
      model: "antigravity:gemini-4-hydrogen",
      inputTokens: 120,
      cacheReadTokens: 200,
      outputTokens: 15,
      cacheWriteTokens: null,
    };
    const pricing = createUsagePricing();
    expect(meteredTurnUsage(sample, pricing)?.cost).toBeCloseTo(0.0003075, 10);
    expect(meteredTurnUsage({ ...sample, cacheReadTokens: null }, pricing)?.cost).toBeNull();
  });

  it("meters turns for all providers including grok, antigravity, and opencode", () => {
    for (const provider of ["grok", "antigravity", "opencode", "pi"]) {
      const metered = meteredTurnUsage(
        {
          ...turn,
          provider,
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 30,
          cacheWriteTokens: 10,
        },
        pricing,
      );
      expect(metered).not.toBeNull();
      // Only codex subtracts cacheRead from inputTokens; other providers report disjoint inputTokens.
      expect(metered).toMatchObject({ input: 100, output: 20, cacheRead: 30, cacheWrite: 10 });
    }
    expect(
      meteredTurnUsage(
        {
          ...turn,
          provider: "codex",
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 30,
          cacheWriteTokens: 0,
        },
        pricing,
      ),
    ).toMatchObject({ input: 70, output: 20, cacheRead: 30, cacheWrite: 0 });
  });

  it("shows more than 5 accounts separately without forcing an Other bucket", () => {
    const sevenAccounts: AccountUsage[] = Array.from({ length: 7 }, (_, index) => ({
      account: {
        id: `acct-${index}`,
        provider: index % 2 === 0 ? "codex" : "claude",
        label: `Account ${index}`,
        color: "blue",
        isDefault: index === 0,
      },
      rows: [
        {
          slot: start / 1000,
          model: "known",
          project: "/work/app",
          input: (index + 1) * 10,
          output: 5,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
      ],
    }));
    const samples = usageSamples(sevenAccounts, pricing, groupFor);
    const chart = usageBuckets(samples, window, "15m", "account", "tokens");
    expect(chart.series).toHaveLength(7);
    expect(chart.series.some((s) => s.key === "__other")).toBe(false);
    expect(usageTotals(chart.buckets)).toEqual(usageTotals(samples));
  });

  it("builds a Parent -> Subagent session tree with own and total descendant metrics", () => {
    const baseSession: UsageLedgerSessionRow = {
      sessionId: "root",
      parentSessionId: null,
      title: "claude · Main session",
      project: "/work/app",
      provider: "claude",
      accountId: "work",
      accountLabel: "Work",
      accountKind: "work",
      actorKind: "main",
      subagentLabel: null,
      model: "known",
      turns: 2,
      timedTurns: 2,
      meteredTurns: 2,
      durationMs: 10_000,
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      startedAt: start,
      lastActivityAt: start + 10_000,
    };
    const [hydrogen] = buildSessionTree(
      [
        {
          ...baseSession,
          provider: "antigravity",
          model: "antigravity:gemini-4-hydrogen",
          input: 120,
          cacheRead: 200,
          output: 15,
        },
      ],
      emptyUsageFilters(),
      createUsagePricing(),
      groupFor,
    );
    expect(hydrogen.total).toMatchObject({
      tokens: 335,
      cost: expect.closeTo(0.0003075, 10),
      unpricedTurns: 0,
    });
    const child: UsageLedgerSessionRow = {
      ...baseSession,
      sessionId: "child-1",
      parentSessionId: "root",
      title: "claude · Subagent",
      actorKind: "delegated",
      subagentLabel: "Review: L1 diffs",
      turns: 1,
      timedTurns: 1,
      meteredTurns: 1,
      durationMs: 25_000,
      input: 200,
      output: 40,
      startedAt: start + 2_000,
      lastActivityAt: start + 27_000,
    };
    const grandchild: UsageLedgerSessionRow = {
      ...baseSession,
      sessionId: "grandchild-1",
      parentSessionId: "child-1",
      title: "grok · Nested check",
      provider: "grok",
      actorKind: "provider_subagent",
      subagentLabel: "Verify types",
      turns: 1,
      timedTurns: 1,
      meteredTurns: 1,
      durationMs: 5_000,
      input: 50,
      output: 10,
      startedAt: start + 5_000,
      lastActivityAt: start + 10_000,
    };
    const orphan: UsageLedgerSessionRow = {
      ...baseSession,
      sessionId: "orphan-1",
      parentSessionId: "missing-parent-outside-window",
      title: "codex · Orphaned task",
      provider: "codex",
      actorKind: "task",
      subagentLabel: "Task #42",
      turns: 1,
      timedTurns: 1,
      meteredTurns: 1,
      durationMs: 8_000,
      input: 80,
      output: 20,
      startedAt: start + 1_000,
      lastActivityAt: start + 9_000,
    };

    const tree = buildSessionTree(
      [baseSession, child, grandchild, orphan],
      emptyUsageFilters(),
      pricing,
      groupFor,
    );
    expect(tree).toHaveLength(2);
    expect(tree[0].sessionId).toBe("root");
    expect(tree[0].orphaned).toBe(false);
    expect(tree[0].own).toMatchObject({ tokens: 120, duration: 10_000, turns: 2 });
    expect(tree[0].total).toMatchObject({ tokens: 120 + 240 + 60, duration: 40_000, turns: 4 });
    expect(tree[0].children).toHaveLength(1);
    expect(tree[0].children[0].sessionId).toBe("child-1");
    expect(tree[0].children[0].total).toMatchObject({ tokens: 300, duration: 30_000, turns: 2 });
    expect(tree[0].children[0].children[0].sessionId).toBe("grandchild-1");

    expect(tree[1]).toMatchObject({
      sessionId: "orphan-1",
      orphaned: true,
      actorKind: "task",
      actorKindLabel: "Task",
    });

    // Filtering by actorKind promotes matching child sessions whose parent is filtered out.
    const delegatedOnly = buildSessionTree(
      [baseSession, child, grandchild, orphan],
      { ...emptyUsageFilters(), actorKind: ["delegated"] },
      pricing,
      groupFor,
    );
    expect(delegatedOnly).toHaveLength(1);
    expect(delegatedOnly[0]).toMatchObject({
      sessionId: "child-1",
      orphaned: true,
      own: { tokens: 240, duration: 25_000 },
      total: { tokens: 240, duration: 25_000 },
    });
  });

  it("distinguishes recorded activity from unavailable cost/token metrics", () => {
    const rollups: UsageLedgerRollupRow[] = [
      {
        slot: start / 1000,
        provider: "antigravity",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "antigravity:gemini-3.8-flash-high",
        project: "/work/app",
        actorKind: "main",
        input: 1_000,
        output: 200,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 60_000,
        turns: 2,
        meteredTurns: 2,
      },
      {
        slot: start / 1000,
        provider: "opencode",
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model: "opencode:free",
        project: "/work/app",
        actorKind: "main",
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 30_000,
        turns: 1,
        meteredTurns: 0,
      },
    ];
    const rows = usageBreakdown(
      ledgerRollupSamples(rollups, pricing, groupFor),
      "provider",
      "cost",
    );
    const antigravity = rows.find((r) => r.key === "antigravity")!;
    const opencode = rows.find((r) => r.key === "opencode")!;
    expect(hasBreakdownActivity(antigravity)).toBe(true);
    expect(breakdownMetricAvailable(antigravity, "cost")).toBe(false);
    expect(breakdownMetricAvailable(antigravity, "tokens")).toBe(true);
    expect(breakdownMetricAvailable(antigravity, "duration")).toBe(true);
    expect(hasBreakdownActivity(opencode)).toBe(true);
    expect(breakdownMetricAvailable(opencode, "cost")).toBe(false);
    expect(breakdownMetricAvailable(opencode, "tokens")).toBe(false);
    expect(breakdownMetricAvailable(opencode, "duration")).toBe(true);
  });

  it("scopes remote usageSamples accounts by machine and disambiguates duplicate account labels", () => {
    const [local] = accounts();
    const remote: AccountUsage = {
      ...local,
      account: {
        id: "default",
        provider: "claude",
        label: "Personal",
        color: "blue",
        isDefault: true,
      },
      machine: { id: "office", label: "Office" },
    };
    const localClaude: AccountUsage = {
      ...local,
      account: {
        id: "default",
        provider: "claude",
        label: "Personal",
        color: "blue",
        isDefault: true,
      },
      machine: { id: "local", label: "This computer" },
    };
    const samples = filterUsage(
      usageSamples([localClaude, remote], pricing, groupFor),
      emptyUsageFilters(),
      window,
    );
    const byAccount = usageBreakdown(samples, "account", "tokens");
    expect(byAccount.map((row) => [row.key, row.label])).toEqual([
      ["claude:office/default", "Office, Personal"],
      ["claude:default", "Personal"],
    ]);

    const sameMachineDuplicate = usageBreakdown(
      [
        ...samples.slice(0, 1),
        { ...samples[0], account: "claude:personal-2", accountLabel: "Personal" },
      ],
      "account",
      "tokens",
    );
    expect(sameMachineDuplicate.map((row) => row.label).sort()).toEqual([
      "Personal (default)",
      "Personal (personal-2)",
    ]);
  });
});
