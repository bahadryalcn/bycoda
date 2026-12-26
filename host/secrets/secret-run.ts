import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { spawnOffMainThread } from "../execution/spawn-worker";

/** Raw capture per stream; larger than the reported limit so redaction sees whole values. */
export const RAW_CAPTURE_BYTES = 128 * 1024;
export const OUTPUT_LIMIT_BYTES = 64 * 1024;
const KILL_GRACE_MS = 3_000;

export type RawRunResult = {
  exitCode: number | null;
  signal?: string;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** True when the stream produced more than the raw capture holds. */
  truncated: boolean;
};

const decode = (chunks: Buffer[]) =>
  new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));

/** Keeps at most `limit` UTF-8 bytes; a split character becomes a replacement character. */
export function limitBytes(
  text: string,
  limit = OUTPUT_LIMIT_BYTES,
): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return { text, truncated: false };
  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, limit)),
    truncated: true,
  };
}

function killTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return fallback();
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    fallback();
  }
}

/** Runs one shell command with a deadline. Never rejects; a command that cannot start reports
 * a generic failure (the message could echo environment values, so it is dropped). */
export function runShellCommand(options: {
  command: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
}): Promise<RawRunResult> {
  return new Promise((resolve) => {
    const windows = process.platform === "win32";
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hard: ReturnType<typeof setTimeout> | undefined;
    let child: Pick<EventEmitter, "on"> & {
      readonly pid?: number;
      stdout: Readable | null;
      stderr: Readable | null;
      kill(): boolean;
    };
    const finish = (exitCode: number | null, signal?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hard);
      resolve({
        exitCode,
        ...(signal ? { signal } : {}),
        timedOut,
        stdout: decode(out),
        stderr: decode(err),
        truncated,
      });
    };
    try {
      const env = { ...process.env, ...options.env };
      child = windows
        ? spawnOffMainThread(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `${options.command}
if ($LASTEXITCODE) { exit $LASTEXITCODE }`,
            ],
            { cwd: options.cwd, env, stdin: "ignore", killTreeOnKill: true },
          )
        : spawn("/bin/sh", ["-c", options.command], {
            cwd: options.cwd,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          });
    } catch {
      resolve({
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: "Command could not start.",
        truncated: false,
      });
      return;
    }
    const collect =
      (chunks: Buffer[], size: () => number, add: (n: number) => void) => (chunk: Buffer) => {
        const room = RAW_CAPTURE_BYTES - size();
        if (room <= 0) {
          truncated = true;
          return;
        }
        const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
        if (part.length < chunk.length) truncated = true;
        chunks.push(part);
        add(part.length);
      };
    child.stdout?.on(
      "data",
      collect(
        out,
        () => outBytes,
        (n) => (outBytes += n),
      ),
    );
    child.stderr?.on(
      "data",
      collect(
        err,
        () => errBytes,
        (n) => (errBytes += n),
      ),
    );
    child.stdout?.on("error", () => undefined);
    child.stderr?.on("error", () => undefined);
    child.on("error", () => {
      err.push(Buffer.from("Command could not start."));
      finish(null);
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) =>
      finish(code, signal ?? undefined),
    );
    timer = setTimeout(() => {
      timedOut = true;
      // The worker owns the Windows tree, including cancellation before PID delivery.
      if (windows) child.kill();
      else killTree(child.pid, () => child.kill());
      // A grandchild may keep the pipes open after the tree kill; do not wait for it.
      hard = setTimeout(() => finish(null, "SIGKILL"), KILL_GRACE_MS);
    }, options.timeoutMs);
  });
}
