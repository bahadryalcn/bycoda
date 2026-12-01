type Held = { name: string; shared: boolean };
type Options = { mode?: "shared" | "exclusive"; ifAvailable?: boolean; signal?: AbortSignal };
type Task = (lock: object | null) => unknown;

/** The parts of the Web Locks API that the app uses, shared by every window of one test. */
export function fakeLocks() {
  const held = new Set<Held>();
  const waiting = new Set<() => void>();
  const free = (name: string, shared: boolean) =>
    ![...held].some((lock) => lock.name === name && !(shared && lock.shared));
  return {
    request: async (name: string, options: Options | Task, given?: Task): Promise<unknown> => {
      const task = typeof options === "function" ? options : given!;
      const { mode, ifAvailable, signal }: Options = typeof options === "function" ? {} : options;
      const shared = mode === "shared";
      await Promise.resolve();
      if (ifAvailable && !free(name, shared)) return task(null);
      while (!free(name, shared))
        await new Promise<void>((resolve, reject) => {
          waiting.add(resolve);
          signal?.addEventListener("abort", () => reject(new Error("Aborted")));
        });
      const lock = { name, shared };
      held.add(lock);
      try {
        return await task(lock);
      } finally {
        held.delete(lock);
        for (const wake of waiting) wake();
        waiting.clear();
      }
    },
  };
}
