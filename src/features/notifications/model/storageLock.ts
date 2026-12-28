/**
 * Runs `mutate` alone among the app's windows, so a read and the write that follows it are one
 * step. The lock goes with the window that holds it, also when that window crashes.
 */
export function withStorageLock<T>(name: string, mutate: () => T): T | Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return mutate();
  let entered = false;
  return navigator.locks
    .request(name, () => {
      entered = true;
      return mutate();
    })
    .catch((error: unknown) => {
      // Unsupported/denied Web Locks retain the existing storage fallback. Never
      // replay a mutation when a callback itself failed after entering the lock.
      if (entered) throw error;
      return mutate();
    });
}
