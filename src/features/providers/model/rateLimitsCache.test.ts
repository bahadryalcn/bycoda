import { focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { errorRateLimits, idleRateLimits, type ProviderRateLimits } from "./rateLimits";
import { fetchClaudeRateLimits } from "./rateLimitsFetch";
import { fetchGrokRateLimits } from "./grokRateLimitsFetch";
import {
  clearCachedRateLimits,
  getCachedRateLimits,
  getAllRateLimits,
  loadFreshRateLimits,
  loadPolledRateLimits,
  loadRateLimits,
  QUOTA_POLL_MS,
  refreshClaudeQuotaOnce,
} from "./rateLimitsCache";

vi.mock("./rateLimitsFetch", () => ({
  fetchClaudeRateLimits: vi.fn(),
  fetchCodexRateLimits: vi.fn(),
  fetchOpencodeGoRateLimits: vi.fn(),
}));

const fetchClaude = vi.mocked(fetchClaudeRateLimits);

vi.mock("./grokRateLimitsFetch", () => ({ fetchGrokRateLimits: vi.fn() }));
const hostQuota = vi.hoisted(() => ({
  read: vi.fn<typeof import("./hostAccountQuota").readHostAccountQuota>(),
  handOver: vi.fn(async () => {}),
}));
vi.mock("./hostAccountQuota", () => ({ readHostAccountQuota: hostQuota.read }));
vi.mock("./rateLimitHistory", () => ({ handOverLegacyQuotaHistory: hostQuota.handOver }));

it("hands stored quota history to the Host on the first Host-served read", async () => {
  hostQuota.read.mockReturnValueOnce(Promise.resolve(usage(12)));
  expect((await loadRateLimits("claude", "host-served", true)).session?.usedPercent).toBe(12);
  expect(hostQuota.handOver).toHaveBeenCalledTimes(1);
  expect(fetchClaude).not.toHaveBeenCalled();
});

it("loads Grok quotas separately and retains last known windows after failure", async () => {
  const previous = { ...usage(25), provider: "grok" as const };
  vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(previous);
  expect(await loadRateLimits("grok")).toEqual(previous);
  vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(errorRateLimits("grok", "Offline"));
  const result = await loadRateLimits("grok", "default", true);
  expect(result.status).toBe("error");
  expect(result.session?.usedPercent).toBe(25);
  expect(result.updatedAt).toBe(previous.updatedAt);
  expect(getCachedRateLimits("claude").session).toBeNull();
});

it("explicit refresh shares a pending request, never queues replay or retries, and retains the old observation time on failure", async () => {
  fetchClaude.mockResolvedValueOnce(usage(40));
  await loadRateLimits("claude", "explicit");
  let finish!: (value: ProviderRateLimits) => void;
  fetchClaude.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = refreshClaudeQuotaOnce("explicit", () => true);
  const second = refreshClaudeQuotaOnce("explicit", () => true);
  finish(rateLimited());
  const [left, right] = await Promise.all([first, second]);
  expect(left).toEqual(right);
  expect(left.updatedAt).toBe(1_000_000);
  expect(left.session?.usedPercent).toBe(40);
  expect(fetchClaude).toHaveBeenLastCalledWith("explicit", true);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(2);
});

it("explicit refresh does not publish after the reviewed account/source becomes unavailable", async () => {
  let finish!: (value: ProviderRateLimits) => void;
  let allowed = true;
  fetchClaude.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const running = refreshClaudeQuotaOnce("private", () => allowed);
  allowed = false;
  finish(usage(12));
  await running;
  expect(getAllRateLimits()["claude:private"]).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

function usage(usedPercent: number): ProviderRateLimits {
  return {
    ...idleRateLimits("claude"),
    session: { usedPercent, windowMinutes: 300, resetsAt: null },
    updatedAt: Date.now(),
    status: "ok",
  };
}

const rateLimited = () => errorRateLimits("claude", "Claude usage request failed (429)");

it("does not restore a removed account or run its queued refresh after a late response", async () => {
  let resolve!: (value: ProviderRateLimits) => void;
  fetchClaude.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const running = loadRateLimits("claude", "account-removed");
  const queued = loadRateLimits("claude", "account-removed", true);
  clearCachedRateLimits("claude", "account-removed");
  resolve(rateLimited());
  await Promise.all([running, queued]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(getAllRateLimits()["claude:account-removed"]).toBeUndefined();
  expect(fetchClaude).toHaveBeenCalledTimes(1);
});

it("keeps a new request when an invalidated old request completes", async () => {
  let resolve!: (value: ProviderRateLimits) => void;
  fetchClaude.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const old = loadRateLimits("claude");
  clearCachedRateLimits("claude", "default");
  fetchClaude.mockResolvedValueOnce(usage(12));
  await loadRateLimits("claude");
  resolve(usage(99));
  await old;
  expect(getCachedRateLimits("claude").session?.usedPercent).toBe(12);
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  fetchClaude.mockReset();
  clearCachedRateLimits();
});

afterEach(() => {
  clearCachedRateLimits();
  vi.useRealTimers();
});

it("keeps the last usage, with its own age, when a refresh is rate limited", async () => {
  fetchClaude.mockResolvedValueOnce(usage(40));
  await loadRateLimits("claude");
  vi.setSystemTime(1_000_000 + 8 * 60_000);
  fetchClaude.mockResolvedValueOnce(rateLimited());

  const result = await loadRateLimits("claude", "default", true);

  expect(result).toMatchObject({
    status: "error",
    error: "Claude usage request failed (429)",
    session: { usedPercent: 40 },
    updatedAt: 1_000_000,
  });
  expect(getCachedRateLimits("claude")).toBe(result);
});

it("drops the signed-out account's reading and keeps each failure's own reason", async () => {
  fetchClaude.mockResolvedValueOnce(usage(40));
  await loadRateLimits("claude", "account-work");
  fetchClaude.mockResolvedValueOnce(errorRateLimits("claude", "Fake text", null, "signedOut"));
  const signedOut = await loadRateLimits("claude", "account-work", true);
  expect(signedOut).toMatchObject({
    status: "error",
    reason: "signedOut",
    session: null,
  });
  expect(getCachedRateLimits("claude", "account-personal").reason).toBeUndefined();
  // A later unclassified failure never inherits the old cause.
  fetchClaude.mockResolvedValueOnce(rateLimited());
  const later = await loadRateLimits("claude", "account-work", true);
  expect(later.status).toBe("error");
  expect(later.reason).toBeUndefined();
});

it("tries again by itself after a failed read, and stops once it works", async () => {
  fetchClaude.mockResolvedValueOnce(rateLimited());
  await loadRateLimits("claude");
  expect(getCachedRateLimits("claude").status).toBe("error");

  fetchClaude.mockResolvedValueOnce(usage(12));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(getCachedRateLimits("claude")).toMatchObject({
    status: "ok",
    session: { usedPercent: 12 },
  });

  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(2);
});

it("honors Claude retry backoff when the foreground poll comes due", async () => {
  fetchClaude
    .mockResolvedValueOnce(rateLimited())
    .mockResolvedValueOnce(rateLimited())
    .mockResolvedValueOnce(usage(12));
  await loadRateLimits("claude");
  await vi.advanceTimersByTimeAsync(120_000);

  const polled = await loadPolledRateLimits("claude", "default", () => true);

  expect(polled.status).toBe("error");
  expect(fetchClaude).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(getCachedRateLimits("claude")).toMatchObject({
    status: "ok",
    session: { usedPercent: 12 },
  });
  expect(fetchClaude).toHaveBeenCalledTimes(3);
});

it("allows a manual Claude refresh while an automatic retry is scheduled", async () => {
  fetchClaude.mockResolvedValueOnce(rateLimited()).mockResolvedValueOnce(usage(20));
  await loadRateLimits("claude");

  const refreshed = await loadRateLimits("claude", "default", true, () => true, true);

  expect(refreshed).toMatchObject({ status: "ok", session: { usedPercent: 20 } });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(2);
});

it("checks back soon while a Claude token awaits renewal by the CLI", async () => {
  const pendingRenewal = () => ({
    ...errorRateLimits("claude", "Claude usage will update when this account is used again"),
    renewalPending: true,
  });
  fetchClaude.mockResolvedValueOnce(pendingRenewal()).mockResolvedValueOnce(pendingRenewal());
  await loadRateLimits("claude");

  await vi.advanceTimersByTimeAsync(15_000);
  expect(fetchClaude).toHaveBeenCalledTimes(2);

  fetchClaude.mockResolvedValueOnce(usage(30));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(getCachedRateLimits("claude")).toMatchObject({
    status: "ok",
    session: { usedPercent: 30 },
  });
});

it("stops quick renewal checks after a bounded number and falls back to the network backoff", async () => {
  fetchClaude.mockImplementation(async () => ({
    ...errorRateLimits("claude", "Claude usage will update when this account is used again"),
    renewalPending: true,
  }));
  await loadRateLimits("claude");

  await vi.advanceTimersByTimeAsync(15_000 * 10);
  expect(fetchClaude).toHaveBeenCalledTimes(11);

  await vi.advanceTimersByTimeAsync(15_000);
  expect(fetchClaude).toHaveBeenCalledTimes(11);

  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(12);
});

it("pauses renewal checks while the window is hidden and resumes on focus", async () => {
  try {
    fetchClaude.mockResolvedValueOnce({
      ...errorRateLimits("claude", "Claude usage will update when this account is used again"),
      renewalPending: true,
    });
    focusManager.setFocused(true);
    await loadRateLimits("claude", "default", false, () => focusManager.isFocused(), true);

    focusManager.setFocused(false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchClaude).toHaveBeenCalledTimes(1);

    fetchClaude.mockResolvedValueOnce(usage(30));
    focusManager.setFocused(true);
    expect(fetchClaude).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(getCachedRateLimits("claude")).toMatchObject({
      status: "ok",
      session: { usedPercent: 30 },
    });
  } finally {
    focusManager.setFocused(undefined);
  }
});

it("shares a recent read instead of asking the provider again", async () => {
  fetchClaude.mockResolvedValue(usage(70));
  await loadRateLimits("claude");

  await loadFreshRateLimits("claude", "default", 60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(1);

  vi.setSystemTime(1_000_000 + 61_000);
  await loadFreshRateLimits("claude", "default", 60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(2);
});

it.each(["grok", "antigravity"] as const)(
  "shares the sidebar's %s request and reading with Limits",
  async (provider) => {
    hostQuota.read.mockClear();
    const visible = () => true;
    let complete!: (reading: ProviderRateLimits) => void;
    hostQuota.read.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const sidebar = loadPolledRateLimits(provider, "default", visible);
    const limits = loadPolledRateLimits(provider, "default", visible);
    expect(limits).toBe(sidebar);
    const preview = { ...usage(23), provider, status: "fetching" as const };
    hostQuota.read.mock.calls[0][4]?.(preview);
    expect(getCachedRateLimits(provider)).toEqual(preview);
    const reading = { ...usage(45), provider };
    complete(reading);
    await sidebar;
    expect(getCachedRateLimits(provider)).toEqual(reading);
    expect(await loadPolledRateLimits(provider, "default", visible)).toBe(
      getCachedRateLimits(provider),
    );
    expect(hostQuota.read).toHaveBeenCalledTimes(1);
    expect(hostQuota.read).toHaveBeenLastCalledWith(
      provider,
      "default",
      "read",
      QUOTA_POLL_MS[provider],
      expect.any(Function),
    );

    vi.setSystemTime(Date.now() + QUOTA_POLL_MS[provider]);
    hostQuota.read.mockResolvedValueOnce({ ...reading, updatedAt: Date.now() });
    await loadPolledRateLimits(provider, "default", visible);
    expect(hostQuota.read).toHaveBeenCalledTimes(2);
    expect(hostQuota.read).toHaveBeenLastCalledWith(
      provider,
      "default",
      "read",
      QUOTA_POLL_MS[provider],
      undefined,
    );
  },
);

it("shares pending reads and does not bypass quota backoff for an automatic freshness check", async () => {
  let finish!: (value: ProviderRateLimits) => void;
  fetchClaude.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fetchClaude.mockResolvedValue(rateLimited());
  const initial = loadRateLimits("claude");
  const concurrent = loadFreshRateLimits("claude", "default", 60_000);
  finish(rateLimited());
  await Promise.all([initial, concurrent]);

  expect(await loadFreshRateLimits("claude", "default", 60_000)).toMatchObject({
    status: "error",
  });
  expect(fetchClaude).toHaveBeenCalledTimes(1);
});

it("pauses automatic polling for an exhausted account until its reset time passes, while manual refresh still runs", async () => {
  const resetAt = Date.now() + 2 * 60 * 60_000;
  fetchClaude.mockResolvedValue({
    ...idleRateLimits("claude"),
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: resetAt },
    updatedAt: Date.now(),
    status: "ok",
  });
  await loadRateLimits("claude", "default");
  expect(fetchClaude).toHaveBeenCalledTimes(1);

  // Advance well past normal poll TTL while still before reset: automatic polls are skipped.
  vi.setSystemTime(Date.now() + QUOTA_POLL_MS.claude * 4);
  await loadPolledRateLimits("claude", "default", () => true);
  await loadFreshRateLimits("claude", "default", 60_000);
  expect(fetchClaude).toHaveBeenCalledTimes(1);

  // Explicit force refresh still queries the provider.
  await loadRateLimits("claude", "default", true);
  expect(fetchClaude).toHaveBeenCalledTimes(2);

  // Once the reset time passes, automatic polling resumes.
  vi.setSystemTime(resetAt + 1_000);
  await loadPolledRateLimits("claude", "default", () => true);
  expect(fetchClaude).toHaveBeenCalledTimes(3);
});
