import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { idleRateLimits, type ProviderRateLimits } from "../../src/shared/model/provider-quota";
import { QUOTA_HISTORY_STORED_SAMPLES, QuotaHistoryStore } from "./quota-history";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fileIn(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "quota-history-"));
  dirs.push(dir);
  return join(dir, "usage", "quota-history.json");
}

const limits = (used: number, resetsAt: number | null = null): ProviderRateLimits => ({
  ...idleRateLimits("claude"),
  status: "ok",
  updatedAt: NOW,
  session: { usedPercent: used, windowMinutes: 300, resetsAt },
});
const sample = (account: string, at: number, used = 10) => ({
  account,
  at,
  kind: "session" as const,
  used,
  minutes: 300,
  resetsAt: null,
});

it("records changed readings, skips unchanged ones within five minutes, and persists", async () => {
  const file = await fileIn();
  const store = new QuotaHistoryStore(file, () => NOW, 60_000);
  await store.record("claude:work", limits(10), NOW - 600_000);
  await store.record("claude:work", limits(10), NOW - 500_000);
  await store.record("claude:work", limits(11), NOW - 400_000);
  await store.record("claude:work", limits(11), NOW - 400_000);
  await store.record("claude:work", limits(11), NOW - 60_000);
  expect((await store.read()).samples.map((entry) => entry.used)).toEqual([10, 11, 11]);
  await store.flush();
  const reloaded = new QuotaHistoryStore(file, () => NOW);
  expect((await reloaded.read()).samples).toHaveLength(3);
});

it("never replaces a longer history with an early reading before the file was read", async () => {
  const file = await fileIn();
  const first = new QuotaHistoryStore(file, () => NOW);
  await first.merge([sample("codex:a", NOW - 3_000), sample("codex:a", NOW - 2_000, 20)]);
  const second = new QuotaHistoryStore(file, () => NOW, 0);
  await second.record("codex:a", limits(30), NOW - 1_000);
  await second.flush();
  const saved = JSON.parse(await readFile(file, "utf8")) as { samples: unknown[] };
  expect(saved.samples).toHaveLength(3);
});

it("merges imports idempotently and drops readings past retention", async () => {
  const store = new QuotaHistoryStore(await fileIn(), () => NOW);
  const batch = [
    sample("claude:a", NOW - 91 * 86_400_000),
    sample("claude:a", NOW - 2_000),
    sample("claude:b", NOW - 1_000),
  ];
  expect(await store.merge(batch)).toBe(2);
  expect(await store.merge(batch)).toBe(0);
  expect((await store.read()).samples.map((entry) => entry.account)).toEqual([
    "claude:a",
    "claude:b",
  ]);
});

it("keeps the newest samples within the stored cap and filters reads", async () => {
  const store = new QuotaHistoryStore(await fileIn(), () => NOW);
  const count = QUOTA_HISTORY_STORED_SAMPLES + 10;
  await store.merge(
    Array.from({ length: count }, (_, index) => ({
      ...sample(index % 2 ? "claude:a" : "codex:b", NOW - count + index),
      kind: index % 3 ? ("session" as const) : ("weekly" as const),
    })),
  );
  const all = await store.read();
  expect(all.samples).toHaveLength(QUOTA_HISTORY_STORED_SAMPLES);
  expect(all.truncated).toBe(false);
  expect(all.samples[0].at).toBe(NOW - count + 10);
  expect(all.samples.at(-1)!.at).toBe(NOW - 1);
  const weekly = await store.read({ kinds: ["weekly"], accounts: ["codex:b"] });
  expect(weekly.samples.every((entry) => entry.kind === "weekly" && entry.account === "codex:b")).toBe(
    true,
  );
  const recent = await store.read({ sinceMs: NOW - 5 });
  expect(recent.samples.map((entry) => entry.at)).toEqual([NOW - 4, NOW - 3, NOW - 2, NOW - 1]);
});

it("starts empty from a corrupt file and keeps readings in memory when a write fails", async () => {
  const file = await fileIn();
  const store = new QuotaHistoryStore(file, () => NOW);
  await store.merge([sample("claude:a", NOW - 1_000)]);
  await writeFile(file, "{not json");
  const fresh = new QuotaHistoryStore(file, () => NOW);
  expect((await fresh.read()).samples).toEqual([]);
  await fresh.record("claude:a", limits(40), NOW);
  expect((await fresh.read()).samples).toHaveLength(1);
});
