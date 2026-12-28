import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDomainRefusalError, type HostDomainContext } from "../context";
import { createSessionLifecycleService, type SessionActivity } from "./lifecycle-service";
import { normalizeLifecycleRecord, SessionLifecycleStore } from "../../sessions/lifecycle-store";

const DAY = 86_400_000;
const NOW = 100 * DAY;

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const context: HostDomainContext = { authorized: async () => true };

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "lifecycle-"));
  dirs.push(dir);
  const state = {
    exists: true,
    running: false,
    queued: 0,
    lastActivityAt: undefined as number | undefined,
    rows: [] as SessionActivity[],
  };
  const ports = {
    runState: vi.fn(async () => ({
      exists: state.exists,
      running: state.running,
      queued: state.queued,
      ...(state.lastActivityAt !== undefined ? { lastActivityAt: state.lastActivityAt } : {}),
    })),
    activity: vi.fn(async () => state.rows),
    archive: vi.fn(async (_sessionId: string) => undefined),
    now: () => NOW,
  };
  let now = NOW;
  ports.now = () => now;
  const make = () => createSessionLifecycleService(new SessionLifecycleStore(dir), ports);
  const at = (time: number) => {
    now = time;
  };
  return { state, ports, make, at, service: make() };
}

const idle = (sessionId: string, daysAgo: number, extra: Partial<SessionActivity> = {}) => ({
  sessionId,
  lastActivityAt: NOW - daysAgo * DAY,
  pinned: false,
  archived: false,
  running: false,
  needsInput: false,
  ...extra,
});

it("settles an idle session at once and lists it", async () => {
  const { service } = await fixture();
  expect(await service.settle("s", context)).toMatchObject({
    state: "settled",
    settledAt: NOW,
    settledBy: "owner",
  });
  expect((await service.list()).map((record) => record.sessionId)).toEqual(["s"]);
});

it("settling a running session waits for the turn and never stops it", async () => {
  const { service, state } = await fixture();
  state.running = true;
  expect((await service.settle("s", context)).state).toBe("settling");
  expect((await service.turnEnded("s")).state).toBe("settling");
  state.running = false;
  expect((await service.turnEnded("s")).state).toBe("settled");
});

it("a failed turn or a queued follow-up leaves a pending settle active", async () => {
  const { service, state } = await fixture();
  state.running = true;
  await service.settle("a", context);
  await service.settle("b", context);
  state.running = false;
  expect((await service.turnEnded("a", { error: "boom" })).state).toBe("active");
  state.queued = 1;
  expect((await service.turnEnded("b")).state).toBe("active");
});

it("a new message wakes a settled session and clears an un-settle hold", async () => {
  const { service } = await fixture();
  await service.settle("s", context);
  expect((await service.wake("s")).state).toBe("active");
  expect(await service.list()).toEqual([]);
  expect((await service.unsettle("s", context)).keepActive).toBe(true);
  expect((await service.wake("s")).keepActive).toBeUndefined();
});

it("a pending settle survives a Host restart and applies on recovery", async () => {
  const { service, state, make } = await fixture();
  state.running = true;
  await service.settle("s", context);
  state.running = false;
  const restarted = make();
  expect(await restarted.recover()).toBe(1);
  expect((await restarted.get("s")).state).toBe("settled");
});

it("never settles an idle session on its own until the owner turns it on", async () => {
  const { service, state } = await fixture();
  state.rows = [idle("old", 400)];
  expect(await service.autoSettleSettings()).toEqual({ afterDays: null, archiveAfterDays: null });
  expect(await service.autoSettle()).toBe(0);
  expect(await service.list()).toEqual([]);
});

it("auto-settles only idle sessions past the window", async () => {
  const { service, state } = await fixture();
  await service.configure({ afterDays: 3 }, context);
  state.rows = [
    idle("old", 4),
    idle("recent", 1),
    idle("pinned", 9, { pinned: true }),
    idle("archived", 9, { archived: true }),
    idle("running", 9, { running: true }),
    idle("asking", 9, { needsInput: true }),
    idle("held", 9),
  ];
  await service.unsettle("held", context);
  expect(await service.autoSettle()).toBe(1);
  expect(await service.list()).toMatchObject([{ sessionId: "old", settledBy: "auto" }]);
});

it("auto-settle persists in batches and re-reads each row when its batch lands", async () => {
  const { service, state } = await fixture();
  const writes = vi.spyOn(SessionLifecycleStore.prototype, "updateMany");
  const single = vi.spyOn(SessionLifecycleStore.prototype, "update");
  try {
    await service.configure({ afterDays: 3 }, context);
    state.rows = Array.from({ length: 250 }, (_, index) => idle(`s${index}`, 9));
    // An un-settle that lands first keeps its session active, as the per-session write did.
    await service.unsettle("s7", context);
    writes.mockClear();
    single.mockClear();
    expect(await service.autoSettle()).toBe(249);
    expect(writes).toHaveBeenCalledTimes(3);
    expect(single).not.toHaveBeenCalled();
    const records = await service.list();
    expect(records).toHaveLength(249);
    expect(records.every((record) => record.settledBy === "auto")).toBe(true);
    expect(await service.autoSettle()).toBe(0);
  } finally {
    writes.mockRestore();
    single.mockRestore();
  }
});

it("a concurrent un-settle between the checks and the batch write wins", async () => {
  const { service, state, ports } = await fixture();
  await service.configure({ afterDays: 3 }, context);
  state.rows = [idle("a", 9), idle("b", 9)];
  (ports.runState as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => {
    if (sessionId === "b") await service.unsettle("a", context);
    return { exists: true, running: false, queued: 0 };
  });
  expect(await service.autoSettle()).toBe(1);
  expect((await service.list()).map((record) => record.sessionId)).toEqual(["b"]);
});

it("auto-settle skips queued sessions and can be turned off", async () => {
  const { service, state } = await fixture();
  await service.configure({ afterDays: 3 }, context);
  state.rows = [idle("s", 9)];
  state.queued = 2;
  expect(await service.autoSettle()).toBe(0);
  state.queued = 0;
  expect(await service.configure({ afterDays: null }, context)).toEqual({
    afterDays: null,
    archiveAfterDays: null,
  });
  expect(await service.autoSettle()).toBe(0);
  await service.configure({ afterDays: 7 }, context);
  expect(await service.autoSettle()).toBe(1);
});

it("rejects an unknown session and an unauthorized caller", async () => {
  const { service, state } = await fixture();
  const denied = { authorized: async () => false };
  await expect(service.settle("s", denied)).rejects.toThrow(/revoked/);
  await expect(service.unsettle("s", denied)).rejects.toThrow(/revoked/);
  await expect(service.configure({ afterDays: 1 }, denied)).rejects.toThrow(/revoked/);
  state.exists = false;
  await expect(service.settle("s", context)).rejects.toThrow(/not found/);
});

it("never touches pin or tasks, and archives only through opt-in automatic archiving", async () => {
  const { ports, service, state } = await fixture();
  expect(Object.keys(ports).some((key) => /pin|task/i.test(key))).toBe(false);
  state.rows = [idle("s", 400)];
  await service.settle("s", context);
  await service.autoSettle();
  expect(await service.autoArchive()).toBe(0);
  expect(ports.archive).not.toHaveBeenCalled();
});

it("a settings change without an archive window keeps the saved one", async () => {
  const { service } = await fixture();
  await service.configure({ afterDays: 3, archiveAfterDays: 14 }, context);
  expect(await service.configure({ afterDays: 7 }, context)).toEqual({
    afterDays: 7,
    archiveAfterDays: 14,
  });
  expect(await service.configure({ afterDays: 7, archiveAfterDays: null }, context)).toEqual({
    afterDays: 7,
    archiveAfterDays: null,
  });
  await expect(
    service.configure({ afterDays: 1, archiveAfterDays: 7 }, { authorized: async () => false }),
  ).rejects.toThrow(/revoked/);
});

it("concurrent settings changes each keep the window they did not name", async () => {
  const { service } = await fixture();
  await service.configure({ afterDays: 3, archiveAfterDays: 14 }, context);
  const [archive, settle] = await Promise.all([
    service.configure({ archiveAfterDays: 30 }, context),
    service.configure({ afterDays: 7 }, context),
  ]);
  expect(archive.archiveAfterDays).toBe(30);
  expect(settle.afterDays).toBe(7);
  expect(await service.autoSettleSettings()).toEqual({ afterDays: 7, archiveAfterDays: 30 });
});

it("auto-archives only sessions settled past the archive window", async () => {
  const { service, state, ports, at } = await fixture();
  state.rows = [
    idle("old", 40),
    idle("fresh", 40),
    idle("active", 40),
    idle("pinned", 40, { pinned: true }),
    idle("running", 40, { running: true }),
    idle("woken", 1),
  ];
  at(NOW - 20 * DAY);
  for (const id of ["old", "pinned", "running", "woken"]) await service.settle(id, context);
  at(NOW - 2 * DAY);
  await service.settle("fresh", context);
  at(NOW);
  await service.configure({ afterDays: null, archiveAfterDays: 14 }, context);
  expect(await service.autoArchive()).toBe(1);
  expect(ports.archive.mock.calls).toEqual([["old"]]);
});

it("auto-archive skips a chat that started working after the idle check and continues", async () => {
  const { service, state, ports, at } = await fixture();
  state.rows = [idle("busy", 40), idle("idle", 40)];
  at(NOW - 30 * DAY);
  for (const row of state.rows) await service.settle(row.sessionId, context);
  at(NOW);
  await service.configure({ archiveAfterDays: 7 }, context);
  ports.archive.mockRejectedValueOnce(
    new HostDomainRefusalError("COMMAND_BUSY", "conflict", false, "Still running"),
  );
  expect(await service.autoArchive()).toBe(1);
  expect(ports.archive.mock.calls).toEqual([["busy"], ["idle"]]);
  ports.archive.mockRejectedValueOnce(new Error("Storage failed"));
  await expect(service.autoArchive()).rejects.toThrow("Storage failed");
});

it("auto-archive skips queued and already archived sessions and can be turned off", async () => {
  const { service, state, ports, at } = await fixture();
  state.rows = [idle("s", 40), idle("done", 40, { archived: true })];
  at(NOW - 30 * DAY);
  await service.settle("s", context);
  await service.settle("done", context);
  at(NOW);
  await service.configure({ afterDays: null, archiveAfterDays: 7 }, context);
  state.queued = 1;
  expect(await service.autoArchive()).toBe(0);
  state.queued = 0;
  await service.configure({ afterDays: null, archiveAfterDays: null }, context);
  expect(await service.autoArchive()).toBe(0);
  expect(ports.archive).not.toHaveBeenCalled();
});

it("migrates rows from the close model and defaults participants", () => {
  expect(normalizeLifecycleRecord("s", { state: "closed", closedAt: 5 }, null)).toEqual({
    sessionId: "s",
    participants: [{ userId: null, role: "owner" }],
    state: "settled",
    settledAt: 5,
    settledBy: "owner",
  });
  expect(
    normalizeLifecycleRecord("s", { state: "closing", closing: { requestedAt: 7 } }),
  ).toMatchObject({ state: "settling", settleRequestedAt: 7 });
  expect(normalizeLifecycleRecord("s", { state: "closing" }).state).toBe("active");
  expect(normalizeLifecycleRecord("s", { state: "open", reopenedAt: 3 }).state).toBe("active");
  expect(normalizeLifecycleRecord("s", {}, "user_1").participants).toEqual([
    { userId: "user_1", role: "owner" },
  ]);
});

it("re-settles a stale settled record when activity landed after its previous settle", async () => {
  const { service, state, at } = await fixture();
  at(NOW - 10 * DAY);
  await service.settle("s", context);
  const previous = await service.get("s");
  expect(previous.settledAt).toBe(NOW - 10 * DAY);

  // Newer activity landed after the old settle (without a wake).
  at(NOW);
  (state as { lastActivityAt?: number }).lastActivityAt = NOW - 5 * DAY;
  const refreshed = await service.settle("s", context);
  expect(refreshed).toMatchObject({
    state: "settled",
    settledAt: NOW,
    settledBy: "owner",
  });
});

it("auto-settle re-settles idle sessions whose activity superseded an older settle", async () => {
  const { service, state, at } = await fixture();
  at(NOW - 20 * DAY);
  await service.settle("stale", context);
  at(NOW);
  await service.configure({ afterDays: 3 }, context);
  state.rows = [idle("stale", 10)];
  expect(await service.autoSettle()).toBe(1);
  expect(await service.get("stale")).toMatchObject({
    state: "settled",
    settledAt: NOW,
    settledBy: "auto",
  });
});

it("recover wakes stale settled records superseded by newer activity", async () => {
  const { service, state, make, at } = await fixture();
  at(NOW - 10 * DAY);
  await service.settle("stale", context);
  await service.settle("quiet", context);
  at(NOW);
  state.rows = [idle("stale", 1), idle("quiet", 15)];
  const restarted = make();
  await restarted.recover();
  expect((await restarted.get("stale")).state).toBe("active");
  expect((await restarted.get("quiet")).state).toBe("settled");
});
