import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { channel, tracingChannel } from "node:diagnostics_channel";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { runCommand } from "../decision-models/local-command";
import { deviceCommand } from "../devices/device-process";
import { closeSpawnWorker } from "../execution/spawn-worker";
import { GitExecPool } from "../git/git-exec-pool";
import { registerHostProcessExecution } from "../git/host-process-execution";
import { runShellCommand } from "../secrets/secret-run";
import { inspectVoiceRuntime } from "../voice/voice-runtime";
import {
  inflightRpcSummary,
  setStallProfilesEnabled,
  trackRpc,
  watchLoopStalls,
} from "./loop-stall";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  // A profile can still be on its way to the disk when a test ends.
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

function fixture(profileDir?: string, profilesEnabled: (() => boolean) | null = () => true) {
  vi.useFakeTimers();
  const loop = vi.spyOn(performance, "eventLoopUtilization").mockReturnValue({
    active: 0,
    idle: 200,
    utilization: 0,
  });
  let clock = 0;
  let wallClock = 1_000_000;
  const log = {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  const profiler = vi.fn(async () => '{"nodes":[]}');
  const watch = watchLoopStalls({
    log,
    profileDir,
    profiler,
    profilesEnabled: profilesEnabled ?? undefined,
    now: () => clock,
    wall: () => wallClock,
  });
  /** One timer tick that arrived `lagMs` late. */
  const tick = async (lagMs = 0) => {
    clock += 200 + lagMs;
    wallClock += 200 + lagMs;
    await vi.advanceTimersByTimeAsync(200);
  };
  /** A tick after the machine slept: wall time jumps, the monotonic clock barely moves. */
  const sleepTick = async (wallJumpMs: number, monotonicMs = 200) => {
    clock += monotonicMs;
    wallClock += wallJumpMs;
    await vi.advanceTimersByTimeAsync(200);
  };
  const advance = (ms: number) => {
    clock += ms;
    wallClock += ms;
  };
  return { log, profiler, watch, tick, sleepTick, advance, loop, now: () => clock };
}

it("warns about a stall when it happens, rate-limited, and reports the max", async () => {
  const { log, watch, tick } = fixture();
  await tick();
  expect(log.warn).not.toHaveBeenCalled();
  await tick(1_200);
  await tick(800);
  expect(log.warn).toHaveBeenCalledTimes(1);
  expect(log.warn).toHaveBeenCalledWith("event loop stalled", {
    lagMs: 1_200,
    recentStalls: 1,
    rpcCompleted: 0,
  });
  expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 1_200 });
  expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 0 });
  watch.stop();
});

it("attributes synchronous spawn time to its tick even when a worse stall was rate limited", async () => {
  const { log, watch, tick, advance } = fixture();
  const spawn = (ms: number) => {
    const process = {};
    channel("tracing:child_process.spawn:start").publish({ process, options: { file: "private" } });
    advance(ms);
    channel("tracing:child_process.spawn:end").publish({ process });
  };
  try {
    spawn(10);
    await tick();
    spawn(503);
    await tick();
    expect(log.warn).toHaveBeenCalledWith("event loop stalled", {
      lagMs: 503,
      recentStalls: 1,
      rpcCompleted: 0,
      syncSpawnMs: 503,
      spawnedBy: expect.any(String),
    });
    spawn(600);
    spawn(520);
    await tick(127);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 1247, syncSpawnMs: 1120 });
    expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 0 });
  } finally {
    watch.stop();
  }
});

it("names the functions that started the slowest process, without its program or paths", async () => {
  const { log, watch, tick, advance } = fixture();
  const start = (ms: number) => {
    const process = { spawnfile: "C:\\\\private\\\\tool.exe" };
    channel("tracing:child_process.spawn:start").publish({ process });
    advance(ms);
    channel("tracing:child_process.spawn:end").publish({ process });
  };
  function startQuickProbe() {
    start(20);
  }
  function startSlowHelper() {
    start(600);
  }
  function openConversation() {
    startSlowHelper();
  }
  try {
    openConversation();
    startQuickProbe();
    await tick();
    const [, fields] = log.warn.mock.calls[0] as [string, { spawnedBy: string }];
    expect(fields.spawnedBy).toContain("startSlowHelper < openConversation");
    expect(fields.spawnedBy).not.toMatch(/private|tool\.exe|[\\/]/);
    // The next stall has no process start of its own.
    await tick(11_000);
    expect(log.warn.mock.calls.at(-1)![1]).not.toHaveProperty("spawnedBy");
  } finally {
    watch.stop();
  }
});

it("saves one CPU profile for repeated stalls and keeps only the newest ones", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  for (const name of ["stall-1.cpuprofile", "stall-2.cpuprofile", "stall-3.cpuprofile"])
    writeFileSync(join(dir, name), "{}");
  writeFileSync(join(dir, "host.log"), "");
  const { log, profiler, watch, tick } = fixture(dir);
  for (let index = 0; index < 5; index++) await tick(700);
  expect(profiler).not.toHaveBeenCalled();
  for (let index = 0; index < 60; index++) await tick();
  await vi.waitFor(() =>
    expect(log.warn).toHaveBeenCalledWith("stall profile saved", expect.anything()),
  );
  expect(profiler).toHaveBeenCalledTimes(1);
  const files = readdirSync(dir).sort();
  expect(files.filter((name) => name.endsWith(".cpuprofile"))).toHaveLength(3);
  expect(files).toContain("host.log");
  expect(files).not.toContain("stall-1.cpuprofile");
  watch.stop();
});

it("profiles nothing until the owner turns stall profiles on", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { profiler, watch, tick } = fixture(dir, null);
  for (let index = 0; index < 5; index++) await tick(700);
  expect(profiler).not.toHaveBeenCalled();
  setStallProfilesEnabled(true);
  try {
    for (let index = 0; index < 3; index++) await tick(700);
    for (let index = 0; index < 60; index++) await tick();
    expect(profiler).toHaveBeenCalledTimes(1);
  } finally {
    setStallProfilesEnabled(false);
    watch.stop();
  }
});

it("profiles nothing without a directory", async () => {
  const { profiler, watch, tick } = fixture();
  for (let index = 0; index < 5; index++) await tick(700);
  expect(profiler).not.toHaveBeenCalled();
  watch.stop();
});

it("treats a laptop sleep as a resume, not a stall", async () => {
  const { log, profiler, watch, tick, sleepTick } = fixture();
  await tick();
  await sleepTick(15 * 60_000);
  expect(log.warn).not.toHaveBeenCalled();
  expect(log.info).toHaveBeenCalledWith("Host resumed after suspend", { wallGapMs: 900_000 });
  expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 0 });
  expect(profiler).not.toHaveBeenCalled();
  watch.stop();
});

it("names the in-flight RPCs older than the lag and counts those completed", async () => {
  const { log, watch, tick, now } = fixture();
  await tick();
  const slow = trackRpc("files.searchContent", now);
  const quick = trackRpc("sessions.get", now);
  quick();
  await tick(2_000);
  expect(log.warn).toHaveBeenCalledTimes(1);
  expect(log.warn).toHaveBeenCalledWith(
    "event loop stalled",
    expect.objectContaining({ rpcCompleted: 1, inflight: "files.searchContent 2200ms" }),
  );
  slow();
  watch.stop();
});

it("reports a 35 s unclassified pause with in-flight and recent RPCs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { log, profiler, watch, tick, now } = fixture(dir);
  const done = trackRpc("git.status", now);
  const active = trackRpc("files.searchContent", now);
  await tick(300);
  done();
  await tick(35_000);
  expect(log.warn).toHaveBeenCalledWith(
    "event loop stalled",
    expect.objectContaining({
      gapMs: 35_200,
      lagMs: 35_000,
      cause: "uncertain",
      inflight: "files.searchContent 35700ms",
      finished: "git.status 500ms",
    }),
  );
  expect(watch.takeStallPeak()).toEqual({ stallMaxMs: 35_000 });
  expect(profiler).not.toHaveBeenCalled();
  active();
  watch.stop();
});

it("never starts the profiler during a wave, only once the loop has been quiet", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { log, profiler, watch, tick } = fixture(dir);
  for (let index = 0; index < 10; index++) {
    await tick(700);
    await tick();
  }
  expect(profiler).not.toHaveBeenCalled();
  for (let index = 0; index < 60; index++) await tick();
  expect(profiler).toHaveBeenCalledTimes(1);
  await vi.waitFor(() =>
    expect(log.warn).toHaveBeenCalledWith("stall profile saved", expect.anything()),
  );
  watch.stop();
});

it("drops a profile when background work keeps the loop busy without RPCs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { profiler, watch, tick, loop } = fixture(dir);
  loop.mockReturnValue({ active: 160, idle: 40, utilization: 0.8 });
  for (let i = 0; i < 3; i++) await tick(700);
  for (let i = 0; i < 60; i++) await tick();
  expect(profiler).not.toHaveBeenCalled();
  watch.stop();
});

it("waits for actual RPC inactivity before profiling, even when ticks are on time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { log, profiler, watch, tick, now } = fixture(dir);
  const active = trackRpc("assistant.request", now);
  const poll = trackRpc("machine.changes", now, true);
  try {
    for (let i = 0; i < 3; i++) await tick(700);
    for (let i = 0; i < 55; i++) await tick();
    expect(profiler).not.toHaveBeenCalled();
    active();
    for (let i = 0; i < 40; i++) await tick();
    trackRpc("projects.list", now)();
    for (let i = 0; i < 40; i++) await tick();
    expect(profiler).not.toHaveBeenCalled();
    for (let i = 0; i < 15; i++) await tick();
    await vi.waitFor(() =>
      expect(log.warn).toHaveBeenCalledWith("stall profile saved", expect.anything()),
    );
  } finally {
    active();
    poll();
    watch.stop();
  }
});

it("leaves held long polls out of the in-flight list and names a finished slow call", async () => {
  const { log, watch, tick, now } = fixture();
  await tick();
  const held = trackRpc("machine.changes", now, true);
  const slow = trackRpc("files.searchContent", now);
  const done = trackRpc("git.status", now);
  const longDone = trackRpc("a".repeat(200), now);
  await tick(300);
  done();
  longDone();
  await tick(1_200);
  const fields = log.warn.mock.calls.find((call) => call[0] === "event loop stalled")![1];
  expect(fields.inflight).toBe("files.searchContent 1900ms");
  expect(fields.inflight).not.toContain("machine.changes");
  expect(fields.finished).toContain("git.status 500ms");
  expect(fields.finished).toContain(`${"a".repeat(64)} `);
  expect(fields.finished).not.toContain("a".repeat(65));
  held();
  slow();
  watch.stop();
});

it("drops a profile request the hourly limit refused instead of profiling an idle Host later", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-stall-"));
  dirs.push(dir);
  const { log, profiler, watch, tick, sleepTick } = fixture(dir);
  for (let index = 0; index < 3; index++) await tick(700);
  for (let index = 0; index < 60; index++) await tick();
  await vi.waitFor(() =>
    expect(log.warn).toHaveBeenCalledWith("stall profile saved", expect.anything()),
  );
  expect(profiler).toHaveBeenCalledTimes(1);
  // A second wave inside the hour is refused at its quiet tick.
  for (let index = 0; index < 3; index++) await tick(700);
  for (let index = 0; index < 60; index++) await tick();
  expect(profiler).toHaveBeenCalledTimes(1);
  // Hours later the Host is idle: the refused wave must not be profiled now.
  await sleepTick(2 * 60 * 60_000, 2 * 60 * 60_000);
  for (let index = 0; index < 60; index++) await tick();
  expect(profiler).toHaveBeenCalledTimes(1);
  watch.stop();
});

it("reports uncertainty when both clocks advance during a 90 s gap", async () => {
  const { log, watch, tick } = fixture();
  await tick();
  await tick(90_000);
  expect(log.warn).toHaveBeenCalledWith(
    "event loop stalled",
    expect.objectContaining({
      gapMs: 90_200,
      cause: "uncertain",
    }),
  );
  watch.stop();
});

it("names the RPCs still open, oldest first, for a stuck shutdown", () => {
  let clock = 1_000;
  const now = () => clock;
  const older = trackRpc("host.settings.save", now);
  clock += 400;
  const newer = trackRpc("notes.list", now);
  const held = trackRpc("machine.changes", now, true);
  clock += 100;
  expect(inflightRpcSummary(now)).toBe("host.settings.save 500ms, notes.list 100ms");
  older();
  newer();
  held();
  expect(inflightRpcSummary(now)).toBe("");
});

it("records zero main-thread spawn events for worker-offloaded launches while direct spawns still report", async () => {
  const pool = new GitExecPool();
  const unregister = registerHostProcessExecution(pool);
  const spawns = tracingChannel("child_process.spawn");
  let mainThreadSpawns = 0;
  const onStart = () => {
    mainThreadSpawns++;
  };
  spawns.start.subscribe(onStart);
  try {
    const offloaded = await execFileAsync(process.execPath, ["-e", "process.stdout.write('ok')"], {
      windowsHide: true,
      timeout: 10_000,
      lane: "background",
    });
    expect(offloaded.stdout).toBe("ok");
    if (process.platform === "win32") {
      const result = await runShellCommand({
        command: "Write-Output $env:TEST_OUTPUT; exit 7",
        env: { TEST_OUTPUT: "worker-output" },
        cwd: process.cwd(),
        timeoutMs: 10_000,
      });
      expect(result.stdout.trim()).toBe("worker-output");
      expect(result.exitCode).toBe(7);
    }
    expect(mainThreadSpawns).toBe(0);

    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", ""], { windowsHide: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    expect(mainThreadSpawns).toBe(1);
  } finally {
    spawns.start.unsubscribe(onStart);
    unregister();
    await pool.close();
  }
});

it("records zero main-thread spawn events for offloaded device, decision and voice probes", async () => {
  const pool = new GitExecPool();
  const unregister = registerHostProcessExecution(pool);
  const spawns = tracingChannel("child_process.spawn");
  let mainThreadSpawns = 0;
  const onStart = () => {
    mainThreadSpawns++;
  };
  spawns.start.subscribe(onStart);
  try {
    expect(await deviceCommand(process.execPath, ["-e", "process.stdout.write('device-ok')"])).toBe(
      "device-ok",
    );
    expect(
      await runCommand(process.execPath, ["-e", "process.stdout.write('decision-ok')"], {
        timeoutMs: 10_000,
      }),
    ).toEqual({ code: 0, stdout: "decision-ok" });
    expect(
      await runCommand(
        process.execPath,
        ["-e", "process.stdout.write('x'.repeat(2 * 1024 * 1024) + 'end')"],
        {
          timeoutMs: 10_000,
          maxOutputChars: 3,
        },
      ),
    ).toEqual({ code: 0, stdout: "end" });
    await inspectVoiceRuntime(
      { python: process.execPath, natural: false, device: "cpu" },
      { readinessOnly: true },
    );
    expect(mainThreadSpawns).toBe(0);
  } finally {
    spawns.start.unsubscribe(onStart);
    unregister();
    await pool.close();
    await closeSpawnWorker();
  }
});
