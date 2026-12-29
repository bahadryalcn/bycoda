import { afterEach, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HostStore } from "../store";
import { HostEngine, type ManagedTurnHistoryAdapter } from "../engine";
import { HostTasks } from "../tasks/tasks";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  assertShellOwnershipAvailable,
  hasShellPhysicalOwner,
  reconcileShellOwnership,
  reserveShellOwnership,
} from "./shell-ownership";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});
async function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "shell-ownership-"));
  const database = join(cwd, "host.db");
  const store = new HostStore(database);
  await store.ready;
  cleanup.push(async () => {
    await store.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  return { cwd, database, store };
}
it("retains exact original operation and PID evidence after failed termination and rejects replacement", async () => {
  const { store, cwd } = await fixture();
  const original = await reserveShellOwnership(
    store,
    cwd,
    "task",
    "task-one",
    "long command",
    "activity-one",
  );
  await original.observe({ pid: 42, hostPid: 84, spawnObservedAt: 123, helperPid: 43 });
  await original.unknown("taskkill failed");
  await expect(original.complete()).rejects.toThrow("remains unverified");
  await expect(reserveShellOwnership(store, cwd, "task", "task-two", "retry")).rejects.toThrow(
    original.id,
  );
  expect(await hasShellPhysicalOwner(store, "task", "task-one")).toBe(true);
  const rows = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .all(`shell-physical-owner.v1:${original.id}`);
  expect(JSON.parse(String(rows[0].value))).toMatchObject({
    id: original.id,
    ownerId: "task-one",
    command: "long command",
    workspaceActivityId: "activity-one",
    physicalIdentity: { pid: 42, helperPid: 43, spawnObservedAt: 123 },
    failure: "taskkill failed",
  });
});
it("restart treats an unacknowledged original owner as unknown instead of retiring it", async () => {
  const { store, cwd } = await fixture();
  const original = await reserveShellOwnership(store, cwd, "session", "session-one", "command");
  await original.observe({ pid: 42, hostPid: 84, spawnObservedAt: 123 });
  vi.resetModules();
  const restarted = await import("./shell-ownership");
  await expect(restarted.assertShellOwnershipAvailable(store, cwd)).rejects.toThrow(original.id);
  expect(await restarted.hasShellPhysicalOwner(store, "session", "session-one")).toBe(true);
});
it("verified completion releases only its original receipt", async () => {
  const { store, cwd } = await fixture();
  const original = await reserveShellOwnership(store, cwd, "task", "task-one", "command");
  await original.complete();
  expect(await hasShellPhysicalOwner(store, "task", "task-one")).toBe(false);
  await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
});
it("missing session rows cannot retire their original physical activity and unrelated owners remain independent", async () => {
  const { store, cwd } = await fixture();
  const original = await reserveShellOwnership(
    store,
    cwd,
    "session",
    "deleted-session",
    "original command",
  );
  await original.unknown("taskkill failed");
  expect(
    await store.db.prepare("SELECT id FROM sessions WHERE id=?").get("deleted-session"),
  ).toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "session", "deleted-session")).toBe(true);
  expect(await hasShellPhysicalOwner(store, "session", "unrelated-session")).toBe(false);
  await expect(
    assertShellOwnershipAvailable(store, join(cwd, "unrelated-workspace")),
  ).resolves.toBeUndefined();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function engineFixture() {
  const { store, cwd } = await fixture();
  const engine = new HostEngine(store, {
    codex: {
      send: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      bind: vi.fn(),
      approve: vi.fn(),
      answer: vi.fn(),
    },
  });
  cleanup.push(() => engine.close());
  await engine.ready;
  const project = await store.addProject(cwd, "Fixture");
  const receipt = await engine.command({
    type: "create",
    commandId: "create",
    projectId: project.id,
    workspaceMode: "current",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const value = await store.session(receipt.sessionId);
  const admit = (adapter: ManagedTurnHistoryAdapter) => {
    engine.setManagedTurnHistoryAdapter(adapter);
    return (
      engine as unknown as {
        executionActivity(value: HostSession, kind: "provider"): Promise<unknown>;
      }
    ).executionActivity(value, "provider");
  };
  return { store, cwd, admit };
}
it.each([false, true])(
  "rechecks an authoritative workspace owner after delayed resolution (rewind %s)",
  async (rewind) => {
    const { store, cwd, admit } = await engineFixture();
    const entered = deferred<void>();
    const workspace = deferred<{ workspaceId: string; path: string }>();
    const startActivity = vi.fn(async () => async () => {});
    const pending = admit({
      exactGitRewindEnabled: () => rewind,
      workspaceForSession: () => {
        entered.resolve();
        return workspace.promise;
      },
      assertWritable: vi.fn(async () => {}),
      startActivity,
      history: { begin: vi.fn(), end: vi.fn(), get: vi.fn(), list: vi.fn() },
    });
    await entered.promise;
    const actualCwd = join(cwd, "authoritative-worktree");
    const original = await reserveShellOwnership(store, actualCwd, "task", "original", "command");
    await original.unknown("taskkill failed");
    const rejected = expect(pending).rejects.toThrow(original.id);
    workspace.resolve({ workspaceId: "managed", path: actualCwd });
    await rejected;
    expect(startActivity).not.toHaveBeenCalled();
    expect(await hasShellPhysicalOwner(store, "task", "original")).toBe(true);
  },
);
it("rechecks physical ownership after the final rewind-preference wait", async () => {
  const { store, cwd, admit } = await engineFixture();
  const entered = deferred<void>();
  const preference = deferred<boolean>();
  const actualCwd = join(cwd, "authoritative-worktree");
  let reads = 0;
  const startActivity = vi.fn(async () => async () => {});
  const pending = admit({
    exactGitRewindEnabled: () => {
      if (++reads === 1) return false;
      entered.resolve();
      return preference.promise;
    },
    workspaceForSession: async () => ({ workspaceId: "managed", path: actualCwd }),
    assertWritable: vi.fn(async () => {}),
    startActivity,
    history: { begin: vi.fn(), end: vi.fn(), get: vi.fn(), list: vi.fn() },
  });
  await entered.promise;
  const original = await reserveShellOwnership(store, actualCwd, "task", "original", "command");
  await original.unknown("taskkill failed");
  const rejected = expect(pending).rejects.toThrow(original.id);
  preference.resolve(false);
  await rejected;
  expect(startActivity).not.toHaveBeenCalled();
  expect(await hasShellPhysicalOwner(store, "task", "original")).toBe(true);
});

const canonicalCwd = (cwd: string) =>
  process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);

async function seedEarlierOwner(
  store: HostStore,
  owner: {
    id: string;
    cwd: string;
    kind: "task" | "session";
    ownerId: string;
    command: string;
    instance?: string;
    reservedAt?: number;
    bootId?: string;
    processStartTicks?: string;
    processStartedAt?: string;
    processGroupId?: number;
    failure?: string;
    physicalIdentity?: {
      pid: number;
      hostPid: number;
      spawnObservedAt: number;
      helperPid?: number;
    };
  },
) {
  const row = {
    instance: "previous-host-instance",
    ...owner,
    cwd: canonicalCwd(owner.cwd),
  };
  await store.db
    .prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
    .run(`shell-physical-owner.v1:${row.id}`, JSON.stringify(row));
}

const esrch = () => Object.assign(new Error("no such process"), { code: "ESRCH" });
const eperm = () => Object.assign(new Error("operation not permitted"), { code: "EPERM" });

it("preserves physicalIdentity passed to unknown() even when observe() never committed", async () => {
  const { store, cwd } = await fixture();
  const original = await reserveShellOwnership(store, cwd, "session", "session-timeout", "cmd");
  await original.unknown("Process identity publication timed out", {
    pid: 99999,
    hostPid: process.pid,
    spawnObservedAt: Date.now(),
    helperPid: 99998,
  });
  const row = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${original.id}`);
  expect(JSON.parse(String(row!.value))).toMatchObject({
    id: original.id,
    failure: "Process identity publication timed out",
    physicalIdentity: { pid: 99999, helperPid: 99998 },
  });
});

it("retires an earlier-instance row whose PID is dead (ESRCH), unblocking turns, !commands and task retry/delete", async () => {
  const { store, cwd } = await fixture();
  const project = await store.addProject(cwd, "Reconcile");
  const now = Date.now();
  await seedEarlierOwner(store, {
    id: "stale-session-op",
    cwd,
    kind: "session",
    ownerId: "session-old",
    command: "npm test",
    physicalIdentity: { pid: 555_555, hostPid: 555_554, spawnObservedAt: now },
  });
  await seedEarlierOwner(store, {
    id: "stale-task-op",
    cwd,
    kind: "task",
    ownerId: "task-old",
    command: "pnpm test",
    physicalIdentity: { pid: 555_556, hostPid: 555_554, spawnObservedAt: now },
  });

  await expect(assertShellOwnershipAvailable(store, cwd)).rejects.toThrow("stale-session-op");
  expect(await hasShellPhysicalOwner(store, "task", "task-old")).toBe(true);

  const summary = await reconcileShellOwnership(store, {
    platform: "linux",
    currentPid: 9999,
    bootId: () => "boot-a",
    now: () => now,
    uptimeSeconds: () => 3600,
    readLinuxProcessStat: () => undefined,
    signal: () => {
      throw esrch();
    },
  });
  expect(summary).toEqual({ retired: 2, blocked: 0, kept: 0 });
  await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "session", "session-old")).toBe(false);
  expect(await hasShellPhysicalOwner(store, "task", "task-old")).toBe(false);

  // Confirm a restarted HostEngine and HostTasks can run turns, !commands, retry and delete.
  const send = vi.fn(async () => {});
  const shell = vi.fn(async () => ({ output: "ok", exitCode: 0, timedOut: false }));
  const engine = new HostEngine(
    store,
    {
      codex: {
        send,
        cancel: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        bind: vi.fn(),
        approve: vi.fn(),
        answer: vi.fn(),
      },
    },
    shell,
  );
  cleanup.push(() => engine.close());
  await engine.ready;
  const created = await engine.command({
    type: "create",
    commandId: "create-after-restart",
    projectId: project.id,
    workspaceMode: "current",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  await engine.command({
    type: "shell",
    commandId: "shell-after-restart",
    sessionId: created.sessionId,
    line: "echo ok",
  });
  await vi.waitFor(
    async () =>
      expect(
        (await store.session(created.sessionId)).session.blocks.find((b) => b.shell)?.shell
          ?.running,
      ).not.toBe(true),
    { timeout: 10_000 },
  );
  expect(shell).toHaveBeenCalledOnce();
  await engine.command({
    type: "send",
    commandId: "send-after-restart",
    sessionId: created.sessionId,
    text: "continue",
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 10_000 });

  const tasks = new HostTasks(store, engine);
  cleanup.push(() => tasks.close());
  await tasks.ready;
  await tasks.save({
    id: "task-old",
    title: "Recovered task",
    prompt: "Retry after restart",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    maxRunMinutes: 0,
    isolate: false,
    review: false,
  });
  await store.db
    .prepare("UPDATE tasks SET value=json_set(value,'$.status','blocked') WHERE id=?")
    .run("task-old");
  await tasks.move("task-old", "todo");
  await tasks.delete("task-old", true);
  expect(await tasks.get("task-old")).toBeUndefined();
});

it("retires an earlier-instance row without an observed PID (crash before spawn) on startup", async () => {
  const { store, cwd } = await fixture();
  await seedEarlierOwner(store, {
    id: "pre-spawn-op",
    cwd,
    kind: "session",
    ownerId: "session-pre-spawn",
    command: "git status",
    reservedAt: Date.now(),
  });
  const engine = new HostEngine(store, {});
  cleanup.push(() => engine.close());
  await engine.ready;
  await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "session", "session-pre-spawn")).toBe(false);
});

it("retires rows from before a machine reboot or with reused Linux PIDs without signalling them", async () => {
  const { store, cwd } = await fixture();
  const now = 10_000_000;
  await seedEarlierOwner(store, {
    id: "reboot-bootid-op",
    cwd,
    kind: "session",
    ownerId: "s1",
    command: "sleep 60",
    bootId: "old-boot-uuid",
    physicalIdentity: { pid: 1234, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });
  await seedEarlierOwner(store, {
    id: "reboot-clock-op",
    cwd,
    kind: "task",
    ownerId: "t1",
    command: "npm test",
    physicalIdentity: { pid: 2345, hostPid: 1000, spawnObservedAt: now - 500_000 },
  });
  await seedEarlierOwner(store, {
    id: "pid-reused-op",
    cwd,
    kind: "session",
    ownerId: "s2",
    command: "sleep 60",
    bootId: "current-boot-uuid",
    processStartTicks: "100",
    physicalIdentity: { pid: 3456, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });

  const signal = vi.fn();
  const taskkill = vi.fn();
  const summary = await reconcileShellOwnership(store, {
    platform: "linux",
    currentPid: 9999,
    bootId: () => "current-boot-uuid",
    now: () => now,
    uptimeSeconds: () => 120, // booted at now - 120_000; clock-op spawned at now - 500_000
    readLinuxProcessStat: (pid) =>
      pid === 3456 ? { state: "S", pgrp: 3456, startTicks: "9999" } : undefined,
    signal,
    taskkill,
  });
  expect(summary).toEqual({ retired: 3, blocked: 0, kept: 0 });
  expect(signal).not.toHaveBeenCalled();
  expect(taskkill).not.toHaveBeenCalled();
  await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
});

it("refuses destructive POSIX signals for reused, unverifiable, wrong-group Darwin identities and stray POSIX helperPid", async () => {
  const { store, cwd } = await fixture();
  const now = 10_000_000;
  await seedEarlierOwner(store, {
    id: "darwin-reused-op",
    cwd: join(cwd, "d1"),
    kind: "session",
    ownerId: "s-reused",
    command: "sleep 60",
    processStartedAt: "1700000000:100",
    processGroupId: 4001,
    physicalIdentity: { pid: 4001, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });
  await seedEarlierOwner(store, {
    id: "darwin-missing-birth-op",
    cwd: join(cwd, "d2"),
    kind: "session",
    ownerId: "s-missing-birth",
    command: "sleep 60",
    physicalIdentity: { pid: 4002, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });
  await seedEarlierOwner(store, {
    id: "darwin-unreadable-op",
    cwd: join(cwd, "d3"),
    kind: "session",
    ownerId: "s-unreadable",
    command: "sleep 60",
    processStartedAt: "1700000000:300",
    processGroupId: 4003,
    physicalIdentity: { pid: 4003, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });
  await seedEarlierOwner(store, {
    id: "darwin-wrong-pgrp-op",
    cwd: join(cwd, "d4"),
    kind: "session",
    ownerId: "s-wrong-pgrp",
    command: "sleep 60",
    processStartedAt: "1700000000:400",
    processGroupId: 4004,
    physicalIdentity: { pid: 4004, hostPid: 1000, spawnObservedAt: now - 5_000 },
  });
  await seedEarlierOwner(store, {
    id: "darwin-stray-helper-op",
    cwd: join(cwd, "d5"),
    kind: "task",
    ownerId: "t-stray-helper",
    command: "npm test",
    processStartedAt: "1700000000:500",
    processGroupId: 4005,
    physicalIdentity: { pid: 4005, hostPid: 1000, spawnObservedAt: now - 5_000, helperPid: 4999 },
  });

  const signals: Array<[number, NodeJS.Signals | 0]> = [];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const summary = await reconcileShellOwnership(store, {
      platform: "darwin",
      currentPid: 9999,
      bootId: () => undefined,
      now: () => now,
      uptimeSeconds: () => 3600,
      readDarwinProcessIdentity: async (pid) => {
        if (pid === 4001) return { startedAt: "1700000999:200", pgrp: 4001 };
        if (pid === 4002) return { startedAt: "1700000000:200", pgrp: 4002 };
        if (pid === 4003) return undefined;
        if (pid === 4004) return { startedAt: "1700000000:400", pgrp: 9999 };
        if (pid === 4005) return { startedAt: "1700000000:500", pgrp: 4005 };
        return undefined;
      },
      signal: (target, sig) => {
        signals.push([target, sig]);
      },
      wait: async () => {},
      terminationDeadlineMs: 10,
    });
    expect(summary).toEqual({ retired: 1, blocked: 4, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  expect(signals.filter(([, sig]) => sig !== 0)).toEqual([]);
  expect(signals.some(([target]) => Math.abs(target) === 4999)).toBe(false);
  await expect(assertShellOwnershipAvailable(store, join(cwd, "d1"))).resolves.toBeUndefined();
  await expect(assertShellOwnershipAvailable(store, join(cwd, "d2"))).rejects.toThrow(
    "darwin-missing-birth-op",
  );
  await expect(assertShellOwnershipAvailable(store, join(cwd, "d3"))).rejects.toThrow(
    "darwin-unreadable-op",
  );
  await expect(assertShellOwnershipAvailable(store, join(cwd, "d4"))).rejects.toThrow(
    "darwin-wrong-pgrp-op",
  );
  await expect(assertShellOwnershipAvailable(store, join(cwd, "d5"))).rejects.toThrow(
    "darwin-stray-helper-op",
  );
});

it("isolates a corrupt scoped ownership payload to its original scope while failing closed for unscoped legacy corruption", async () => {
  const { store, cwd } = await fixture();
  const scopedCwd = join(cwd, "scoped-worktree");
  const otherCwd = join(cwd, "other-worktree");
  const reservation = await reserveShellOwnership(
    store,
    scopedCwd,
    "task",
    "task-corrupt",
    "pnpm test",
  );
  await store.db
    .prepare("UPDATE metadata SET value=? WHERE key=?")
    .run('{"id":"truncated', `shell-physical-owner.v1:${reservation.id}`);

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await reconcileShellOwnership(store)).toEqual({ retired: 0, blocked: 1, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  // Original scope remains fenced across both readers.
  await expect(assertShellOwnershipAvailable(store, scopedCwd)).rejects.toThrow(reservation.id);
  expect(await hasShellPhysicalOwner(store, "task", "task-corrupt")).toBe(true);
  // Unrelated cwd and owner continue to work normally.
  await expect(assertShellOwnershipAvailable(store, otherCwd)).resolves.toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "task", "task-other")).toBe(false);
  expect(await hasShellPhysicalOwner(store, "session", "session-other")).toBe(false);

  // Unscoped legacy corrupt row must fail closed across both readers with a repair diagnostic.
  await store.db
    .prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
    .run("shell-physical-owner.v1:legacy-corrupt", "{not-json");
  await expect(assertShellOwnershipAvailable(store, otherCwd)).rejects.toThrow("legacy-corrupt");
  await expect(hasShellPhysicalOwner(store, "task", "task-other")).rejects.toThrow(
    "legacy-corrupt",
  );
});

it("persists the PID before an external macOS identity query so restart fences instead of deleting", async () => {
  const { store, cwd } = await fixture();
  const queryStarted = deferred<void>();
  const queryGate = deferred<{ startedAt: string; pgrp: number } | undefined>();
  const reservation = await reserveShellOwnership(
    store,
    cwd,
    "session",
    "session-pending-query",
    "sleep 60",
    undefined,
    {
      platform: "darwin",
      readDarwinProcessIdentity: async () => {
        queryStarted.resolve();
        return queryGate.promise;
      },
    },
  );
  const observing = reservation.observe(
    { pid: 4321, hostPid: process.pid, spawnObservedAt: Date.now() },
    () => true,
  );
  await queryStarted.promise;

  // Simulate Host crash & restart while the Darwin identity query is still pending.
  const persisted = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${reservation.id}`);
  expect(JSON.parse(String(persisted!.value)).physicalIdentity?.pid).toBe(4321);

  // Reconcile as a fresh Host instance (different instance id) while PID 4321 is still alive.
  const parsed = JSON.parse(String(persisted!.value)) as Record<string, unknown>;
  await store.db
    .prepare("UPDATE metadata SET value=? WHERE key=?")
    .run(
      JSON.stringify({ ...parsed, instance: "previous-host-instance" }),
      `shell-physical-owner.v1:${reservation.id}`,
    );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const signals: Array<[number, NodeJS.Signals | 0]> = [];
  try {
    const summary = await reconcileShellOwnership(store, {
      platform: "darwin",
      currentPid: 9999,
      bootId: () => undefined,
      now: () => Date.now(),
      uptimeSeconds: () => 3600,
      readDarwinProcessIdentity: async () => ({ startedAt: "1700000000:1", pgrp: 4321 }),
      signal: (target, sig) => {
        signals.push([target, sig]);
      },
    });
    expect(summary).toEqual({ retired: 0, blocked: 1, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  // Never deleted and never sent a destructive signal.
  expect(signals.filter(([, sig]) => sig !== 0)).toEqual([]);
  expect(await hasShellPhysicalOwner(store, "session", "session-pending-query")).toBe(true);
  queryGate.resolve(undefined);
  await observing.catch(() => undefined);
});

it("refuses to record birth when the child exits before/during the query or via late unknown()", async () => {
  const { store, cwd } = await fixture();
  let alive = true;
  const queryStarted = deferred<void>();
  const queryGate = deferred<{ startedAt: string; pgrp: number } | undefined>();
  const reservation = await reserveShellOwnership(
    store,
    join(cwd, "r1"),
    "session",
    "session-exited-during-query",
    "cmd",
    undefined,
    {
      platform: "darwin",
      readDarwinProcessIdentity: async () => {
        queryStarted.resolve();
        return queryGate.promise;
      },
    },
  );
  const observing = reservation.observe(
    { pid: 4444, hostPid: process.pid, spawnObservedAt: Date.now() },
    () => alive,
  );
  await queryStarted.promise;
  // Original child exits (PID can now be reused) before the external query finishes.
  alive = false;
  queryGate.resolve({ startedAt: "1700009999:555", pgrp: 4444 });
  await observing;
  const row1 = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${reservation.id}`);
  expect(JSON.parse(String(row1!.value)).processStartedAt).toBeUndefined();
  expect(JSON.parse(String(row1!.value)).physicalIdentity?.pid).toBe(4444);

  // Late unknown() must never run a first birth query on a potentially reused PID.
  const querySpy = vi.fn(async () => ({ startedAt: "1700009999:777", pgrp: 4445 }));
  const reservation2 = await reserveShellOwnership(
    store,
    join(cwd, "r2"),
    "task",
    "task-late-unknown",
    "cmd",
    undefined,
    { platform: "darwin", readDarwinProcessIdentity: querySpy },
  );
  await reservation2.unknown("timed out", {
    pid: 4445,
    hostPid: process.pid,
    spawnObservedAt: Date.now(),
  });
  expect(querySpy).not.toHaveBeenCalled();
  const row2 = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${reservation2.id}`);
  expect(JSON.parse(String(row2!.value)).processStartedAt).toBeUndefined();
});

it("rejects wrong field types (numeric cwd) and ownerId/scope mismatches as corrupt while preserving scope fencing", async () => {
  const { store, cwd } = await fixture();
  const cwdA = join(cwd, "cwd-a");
  const cwdB = join(cwd, "cwd-b");
  const otherCwd = join(cwd, "other-cwd");

  // Case 1: numeric cwd in scoped payload -> rejected as corrupt, fenced only for cwdA / task-num.
  const resNum = await reserveShellOwnership(store, cwdA, "task", "task-num", "cmd");
  await store.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(
    JSON.stringify({
      id: resNum.id,
      instance: "previous-host-instance",
      cwd: 42,
      kind: "task",
      ownerId: "task-num",
      command: "cmd",
    }),
    `shell-physical-owner.v1:${resNum.id}`,
  );

  // Case 2: changed ownerId differing from companion scope record -> rejected as corrupt, original owner stays fenced.
  const resMismatch = await reserveShellOwnership(store, cwdB, "task", "task-original", "cmd");
  await store.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(
    JSON.stringify({
      id: resMismatch.id,
      instance: "previous-host-instance",
      cwd: cwdB,
      kind: "task",
      ownerId: "task-tampered",
      command: "cmd",
    }),
    `shell-physical-owner.v1:${resMismatch.id}`,
  );

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await reconcileShellOwnership(store)).toEqual({ retired: 0, blocked: 2, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  await expect(assertShellOwnershipAvailable(store, cwdA)).rejects.toThrow(resNum.id);
  await expect(assertShellOwnershipAvailable(store, cwdB)).rejects.toThrow(resMismatch.id);
  expect(await hasShellPhysicalOwner(store, "task", "task-num")).toBe(true);
  expect(await hasShellPhysicalOwner(store, "task", "task-original")).toBe(true);
  // Unrelated cwd and owner remain unaffected.
  await expect(assertShellOwnershipAvailable(store, otherCwd)).resolves.toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "task", "task-unrelated")).toBe(false);
});

it("rejects damaged physicalIdentity fields as corrupt instead of retiring the row, blocking only the affected scope", async () => {
  const { store, cwd } = await fixture();
  const cwdA = join(cwd, "bad-pid-a");
  const cwdB = join(cwd, "bad-helper-b");
  const otherCwd = join(cwd, "other-clean");

  const resBadPid = await reserveShellOwnership(store, cwdA, "task", "task-bad-pid", "cmd");
  await store.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(
    JSON.stringify({
      id: resBadPid.id,
      instance: "previous-host-instance",
      cwd: cwdA,
      kind: "task",
      ownerId: "task-bad-pid",
      command: "cmd",
      physicalIdentity: { pid: "4321", hostPid: 1000, spawnObservedAt: Date.now() },
    }),
    `shell-physical-owner.v1:${resBadPid.id}`,
  );

  const resBadHelper = await reserveShellOwnership(store, cwdB, "task", "task-bad-helper", "cmd");
  await store.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(
    JSON.stringify({
      id: resBadHelper.id,
      instance: "previous-host-instance",
      cwd: cwdB,
      kind: "task",
      ownerId: "task-bad-helper",
      command: "cmd",
      physicalIdentity: { pid: 4322, hostPid: 1000, spawnObservedAt: Date.now(), helperPid: "99" },
    }),
    `shell-physical-owner.v1:${resBadHelper.id}`,
  );

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await reconcileShellOwnership(store)).toEqual({ retired: 0, blocked: 2, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  const rowA = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${resBadPid.id}`);
  const rowB = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(`shell-physical-owner.v1:${resBadHelper.id}`);
  expect(rowA).toBeDefined();
  expect(rowB).toBeDefined();
  await expect(assertShellOwnershipAvailable(store, cwdA)).rejects.toThrow(resBadPid.id);
  await expect(assertShellOwnershipAvailable(store, cwdB)).rejects.toThrow(resBadHelper.id);
  expect(await hasShellPhysicalOwner(store, "task", "task-bad-pid")).toBe(true);
  expect(await hasShellPhysicalOwner(store, "task", "task-bad-helper")).toBe(true);
  await expect(assertShellOwnershipAvailable(store, otherCwd)).resolves.toBeUndefined();
  expect(await hasShellPhysicalOwner(store, "task", "task-unrelated")).toBe(false);
});

it.runIf(process.platform !== "win32")(
  "terminates a genuinely still-alive detached process tree from an earlier instance and retires the row once dead",
  async () => {
    const { store, cwd } = await fixture();
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd,
      detached: true,
      stdio: "ignore",
    });
    expect(child.pid).toBeGreaterThan(0);
    const pid = child.pid!;
    cleanup.push(async () => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* already stopped */
      }
    });
    const reserved = await reserveShellOwnership(
      store,
      cwd,
      "session",
      "session-live",
      "node -e ...",
    );
    await reserved.observe(
      { pid, hostPid: process.pid + 1, spawnObservedAt: Date.now() },
      () => child.exitCode === null && child.signalCode === null,
    );
    const row = await store.db
      .prepare("SELECT value FROM metadata WHERE key=?")
      .get(`shell-physical-owner.v1:${reserved.id}`);
    const parsed = JSON.parse(String(row!.value)) as Record<string, unknown>;
    await store.db
      .prepare("UPDATE metadata SET value=? WHERE key=?")
      .run(
        JSON.stringify({ ...parsed, instance: "previous-host-instance" }),
        `shell-physical-owner.v1:${reserved.id}`,
      );

    const summary = await reconcileShellOwnership(store);
    expect(summary).toEqual({ retired: 1, blocked: 0, kept: 0 });
    await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(() => process.kill(-pid, 0)).toThrow();
  },
);

it("keeps polling through the EPERM a killed, not yet reaped process group reports (macOS) and retires on ESRCH", async () => {
  const { store, cwd } = await fixture();
  const now = Date.now();
  await seedEarlierOwner(store, {
    id: "zombie-group-op",
    cwd,
    kind: "session",
    ownerId: "session-zombie",
    command: "node -e ...",
    processStartedAt: "1700000000:123456",
    processGroupId: 6666,
    physicalIdentity: { pid: 6666, hostPid: 6000, spawnObservedAt: now },
  });
  let killed = false;
  let reaped = false;
  const wait = vi.fn(async () => {
    reaped = true;
  });
  const summary = await reconcileShellOwnership(store, {
    platform: "darwin",
    currentPid: 9999,
    bootId: () => undefined,
    now: () => now,
    uptimeSeconds: () => 3600,
    readDarwinProcessIdentity: async (pid) =>
      !reaped && pid === 6666 ? { startedAt: "1700000000:123456", pgrp: 6666 } : undefined,
    signal: (target, sig) => {
      if (sig === "SIGKILL") {
        killed = true;
        return;
      }
      if (reaped) throw esrch();
      // A zombie still answers its own PID; its group answers EPERM until reaped.
      if (killed && target < 0) throw eperm();
    },
    wait,
  });
  expect(summary).toEqual({ retired: 1, blocked: 0, kept: 0 });
  expect(wait).toHaveBeenCalledOnce();
  expect(await hasShellPhysicalOwner(store, "session", "session-zombie")).toBe(false);
});

it("keeps a killed tree fenced when its group still reports EPERM at the termination deadline", async () => {
  const { store, cwd } = await fixture();
  const now = Date.now();
  await seedEarlierOwner(store, {
    id: "eperm-after-kill-op",
    cwd,
    kind: "session",
    ownerId: "session-eperm-after-kill",
    command: "stuck",
    processStartedAt: "1700000000:123456",
    processGroupId: 6667,
    physicalIdentity: { pid: 6667, hostPid: 6000, spawnObservedAt: now },
  });
  let killed = false;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const summary = await reconcileShellOwnership(store, {
      platform: "darwin",
      currentPid: 9999,
      bootId: () => undefined,
      now: () => now,
      uptimeSeconds: () => 3600,
      readDarwinProcessIdentity: async (pid) =>
        pid === 6667 ? { startedAt: "1700000000:123456", pgrp: 6667 } : undefined,
      signal: (_target, sig) => {
        if (sig === "SIGKILL") killed = true;
        else if (killed) throw eperm();
      },
      wait: async () => {},
      terminationDeadlineMs: 10,
    });
    expect(summary).toEqual({ retired: 0, blocked: 1, kept: 0 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("permission denied"));
  } finally {
    warn.mockRestore();
  }
  await expect(assertShellOwnershipAvailable(store, cwd)).rejects.toThrow("eperm-after-kill-op");
});

it("keeps blocking when a live process from an earlier instance cannot be verified or stopped (EPERM / timeout)", async () => {
  const { store, cwd } = await fixture();
  const now = Date.now();
  await seedEarlierOwner(store, {
    id: "eperm-op",
    cwd,
    kind: "task",
    ownerId: "task-eperm",
    command: "privileged",
    physicalIdentity: { pid: 7777, hostPid: 7000, spawnObservedAt: now },
  });
  await seedEarlierOwner(store, {
    id: "unkillable-op",
    cwd: join(cwd, "other"),
    kind: "session",
    ownerId: "session-stuck",
    command: "stuck",
    processStartTicks: "500",
    processGroupId: 8888,
    physicalIdentity: { pid: 8888, hostPid: 7000, spawnObservedAt: now },
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const summary = await reconcileShellOwnership(store, {
      platform: "linux",
      currentPid: 9999,
      bootId: () => undefined,
      now: () => now,
      uptimeSeconds: () => 3600,
      readLinuxProcessStat: (pid) =>
        pid === 8888 ? { state: "S", pgrp: 8888, startTicks: "500" } : undefined,
      signal: (target, sig) => {
        if (Math.abs(target) === 7777) throw eperm();
        if (Math.abs(target) === 8888) {
          if (sig === 0) return; // stays alive even after SIGKILL
          return;
        }
        throw esrch();
      },
      wait: async () => {},
      terminationDeadlineMs: 10,
    });
    expect(summary).toEqual({ retired: 0, blocked: 2, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  await expect(assertShellOwnershipAvailable(store, cwd)).rejects.toThrow("eperm-op");
  await expect(assertShellOwnershipAvailable(store, join(cwd, "other"))).rejects.toThrow(
    "unkillable-op",
  );
  expect(await hasShellPhysicalOwner(store, "task", "task-eperm")).toBe(true);
  expect(await hasShellPhysicalOwner(store, "session", "session-stuck")).toBe(true);
});

it("reconciles Windows rows: retires dead, taskkill-0 and taskkill-128-gone processes, and keeps failed taskkill fenced", async () => {
  const { store, cwd } = await fixture();
  const now = Date.now();
  const alive = new Set([102, 103, 104]);
  await seedEarlierOwner(store, {
    id: "win-dead",
    cwd: join(cwd, "w1"),
    kind: "session",
    ownerId: "s-dead",
    command: "dir",
    physicalIdentity: { pid: 101, hostPid: 99, spawnObservedAt: now },
  });
  await seedEarlierOwner(store, {
    id: "win-killed",
    cwd: join(cwd, "w2"),
    kind: "task",
    ownerId: "t-killed",
    command: "npm test",
    physicalIdentity: { pid: 102, hostPid: 99, spawnObservedAt: now },
  });
  await seedEarlierOwner(store, {
    id: "win-128-gone",
    cwd: join(cwd, "w3"),
    kind: "task",
    ownerId: "t-128",
    command: "npm test",
    physicalIdentity: { pid: 103, hostPid: 99, spawnObservedAt: now },
  });
  await seedEarlierOwner(store, {
    id: "win-failed",
    cwd: join(cwd, "w4"),
    kind: "task",
    ownerId: "t-failed",
    command: "npm test",
    physicalIdentity: { pid: 104, hostPid: 99, spawnObservedAt: now },
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const summary = await reconcileShellOwnership(store, {
      platform: "win32",
      currentPid: 9999,
      bootId: () => undefined,
      now: () => now,
      uptimeSeconds: () => 3600,
      signal: (target) => {
        if (!alive.has(target)) throw esrch();
      },
      taskkill: async (pid) => {
        if (pid === 102) {
          alive.delete(102);
          return { code: 0 };
        }
        if (pid === 103) {
          alive.delete(103);
          return { code: 128 };
        }
        return { code: 5 };
      },
      wait: async () => {},
      terminationDeadlineMs: 10,
    });
    expect(summary).toEqual({ retired: 3, blocked: 1, kept: 0 });
  } finally {
    warn.mockRestore();
  }
  expect(await hasShellPhysicalOwner(store, "session", "s-dead")).toBe(false);
  expect(await hasShellPhysicalOwner(store, "task", "t-killed")).toBe(false);
  expect(await hasShellPhysicalOwner(store, "task", "t-128")).toBe(false);
  expect(await hasShellPhysicalOwner(store, "task", "t-failed")).toBe(true);
  await expect(assertShellOwnershipAvailable(store, join(cwd, "w1"))).resolves.toBeUndefined();
  await expect(assertShellOwnershipAvailable(store, join(cwd, "w4"))).rejects.toThrow("win-failed");
});

it("matches earlier ownership rows even when persisted cwd is uncanonicalized", async () => {
  const { store, cwd } = await fixture();
  const uncanonicalCwd = process.platform === "win32" ? `${cwd.toUpperCase()}\\.\\` : `${cwd}/./`;
  await store.db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(
    "shell-physical-owner.v1:uncanonical-op",
    JSON.stringify({
      id: "uncanonical-op",
      instance: "previous-host-instance",
      cwd: uncanonicalCwd,
      kind: "task",
      ownerId: "task-uncanonical",
      command: "pnpm test",
    }),
  );
  await expect(assertShellOwnershipAvailable(store, cwd)).rejects.toThrow("uncanonical-op");
});

it("leaves current-instance ownership rows untouched during reconciliation", async () => {
  const { store, cwd } = await fixture();
  const current = await reserveShellOwnership(store, cwd, "task", "task-active", "pnpm test");
  const summary = await reconcileShellOwnership(store);
  expect(summary).toEqual({ retired: 0, blocked: 0, kept: 1 });
  expect(await hasShellPhysicalOwner(store, "task", "task-active")).toBe(true);
  await current.complete();
});

it("HostEngine startup clears a reconciled terminationFailed shell block so shell_running resets", async () => {
  const { store, cwd } = await fixture();
  const project = await store.addProject(cwd, "Reset");
  const provider = {
    send: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { codex: provider });
  await engine.ready;
  const created = await engine.command({
    type: "create",
    commandId: "c1",
    projectId: project.id,
    workspaceMode: "current",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const session = await store.session(created.sessionId);
  await store.save(
    {
      ...session,
      revision: session.revision + 1,
      session: {
        ...session.session,
        blocks: [
          {
            id: "shell-1",
            role: "system",
            text: "",
            shell: {
              command: "long command",
              output: "Command tree termination failed.",
              exitCode: null,
              terminationFailed: "Command tree termination failed.",
            },
          },
        ],
      },
    },
    { type: "shell.finished" },
  );
  await seedEarlierOwner(store, {
    id: "reconciled-failed-op",
    cwd,
    kind: "session",
    ownerId: created.sessionId,
    command: "long command",
    failure: "Command tree termination failed.",
    physicalIdentity: { pid: 555_557, hostPid: 555_550, spawnObservedAt: Date.now() },
  });
  await engine.close();

  const restarted = new HostEngine(store, {});
  cleanup.push(() => restarted.close());
  await restarted.ready;
  expect(await hasShellPhysicalOwner(store, "session", created.sessionId)).toBe(false);
  await expect(assertShellOwnershipAvailable(store, cwd)).resolves.toBeUndefined();
  const after = await store.session(created.sessionId);
  expect(after.session.blocks[0].shell).toEqual({
    command: "long command",
    output: "Command tree termination failed.",
    exitCode: null,
  });
  const startup = (await store.startupStates()).find((s) => s.id === created.sessionId);
  expect(startup?.shellRunning).toBe(false);
});
