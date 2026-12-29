import { statSync } from "node:fs";
import { join } from "node:path";
import { probeHostOwner } from "./owner";
import { readStateFileSync } from "./storage/atomic-write";

export type RunningHost = { pid: number; port: number; secret: string };

/** Total time a stopping Host may spend draining before it force-exits. */
export const HOST_SHUTDOWN_DEADLINE_MS = 45_000;

/** How long a stopping caller waits for the Host to exit. It outlasts the Host's
 * own forced exit: a drain stuck on an open request still ends by that deadline,
 * and giving up earlier failed every upgrade while the old Host was still leaving. */
export const HOST_STOP_WAIT_MS = HOST_SHUTDOWN_DEADLINE_MS + 15_000;

/** 180 s at the 100 ms poll below; shared between manual `start` and `service install`. */
export const HOST_START_WAIT_ATTEMPTS = 1800;
export const HOST_START_WAIT_POLL_MS = 100;

export type DetachedHostChild = {
  pid?: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
  off?(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
};

/**
 * Waits for a detached `serve` child to publish `running.json` for its exact PID.
 * Fails promptly on spawn error or early exit, ignores other PIDs, and leaves an
 * unconfirmed live boot running at timeout rather than killing or misreporting it.
 */
export async function waitForDetachedHostStart(options: {
  directory: string;
  child: DetachedHostChild;
  readRunning?: () => RunningHost | undefined;
  attempts?: number;
  pollMs?: number;
}): Promise<RunningHost> {
  const readRunning = options.readRunning ?? (() => readRunningHost(options.directory));
  const attempts = options.attempts ?? HOST_START_WAIT_ATTEMPTS;
  const pollMs = options.pollMs ?? HOST_START_WAIT_POLL_MS;
  const logPath = join(options.directory, "host.log");

  let spawnError: Error | undefined;
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined =
    options.child.exitCode !== null || options.child.signalCode !== null
      ? { code: options.child.exitCode, signal: options.child.signalCode }
      : undefined;
  let wake: (() => void) | undefined;
  const onError = (error: Error) => {
    spawnError = error;
    wake?.();
  };
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exited = { code, signal };
    wake?.();
  };
  options.child.once("error", onError);
  options.child.once("exit", onExit);

  const checkTerminal = () => {
    if (spawnError) {
      throw new Error(`Host failed to launch: ${spawnError.message}. See ${logPath}`, {
        cause: spawnError,
      });
    }
    if (exited) {
      const detail =
        exited.code !== null
          ? `exited with code ${exited.code}`
          : exited.signal
            ? `exited on signal ${exited.signal}`
            : "exited before becoming ready";
      throw new Error(`Host failed to start (${detail}). See ${logPath}`);
    }
  };

  try {
    checkTerminal();
    for (let attempt = 0; attempt < attempts; attempt++) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wake = undefined;
          resolve();
        }, pollMs);
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
      });
      const state = readRunning();
      if (state && options.child.pid !== undefined && state.pid === options.child.pid) {
        return state;
      }
      checkTerminal();
    }
    throw new Error(
      `Host start was not confirmed within ${Math.round((attempts * pollMs) / 1000)} s; process${options.child.pid ? ` ${options.child.pid}` : ""} may still be starting. Check status and ${logPath}`,
    );
  } finally {
    options.child.off?.("error", onError);
    options.child.off?.("exit", onExit);
  }
}

/** Only a confirmed missing process (ESRCH) counts as exited. A reused PID or a denied
 * probe reads as running, which keeps callers waiting or probing as before. */
function hostProcessExited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The recorded Host, unless its process has exited: a Host that force-exits at its
 * shutdown deadline skips the cleanup that removes running.json. The stale file stays;
 * the next Host overwrites it. */
export function readRunningHost(directory: string): RunningHost | undefined {
  const state = readHostRecord(directory);
  return state && !hostProcessExited(state.pid) ? state : undefined;
}

/** True once running.json is gone or still names `pid` and that process has exited.
 * Unreadable state or another Host's record keeps a stopping caller waiting. */
export function hostStateReleased(directory: string, pid: number): boolean {
  // Only a confirmed missing file counts as gone; a denied or failed stat keeps waiting.
  try {
    if (!statSync(join(directory, "running.json"), { throwIfNoEntry: false })) return true;
  } catch {
    return false;
  }
  return readHostRecord(directory)?.pid === pid && hostProcessExited(pid);
}

/** The recorded Host whether or not it still runs; use `readRunningHost` for liveness.
 * Retain corrupt metadata: removing it could hide an owner from another CLI reader. */
export function readHostRecord(directory: string): RunningHost | undefined {
  const result = readStateFileSync(
    join(directory, "running.json"),
    (text): RunningHost => {
      const value: unknown = JSON.parse(text);
      if (!value || typeof value !== "object") throw new Error("Invalid Host lifecycle state");
      const state = value as RunningHost;
      if (
        !Number.isSafeInteger(state.pid) ||
        state.pid < 1 ||
        !Number.isSafeInteger(state.port) ||
        state.port < 1 ||
        state.port > 65_535 ||
        typeof state.secret !== "string" ||
        !state.secret
      )
        throw new Error("Invalid Host lifecycle state");
      return state;
    },
    { quarantine: false },
  );
  return result.value;
}

/** During normal shutdown the Host removes running.json before the store finishes closing. */
export async function hostShutdownComplete(directory: string, pid: number): Promise<boolean> {
  return hostStateReleased(directory, pid) && (await probeHostOwner(directory)) === "stopped";
}

/** An unreachable endpoint or missing lifecycle file is not proof that work stopped. */
export async function verifyHostStopped(directory: string): Promise<void> {
  const owner = await probeHostOwner(directory);
  if (owner !== "stopped")
    throw new Error(
      owner === "active"
        ? "Host still owns its data directory, but lifecycle state is unavailable or unreachable; stop was not confirmed"
        : "Host status is unknown; lifecycle state or process ownership could not be verified",
    );
}
