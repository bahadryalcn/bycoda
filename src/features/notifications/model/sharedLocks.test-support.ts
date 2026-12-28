type Request = { mode: "shared" | "exclusive"; grant: () => void };
type Task = (lock: object | null) => unknown;
type Options = { mode?: Request["mode"]; ifAvailable?: boolean };

/** The Web Locks of one app run: windows of a test that load the app's modules apart share it. */
export function sharedLocks() {
  const names = new Map<string, { held: Request[]; queue: Request[] }>();
  const request = (name: string, first: Options | Task, second?: Task) => {
    const task = second ?? (first as Task);
    const { mode = "exclusive", ifAvailable }: Options = second ? (first as Options) : {};
    const lock = names.get(name) ?? { held: [], queue: [] };
    names.set(name, lock);
    const free = () =>
      lock.queue[0]?.mode === "shared"
        ? lock.held.every((held) => held.mode === "shared")
        : !lock.held.length;
    const pump = () => {
      while (lock.queue.length && free()) {
        const next = lock.queue.shift()!;
        lock.held.push(next);
        next.grant();
      }
    };
    return new Promise((resolve, reject) => {
      if (ifAvailable && (lock.queue.length || lock.held.length)) return resolve(task(null));
      const entry: Request = {
        mode,
        grant: () =>
          void Promise.resolve({})
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              lock.held.splice(lock.held.indexOf(entry), 1);
              pump();
            }),
      };
      lock.queue.push(entry);
      pump();
    });
  };
  return { request };
}
