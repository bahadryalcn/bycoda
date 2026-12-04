// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setNativePollingWindow } from "../../../shared/lib/foregroundPolling";

const host = vi.hoisted(() => ({
  rows: new Map<string, { summary: { status?: string; needsInput?: boolean } }>(),
  listeners: new Set<() => void>(),
  refresh: vi.fn(async () => undefined),
}));
vi.mock("../../connections/public/localHost", () => ({
  localHostRevision: () => 7,
  localHostSessionRows: () => host.rows,
  refreshLocalHostSessions: host.refresh,
  subscribeLocalHost: (listener: () => void) => {
    host.listeners.add(listener);
    return () => host.listeners.delete(listener);
  },
  whenLocalHostIndexed: async () => undefined,
}));
vi.mock("./sessionStore", () => ({ hostRowSummary: (row: { summary: unknown }) => row.summary }));

import { sessionListRevision, watchSessionListFeed } from "./sessionListFeed";

const indexChanged = () => {
  for (const listener of host.listeners) listener();
};
const rereads = () => host.refresh.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  setNativePollingWindow({ shown: true, focused: true });
  host.rows.clear();
  host.refresh.mockReset();
  host.refresh.mockResolvedValue(undefined);
});
afterEach(() => {
  setNativePollingWindow(undefined);
  vi.useRealTimers();
});

it("re-reads the Host only while someone watches and the window is shown", async () => {
  await vi.advanceTimersByTimeAsync(10_000);
  expect(rereads()).toBe(0);
  const told = vi.fn();
  const stop = watchSessionListFeed(told);
  // Opening the list re-reads at once: nothing kept the copy fresh while nobody watched.
  await vi.advanceTimersByTimeAsync(0);
  expect(rereads()).toBe(1);
  expect(told).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(rereads()).toBe(3);
  expect(told).toHaveBeenCalledTimes(3);
  setNativePollingWindow({ shown: false, focused: false });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(rereads()).toBe(3);
  setNativePollingWindow({ shown: true, focused: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(rereads()).toBe(4);
  stop();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(rereads()).toBe(4);
  expect(host.listeners.size).toBe(0);
});

it("shares one re-read among watchers and tells each when this window's copy changes", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = watchSessionListFeed(first);
  const stopSecond = watchSessionListFeed(second);
  await vi.advanceTimersByTimeAsync(0);
  expect(rereads()).toBe(1);
  first.mockClear();
  second.mockClear();
  indexChanged();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  expect(sessionListRevision()).toBe(7);
  stopFirst();
  indexChanged();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(rereads()).toBe(2);
  stopSecond();
});

it("keeps a failed re-read quiet and absorbs ticks while one is still running", async () => {
  const told = vi.fn();
  host.refresh.mockRejectedValueOnce(new Error("Host is restarting"));
  const stop = watchSessionListFeed(told);
  await vi.advanceTimersByTimeAsync(0);
  expect(told).not.toHaveBeenCalled();
  let finish!: () => void;
  host.refresh.mockImplementationOnce(
    () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(rereads()).toBe(2);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(told).toHaveBeenCalledTimes(1);
  stop();
});

it("slows down once the user has been away, unless a conversation is working or asking", async () => {
  const stop = watchSessionListFeed(() => undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  const idle = rereads();
  await vi.advanceTimersByTimeAsync(16_000);
  expect(rereads() - idle).toBe(2);
  host.rows.set("busy", { summary: { status: "running" } });
  indexChanged();
  const working = rereads();
  await vi.advanceTimersByTimeAsync(8_000);
  expect(rereads() - working).toBe(4);
  host.rows.set("busy", { summary: { status: "idle", needsInput: true } });
  indexChanged();
  await vi.advanceTimersByTimeAsync(8_000);
  expect(rereads() - working).toBe(8);
  host.rows.clear();
  indexChanged();
  const quiet = rereads();
  await vi.advanceTimersByTimeAsync(16_000);
  expect(rereads() - quiet).toBe(2);
  stop();
});
