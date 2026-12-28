import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, expect, it, vi } from "vitest";
import { guardMainThreadLaunches } from "../execution/launch-queue";
import { collectGitTimings, emptyGitTimings, GitExecPool } from "./git-exec-pool";
import { processIsAlive } from "../execution/process.test-support";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../diagnostics/logger", () => ({ createLogger: () => ({ warn }) }));

let pool: GitExecPool | undefined;
let cwd: string | undefined;
const node = (code: string, options: Partial<Parameters<GitExecPool["exec"]>[2]> = {}) =>
  pool!.exec(process.execPath, ["-e", code], { timeout: 10_000, ...options });

it("streams both pipes without buffering and preserves input and exit code", async () => {
  pool = new GitExecPool();
  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const input = Buffer.alloc(2 * 1024 * 1024, 255);
  await expect(
    node(
      "process.stdin.pipe(process.stdout); process.stderr.write(Buffer.alloc(2 * 1024 * 1024, 65)); process.exitCode = 7",
      {
        input: [input.subarray(0, 65536), input.subarray(65536)],
        onOutput: (stream, chunk) => output[stream].push(chunk),
      },
    ),
  ).rejects.toMatchObject({ code: 7, stdout: "", stderr: "" });
  expect(Buffer.concat(output.stdout).equals(input)).toBe(true);
  expect(Buffer.concat(output.stderr).equals(Buffer.alloc(input.length, 65))).toBe(true);
});

afterEach(async () => {
  await pool?.close();
  if (cwd) await rm(cwd, { recursive: true, force: true });
  pool = undefined;
  cwd = undefined;
  vi.unstubAllEnvs();
  vi.useRealTimers();
  warn.mockClear();
});

// Git translates its messages, and Homebrew's follows the macOS language with no variable set.
// The Host reads them ("not a git repository"), so git must always answer in English.
it("asks git for English messages, also when the caller passes on the Host environment", async () => {
  vi.stubEnv("LC_ALL", "tr_TR.UTF-8");
  pool = new GitExecPool();
  const locale = async (env?: Record<string, string>) => {
    const args = ["-c", 'alias.show-locale=!printf %s "$LC_ALL"', "show-locale"];
    return (await pool!.exec("git", args, { timeout: 10_000, env })).stdout;
  };
  expect(await locale()).toBe("C.UTF-8");
  expect(await locale({ GIT_TERMINAL_PROMPT: "0" })).toBe("C.UTF-8");
  expect(await locale({ ...process.env } as Record<string, string>)).toBe("C.UTF-8");
  expect((await node("process.stdout.write(process.env.LC_ALL)")).stdout).toBe("tr_TR.UTF-8");
});

// A read-only status would otherwise refresh and rewrite `.git/index`, which wakes the
// editor's and the Changes panel's index watchers for nothing.
it("turns optional index locks off for git unless the caller sets them", async () => {
  vi.stubEnv("GIT_OPTIONAL_LOCKS", undefined);
  pool = new GitExecPool();
  const locks = async (env?: Record<string, string>) => {
    const args = ["-c", 'alias.show-locks=!printf %s "$GIT_OPTIONAL_LOCKS"', "show-locks"];
    return (await pool!.exec("git", args, { timeout: 10_000, env })).stdout;
  };
  expect(await locks()).toBe("0");
  expect(await locks({ ...process.env } as Record<string, string>)).toBe("0");
  expect(await locks({ GIT_OPTIONAL_LOCKS: "1" })).toBe("1");
});

// One worker creates every process, and on a busy Windows PC each creation takes long enough for
// a turn's checkpoint to wait behind every screen refresh handed over before it.
it("creates the processes a turn waits for before the ones already waiting", async () => {
  pool = new GitExecPool();
  const submit = async (lane: "default" | "background" | "turn") => {
    const timings = emptyGitTimings();
    await collectGitTimings(timings, () => node("0", { lane, timeout: 60_000 }));
    return { lane, waited: timings.launchWaitMs };
  };
  const jobs = await Promise.all([
    ...Array.from({ length: 6 }, () => submit("default")),
    ...Array.from({ length: 2 }, () => submit("background")),
    ...Array.from({ length: 4 }, () => submit("turn")),
  ]);
  const order = jobs.sort((a, b) => a.waited - b.waited).map((job) => job.lane);
  // The launch in progress may be any; everything after it is the turn's.
  expect(order.slice(0, 5).filter((lane) => lane === "turn")).toHaveLength(4);
});

it("tells the wait for a slot from the run of a command", async () => {
  pool = new GitExecPool(1);
  const timed = async () => {
    const timings = emptyGitTimings();
    await collectGitTimings(timings, () => node("setTimeout(() => {}, 200)", { timeout: 60_000 }));
    return timings;
  };
  const [first, second] = await Promise.all([timed(), timed()]);
  expect(first).toMatchObject({ commands: 1 });
  expect(first.runMs).toBeGreaterThanOrEqual(190);
  expect(first.queueMs).toBeLessThan(100);
  expect(first.launchMs).toBeGreaterThan(0);
  expect(second.queueMs).toBeGreaterThanOrEqual(190);
});

it("settles a cancelled command at once while it waits to start", async () => {
  pool = new GitExecPool();
  const others = Array.from({ length: 6 }, () => node("0", { lane: "default" }));
  const controller = new AbortController();
  const cancelled = node("0", { lane: "background", signal: controller.signal });
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "ABORT_ERR", killed: false });
  await Promise.all(others);
});

async function markerDirectory() {
  cwd = await mkdtemp(join(tmpdir(), "bycoda-git-pool-"));
  return cwd;
}

function waitingChild(marker: string) {
  return `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setTimeout(() => {}, 15_000)`;
}

function waitForPid(marker: string) {
  return vi.waitFor(
    async () => {
      // The marker can be visible before its pid is written.
      const pid = Number(await readFile(marker, "utf8"));
      if (!pid) throw new Error("pid not written");
      return pid;
    },
    { timeout: 5_000 },
  );
}

function expectStopped(pid: number) {
  expect(processIsAlive(pid)).toBe(false);
}

it("reuses a worker and returns text and binary output with cwd, stdin and env overrides", async () => {
  pool = new GitExecPool();
  expect(await node('process.stdout.write("out"); process.stderr.write("err")')).toEqual({
    stdout: "out",
    stderr: "err",
  });
  vi.stubEnv("BYCODA_POOL_INHERITED_TEST", "inherited");
  vi.stubEnv("BYCODA_POOL_OVERRIDE_TEST", "original");
  const directory = await markerDirectory();
  const { stdout, stderr } = await node(
    `
    const meta = [process.cwd(), process.env.BYCODA_POOL_INHERITED_TEST, process.env.BYCODA_POOL_OVERRIDE_TEST];
    process.stderr.write(JSON.stringify(meta));
    process.stdin.pipe(process.stdout);
  `,
    {
      cwd: directory,
      encoding: "buffer",
      input: Buffer.from([0, 255, 10]),
      env: { BYCODA_POOL_OVERRIDE_TEST: "override" },
    },
  );
  expect(stdout).toEqual(Buffer.from([0, 255, 10]));
  const [childDirectory, ...environment] = JSON.parse(stderr.toString());
  expect(await realpath(childDirectory)).toBe(await realpath(directory));
  expect(environment).toEqual(["inherited", "override"]);
  expect(process.env.BYCODA_POOL_OVERRIDE_TEST).toBe("original");
});

it("includes exit metadata and captured output on a nonzero exit", async () => {
  pool = new GitExecPool();
  await expect(
    node('process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 7'),
  ).rejects.toMatchObject({ killed: false, code: 7, signal: null, stdout: "out", stderr: "err" });
});

it("preserves the native maxBuffer error and truncated output", async () => {
  pool = new GitExecPool();
  await expect(node('process.stdout.write("123456789")', { maxBuffer: 4 })).rejects.toMatchObject({
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    stdout: "1234",
    stderr: "",
  });
});

it("bounds Unicode output by bytes and stops the whole tree on overflow without a runtime deadline", async () => {
  pool = new GitExecPool(1);
  const marker = join(await markerDirectory(), "overflow-child");
  const child =
    'process.on("SIGTERM", () => {}); process.send("ready"); setInterval(() => {}, 1000)';
  const parent = `
    process.on("SIGTERM", () => {});
    const helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    helper.once("message", () => {
      require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(helper.pid));
      process.stdout.write("é😀x");
    });
    setInterval(() => {}, 1000);
  `;
  const overflow = node(parent, { maxBuffer: 3, timeout: 0, nativeTimeout: true });
  await expect(overflow).rejects.toMatchObject({
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    stdout: "é",
  });
  await expectTreeStopped(await waitForPid(marker));
});

it("kills active commands at their deadline and releases the slot", async () => {
  pool = new GitExecPool(1);
  const marker = join(await markerDirectory(), "timeout");
  await node("");
  const pending = node(waitingChild(marker), { timeout: 1_500 });
  const result = expect(pending).rejects.toMatchObject({
    killed: true,
    code: null,
    signal: "SIGTERM",
    stdout: "",
    stderr: "",
  });
  const pid = await waitForPid(marker);
  await result;
  expectStopped(pid);
  expect(await node('process.stdout.write("next")')).toMatchObject({ stdout: "next" });
});

it("bounds the queue and removes aborted and expired jobs before spawn", async () => {
  pool = new GitExecPool(1, 2);
  const directory = await markerDirectory();
  const active = node(waitingChild(join(directory, "active")));
  const activeResult = expect(active).rejects.toMatchObject({ code: "ECANCELED" });
  const controller = new AbortController();
  const aborted = join(directory, "aborted");
  const expired = join(directory, "expired");
  const queued = node(waitingChild(aborted), { signal: controller.signal });
  const timeout = node(waitingChild(expired), { timeout: 100 });
  const timedOut = expect(timeout).rejects.toMatchObject({ code: "ETIMEDOUT", killed: false });
  await expect(node("")).rejects.toMatchObject({ code: "EAGAIN" });
  controller.abort("cancel queued");
  await expect(queued).rejects.toMatchObject({
    code: "ABORT_ERR",
    cause: "cancel queued",
    killed: false,
  });
  await timedOut;
  await pool.close();
  await activeResult;
  await expect(readFile(aborted)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(expired)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(node("")).rejects.toMatchObject({ code: "ECANCELED" });
});

it("runs children concurrently and aborts an active child without stopping its sibling", async () => {
  pool = new GitExecPool(2);
  const directory = await markerDirectory();
  const marker = join(directory, "abort");
  const controller = new AbortController();
  const active = node(waitingChild(marker), { signal: controller.signal });
  const pid = await waitForPid(marker);
  const sibling = node('process.stdout.write("sibling")');
  const result = expect(active).rejects.toMatchObject({
    name: "AbortError",
    code: "ABORT_ERR",
    killed: true,
  });
  await expect(sibling).resolves.toMatchObject({ stdout: "sibling" });
  controller.abort();
  await result;
  expectStopped(pid);
});

it("does not spawn a dispatched command aborted before the worker receives it", async () => {
  const startup = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  pool = new GitExecPool(
    1,
    1,
    (source) =>
      new Worker(
        'Atomics.wait(require("node:worker_threads").workerData, 0, 0, 5000);\n' + source,
        { eval: true, execArgv: [], workerData: startup },
      ),
  );
  const marker = join(await markerDirectory(), "before-launch");
  const controller = new AbortController();
  const pending = node(waitingChild(marker), { signal: controller.signal });
  controller.abort();
  Atomics.store(startup, 0, 1);
  Atomics.notify(startup, 0);
  await expect(pending).rejects.toMatchObject({ code: "ABORT_ERR", killed: false });
  await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects calls from a crashed worker and starts a replacement for queued work", async () => {
  const workers: Worker[] = [];
  pool = new GitExecPool(1, 2, (source) => {
    const worker = new Worker(
      source +
        `
      parentPort.on("message", (message) => {
        if (message.type === "crash") throw new Error("fixture worker crash");
      });
    `,
      { eval: true, execArgv: [] },
    );
    workers.push(worker);
    return worker;
  });
  const marker = join(await markerDirectory(), "crash");
  const pending = node(waitingChild(marker));
  const failure = expect(pending).rejects.toMatchObject({
    code: "EIO",
    message: "fixture worker crash",
  });
  const pid = await waitForPid(marker);
  const queued = node('process.stdout.write("recovered")');
  workers[0].postMessage({ type: "crash" });
  try {
    await failure;
    await expect(queued).resolves.toMatchObject({ stdout: "recovered" });
    expect(workers).toHaveLength(2);
    await vi.waitFor(() => expectStopped(pid));
  } catch (error) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already stopped by worker teardown.
    }
    throw error;
  }
});

it("waits for active children to stop during close", async () => {
  pool = new GitExecPool();
  const marker = join(await markerDirectory(), "close");
  const pending = node(waitingChild(marker));
  const result = expect(pending).rejects.toMatchObject({ code: "ECANCELED", killed: true });
  const pid = await waitForPid(marker);
  await pool.close();
  await result;
  expectStopped(pid);
});

it.each([
  { lane: "network" as const, capacity: 2, backgroundCapacity: undefined },
  { lane: "clone" as const, capacity: 2, backgroundCapacity: undefined },
  { lane: "background" as const, capacity: 1, backgroundCapacity: 1 },
  { lane: "background" as const, capacity: 2, backgroundCapacity: 2 },
])(
  "isolates $lane at capacity $capacity from default probes",
  async ({ lane, capacity, backgroundCapacity }) => {
    pool = new GitExecPool(1, 16, undefined, 2, backgroundCapacity);
    const directory = await markerDirectory();
    const slow = Array.from({ length: 4 }, (_, index) => {
      const marker = join(directory, `${lane}-${index}`);
      return {
        marker,
        result: node(waitingChild(marker), { lane }).catch((error) => error),
      };
    });
    await Promise.all(slow.slice(0, capacity).map(({ marker }) => waitForPid(marker)));
    await expect(node('process.stdout.write("probe")', { timeout: 5_000 })).resolves.toMatchObject({
      stdout: "probe",
    });
    for (const { marker } of slow.slice(capacity))
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    await pool.close();
    for (const { result } of slow) expect(await result).toMatchObject({ code: "ECANCELED" });
  },
);

it("starts a turn's checkpoint command while refreshes fill the default lane", async () => {
  pool = new GitExecPool(1);
  const marker = join(await markerDirectory(), "refresh");
  const refresh = node(waitingChild(marker)).catch((error) => error);
  await waitForPid(marker);
  await expect(
    node('process.stdout.write("checkpoint")', { timeout: 20_000, lane: "turn" }),
  ).resolves.toMatchObject({ stdout: "checkpoint" });
  await pool.close();
  expect(await refresh).toMatchObject({ code: "ECANCELED" });
});

it("rate limits queue expiry warnings and logs only safe command labels", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  pool = new GitExecPool(
    1,
    8,
    () =>
      new Worker(
        `const { parentPort } = require("node:worker_threads");
      parentPort.on("message", ({ type }) => { if (type === "close") parentPort.close(); });`,
        { eval: true, execArgv: [] },
      ),
    2,
    1,
  );
  const active = pool
    .exec("C:/private/git.exe", ["--no-pager", "rev-parse", "secret"], {
      timeout: 10_000,
      lane: "background",
    })
    .catch((error) => error);
  const expire = () =>
    expect(
      pool!.exec("C:/private/powershell.exe", ["-Command", "secret"], {
        timeout: 10,
        lane: "background",
      }),
    ).rejects.toMatchObject({ code: "ETIMEDOUT" });
  try {
    await expire();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "git pool busy lane=background waitedMs=0 queued=1 active=1 top=powershell:1,git rev-parse:1 suppressed=0",
    );
    await expire();
    expect(warn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await expire();
    expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/ suppressed=1$/));
    expect(warn).toHaveBeenCalledTimes(2);
  } finally {
    await pool.close();
    await active;
  }
});

function treeChild(parentMarker: string, grandchildMarker: string) {
  const grandchild = `process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(grandchildMarker)}, String(process.pid)); setTimeout(() => {}, 30_000)`;
  return `
    const { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" });
    ${waitingChild(parentMarker)}
  `;
}

async function expectTreeStopped(grandchild: number) {
  try {
    await vi.waitFor(() => expectStopped(grandchild), { timeout: 5_000 });
  } finally {
    try {
      process.kill(grandchild, "SIGKILL");
    } catch {
      // Already stopped.
    }
  }
}

// The incident: a process that is no part of the command held its pipes, and a turn waited for
// the deadline of a Git command that had ended long before.
it("returns the whole output of a Git command that ended while another process holds its pipes", async () => {
  pool = new GitExecPool(1);
  const directory = await markerDirectory();
  const marker = join(directory, "holder");
  const script = join(directory, "leak.cjs");
  await writeFile(
    script,
    `const holder = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20_000)"], { detached: true, windowsHide: true, stdio: "inherit" });
    require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(holder.pid));
    process.stdout.write("x".repeat(300_000) + "end", () => process.exit(0));`,
  );
  const posix = (path: string) => `'${path.replaceAll("\\", "/")}'`;
  try {
    const { stdout } = await pool.exec(
      "git",
      ["-c", `alias.leak=!${posix(process.execPath)} ${posix(script)}`, "leak"],
      { timeout: 8_000 },
    );
    expect(stdout).toHaveLength(300_003);
    expect(stdout.endsWith("end")).toBe(true);
    // It may be an agent: only the wait for it ends.
    expect(processIsAlive(await waitForPid(marker))).toBe(true);
  } finally {
    const holder = await waitForPid(marker);
    process.kill(holder, "SIGKILL");
    await vi.waitFor(() => expectStopped(holder), { timeout: 5_000 });
  }
});

it.runIf(process.platform === "win32")(
  "keeps the pipes of a worker's command out of processes the main thread creates",
  async () => {
    pool = new GitExecPool(6);
    const release = guardMainThreadLaunches();
    const agents: ChildProcess[] = [];
    const create = setInterval(() => {
      if (agents.length < 25)
        agents.push(
          spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            windowsHide: true,
            stdio: ["pipe", "pipe", "ignore"],
          }),
        );
    }, 40);
    try {
      // Not named "git", so that the pool does not end the wait for a held pipe early.
      const runs = await Promise.allSettled(
        Array.from({ length: 60 }, () =>
          pool!.exec(process.execPath, ["--version"], { timeout: 4_000, nativeTimeout: true }),
        ),
      );
      expect(agents.length).toBeGreaterThan(5);
      expect(runs.filter(({ status }) => status === "rejected")).toEqual([]);
    } finally {
      clearInterval(create);
      for (const agent of agents) agent.kill();
      release();
    }
  },
  30_000,
);

it("stops grandchildren when a command times out", async () => {
  pool = new GitExecPool(1);
  const directory = await markerDirectory();
  const grandchildMarker = join(directory, "grandchild-timeout");
  const pending = expect(
    node(treeChild(join(directory, "parent-timeout"), grandchildMarker), { timeout: 2_000 }),
  ).rejects.toMatchObject({ killed: true, code: null });
  const grandchild = await waitForPid(grandchildMarker);
  await pending;
  await expectTreeStopped(grandchild);
});

it("stops grandchildren when a command is aborted", async () => {
  pool = new GitExecPool(1);
  const directory = await markerDirectory();
  const grandchildMarker = join(directory, "grandchild-abort");
  const controller = new AbortController();
  const pending = expect(
    node(treeChild(join(directory, "parent-abort"), grandchildMarker), {
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: "ABORT_ERR", killed: true });
  const grandchild = await waitForPid(grandchildMarker);
  controller.abort();
  await pending;
  await expectTreeStopped(grandchild);
});

it("stops grandchildren when the pool closes", async () => {
  pool = new GitExecPool(1);
  const directory = await markerDirectory();
  const grandchildMarker = join(directory, "grandchild-close");
  const pending = expect(
    node(treeChild(join(directory, "parent-close"), grandchildMarker)),
  ).rejects.toMatchObject({ code: "ECANCELED", killed: true });
  const grandchild = await waitForPid(grandchildMarker);
  await pool.close();
  await pending;
  await expectTreeStopped(grandchild);
});

it("runs at least four control commands concurrently and labels taskkill safely", async () => {
  pool = new GitExecPool(1, 16);
  const directory = await markerDirectory();
  const controls = Array.from({ length: 4 }, (_, index) => {
    const marker = join(directory, `control-${index}`);
    return {
      marker,
      result: node(waitingChild(marker), { lane: "control" }).catch((error) => error),
    };
  });
  await Promise.all(controls.map(({ marker }) => waitForPid(marker)));
  await pool.close();
  for (const { result } of controls) expect(await result).toMatchObject({ code: "ECANCELED" });

  warn.mockClear();
  vi.useFakeTimers({ toFake: ["performance"] });
  pool = new GitExecPool(
    1,
    8,
    () =>
      new Worker(
        `const { parentPort } = require("node:worker_threads");
      parentPort.on("message", ({ type }) => { if (type === "close") parentPort.close(); });`,
        { eval: true, execArgv: [] },
      ),
    2,
    1,
    1,
  );
  const active = pool
    .exec("C:/Windows/System32/taskkill.exe", ["/PID", "99999", "/T", "/F"], {
      timeout: 10_000,
      lane: "control",
    })
    .catch((error) => error);
  try {
    await expect(
      pool.exec("C:/Windows/System32/taskkill.exe", ["/PID", "99998", "/T", "/F"], {
        timeout: 10,
        lane: "control",
      }),
    ).rejects.toMatchObject({ code: "ETIMEDOUT" });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "git pool busy lane=control waitedMs=0 queued=1 active=1 top=taskkill:2 suppressed=0",
    );
  } finally {
    await pool.close();
    await active;
  }
});
