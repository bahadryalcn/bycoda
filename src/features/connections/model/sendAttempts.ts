/**
 * Which saved messages are being sent right now, in any window. Each attempt holds a Web Lock, so
 * a crash, a reload or a closed window ends it without any cleanup.
 */
export type SendAttempt = {
  /** False when another window is sending this message. Then this one must not. */
  owned: Promise<boolean>;
  end: () => void;
};

const here = new Set<string>();
const listeners = new Set<() => void>();

const lockName = (environmentId: string, commandId: string) =>
  `bycoda.send-attempt:${JSON.stringify([environmentId, commandId])}`;

// shortcut: without locks only this window's attempts are known. The outbox and the Host still
// take a command id once. Replace it if a supported web view has no locks.
const windowLocks = (): LockManager | undefined =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

function changed(): void {
  for (const listener of listeners) listener();
}

export function subscribeSendAttempts(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Whether this window is sending the message. */
export function sendAttemptRunning(environmentId: string, commandId: string): boolean {
  return here.has(lockName(environmentId, commandId));
}

/** Starts an attempt. Undefined when this window is already sending the message. */
export function beginSendAttempt(
  environmentId: string,
  commandId: string,
): SendAttempt | undefined {
  const name = lockName(environmentId, commandId);
  if (here.has(name)) return undefined;
  here.add(name);
  changed();
  let release!: () => void;
  const ended = new Promise<void>((resolve) => {
    release = resolve;
  });
  const locks = windowLocks();
  const owned = new Promise<boolean>((resolve) => {
    if (!locks) return resolve(true);
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? ended : undefined;
      })
      .catch(() => resolve(false));
  });
  let running = true;
  return {
    owned,
    end: () => {
      if (!running) return;
      running = false;
      release();
      here.delete(name);
      changed();
    },
  };
}

/** Resolves once no window is sending the message: true if it had to wait for that. */
export async function sendAttemptEnded(
  environmentId: string,
  commandId: string,
  signal: AbortSignal,
): Promise<boolean> {
  const locks = windowLocks();
  if (!locks) return false;
  const name = lockName(environmentId, commandId);
  const free = await locks.request(
    name,
    { mode: "shared", ifAvailable: true },
    async (lock) => !!lock,
  );
  if (free) return false;
  await locks.request(name, { mode: "shared", signal }, async () => undefined);
  return true;
}
