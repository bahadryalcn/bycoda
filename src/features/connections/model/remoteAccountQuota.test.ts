import { afterEach, describe, expect, it, vi } from "vitest";

const remoteRequestMock = vi.fn();

vi.mock("./connections", () => ({
  remoteRequest: (...args: unknown[]) => remoteRequestMock(...args),
}));

import {
  remoteHostAccountUsage,
  remoteLimitsReportToUsage,
  resetRemoteAccountQuotaCacheForTests,
} from "./remoteAccountQuota";

afterEach(() => {
  vi.useRealTimers();
  remoteRequestMock.mockReset();
  resetRemoteAccountQuotaCacheForTests();
});

describe("remoteAccountQuota", () => {
  it("maps account-wide windows from usage.limits.read and ignores model-specific cards", () => {
    const resetAt = Date.UTC(2026, 11, 20, 12, 0);
    const usage = remoteLimitsReportToUsage({
      sampledAt: 1000,
      providers: [
        {
          provider: "codex",
          accounts: [{ id: "default", status: "ok", error: null, observedAt: 1200 }],
          cards: [
            {
              kind: "session",
              model: null,
              accounts: [
                {
                  id: "default",
                  reading: { usedPercent: 100, windowMinutes: 300, resetsAt: resetAt },
                },
              ],
            },
            {
              kind: "weekly",
              model: "GPT-5-Codex",
              accounts: [
                {
                  id: "default",
                  reading: { usedPercent: 99, windowMinutes: 10080, resetsAt: resetAt },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(usage["codex:default"]).toMatchObject({
      provider: "codex",
      status: "ok",
      updatedAt: 1200,
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: resetAt },
    });
    expect(usage["codex:default"]?.weekly).toBeNull();
  });

  it("pauses automatic polling while exhausted until reset, and refreshes immediately on force", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 18, 10, 0);
    vi.setSystemTime(start);
    const resetAt = start + 2 * 60 * 60 * 1000;
    remoteRequestMock.mockResolvedValue({
      sampledAt: start,
      providers: [
        {
          provider: "codex",
          accounts: [{ id: "default", status: "ok", error: null }],
          cards: [
            {
              kind: "session",
              model: null,
              accounts: [
                {
                  id: "default",
                  reading: { usedPercent: 100, windowMinutes: 300, resetsAt: resetAt },
                },
              ],
            },
          ],
        },
      ],
    });

    const handle = remoteHostAccountUsage("machine-1", "env-1");
    await handle.load();
    expect(remoteRequestMock).toHaveBeenCalledTimes(1);
    expect(handle.snapshot()["codex:default"]?.session?.usedPercent).toBe(100);

    // Advance past 2-minute TTL, still before reset: automatic load is skipped.
    vi.setSystemTime(start + 30 * 60 * 1000);
    await handle.load();
    expect(remoteRequestMock).toHaveBeenCalledTimes(1);

    // Explicit manual refresh forces a fresh call with { refresh: true }.
    await handle.load(true);
    expect(remoteRequestMock).toHaveBeenCalledTimes(2);
    expect(remoteRequestMock).toHaveBeenLastCalledWith(
      "machine-1",
      "usage.limits.read",
      { refresh: true },
      false,
      false,
      "env-1",
    );

    // Once resetAt passes, automatic load resumes.
    vi.setSystemTime(resetAt + 1000);
    await handle.load();
    expect(remoteRequestMock).toHaveBeenCalledTimes(3);
  });
});
