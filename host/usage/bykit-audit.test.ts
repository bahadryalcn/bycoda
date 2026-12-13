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
