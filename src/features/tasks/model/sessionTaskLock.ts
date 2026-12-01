import { t } from "../../../shared/i18n";

/** How long one attempt may hold the lock, and how long another one waits for it. */
export const ATTEMPT_LIMIT_MS = 2 * 60_000;

/** When `over` is true, another attempt may run. This one must not send, save or remove anything. */
export type TaskAttempt = { over: boolean };

/**
 * Runs one attempt for a request at a time, in all windows. Without the lock nothing runs, because
 * two windows could each create a task.
 *
 * After the time limit the attempt fails and gives up the lock. This cannot lead to a second id:
 * if it had not sent anything, it no longer may, and if it had, its saved id is used again.
 */
export async function withTaskLock<T>(
  name: string,
  run: (attempt: TaskAttempt) => Promise<T>,
): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks)
    throw new Error(
      t("The app couldn’t make sure that only one task is created. Nothing was sent."),
    );
  const waiting = new AbortController();
  const waitTimer = setTimeout(() => waiting.abort(), ATTEMPT_LIMIT_MS);
  let entered = false;
  try {
    return await locks.request(name, { signal: waiting.signal }, async () => {
      entered = true;
      clearTimeout(waitTimer);
      return await withLimit(run);
    });
  } catch (error) {
    if (entered) throw error;
    throw new Error(
      waiting.signal.aborted
        ? t("The same request is still running in this or another window. Nothing was sent.")
        : t("The app couldn’t make sure that only one task is created. Nothing was sent."),
      { cause: error },
    );
  } finally {
    clearTimeout(waitTimer);
  }
}

async function withLimit<T>(run: (attempt: TaskAttempt) => Promise<T>): Promise<T> {
  const attempt: TaskAttempt = { over: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      attempt.over = true;
      reject(new Error(t("This took too long. Try again to check whether the task was created.")));
    }, ATTEMPT_LIMIT_MS);
  });
  try {
    return await Promise.race([run(attempt), limit]);
  } finally {
    clearTimeout(timer);
  }
}
