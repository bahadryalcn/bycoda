// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RemoteMachine } from "../../connections/public/protocol";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  host: vi.fn(),
}));
vi.mock("../../connections/public/connections", () => ({ remoteRequest: mocks.request }));
vi.mock("./hostAccountQuota", () => ({ localHostWith: mocks.host }));

type History = typeof import("./rateLimitHistory");
let history: History;
const key = "bycoda.quotaHistory.v1";
const machine = { id: "local", environmentId: "env" } as RemoteMachine;
const row = (account: string, at: number, used = 20) => ({
  account,
  at,
  kind: "session",
  used,
  minutes: 300,
  resetsAt: null,
});

beforeEach(async () => {
  localStorage.clear();
  mocks.request.mockReset();
  mocks.host.mockReset();
  vi.resetModules();
  history = await import("./rateLimitHistory");
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const seen: Array<{ state: string; count: number }> = [];
  function Probe() {
    const value = history.useRateLimitHistory();
    seen.push({ state: value.state, count: value.samples.length });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client }, createElement(Probe))),
  );
  return { seen, unmount: () => act(async () => root.unmount()) };
}

it("reads valid legacy rows, rounds times, and drops expired or malformed ones", () => {
  const now = Date.now();
  const raw = JSON.stringify([
    row("claude:a", now - 10.4),
    row("claude:a", now - 91 * 86_400_000),
    { ...row("claude:a", now), used: 140 },
    null,
  ]);
  expect(history.parseLegacyQuotaSamples(raw, now - 90 * 86_400_000)).toEqual([
    row("claude:a", Math.round(now - 10.4)),
  ]);
  expect(history.parseLegacyQuotaSamples("{not json", 0)).toEqual([]);
});

it("hands the stored history to the Host and removes the keys only after it accepted them", async () => {
  const now = Date.now();
  localStorage.setItem(key, JSON.stringify([row("claude:a", now - 2_000)]));
  localStorage.setItem(`${key}.segment.w1`, JSON.stringify([row("codex:b", now - 1_000)]));
  localStorage.setItem("bycoda.other", "kept");
  mocks.request.mockRejectedValueOnce(new Error("Host offline"));
  await expect(history.importLegacyQuotaHistory(machine)).rejects.toThrow("Host offline");
  expect(localStorage.getItem(key)).not.toBeNull();
  mocks.request.mockResolvedValueOnce({ imported: 2 });
  await history.importLegacyQuotaHistory(machine);
  expect(mocks.request).toHaveBeenLastCalledWith(
    "local",
    "usage.quotaHistory.import",
    { samples: [row("claude:a", now - 2_000), row("codex:b", now - 1_000)] },
    false,
    false,
    "env",
  );
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(`${key}.segment.w1`)).toBeNull();
  expect(localStorage.getItem("bycoda.other")).toBe("kept");
});

it("hands over once at startup, waits for a capable Host, and splits large histories", async () => {
  const now = Date.now();
  localStorage.setItem(
    key,
    JSON.stringify(
      Array.from({ length: 12_000 }, (_, index) => row("claude:a", now - 20_000 + index)),
    ),
  );
  mocks.host.mockResolvedValueOnce(undefined);
  await history.handOverLegacyQuotaHistory();
  expect(mocks.request).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).not.toBeNull();
  mocks.host.mockResolvedValue(machine);
  mocks.request.mockResolvedValue({ imported: 5_000 });
  await history.handOverLegacyQuotaHistory();
  expect(mocks.request.mock.calls.map(([, , params]) => params.samples.length)).toEqual([
    5_000, 5_000, 2_000,
  ]);
  expect(localStorage.getItem(key)).toBeNull();
  await history.handOverLegacyQuotaHistory();
  expect(mocks.request).toHaveBeenCalledTimes(3);
});

it("keeps a key another window rewrote while the import was in flight", async () => {
  localStorage.setItem(key, JSON.stringify([row("claude:a", Date.now() - 1_000)]));
  mocks.request.mockImplementationOnce(async () => {
    localStorage.setItem(key, JSON.stringify([row("claude:a", Date.now())]));
    return { imported: 1 };
  });
  await history.importLegacyQuotaHistory(machine);
  expect(localStorage.getItem(key)).not.toBeNull();
});

it("shows the Host's history and reports a Host without it as unavailable, not empty", async () => {
  mocks.host.mockResolvedValueOnce(undefined);
  const missing = await mount();
  await vi.waitFor(() => expect(missing.seen.at(-1)).toEqual({ state: "unavailable", count: 0 }));
  await missing.unmount();

  mocks.host.mockResolvedValue(machine);
  mocks.request.mockResolvedValue({
    environmentId: "env",
    samples: [row("claude:a", Date.now() - 1_000)],
    truncated: false,
  });
  const ready = await mount();
  expect(ready.seen[0]).toEqual({ state: "loading", count: 0 });
  await vi.waitFor(() => expect(ready.seen.at(-1)).toEqual({ state: "ready", count: 1 }));
  expect(mocks.request).toHaveBeenCalledWith(
    "local",
    "usage.quotaHistory.read",
    { sinceMs: expect.any(Number) },
    false,
    false,
    "env",
  );
  await ready.unmount();
});

it("reports a failed read as an error", async () => {
  mocks.host.mockResolvedValue(machine);
  mocks.request.mockRejectedValue(new Error("Host failed"));
  const failed = await mount();
  // The hook retries once (about a second) before it reports the failure.
  await vi.waitFor(() => expect(failed.seen.at(-1)).toEqual({ state: "error", count: 0 }), {
    timeout: 5_000,
  });
  await failed.unmount();
});
