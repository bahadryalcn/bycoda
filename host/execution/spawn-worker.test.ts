import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import { resolve } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { GitExecPool } from "../git/git-exec-pool";
import { registerHostProcessExecution } from "../git/host-process-execution";
import {
  closeSpawnWorker,
  spawnOffMainThread,
  spawnWindowsProviderGuard,
  type SpawnLikeChild,
} from "./spawn-worker";

const windows = it.runIf(process.platform === "win32");
const guard = resolve("host/provider-guard.mjs");

windows(
  "cancels a guard before PID delivery and settles its launch and close",
  async () => {
    const child = spawnWindowsProviderGuard(
      [guard, process.execPath, "-e", "setInterval(() => {}, 1000)"],
      process.cwd(),
      process.env,
    );
    const closed = new Promise<void>((done) => child.once("close", done));
    expect(child.pid).toBeUndefined();
    child.kill();
    await Promise.all([child.processSpawned, closed, child.retirement]);
    expect(child.launching).toBe(false);
  },
  15_000,
);

windows("reports a guard launch failure without publishing a PID or spawn", async () => {
  const child = spawnWindowsProviderGuard([guard], resolve("missing-guard-cwd"), process.env);
  const spawned = vi.fn();
  child.once("spawn", spawned);
  const error = new Promise<Error>((done) => child.once("error", done));
  await child.retirement;
  expect(await error).toMatchObject({ code: "ENOENT" });
  expect(child.pid).toBeUndefined();
  expect(spawned).not.toHaveBeenCalled();
});

windows(
  "drains guard output and split UTF-8 before close after a large write",
  async () => {
    const child = spawnWindowsProviderGuard(
      [
        guard,
        process.execPath,
        "-e",
        `
      process.stdin.pipe(process.stdout, { end: false });
      process.stdin.once("end", () => {
        process.stdout.write(Buffer.from([0xe2]));
        setTimeout(() => { process.stdout.write(Buffer.from([0x82,0xac])); process.exitCode = 7; }, 25);
      });
    `,
      ],
      process.cwd(),
      process.env,
    );
    let output = "";
    const payload = "ü".repeat(1024 * 1024);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      output += data;
      child.stdout.pause();
      setImmediate(() => child.stdout.resume());
    });
    child.stderr.resume();
    const closed = once(child, "close");
    await once(child, "spawn");
    expect(child.pid).toBeGreaterThan(0);
    await new Promise<void>((done, fail) =>
      child.stdin.write(payload, (error) => (error ? fail(error) : done())),
    );
    child.stdin.end();
    expect(await closed).toEqual([7, null]);
    expect(output === payload + "€").toBe(true);
    expect(child.stdout.readableEnded).toBe(true);
  },
  20_000,
);

function waitForClose(child: SpawnLikeChild) {
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => resolve());
  });
}

afterAll(async () => {
  await closeSpawnWorker();
});

it("shares the serving worker with buffered commands and drains its children on pool shutdown", async () => {
  const pool = new GitExecPool();
  const unregister = registerHostProcessExecution(pool);
  const child = spawnOffMainThread(process.execPath, [
    "-e",
    "process.stdin.resume(); process.stdout.write('ready');",
  ]);
  const closed = waitForClose(child);
  try {
    await once(child.stdout!, "data");
    const read = await pool.exec(process.execPath, ["-e", "process.stdout.write('ok')"], {
      timeout: 5000,
    });
    expect(read.stdout).toBe("ok");
    await pool.close();
    await closed;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    unregister();
    child.kill();
    await pool.close();
  }
});

it("resumes a paused binary pipe without dropping or duplicating bytes", async () => {
  const child = spawnOffMainThread(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"]);
  const closed = waitForClose(child);
  const output: Buffer[] = [];
  const payload = Buffer.alloc(2 * 1024 * 1024, 43);
  // A paused reader can still hold the last chunk when the child reports its close.
  const ended = once(child.stdout!, "end");
  child.stdout!.on("data", (chunk: Buffer) => {
    output.push(chunk);
    child.stdout!.pause();
    setImmediate(() => child.stdout!.resume());
  });
  child.stdin!.write(payload.subarray(0, 500_000));
  child.stdin!.end(payload.subarray(500_000));
  await Promise.all([closed, ended]);
  expect(Buffer.concat(output).equals(payload)).toBe(true);
});

it("rejects a changed guardian identity on the worker before launching the command", async () => {
  const child = spawnOffMainThread(process.execPath, ["-e", "process.exit(0)"], {
    identity: { executable: "changed", fd: -1, manifest: "", manifestPath: "" },
  });
  const failure = new Promise<Error>((resolve) => child.once("error", resolve));
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const error = await failure;
  expect(error.message).toContain("changed before launch");
  await closed;
  expect(child.exitCode).toBeNull();
});

it("spawns subprocesses off the main thread with zero child_process.spawn events", async () => {
  const spawns = tracingChannel("child_process.spawn");
  let mainThreadSpawns = 0;
  const onStart = () => {
    mainThreadSpawns++;
  };
  spawns.start.subscribe(onStart);
  try {
    const child = spawnOffMainThread(
      process.execPath,
      [
        "-e",
        "process.stdin.on('data', d => { process.stdout.write('echo:' + d.toString()); process.stderr.write('err'); process.exit(0); });",
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (chunk) => out.push(chunk));
    child.stderr!.on("data", (chunk) => err.push(chunk));
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.once("close", (code, signal) => resolve({ code, signal }));
      },
    );
    await new Promise<void>((resolve, reject) => {
      child.stdin!.write("hello", (error) => (error ? reject(error) : resolve()));
    });
    child.stdin!.end();
    const result = await closed;
    expect(result.code).toBe(0);
    expect(Buffer.concat(out).toString("utf8")).toBe("echo:hello");
    expect(Buffer.concat(err).toString("utf8")).toBe("err");
    expect(mainThreadSpawns).toBe(0);
  } finally {
    spawns.start.unsubscribe(onStart);
  }
});

it("surfaces spawn errors and closes cleanly when the executable is missing", async () => {
  const child = spawnOffMainThread("bycoda-nonexistent-executable-for-worker-test", [], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const outcome = await new Promise<{ error?: NodeJS.ErrnoException; closed: boolean }>(
    (resolve) => {
      let seenError: NodeJS.ErrnoException | undefined;
      child.once("error", (error: NodeJS.ErrnoException) => {
        seenError = error;
      });
      child.once("close", () => resolve({ error: seenError, closed: true }));
    },
  );
  expect(outcome.closed).toBe(true);
  expect(outcome.error?.code).toBe("ENOENT");
});

it("resolves processSpawned and preserves kill semantics for long-running children", async () => {
  const child = spawnOffMainThread(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000);"],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", killTreeOnKill: true },
  );
  await child.processSpawned;
  await new Promise<void>((resolve) => {
    child.stdout!.on("data", () => resolve());
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill();
  await closed;
});

it("exchanges structured messages with an ipc child and reports its exit", async () => {
  const child = spawnOffMainThread(
    process.execPath,
    ["-e", "process.on('message', (m) => process.send({ ...m, seen: true }));"],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore", ipc: true },
  );
  const sent = new Promise<Error | null>((resolve) =>
    child.send({ id: "a", bytes: new Uint8Array([1, 2]), when: undefined }, resolve),
  );
  const [message] = await once(child as never, "message");
  expect(await sent).toBeNull();
  expect(message).toEqual({ id: "a", bytes: new Uint8Array([1, 2]), when: undefined, seen: true });
  expect(child.pid).toBeGreaterThan(0);
  const exited = once(child as never, "exit");
  child.kill("SIGKILL");
  await exited;
  await vi.waitFor(() => expect(child.exitCode !== null || child.signalCode !== null).toBe(true));
});

it("retires an ipc child that is killed before the worker started it", async () => {
  const child = spawnOffMainThread(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    ipc: true,
  });
  expect(child.launching).toBe(true);
  const closed = waitForClose(child);
  child.kill("SIGKILL");
  await closed;
  expect(child.launching).toBe(false);
});

it("settles a child killed before its turn to start came", async () => {
  const start = (priority: "normal" | "background") =>
    spawnOffMainThread(process.execPath, ["-e", "0"], { priority });
  const others = Array.from({ length: 5 }, () => start("normal"));
  const killed = start("background");
  const closed = once(killed as never, "close");
  killed.kill();
  // Each child reports on a port of its own, and two ports have no order between them. The
  // launch queue's own test covers that a cancelled launch does not wait for the others.
  expect(await closed).toEqual([null, "SIGTERM"]);
  expect(killed.pid).toBeUndefined();
  await Promise.all(others.map((child) => child.processSpawned));
  expect(others.every((child) => child.pid)).toBe(true);
});

it("reports an exit for an ipc child whose worker went away", async () => {
  const child = spawnOffMainThread(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    ipc: true,
  });
  await child.processSpawned;
  child.on("error", () => undefined);
  const exited = once(child as never, "exit");
  await closeSpawnWorker();
  await exited;
});
