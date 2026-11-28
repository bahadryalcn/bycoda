/**
 * One-off transcript reads for remote tabs that are hidden. A hidden tab reads no
 * transcript on its own, so when its machine's list shows a different state (finished,
 * asking, failed, waiting) the app asks the tab to read once. A request for a tab that
 * is not mounted yet (asleep or still loading) waits until it registers.
 */
const readers = new Map<string, () => void>();
const pending = new Set<string>();

export function registerRemoteStatusReader(shellId: string, read: () => void): () => void {
  readers.set(shellId, read);
  if (pending.delete(shellId)) read();
  return () => {
    if (readers.get(shellId) === read) readers.delete(shellId);
  };
}

export function requestRemoteStatusRead(shellId: string): void {
  const read = readers.get(shellId);
  if (read) read();
  else pending.add(shellId);
}

/** Drops waiting requests of tabs that are gone. */
export function forgetRemoteStatusReads(openShellIds: ReadonlySet<string>): void {
  for (const id of pending) if (!openShellIds.has(id)) pending.delete(id);
}
