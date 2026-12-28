// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setNativePollingWindow } from "../../../shared/lib/foregroundPolling";

const host = vi.hoisted(() => ({
  rows: new Map<string, { summary: Record<string, unknown> }>(),
  revision: 7,
  incomplete: false,
  listeners: new Set<() => void>(),
  refresh: vi.fn(async () => undefined),
}));
vi.mock("../../connections/public/localHost", () => ({
  localHostIncomplete: () => host.incomplete,
  localHostRevision: () => host.revision,
  localHostSessionRows: () => host.rows,
  refreshLocalHostSessions: host.refresh,
  subscribeLocalHost: (listener: () => void) => {
    host.listeners.add(listener);
    return () => host.listeners.delete(listener);
  },
  whenLocalHostIndexed: async () => undefined,
}));
const summaryOf = vi.hoisted(() => vi.fn((row: { summary: unknown }) => row.summary));
vi.mock("./sessionStore", async (original) => ({
  ...(await original<typeof import("./sessionStore")>()),
  hostRowSummary: summaryOf,
}));

import {
  countSessions,
  listSessionPage,
  sessionListRevision,
  watchSessionListFeed,
} from "./sessionListFeed";
import { SessionCatalog, type CatalogSnapshot } from "./sessionCatalog";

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

it("builds and sorts the row summaries once per Host revision for every page and count", async () => {
  host.rows.clear();
  host.revision = 100;
  for (const [id, at] of [
    ["a", 10],
    ["b", 30],
    ["c", 20],
  ] as const)
    host.rows.set(id, { summary: { id, cwd: "/p", updatedAt: at, title: id } });
  summaryOf.mockClear();
  const query = { pinned: false };
  const first = await listSessionPage({ ...query, limit: 2 }, null);
  expect(first.rows.map((row) => row.id)).toEqual(["b", "c"]);
  const second = await listSessionPage({ ...query, limit: 2 }, first.nextCursor);
  expect(second.rows.map((row) => row.id)).toEqual(["a"]);
  expect((await countSessions(query)).total).toBe(3);
  expect(summaryOf).toHaveBeenCalledTimes(3);
  host.revision = 101;
  await listSessionPage(query, null);
  expect(summaryOf).toHaveBeenCalledTimes(6);
  host.revision = 7;
});

it("gives no exact totals while the Host could not list every project", async () => {
  host.revision = 300;
  host.rows.set("a", { summary: { id: "a", cwd: "/p", updatedAt: 1, title: "a" } });
  let last: CatalogSnapshot | undefined;
  const catalog = new SessionCatalog(
    { onChange: (snapshot) => (last = snapshot), onError: () => {} },
    {},
    [],
    "",
  );
  const groups = () => last?.groups.map(({ cwd, count }) => ({ cwd, count }));
  host.incomplete = true;
  catalog.start();
  try {
    await vi.advanceTimersByTimeAsync(3_000);
    // The project is known, but zero tells the lists to count the rows they loaded.
    expect(groups()).toEqual([{ cwd: "/p", count: 0 }]);
    host.incomplete = false;
    host.revision = 301;
    indexChanged();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(groups()).toEqual([{ cwd: "/p", count: 1 }]);
  } finally {
    catalog.stop();
    host.incomplete = false;
    host.revision = 7;
  }
});

it("leaves out what a crew runs for itself unless the owner pinned it", async () => {
  host.revision = 200;
  const row = { cwd: "/p", updatedAt: 1, title: "" };
  host.rows.set("chat", { summary: { ...row, id: "chat" } });
  host.rows.set("crew", { summary: { ...row, id: "crew", crewRunId: "run" } });
  host.rows.set("kept", { summary: { ...row, id: "kept", crewRunId: "run", pinned: true } });
  const ids = async (pinned: boolean) =>
    (await listSessionPage({ pinned }, null)).rows.map((item) => item.id);
  expect(await ids(false)).toEqual(["chat"]);
  expect(await ids(true)).toEqual(["kept"]);
  host.revision = 7;
});
