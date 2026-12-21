import { beforeEach, expect, it, vi } from "vitest";
import { windowReading } from "./limits-pace";
import { parseClaudeUsage, parseCodexLimits, resetTimestamp } from "./limits-parse";
import {
  clearLimitsCache,
  readAccountQuota,
  readDesktopQuota,
  readUsageLimits,
  type LimitsDeps,
} from "./limits-report";
import type { LimitsFetch } from "./limits-fetch";
import { setHostQuotaHistory, type QuotaHistoryStore } from "./quota-history";

const NOW = Date.parse("2026-11-09T12:00:00Z");
const week = 10_080;
const at = (ms: number) => NOW + ms;
const DAY = 86_400_000;

it("marks a window ahead, on or behind pace against the clock", () => {
  // 4.5 of 7 days remain (64% of the time) while 37% is left: spending too fast.
  const ahead = windowReading(
    { usedPercent: 63, windowMinutes: week, resetsAt: at(4.5 * DAY) },
    NOW,
  );
  expect(ahead).toMatchObject({
    leftPercent: 37,
    regainPercent: 63,
    pace: "ahead",
    timeLeftPercent: 64.3,
  });
  expect(
    windowReading({ usedPercent: 36, windowMinutes: week, resetsAt: at(4.5 * DAY) }, NOW).pace,
  ).toBe("on");
  expect(
    windowReading({ usedPercent: 10, windowMinutes: week, resetsAt: at(4.5 * DAY) }, NOW).pace,
  ).toBe("behind");
  // The tolerance edge counts as on pace.
  expect(
    windowReading({ usedPercent: 40.7, windowMinutes: week, resetsAt: at(4.5 * DAY) }, NOW).pace,
  ).toBe("on");
});

it("gives no pace without a live reset time and clamps percentages", () => {
  expect(
    windowReading({ usedPercent: 50, windowMinutes: week, resetsAt: null }, NOW).pace,
  ).toBeNull();
  expect(
    windowReading({ usedPercent: 50, windowMinutes: week, resetsAt: NOW - 1 }, NOW).pace,
  ).toBeNull();
  expect(
    windowReading({ usedPercent: 140, windowMinutes: 300, resetsAt: at(1000) }, NOW),
  ).toMatchObject({
    usedPercent: 100,
    leftPercent: 0,
  });
});

it("parses Claude windows including model-specific weekly limits", () => {
  const { windows } = parseClaudeUsage({
    five_hour: { utilization: 12, resets_at: "2026-11-09T15:00:00Z" },
    seven_day: { utilization: 63, resets_at: "2026-11-14T00:00:00Z" },
    seven_day_fable: { utilization: 37, resets_at: "2026-11-14T00:00:00Z" },
    seven_day_oauth_apps: { utilization: 1, resets_at: null },
    seven_day_sonnet: null,
  });
  expect(windows.map((w) => [w.key, w.model])).toEqual([
    ["session", null],
    ["weekly", null],
    ["weekly:fable", "Fable"],
  ]);
  expect(windows[0].window.resetsAt).toBe(Date.parse("2026-11-09T15:00:00Z"));
});

it("classifies Codex windows by duration and reads reset credits", () => {
  const parsed = parseCodexLimits({
    rateLimits: {
      primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1_794_000_000 },
      secondary: null,
    },
    rateLimitResetCredits: { availableCount: 2 },
  });
  expect(parsed.windows).toHaveLength(1);
  expect(parsed.windows[0]).toMatchObject({ key: "weekly", kind: "weekly" });
  expect(parsed.windows[0].window.resetsAt).toBe(1_794_000_000_000);
  expect(parsed.resetCredits).toBe(2);
  // Unknown durations fall back to primary = session.
  expect(parseCodexLimits({ primary: { usedPercent: 5 } }).windows[0].key).toBe("session");
});

it("normalises reset timestamps", () => {
  expect(resetTimestamp(1_794_000_000)).toBe(1_794_000_000_000);
  expect(resetTimestamp("0")).toBeNull();
  expect(resetTimestamp("nope")).toBeNull();
});

beforeEach(clearLimitsCache);

it("lets the desktop show an expired window during a slow automatic probe without replaying it", async () => {
  const seed = {
    status: "ok" as const,
    limits: parseClaudeUsage({ seven_day: { utilization: 41 } }),
  };
  const delayed = Promise.withResolvers<typeof seed>();
  const fetchAccount = vi.fn().mockResolvedValueOnce(seed).mockReturnValueOnce(delayed.promise);
  let now = NOW;
  const deps = {
    environmentId: "preview",
    accounts: async () => ({}),
    fetchAccount,
    now: () => now,
  };
  const target = { provider: "claude" as const, accountId: "default" };
  await readDesktopQuota(deps, target, "read", 60_000);
  now += 60_000;
  const preview = readDesktopQuota(deps, target, "read", 60_000, true);
  const settled = readDesktopQuota(deps, target, "read", 60_000);
  try {
    // A preview is already available in this turn, while the provider is still blocked.
    await expect(Promise.race([preview, Promise.resolve("still waiting")])).resolves.toMatchObject({
      status: "fetching",
      updatedAt: NOW,
      weekly: { usedPercent: 41 },
    });
  } finally {
    delayed.resolve({ ...seed, limits: parseClaudeUsage({ seven_day: { utilization: 52 } }) });
  }
  await expect(settled).resolves.toMatchObject({
    status: "ok",
    updatedAt: now,
    weekly: { usedPercent: 52 },
  });
  expect(fetchAccount).toHaveBeenCalledTimes(2);
});

it("serves fresh ordinary reads during refresh and coalesces expired reads", async () => {
  const seed = {
    status: "ok" as const,
    limits: parseClaudeUsage({ seven_day: { utilization: 41 } }),
  };
  const response = Promise.withResolvers<typeof seed>();
  const fetchAccount = vi.fn().mockResolvedValueOnce(seed).mockReturnValueOnce(response.promise);
  let now = NOW;
  const deps = { environmentId: "fresh", accounts: async () => ({}), fetchAccount, now: () => now };
  const target = { provider: "claude" as const, accountId: "default" };
  const cached = await readAccountQuota(deps, target);
  const refresh = readAccountQuota(deps, target, "refresh");
  try {
    const ordinary = readAccountQuota(deps, target, "read", 60_000);
    expect(ordinary).not.toBe(refresh);
    expect(await ordinary).toBe(cached);
    now += 60_000;
    expect(readAccountQuota(deps, target, "read", 60_000)).toBe(refresh);
    expect(readAccountQuota(deps, target, "refresh")).toBe(refresh);
  } finally {
    response.resolve(seed);
    await refresh;
  }
  expect(fetchAccount).toHaveBeenCalledTimes(2);
});

it("records each new good reading once into the Host quota history, never pi accounts", async () => {
  const recorded: Array<{ account: string; at: number; weekly?: number }> = [];
  setHostQuotaHistory({
    record: async (account: string, limits: { weekly?: { usedPercent: number } }, at: number) => {
      recorded.push({ account, at, weekly: limits.weekly?.usedPercent });
    },
  } as unknown as QuotaHistoryStore);
  try {
    const deps = {
      environmentId: "env-history",
      now: () => NOW,
      accounts: async () => ({}),
      fetchAccount: async () => ({
        status: "ok" as const,
        limits: parseClaudeUsage({ seven_day: { utilization: 41 } }),
      }),
    };
    await readDesktopQuota(deps, { provider: "claude", accountId: "work" }, "read");
    // A cached answer is not a new reading.
    await readDesktopQuota(deps, { provider: "claude", accountId: "work" }, "read");
    await readDesktopQuota(deps, { provider: "pi-anthropic", accountId: "default" }, "read");
    expect(recorded).toEqual([{ account: "claude:work", at: NOW, weekly: 41 }]);
  } finally {
    setHostQuotaHistory(undefined);
  }
});

it("retries a Codex probe failure on explicit refresh while ordinary reads back off", async () => {
  const fetchAccount = vi
    .fn<LimitsDeps["fetchAccount"]>()
    .mockResolvedValueOnce({ status: "error", error: "Codex usage probe timed out" })
    .mockResolvedValueOnce({ status: "error", error: "429", retryAfterMs: 60_000 })
    .mockResolvedValue({
      status: "ok",
      limits: parseCodexLimits({ primary: { usedPercent: 8, windowDurationMins: week } }),
    });
  let now = NOW;
  const deps = {
    environmentId: "codex-retry",
    accounts: async () => ({}),
    fetchAccount,
    now: () => now,
  };
  const target = { provider: "codex" as const, accountId: "default" };
  expect((await readDesktopQuota(deps, target, "read")).status).toBe("error");
  expect((await readDesktopQuota(deps, target, "read")).status).toBe("error");
  expect(fetchAccount).toHaveBeenCalledTimes(1);
  expect((await readDesktopQuota(deps, target, "refresh")).error).toBe("429");
  expect((await readDesktopQuota(deps, target, "refresh")).error).toBe("429");
  expect(fetchAccount).toHaveBeenCalledTimes(2);
  now += 60_000;
  expect(await readDesktopQuota(deps, target, "refresh")).toMatchObject({
    status: "ok",
    weekly: { usedPercent: 8 },
  });
  expect(fetchAccount).toHaveBeenCalledTimes(3);
});

it("joins scoped reads, retains the timestamp on 429 and skips unrelated accounts", async () => {
  let now = NOW;
  const calls: string[] = [];
  const deps = {
    environmentId: "env",
    now: () => now,
    accounts: async () => ({
      claude: [
        { id: "work", label: "Work", color: "#111" },
        { id: "personal", label: "Personal", color: "#222" },
      ],
    }),
    fetchAccount: async (_provider: string, id: string) => {
      calls.push(id);
      if (calls.length > 1) {
        return { status: "error" as const, error: "429", retryAfterMs: 600_000 };
      }
      return {
        status: "ok" as const,
        limits: parseClaudeUsage({ seven_day: { utilization: 53 } }),
      };
    },
  };
  const target = { provider: "claude" as const, accountId: "work" };
  const [first, concurrent] = await Promise.all([
    readUsageLimits(deps, target),
    readUsageLimits(deps, target),
  ]);
  expect(calls).toEqual(["work"]);
  expect(first).toEqual(concurrent);
  expect((await readDesktopQuota(deps, target, "read")).weekly?.usedPercent).toBe(53);
  expect(calls).toEqual(["work"]);
  now += 180_000;
  const failed = await readUsageLimits(deps, target);
  expect(failed.providers[0].accounts[0]).toMatchObject({ status: "error", observedAt: NOW });
  expect(failed.providers[0].cards[0].best.leftPercent).toBe(47);
  expect(await readDesktopQuota(deps, target, "refresh")).toMatchObject({
    status: "error",
    updatedAt: NOW,
    weekly: { usedPercent: 53 },
    retryAt: now + 600_000,
  });
  now += 180_000;
  await readUsageLimits(deps, target);
  expect(calls).toEqual(["work", "work"]);
});

it("groups accounts into one card per window, best headroom first, and survives a failing account", async () => {
  const report = await readUsageLimits({
    environmentId: "env",
    now: () => NOW,
    accounts: async () => ({
      claude: [
        { id: "default", label: "Host default", color: "#111" },
        { id: "a2", label: "Claude account 1", color: "#222" },
        { id: "a3", label: "Claude account 2", color: "#333" },
      ],
      codex: [],
    }),
    fetchAccount: async (_provider, id) => {
      if (id === "a3") throw new Error("boom");
      const used = id === "default" ? 90 : 40;
      return {
        status: "ok",
        limits: {
          resetCredits: null,
          windows: [
            {
              key: "weekly",
              kind: "weekly",
              model: null,
              window: { usedPercent: used, windowMinutes: week, resetsAt: at(4.5 * DAY) },
            },
            ...(id === "a2"
              ? [
                  {
                    key: "weekly:fable",
                    kind: "weekly" as const,
                    model: "Fable",
                    window: { usedPercent: 37, windowMinutes: week, resetsAt: at(4.5 * DAY) },
                  },
                ]
              : []),
          ],
        },
      };
    },
  });
  const claude = report.providers.find((p) => p.provider === "claude")!;
  expect(claude.cards.map((c) => c.key)).toEqual(["weekly", "weekly:fable"]);
  expect(claude.cards[0].best.leftPercent).toBe(60);
  expect(claude.cards[0].accounts.map((a) => a.id)).toEqual(["a2", "default"]);
  expect(claude.accounts.find((a) => a.id === "a3")).toMatchObject({ status: "error" });
  expect(report.providers.find((p) => p.provider === "codex")!.cards).toEqual([]);
});

it("rejects malformed Codex reset counts instead of reporting zero", () => {
  for (const availableCount of [-1, 0.5, 1e12]) {
    expect(parseCodexLimits({ rateLimitResetCredits: { availableCount } }).resetCredits).toBeNull();
  }
});

it("pauses automatic quota polling while an account is exhausted until its reset time passes, while refresh bypasses the pause", async () => {
  clearLimitsCache();
  const HOUR = 3_600_000;
  let now = NOW;
  let calls = 0;
  const resetAt = NOW + 2 * HOUR;
  const deps = {
    environmentId: "env-exhausted-pause",
    now: () => now,
    accounts: async () => ({
      claude: [],
      codex: [{ id: "default", label: "Host default", color: "#111" }],
    }),
    fetchAccount: async (): Promise<LimitsFetch> => {
      calls++;
      return {
        status: "ok",
        limits: {
          resetCredits: null,
          windows: [
            {
              key: "session",
              kind: "session",
              model: null,
              window: { usedPercent: 100, windowMinutes: 300, resetsAt: resetAt },
            },
          ],
        },
      };
    },
  };
  const target = { provider: "codex" as const, accountId: "default" };
  await readUsageLimits(deps, target);
  expect(calls).toBe(1);
  // Well past normal poll TTL, still before reset: ordinary reads must not poll again.
  now += HOUR;
  await readUsageLimits(deps, target);
  await readDesktopQuota(deps, target, "read");
  expect(calls).toBe(1);
  // Explicit refresh bypasses the pause (e.g. user clicked Refresh or redeemed a reset credit).
  await readUsageLimits(deps, target, "refresh");
  expect(calls).toBe(2);
  // Once reset time passes, ordinary reads resume polling.
  now = resetAt + 1_000;
  await readUsageLimits(deps, target);
  expect(calls).toBe(3);
});
