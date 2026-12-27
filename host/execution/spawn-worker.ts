import { EventEmitter } from "node:events";
import { finished, PassThrough, Writable } from "node:stream";
import { MessageChannel, SHARE_ENV, Worker } from "node:worker_threads";
import { LAUNCH_QUEUE_SOURCE, launchWorkerData, type LaunchPriority } from "./launch-queue.ts";

export type SpawnIdentity = {
  executable: string;
  manifest: string;
  manifestPath: string;
  fd: number;
};

export type OffloadedSpawnOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  windowsHide?: boolean;
  windowsVerbatimArguments?: boolean;
  detached?: boolean;
  stdin?: "pipe" | "ignore";
  stdout?: "pipe" | "ignore";
  stderr?: "pipe" | "drain" | "ignore";
  killOnWorkerExit?: boolean;
  killTreeOnKill?: boolean;
  finishOnExit?: boolean;
  identity?: SpawnIdentity;
  /**
   * Adds a structured message channel to a Node child (`process.send` / `process.on("message")`).
   * Such children live in a worker of their own: their large replies and the short commands of
   * the serving worker must not wait for each other.
   */
  ipc?: boolean;
  /** Which launch goes first when several wait for the worker. Defaults to `normal`. */
  priority?: LaunchPriority;
};

export type SpawnLikeChild = Pick<EventEmitter, "on" | "once"> & {
  stdin: Writable | null;
  stdout: PassThrough | null;
  stderr: PassThrough | null;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
};

/** `waitMs`: handed to the worker, not yet started. `launchMs`: the system creating the process. */
export type LaunchTiming = { waitMs: number; launchMs: number };

export type OffloadedChild = SpawnLikeChild &
  Pick<EventEmitter, "off"> & {
    /** Settles after the worker has finished using the executable and its open descriptor. */
    readonly processSpawned: Promise<void>;
    /** Until the worker reports the start. `pid` stays undefined when the start failed. */
    readonly launching: boolean;
    readonly pid: number | undefined;
    /** How long the launch waited for the worker, and how long the system took to create it. */
    readonly launchTiming: LaunchTiming | undefined;
    /** With `ipc`. The callback reports whether the child's channel took the message. */
    send(message: unknown, callback?: (error: Error | null) => void): void;
    /** Whether this child keeps the calling thread alive. */
    ref(): void;
    unref(): void;
  };

// One private channel per child. The serving Host embeds this in its existing command worker,
// and `launchWorkerData` keeps a second worker from creating a process at the same moment, so
// long-lived helpers and short probes cannot inherit each other's pipes during Windows spawn.
export const SPAWN_WORKER_SOURCE = `const { workerData } = require("node:worker_threads");
${LAUNCH_QUEUE_SOURCE}
// Ends a Windows process tree. Without pipes of its own: a process that another thread creates
// now could hold them open, and the end would then be noticed only at the deadline.
function killWindowsTree(pid, done) {
  const { spawn } = require("node:child_process");
  const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
  let ended = false;
  const end = () => { if (!ended) { ended = true; done(); } };
  killer.once("error", end);
  killer.once("close", end);
}
(() => {
  const { parentPort } = require("node:worker_threads");
  const { spawn, execFileSync } = require("node:child_process");
  const { lstatSync, fstatSync } = require("node:fs");
  const children = new Set();
  const waiting = new Map();
  let closed = false;
  const identity = s => [s.dev, s.ino, s.mode, s.size, s.mtimeMs, s.ctimeMs].join(":");
  const failure = error => ({ message: error.message, code: error.code, errno: error.errno, syscall: error.syscall });
  const ms = (from, to) => Number(to - from) / 1e6;
  function start({ port, file, args, options, cancelled, sentAt }) {
    let child, launchTiming;
    try {
      if (closed || Atomics.load(cancelled, 0)) {
        port.postMessage({ type: "close", code: null, signal: "SIGTERM" });
        port.close();
        return;
      }
      const check = options.identity;
      if (check && (identity(lstatSync(file)) !== check.executable ||
        identity(fstatSync(check.fd)) !== check.executable ||
        identity(lstatSync(check.manifestPath)) !== check.manifest)) {
        throw new Error("Provider guardian changed before launch");
      }
      const startedAt = process.hrtime.bigint();
      child = spawn(file, args, {
        cwd: options.cwd, env: options.env, shell: false,
        windowsHide: options.windowsHide ?? true, detached: options.detached ?? false,
        windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
        stdio: [options.stdin ?? "pipe", options.stdout ?? "pipe", options.stderr === "ignore" ? "ignore" : "pipe",
          ...(options.watchdog ? ["pipe", "ipc"] : options.ipc ? ["ipc"] : [])],
        serialization: options.watchdog ? "json" : "advanced",
      });
      launchTiming = { waitMs: ms(sentAt, startedAt), launchMs: ms(startedAt, process.hrtime.bigint()) };
    } catch (error) {
      port.postMessage({ type: "error", error: failure(error) });
      port.postMessage({ type: "close", code: null, signal: null });
      port.close();
      return;
    }
    const watchdog = options.watchdog && child.stdio[3];
    const spawned = () => port.postMessage({ type: "spawned", pid: child.pid, launchTiming });
    if (options.watchdog) {
      child.once("spawn", spawned);
      watchdog?.on("error", () => watchdog.destroy());
      child.on("message", message => {
        if (message?.type === "child-exited") watchdog?.end();
      });
    } else spawned();
    if (options.ipc && !options.watchdog) {
      child.on("message", message => port.postMessage({ type: "message", message }));
      child.once("disconnect", () => port.postMessage({ type: "disconnect" }));
    }
    const kill = (signal = "SIGTERM", sync = false) => {
      // The guard must survive to retire its tree, even during worker teardown.
      if (watchdog) return watchdog.destroy();
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      if (process.platform === "win32" && options.killTreeOnKill) {
        try {
          if (sync) execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 2000 });
          // Cutting taskkill short on a busy PC would end only the leader and orphan its children.
          else killWindowsTree(child.pid, () => child.kill(signal));
          return;
        } catch {}
      }
      child.kill(signal);
    };
    const destroyPipes = () => {
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const stop = (sync) => {
      if (watchdog) return watchdog.destroy();
      if (options.killOnWorkerExit ?? !options.detached) {
        kill("SIGKILL", sync);
        destroyPipes();
      } else {
        // A detached guardian retires its own job when its private input closes.
        child.stdin?.end();
      }
    };
    children.add(stop);
    const finish = (code, signal) => {
      if (!children.delete(stop)) return;
      port.postMessage({ type: "close", code, signal });
      port.close();
    };
    for (const stream of ["stdout", "stderr"]) {
      if (stream === "stderr" && options.stderr === "drain") {
        child.stderr.resume();
        continue;
      }
      child[stream]?.on("data", chunk => {
        child[stream].pause();
        const bytes = Uint8Array.from(chunk);
        port.postMessage({ type: "data", stream, bytes }, [bytes.buffer]);
      });
    }
    child.stdin?.on("error", error => port.postMessage({ type: "stdin-error", error: failure(error) }));
    child.on("error", error => port.postMessage({ type: "error", error: failure(error) }));
    child.once("exit", (code, signal) => {
      port.postMessage({ type: "exit", code, signal });
      if (!options.watchdog && (options.finishOnExit || Atomics.load(cancelled, 0))) {
        destroyPipes();
        finish(code, signal);
      }
    });
    child.once("close", finish);
    port.on("message", message => {
      switch (message.type) {
        case "send": {
          const sent = error => port.postMessage({ type: "sent", error: error && failure(error) });
          try { child.send(message.message, sent); } catch (error) { sent(error); }
          break;
        }
        case "write":
          child.stdin.write(message.bytes, error => port.postMessage({ type: "written", error: error && failure(error) }));
          break;
        case "end": child.stdin.end(); break;
        case "resume": child[message.stream]?.resume(); break;
        case "destroy": child[message.stream]?.destroy(); break;
        case "kill":
          if (watchdog) { watchdog.destroy(); break; }
          // A descendant can keep stdio open after the parent has already exited.
          if (child.exitCode !== null || child.signalCode !== null) {
            destroyPipes();
            finish(child.exitCode, child.signalCode);
          } else kill(message.signal);
          break;
      }
    });
    port.on("close", () => { if (children.has(stop)) stop(false); });
  }
  parentPort.on("message", message => {
    if (message.type === "spawn") {
      const launch = () => { waiting.delete(message.id); start(message); };
      waiting.set(message.id, launch);
      launchQueue.add(message.options.priority ?? "normal", launch);
    }
    // A child killed before its turn came: report that now.
    if (message.type === "cancelSpawn" && waiting.has(message.id)) launchQueue.runNow(waiting.get(message.id));
    if (message.type === "shutdown") parentPort.close();
    if (message.type === "close") {
      closed = true;
      launchQueue.flush();
      for (const stop of children) stop(false);
    }
  });
  const drain = () => { for (const stop of children) stop(true); };
  process.on("uncaughtExceptionMonitor", drain);
  process.on("exit", drain);
})();
`;

let launchId = 0;
let servingWorker: (() => Worker) | undefined;
let standalone: Worker | undefined;

export function setSpawnWorker(getWorker?: () => Worker) {
  servingWorker = getWorker;
}

function processWorker(own?: boolean) {
  if (servingWorker && !own) return servingWorker();
  // Children with a message channel, native build scripts and isolated tests, which run
  // without the Host command pool.
  if (standalone) return standalone;
  const worker = new Worker(SPAWN_WORKER_SOURCE, {
    eval: true,
    execArgv: [],
    env: SHARE_ENV,
    workerData: launchWorkerData,
  });
  worker.on("error", () => {
    /* Channel closure reports failure to each caller. */
  });
  worker.once("exit", () => {
    if (standalone === worker) standalone = undefined;
  });
  worker.unref();
  return (standalone = worker);
}

export async function closeSpawnWorker(): Promise<void> {
  const worker = standalone;
  if (!worker) return;
  standalone = undefined;
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  worker.ref();
  worker.postMessage({ type: "close" });
  worker.postMessage({ type: "shutdown" });
  await exited;
}

export function spawnOffMainThread(
  file: string,
  args: readonly string[],
  options: OffloadedSpawnOptions = {},
): OffloadedChild {
  return startWorkerChild(file, args, options);
}

/** fd 3 is the guard's private liveness pipe. Only the worker owns its Host end. */
export function spawnWindowsProviderGuard(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  priority: LaunchPriority = "urgent",
) {
  const child = startWorkerChild(process.execPath, args, {
    cwd,
    env,
    watchdog: true,
    priority,
  });
  const retirement = new Promise<void>((resolve, reject) => {
    child.once("workerLost", reject);
    child.once("close", () => resolve());
  });
  return Object.assign(child, {
    stdin: child.stdin!,
    stdout: child.stdout!,
    stderr: child.stderr!,
    retirement,
  });
}

function startWorkerChild(
  file: string,
  args: readonly string[],
  options: OffloadedSpawnOptions & { watchdog?: boolean },
) {
  const worker = processWorker(options.ipc || options.watchdog);
  const { port1: port, port2 } = new MessageChannel();
  const cancelled = new Int32Array(new SharedArrayBuffer(4));
  const spawnId = ++launchId;
  let spawned!: () => void;
  const processSpawned = new Promise<void>((resolve) => {
    spawned = resolve;
  });
  const child = new EventEmitter();
  let closed = false;
  let writeCallback: ((error?: Error | null) => void) | undefined;
  // Replies keep the order of the messages.
  const sendCallbacks: Array<((error: Error | null) => void) | undefined> = [];
  const stdin =
    options.stdin === "ignore"
      ? null
      : new Writable({
          write(chunk: Buffer, _encoding, callback) {
            writeCallback = callback;
            const bytes = Uint8Array.from(chunk);
            port.postMessage({ type: "write", bytes }, [bytes.buffer]);
          },
          final(callback) {
            port.postMessage({ type: "end" });
            callback();
          },
        });
  const stdout = options.stdout === "ignore" ? null : new PassThrough();
  const stderr =
    options.stderr === "ignore" || options.stderr === "drain" ? null : new PassThrough();
  for (const [stream, pipe] of Object.entries({ stdin, stdout, stderr })) {
    pipe?.on("close", () => {
      if (!closed) port.postMessage({ type: "destroy", stream });
    });
  }
  const handle = Object.assign(child, {
    stdin,
    stdout,
    stderr,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    processSpawned,
    launching: true as boolean,
    pid: undefined as number | undefined,
    launchTiming: undefined as LaunchTiming | undefined,
    send(message: unknown, callback?: (error: Error | null) => void) {
      if (closed) {
        callback?.(new Error("Child process is closed."));
        return;
      }
      port.postMessage({ type: "send", message });
      sendCallbacks.push(callback);
    },
    ref: () => port.ref(),
    unref: () => port.unref(),
    kill(signal: NodeJS.Signals = "SIGTERM") {
      if (closed) return false;
      Atomics.store(cancelled, 0, 1);
      port.postMessage({ type: "kill", signal });
      if (handle.launching) worker.postMessage({ type: "cancelSpawn", id: spawnId });
      return handle.exitCode === null && handle.signalCode === null;
    },
  });
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (closed) return;
    closed = true;
    handle.launching = false;
    spawned();
    handle.exitCode = code;
    handle.signalCode = signal;
    writeCallback?.(new Error("Child process closed before write completed."));
    writeCallback = undefined;
    for (const callback of sendCallbacks.splice(0))
      callback?.(new Error("Child process closed before the message was sent."));
    stdin?.destroy();
    // Give decoders and line readers their final "end" before publishing guard close.
    let pending = 1;
    const drained = () => {
      if (--pending === 0) child.emit("close", code, signal);
    };
    for (const output of [stdout, stderr]) {
      if (output && options.watchdog && !output.destroyed) {
        pending++;
        finished(output, drained);
        if (output.readableFlowing === null) output.resume();
      }
      output?.end();
    }
    drained();
    port.close();
  };
  port.on("message", (message) => {
    const error = message.error && Object.assign(new Error(message.error.message), message.error);
    switch (message.type) {
      case "spawned":
        handle.launching = false;
        handle.pid = message.pid;
        handle.launchTiming = message.launchTiming;
        spawned();
        if (options.watchdog) child.emit("spawn");
        break;
      case "message":
        child.emit("message", message.message);
        break;
      case "disconnect":
        child.emit("disconnect");
        break;
      case "sent":
        sendCallbacks.shift()?.(error ?? null);
        break;
      case "error":
        handle.launching = false;
        spawned();
        child.emit("error", error);
        break;
      case "stdin-error":
        stdin?.destroy(error);
        break;
      case "written": {
        const callback = writeCallback;
        writeCallback = undefined;
        callback?.(error);
        break;
      }
      case "data": {
        const stream = message.stream;
        const output = stream === "stdout" ? stdout : stderr;
        const resume = () => port.postMessage({ type: "resume", stream });
        if (output?.write(Buffer.from(message.bytes.buffer))) resume();
        else output?.once("drain", resume);
        break;
      }
      case "exit":
        handle.exitCode = message.code;
        handle.signalCode = message.signal;
        child.emit("exit", message.code, message.signal);
        break;
      case "close":
        finish(message.code, message.signal);
        break;
    }
  });
  port.once("close", () => {
    if (!closed) {
      spawned();
      const error = new Error("Host process worker exited");
      if (options.watchdog) child.emit("workerLost", error);
      child.emit("error", error);
      // The worker takes its children down with it; owners that wait for the exit must see one.
      if (options.ipc) child.emit("exit", null, null);
      finish(null, null);
    }
  });
  try {
    worker.postMessage(
      {
        type: "spawn",
        id: spawnId,
        file,
        args,
        options,
        cancelled,
        sentAt: process.hrtime.bigint(),
        port: port2,
      },
      [port2],
    );
  } catch (error) {
    closed = true;
    port.close();
    port2.close();
    throw error;
  }
  return handle;
}
