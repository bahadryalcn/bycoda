import { spawnOffMainThread } from "../../execution/spawn-worker";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";

const MAX_LINE_BYTES = 64 * 1024;
const KEPT_LINES = 20;
/** A killed process that never reports its end does not hold the job longer than this. */
const KILL_WAIT_MS = 5_000;

export type ClipSpawn = typeof spawnOffMainThread;
export type ClipCommand = {
  file: string;
  args: string[];
  /** Names the command in an error, for example "Rendering". */
  label: string;
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  onLine?: (line: string) => void;
};
export type ClipCommandRunner = (command: ClipCommand) => Promise<void>;

/** Splits process output into lines; each line is decoded on its own, so bad bytes stay local. */
function lineReader(onLine: (line: string) => void) {
  let pending = Buffer.alloc(0);
  return {
    push(chunk: Buffer) {
      pending = Buffer.concat([pending, chunk]);
      for (let end = pending.indexOf(10); end >= 0; end = pending.indexOf(10)) {
        onLine(pending.subarray(0, end).toString("utf8").trimEnd());
        pending = pending.subarray(end + 1);
      }
      if (pending.byteLength > MAX_LINE_BYTES) pending = Buffer.alloc(0);
    },
    end() {
      if (pending.byteLength) onLine(pending.toString("utf8").trimEnd());
      pending = Buffer.alloc(0);
    },
  };
}

/**
 * Runs one command without a shell. A cancel or the deadline ends its whole process tree (an
 * `ffmpeg` on PATH can be a launcher that starts the real one), and the promise settles only after
 * the process closed, so the caller can delete the files it held open.
 */
export async function runClipCommand(
  command: ClipCommand,
  spawn: ClipSpawn = spawnOffMainThread,
): Promise<void> {
  const { signal, label } = command;
  signal.throwIfAborted();
  const child = spawn(command.file, command.args, {
    cwd: command.cwd,
    stdin: "ignore",
    stdout: command.onLine ? "pipe" : "ignore",
    stderr: "pipe",
    windowsHide: true,
    killTreeOnKill: true,
  });
  await new Promise<void>((resolve, reject) => {
    const errors: string[] = [];
    let stopped: Error | undefined;
    let failure: Error | undefined;
    let killWait: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: Error) => {
      if (stopped) return;
      stopped = reason;
      child.kill("SIGKILL");
      killWait = setTimeout(() => settle(null), KILL_WAIT_MS);
    };
    const onAbort = () => stop(new Error(`${label} was cancelled.`));
    const deadline = setTimeout(
      () => stop(new Error(`${label} took too long and was stopped.`)),
      command.timeoutMs,
    );
    const output = command.onLine && lineReader(command.onLine);
    const problems = lineReader((line) => {
      if (!line.trim()) return;
      errors.push(line);
      if (errors.length > KEPT_LINES) errors.shift();
    });
    const settle = (code: number | null) => {
      clearTimeout(deadline);
      clearTimeout(killWait);
      signal.removeEventListener("abort", onAbort);
      output?.end();
      problems.end();
      if (stopped || failure) return reject(stopped ?? failure);
      if (code === 0) return resolve();
      const detail = (errors.at(-1) ?? "no output").replaceAll(command.cwd, "");
      reject(
        new Error(`${label} failed (${code ?? "stopped"}): ${truncateGraphemes(detail, 300)}`),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => output?.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => problems.push(chunk));
    child.once("error", (error: Error) => {
      failure = new Error(`${label} could not start: ${error.message}`);
    });
    child.once("close", (code: number | null) => settle(code));
    if (signal.aborted) onAbort();
  });
}
