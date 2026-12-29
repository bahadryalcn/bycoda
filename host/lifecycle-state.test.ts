import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireHostOwner } from "./owner";
import {
  HOST_SHUTDOWN_DEADLINE_MS,
  HOST_STOP_WAIT_MS,
  hostShutdownComplete,
  hostStateReleased,
  readRunningHost,
  stopHostForServiceChange,
  verifyHostStopped,
} from "./lifecycle-state";
import { stopPosixHostForUninstall, stopWindowsHostForUninstall } from "./service";

let directory: string;
let release: (() => void) | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bycoda-lifecycle-state-"));
});
afterEach(() => {
  release?.();
  release = undefined;
  rmSync(directory, { recursive: true, force: true });
});

it.each([undefined, "", "{broken", '{"pid":-1,"port":0,"secret":""}'])(
  "does not report stopped for an owned Host with unavailable lifecycle metadata %j",
  async (text) => {
    release = await acquireHostOwner(directory);
    if (text !== undefined) writeFileSync(join(directory, "running.json"), text);
    expect(readRunningHost(directory)).toBeUndefined();
    await expect(verifyHostStopped(directory)).rejects.toThrow("still owns");
    if (text !== undefined)
      expect(readFileSync(join(directory, "running.json"), "utf8")).toBe(text);
  },
);

it("recovers after metadata repair without discarding the live owner", async () => {
  release = await acquireHostOwner(directory);
  writeFileSync(join(directory, "running.json"), "broken");
  expect(readRunningHost(directory)).toBeUndefined();
  const valid = { pid: process.pid, port: 3776, secret: "fixture-only" };
  writeFileSync(join(directory, "running.json"), JSON.stringify(valid));
  expect(readRunningHost(directory)).toEqual(valid);
  await expect(verifyHostStopped(directory)).rejects.toThrow("still owns");
});

it("treats lifecycle state of a force-exited Host as released, without deleting it", () => {
  // A Host that hit its shutdown deadline exits before cleanup removes running.json; the
  // uninstall wait then ran out its whole 60 s and failed the update.
  const departedPid = 2_147_483_647;
  expect(() => process.kill(departedPid, 0)).toThrow();
  const stale = JSON.stringify({ pid: departedPid, port: 3776, secret: "fixture-only" });
  writeFileSync(join(directory, "running.json"), stale);
  expect(readRunningHost(directory)).toBeUndefined();
  expect(hostStateReleased(directory, departedPid)).toBe(true);
  expect(readFileSync(join(directory, "running.json"), "utf8")).toBe(stale);
  // A live PID, another Host's record, or unreadable state still holds the wait.
  writeFileSync(
    join(directory, "running.json"),
    JSON.stringify({ pid: process.pid, port: 3776, secret: "fixture-only" }),
  );
  expect(hostStateReleased(directory, process.pid)).toBe(false);
  expect(hostStateReleased(directory, departedPid)).toBe(false);
  writeFileSync(join(directory, "running.json"), "{broken");
  expect(hostStateReleased(directory, departedPid)).toBe(false);
  rmSync(join(directory, "running.json"));
  expect(hostStateReleased(directory, process.pid)).toBe(true);
});

it("waits for the store lease after the stopping Host removes its record", async () => {
  const record = join(directory, "running.json");
  const state = { pid: process.pid, port: 3776, secret: "fixture-only" };
  release = await acquireHostOwner(directory);
  writeFileSync(record, JSON.stringify(state));
  rmSync(record);
  expect(hostStateReleased(directory, state.pid)).toBe(true);
  expect(await hostShutdownComplete(directory, state.pid)).toBe(false);
  release();
  release = undefined;
  expect(await hostShutdownComplete(directory, state.pid)).toBe(true);
  writeFileSync(record, JSON.stringify({ ...state, pid: 2_147_483_647 }));
  expect(await hostShutdownComplete(directory, state.pid)).toBe(false);
  writeFileSync(record, "{broken");
  expect(await hostShutdownComplete(directory, state.pid)).toBe(false);
});

it("certifies stopped only when no owner remains", async () => {
  await expect(verifyHostStopped(directory)).resolves.toBeUndefined();
  release = await acquireHostOwner(directory);
  release();
  release = undefined;
  await expect(verifyHostStopped(directory)).resolves.toBeUndefined();
  // A damaged sentinel without a live legacy PID is repaired by the next owner, so it no
  // longer blocks certification; one that names a live PID still does.
  writeFileSync(join(directory, "owner.lock"), "broken");
  await expect(verifyHostStopped(directory)).resolves.toBeUndefined();
  writeFileSync(join(directory, "owner.lock"), `{"pid":${process.pid}`);
  await expect(verifyHostStopped(directory)).rejects.toThrow("unknown");
});

it("waits for a stopping Host longer than the Host may take to force its exit", () => {
  // Upgrades failed with "Could not stop the old host service" while the old
  // Host was still inside its 45 s drain: the caller gave up after 20 s.
  expect(HOST_STOP_WAIT_MS).toBeGreaterThan(HOST_SHUTDOWN_DEADLINE_MS);
});

it("blocks uninstall and replacement until lease release and PID exit, and handles missing record, timeout, owner change and forced exit", async () => {
  const record = join(directory, "running.json");
  const departedPid = 2_147_483_647;
  expect(() => process.kill(departedPid, 0)).toThrow();

  // 1. Missing running.json while lease is active rejects before either service action can begin.
  release = await acquireHostOwner(directory);
  const serviceAction = vi.fn();
  await expect(
    stopHostForServiceChange({
      directory,
      ifIdle: false,
      platform: "win32",
      stopHost: async () => {},
      stopWindows: stopWindowsHostForUninstall,
      stopPosix: stopPosixHostForUninstall,
      isUnreachable: () => false,
    }).then(() => serviceAction()),
  ).rejects.toThrow("still owns");
  expect(serviceAction).not.toHaveBeenCalled();

  // 2. Normal stop removes running.json before lease release and PID exit: neither uninstall nor replace starts early.
  const state = { pid: process.pid, port: 3776, secret: "fixture-only" };
  writeFileSync(record, JSON.stringify(state));
  let pidGone = false;
  let stopFinished = false;
  const stopping = stopHostForServiceChange({
    directory,
    ifIdle: false,
    platform: "win32",
    timeoutMs: 2_000,
    pollMs: 15,
    preflightWindows: async () => {},
    stopHost: async () => {
      rmSync(record, { force: true });
    },
    stopWindows: stopWindowsHostForUninstall,
    stopPosix: stopPosixHostForUninstall,
    isUnreachable: () => false,
    processExited: () => pidGone,
  }).then((stopped) => {
    stopFinished = true;
    serviceAction(stopped);
    return stopped;
  });
  // running.json is already gone, but lease is still held and PID is still live.
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(stopFinished).toBe(false);
  expect(serviceAction).not.toHaveBeenCalled();
  // Releasing lease alone is still not enough until the original PID confirms exit.
  release();
  release = undefined;
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(stopFinished).toBe(false);
  expect(serviceAction).not.toHaveBeenCalled();
  // Once PID exit is confirmed too, the service action may begin.
  pidGone = true;
  await expect(stopping).resolves.toEqual(state);
  expect(serviceAction).toHaveBeenCalledOnce();

  // 3. Timeout when lease remains held even after running.json is gone preserves service paths.
  release = await acquireHostOwner(directory);
  writeFileSync(record, JSON.stringify(state));
  const timedOutAction = vi.fn();
  await expect(
    stopHostForServiceChange({
      directory,
      ifIdle: false,
      platform: "linux",
      timeoutMs: 50,
      pollMs: 10,
      stopHost: async () => {
        rmSync(record, { force: true });
      },
      stopWindows: stopWindowsHostForUninstall,
      stopPosix: stopPosixHostForUninstall,
      isUnreachable: () => false,
      processExited: () => true,
    }).then(() => timedOutAction()),
  ).rejects.toThrow("did not finish shutting down");
  expect(timedOutAction).not.toHaveBeenCalled();

  // 4. Changed owner (new PID wrote running.json during shutdown) rejects immediately.
  writeFileSync(record, JSON.stringify(state));
  const replacedOwnerAction = vi.fn();
  await expect(
    stopHostForServiceChange({
      directory,
      ifIdle: false,
      platform: "linux",
      timeoutMs: 2_000,
      pollMs: 10,
      stopHost: async () => {
        writeFileSync(record, JSON.stringify({ ...state, pid: state.pid + 1 }));
      },
      stopWindows: stopWindowsHostForUninstall,
      stopPosix: stopPosixHostForUninstall,
      isUnreachable: () => false,
      processExited: () => true,
    }).then(() => replacedOwnerAction()),
  ).rejects.toThrow("restarted during shutdown");
  expect(replacedOwnerAction).not.toHaveBeenCalled();
  release();
  release = undefined;

  // 5. Forced-exit stale running.json (departed PID, lease released) completes cleanly.
  const stale = { pid: departedPid, port: 3776, secret: "fixture-only" };
  writeFileSync(record, JSON.stringify(stale));
  await expect(
    stopHostForServiceChange({
      directory,
      ifIdle: false,
      platform: "win32",
      readRunning: () => stale,
      preflightWindows: async () => {},
      stopHost: async () => {
        throw new Error("fetch failed");
      },
      stopWindows: stopWindowsHostForUninstall,
      stopPosix: stopPosixHostForUninstall,
      isUnreachable: () => true,
    }),
  ).resolves.toEqual(stale);
});
