import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { localBykitUsage, summarizeBykitAudit } from "./bykit-audit";

it("keeps local audit opt-in off for other machines and rejects an unpinned helper", async () => {
  const root = await mkdtemp(join(tmpdir(), "usage-bykit-"));
  try {
    vi.stubEnv("LOCALAPPDATA", root);
    vi.stubEnv("XDG_STATE_HOME", root);
    expect(await localBykitUsage(true, true)).toBeUndefined();
    const dir = join(root, "bykit");
    await mkdir(dir);
    await writeFile(join(dir, "session-audit.sha256"), "f".repeat(64));
    await writeFile(
      join(dir, process.platform === "win32" ? "bykit-audit.exe" : "bykit-audit"),
      "invalid",
    );
    expect(await localBykitUsage(false, true)).toBeUndefined();
    expect(await localBykitUsage(true, false)).toEqual({ enabled: true });
    expect(await localBykitUsage(true, true)).toEqual({ enabled: true, unavailable: true });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("shares only measured totals and coverage without folder or turn details", () => {
  const totals = { matched: 2, batches: 4, raw: 100, printed: 15, measured: 1 };
  const sample = {
    version: "0.4.23",
    generatedAt: 123,
    partial: true,
    turns: [{ id: "private" }],
    projects: [{ folder: "private", totals }, { totals }],
  };
  expect(summarizeBykitAudit({ ...sample, version: "0.4.30-preview.46" }).version).toBe(
    "0.4.30-preview.46",
  );
  expect(() => summarizeBykitAudit({ ...sample, version: "0.4.30 private" })).toThrow();
  expect(summarizeBykitAudit(sample)).toEqual({
    version: "0.4.23",
    sampledAt: 123000,
    partial: true,
    turns: 1,
    matched: 4,
    batches: 8,
    raw: 200,
    printed: 30,
    measured: 2,
  });
  expect(() =>
    summarizeBykitAudit({ ...sample, projects: [{ totals: { ...totals, matched: 5 } }] }),
  ).toThrow();
  const current = { ...totals, transcriptFull: 1, transcriptPartial: 1 };
  const withCoverage = { ...sample, projects: [{ totals: current }, { totals: current }] };
  expect(summarizeBykitAudit(withCoverage)).toMatchObject({
    transcriptFull: 2,
    transcriptPartial: 2,
  });
  expect(() =>
    summarizeBykitAudit({
      ...sample,
      projects: [{ totals: { ...current, transcriptPartial: 2 } }],
    }),
  ).toThrow();
});

it("aggregates all-MCP totals without double counting or leaking breakdowns", () => {
  const projectA = {
    folder: "secret-a",
    hash: "deadbeef",
    totals: {
      agents: { codex: 2 },
      batches: 2,
      laterPages: 1,
      matched: 1,
      transcriptFull: 1,
      transcriptPartial: 0,
      mcp: { calls: 6, laterPages: 2, matched: 4, transcriptFull: 2, transcriptPartial: 1 },
      direct: { calls: 4, laterPages: 1, matched: 3, transcriptFull: 1, transcriptPartial: 1 },
      tools: {
        bykit_batch: {
          calls: 2,
          laterPages: 1,
          matched: 1,
          transcriptFull: 1,
          transcriptPartial: 0,
        },
        bykit_read: {
          calls: 4,
          laterPages: 1,
          matched: 3,
          transcriptFull: 1,
          transcriptPartial: 1,
        },
      },
      runs: 2,
      measured: 1,
      raw: 400,
      printed: 50,
    },
  };
  const projectB = {
    folder: "secret-b",
    totals: {
      batches: 0,
      matched: 0,
      transcriptFull: 0,
      transcriptPartial: 0,
      mcp: { calls: 3, laterPages: 0, matched: 2, transcriptFull: 1, transcriptPartial: 1 },
      direct: { calls: 3, laterPages: 0, matched: 2, transcriptFull: 1, transcriptPartial: 1 },
      tools: {
        bykit_find: {
          calls: 3,
          laterPages: 0,
          matched: 2,
          transcriptFull: 1,
          transcriptPartial: 1,
        },
      },
      measured: 0,
      raw: 0,
      printed: 0,
    },
  };
  const summary = summarizeBykitAudit({
    version: "0.4.24",
    generatedAt: 456,
    partial: false,
    files: 9,
    turns: [{ id: "turn-1", folder: "secret-a", mcpCount: 4, directCount: 3 }],
    projects: [projectA, projectB],
  });
  expect(summary).toEqual({
    version: "0.4.24",
    sampledAt: 456000,
    partial: false,
    turns: 1,
    batches: 2,
    matched: 1,
    transcriptFull: 1,
    transcriptPartial: 0,
    mcp: {
      calls: 9,
      matched: 6,
      transcriptFull: 3,
      transcriptPartial: 2,
    },
    measured: 1,
    raw: 400,
    printed: 50,
  });
  expect(Object.keys(summary.mcp ?? {}).sort()).toEqual([
    "calls",
    "matched",
    "transcriptFull",
    "transcriptPartial",
  ]);
});

it("handles mixed project rows without misrepresenting partial coverage or MCP totals", () => {
  const newRow = {
    batches: 2,
    matched: 1,
    transcriptFull: 1,
    transcriptPartial: 0,
    mcp: { calls: 5, laterPages: 1, matched: 4, transcriptFull: 2, transcriptPartial: 1 },
    measured: 1,
    raw: 100,
    printed: 20,
  };
  const oldRow = {
    batches: 4,
    matched: 2,
    measured: 1,
    raw: 200,
    printed: 30,
  };
  const mixed = summarizeBykitAudit({
    version: "0.4.24",
    generatedAt: 100,
    partial: false,
    turns: [{}],
    projects: [{ totals: newRow }, { totals: oldRow }],
  });
  expect(mixed).toEqual({
    version: "0.4.24",
    sampledAt: 100000,
    partial: false,
    turns: 1,
    batches: 6,
    matched: 3,
    measured: 2,
    raw: 300,
    printed: 50,
  });
  expect(mixed.mcp).toBeUndefined();
  expect(mixed.transcriptFull).toBeUndefined();
  expect(mixed.transcriptPartial).toBeUndefined();

  // Mixed rows still reject impossible MCP values on the row that includes them.
  expect(() =>
    summarizeBykitAudit({
      version: "0.4.24",
      generatedAt: 100,
      partial: false,
      turns: [],
      projects: [{ totals: { ...newRow, mcp: { ...newRow.mcp, matched: 6 } } }, { totals: oldRow }],
    }),
  ).toThrow();
});

it("rejects impossible MCP counts, inconsistent batch subsets and unsafe integer totals", () => {
  const baseRow = {
    batches: 4,
    matched: 2,
    transcriptFull: 1,
    transcriptPartial: 0,
    mcp: { calls: 6, laterPages: 1, matched: 4, transcriptFull: 2, transcriptPartial: 1 },
    measured: 1,
    raw: 100,
    printed: 10,
  };
  const wrap = (projects: Array<{ totals: Record<string, unknown> }>, generatedAt = 100) => ({
    version: "0.4.24",
    generatedAt,
    partial: false,
    turns: [],
    projects,
  });

  const invalidRows: Array<Record<string, unknown>> = [
    // Negative, float, unsafe integer
    { ...baseRow, mcp: { ...baseRow.mcp, calls: -1 } },
    { ...baseRow, mcp: { ...baseRow.mcp, calls: 6.5 } },
    { ...baseRow, mcp: { ...baseRow.mcp, calls: Number.MAX_SAFE_INTEGER + 1 } },
    // Coverage sum > matched, matched > calls, laterPages > calls
    { ...baseRow, mcp: { ...baseRow.mcp, matched: 7 } },
    { ...baseRow, mcp: { ...baseRow.mcp, laterPages: 7 } },
    { ...baseRow, mcp: { ...baseRow.mcp, transcriptFull: 3, transcriptPartial: 2 } },
    // Impossible vs batch subset: mcp.calls < batches, mcp.matched < matched, direct matched > direct calls
    { ...baseRow, mcp: { ...baseRow.mcp, calls: 3, matched: 2 } },
    { ...baseRow, mcp: { ...baseRow.mcp, matched: 1, transcriptFull: 1, transcriptPartial: 0 } },
    { ...baseRow, mcp: { ...baseRow.mcp, calls: 5, matched: 4 } },
    // Impossible vs batch coverage: mcp coverage < batch coverage, or direct unverified < 0
    { ...baseRow, mcp: { ...baseRow.mcp, transcriptFull: 0, transcriptPartial: 2 } },
    {
      ...baseRow,
      transcriptFull: 0,
      transcriptPartial: 1,
      mcp: { ...baseRow.mcp, transcriptFull: 2, transcriptPartial: 0 },
    },
    { ...baseRow, mcp: { ...baseRow.mcp, transcriptFull: 3, transcriptPartial: 1 } },
  ];
  for (const row of invalidRows) {
    expect(() => summarizeBykitAudit(wrap([{ totals: row }]))).toThrow();
  }

  // Safe integer overflow when summing across projects or computing sampledAt
  const big = Number.MAX_SAFE_INTEGER;
  expect(() =>
    summarizeBykitAudit(
      wrap([
        {
          totals: {
            batches: 0,
            matched: 0,
            mcp: { calls: big, matched: 0, transcriptFull: 0, transcriptPartial: 0 },
            measured: 0,
            raw: 0,
            printed: 0,
          },
        },
        {
          totals: {
            batches: 0,
            matched: 0,
            mcp: { calls: 1, matched: 0, transcriptFull: 0, transcriptPartial: 0 },
            measured: 0,
            raw: 0,
            printed: 0,
          },
        },
      ]),
    ),
  ).toThrow();
  expect(() => summarizeBykitAudit(wrap([], big))).toThrow();
});
