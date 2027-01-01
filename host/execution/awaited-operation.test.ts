import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DevServerDiscovery, type DiscoveryCommand } from "../dev-servers/dev-server-discovery";
import { DevServersService } from "../dev-servers/dev-servers";
import { setDefaultLogSink, type LogSink } from "../diagnostics/logger";
import { awaitedOperation, isAwaitedOperation, operationStage } from "./awaited-operation";
import { closeSpawnWorker, spawnOffMainThread } from "./spawn-worker";

vi.mock("./spawn-worker", async (original) => {
  const real = await original<typeof import("./spawn-worker")>();
  return { ...real, spawnOffMainThread: vi.fn(real.spawnOffMainThread) };
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const write = vi.fn<LogSink["write"]>();
afterEach(async () => {
  setDefaultLogSink(undefined);
  write.mockReset();
  await closeSpawnWorker();
});

it("names the stages of a slow operation in the log and keeps quiet about a quick one", async () => {
  setDefaultLogSink({ write } as unknown as LogSink);
  await awaitedOperation("devServers.start", async () => "quick");
  expect(write).not.toHaveBeenCalled();

  const work = awaitedOperation(
    "devServers.start",
    async () => {
      // A nested operation belongs to this one and writes no line of its own.
      await awaitedOperation("headless.close", () => operationStage("scan", () => pause(15)), 0);
      await operationStage("scan", () => pause(15));
      throw new Error("no");
    },
    1,
  );
  await expect(work).rejects.toThrow("no");
  expect(write).toHaveBeenCalledOnce();
  const [level, , message, fields] = write.mock.calls[0];
  expect([level, message]).toEqual(["warn", "slow devServers.start"]);
  expect(fields).toMatchObject({ failed: true, helperCommands: 0 });
  expect(fields!.scanMs).toBeGreaterThanOrEqual(25);
  expect(fields!.totalMs).toBeGreaterThanOrEqual(25);
});

it("stops counting as awaited once the caller has its answer", async () => {
  let later: Promise<boolean> | undefined;
  await awaitedOperation("devServers.stop", async () => {
    expect(isAwaitedOperation()).toBe(true);
    later = pause(5).then(isAwaitedOperation);
  });
  expect(await later).toBe(false);
});

it("runs the helper commands of a start before those of a list refresh", async () => {
  const command = vi.fn<DiscoveryCommand>(async () => "[]");
  const discovery = new DevServerDiscovery({ platform: "win32", command, cacheMs: 0 });
  await discovery.identity(4321);
  await awaitedOperation("devServers.start", () => discovery.identity(4321));
  expect(command.mock.calls.map(([, , options]) => options.lane)).toEqual([undefined, "control"]);
});

// Other systems start the server on the main thread, which has no launch queue.
it.runIf(process.platform === "win32")(
  "starts the server process before screen refreshes",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "bycoda-urgent-"));
    const projects = [{ id: "project", name: "Project", path: cwd }];
    const service = new DevServersService({ startSettleMs: 0, startScanMs: 1 });
    try {
      await service.handle(
        "devServers.start",
        { projectId: "project", command: "node -e 0" },
        projects,
      );
      expect(vi.mocked(spawnOffMainThread).mock.calls[0][2]).toMatchObject({ priority: "urgent" });
    } finally {
      await service.close().catch(() => undefined);
      rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
  60_000,
);
