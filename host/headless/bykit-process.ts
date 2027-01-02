import { spawnOffMainThread, type OffloadedChild } from "../execution/spawn-worker";
import { addLaunchStage } from "../execution/awaited-operation";

/** Output kept per stream; anything past it is clipped anyway. */
const OUTPUT_LIMIT_BYTES = 1024 * 1024;
/** Longest request line bykit's worker reads. */
const REQUEST_LIMIT_BYTES = 64 * 1024;
/** A page decides how long a reply is. Past this the worker ends, before it fills the Host. */
const REPLY_LIMIT_BYTES = 64 * 1024 * 1024;
/** A worker whose Host is gone ends by itself. */
const WORKER_IDLE_SECONDS = 120;
/** bykit ends its worker after a reply past this; its default is for file reads only. */
const WORKER_MEMORY_MIB = 1024;
const WORKER_EXIT_MS = 2_000;

/** A bykit binary: `file` plus leading `args` (tests run a script through Node). */
export type BykitCommand = { file: string; args?: string[]; version?: string };
export type BykitRun = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};
const STOPPED: BykitRun = { exitCode: null, stdout: "", stderr: "", timedOut: true };

/** Decodes child output lossily per line: one invalid byte never drops the rest. */
function decodeLines(chunks: Buffer[]): string {
  const bytes = Buffer.concat(chunks);
  const lines: string[] = [];
  let start = 0;
  for (let index = bytes.indexOf(10); index >= 0; index = bytes.indexOf(10, start)) {
    lines.push(bytes.subarray(start, index).toString("utf8").replace(/\r$/, ""));
    start = index + 1;
  }
  lines.push(bytes.subarray(start).toString("utf8"));
  return lines.join("\n").trimEnd();
}

export function runBykit(
  command: BykitCommand,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; deadlineMs: number; stop?: AbortSignal },
): Promise<BykitRun> {
  return new Promise((resolve, reject) => {
    if (options.stop?.aborted) {
      resolve(STOPPED);
      return;
    }
    const child = spawnOffMainThread(command.file, [...(command.args ?? []), ...args], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      killTreeOnKill: true,
      // An agent or the owner waits for it; screen refreshes start after it.
      priority: "urgent",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const collect = (target: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer) => {
        if (size >= OUTPUT_LIMIT_BYTES) return;
        target.push(chunk.subarray(0, OUTPUT_LIMIT_BYTES - size));
        size += chunk.byteLength;
      };
    };
    child.stdout!.on("data", collect(stdout));
    child.stderr!.on("data", collect(stderr));
    let timedOut = false;
    let settled = false;
    const abort = () => {
      if (settled || timedOut) return;
      timedOut = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(abort, options.deadlineMs);
    timer.unref?.();
    options.stop?.addEventListener("abort", abort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      options.stop?.removeEventListener("abort", abort);
    };
    child.once("error", (error: Error) => {
      if (settled) return;
      if (error.name === "AbortError") timedOut = true;
      else {
        settled = true;
        cleanup();
        reject(error);
      }
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      addLaunchStage("bykit", child.launchTiming);
      resolve({
        exitCode: code,
        stdout: decodeLines(stdout),
        stderr: decodeLines(stderr),
        timedOut,
      });
    });
  });
}

/**
 * Runs the calls of one headless.page in one process (`bykit daemon --stdio`). A busy PC takes
 * up to a second to create a process, and a call with four views made fourteen.
 *
 * It lives only as long as that call, so it holds no folder open afterwards. It must not start
 * a browser: ending it at a deadline ends only itself, never the browser of the session.
 */
export class BykitWorker {
  private readonly child: OffloadedChild;
  private readonly closed: Promise<void>;
  private chunks: Buffer[] = [];
  private size = 0;
  private ready = false;
  private ended = false;
  private waiting?: (line: string | undefined) => void;

  constructor(command: BykitCommand, options: { cwd: string; env: NodeJS.ProcessEnv }) {
    const args = ["daemon", "--stdio", "--ready"];
    args.push("--idle-seconds", String(WORKER_IDLE_SECONDS));
    args.push("--memory-mib", String(WORKER_MEMORY_MIB));
    this.child = spawnOffMainThread(command.file, [...(command.args ?? []), ...args], {
      ...options,
      windowsHide: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "drain",
      priority: "urgent",
    });
    this.child.stdout!.on("data", (chunk: Buffer) => this.read(chunk));
    this.child.stdin!.on("error", () => undefined);
    this.child.once("error", () => this.finish());
    this.closed = new Promise((resolve) => {
      this.child.once("close", () => {
        this.finish();
        resolve();
      });
    });
  }

  private read(chunk: Buffer) {
    this.size += chunk.byteLength;
    this.chunks.push(chunk);
    if (this.size > REPLY_LIMIT_BYTES) return this.kill();
    if (!chunk.includes(10)) return;
    const line = decodeLines(this.chunks);
    this.chunks = [];
    this.size = 0;
    this.answer(line);
  }

  private answer(line: string | undefined) {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.(line);
  }

  private finish() {
    this.ended = true;
    this.answer(undefined);
  }

  private kill() {
    this.child.kill("SIGKILL");
    this.finish();
  }

  /** Undefined when the worker did not run the call, which can then use a process of its own. */
  async run(
    args: string[],
    options: { deadlineMs: number; stop: AbortSignal },
  ): Promise<BykitRun | undefined> {
    const request = `${JSON.stringify({ args })}\n`;
    if (this.ended || Buffer.byteLength(request) > REQUEST_LIMIT_BYTES) return undefined;
    let timedOut = options.stop.aborted;
    if (timedOut) return STOPPED;
    const abort = () => {
      timedOut = true;
      this.kill();
    };
    const timer = setTimeout(abort, options.deadlineMs);
    timer.unref?.();
    options.stop.addEventListener("abort", abort, { once: true });
    const next = () => new Promise<string | undefined>((resolve) => (this.waiting = resolve));
    try {
      if (!this.ready) {
        const line = await next();
        if (timedOut) return STOPPED;
        if (!line) return undefined;
        this.ready = true;
        addLaunchStage("bykit", this.child.launchTiming);
      }
      const answer = next();
      this.child.stdin!.write(request);
      const line = await answer;
      if (timedOut) return STOPPED;
      // It can have acted on the page, so the call is not sent again.
      if (line === undefined)
        return { exitCode: null, stdout: "", stderr: "the bykit worker ended", timedOut: false };
      const reply = JSON.parse(line) as {
        code: number;
        stdout: string;
        stderr: string;
        rejected?: boolean;
        recycle?: boolean;
      };
      if (reply.rejected || reply.recycle) this.ended = true;
      if (reply.rejected) return undefined;
      const text = (value: string) =>
        value.slice(0, OUTPUT_LIMIT_BYTES).replace(/\r\n/g, "\n").trimEnd();
      return {
        exitCode: reply.code,
        stdout: text(reply.stdout),
        stderr: text(reply.stderr),
        timedOut: false,
      };
    } finally {
      clearTimeout(timer);
      options.stop.removeEventListener("abort", abort);
    }
  }

  /** Waits for the exit: until then the worker holds the conversation's folder open. */
  async end(): Promise<void> {
    this.child.stdin!.end();
    const timer = setTimeout(() => this.kill(), WORKER_EXIT_MS);
    await this.closed;
    clearTimeout(timer);
  }
}
