import { elapsedSince, monotonicNow } from "./time/timestamps";

/** An empty successful response is fresh, while a read with no success time is due. */
export function isReadFresh(
  successAt: number | undefined,
  staleAfterMs: number,
  now = monotonicNow(),
): boolean {
  return successAt !== undefined && now >= successAt && elapsedSince(successAt, now) < staleAfterMs;
}

/** Share one pending read per fully scoped key, including forced refreshes. */
export function coalesceRead<Key, Result>(
  inFlight: Map<Key, Promise<Result>>,
  key: Key,
  load: () => Promise<Result>,
): Promise<Result> {
  const pending = inFlight.get(key);
  if (pending) return pending;
  const read = Promise.resolve()
    .then(load)
    .finally(() => {
      if (inFlight.get(key) === read) inFlight.delete(key);
    });
  inFlight.set(key, read);
  return read;
}
