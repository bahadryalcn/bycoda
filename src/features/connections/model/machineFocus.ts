/** Machines the user is working in right now: the machine of an open remote project or of a
 * machine settings view. Every machine that is down keeps being redialed (`remoteReconnect`); focus
 * only makes its next attempt immediate, and lets one that waits for a sign-in be re-checked. */

const counts = new Map<string, number>();
const listeners = new Set<(environmentId: string) => void>();

/** Down and unfocused: pollers ask this rarely on their own; recovery wakes them when it answers. */
export const UNFOCUSED_OFFLINE_CHECK_MS = 5 * 60_000;

export const isMachineFocused = (environmentId: string) => (counts.get(environmentId) ?? 0) > 0;

/** Marks the machine focused until the returned release runs. */
export function focusMachine(environmentId: string): () => void {
  const previous = counts.get(environmentId) ?? 0;
  counts.set(environmentId, previous + 1);
  if (previous === 0) listeners.forEach((listener) => listener(environmentId));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (counts.get(environmentId) ?? 1) - 1;
    if (next > 0) counts.set(environmentId, next);
    else counts.delete(environmentId);
  };
}

/** Hears a machine becoming focused, so a down machine is checked at once. */
export function subscribeMachineFocused(listener: (environmentId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
