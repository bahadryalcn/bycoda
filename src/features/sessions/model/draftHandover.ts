/**
 * Sends that took a composer's message but have not saved it yet. Until they have, the saved draft
 * is the only copy a restart can bring back, so the emptied draft must not replace it.
 */
const holds = new Map<string, Set<Promise<unknown>>>();

/**
 * Call it while the composer submits. `settled` ends once the message is saved, or once the
 * composer has it back.
 */
export function holdDraftWrites(composerId: string, settled: Promise<unknown>): void {
  const current = holds.get(composerId) ?? new Set<Promise<unknown>>();
  holds.set(composerId, current.add(settled));
  const release = () => {
    current.delete(settled);
    if (!current.size && holds.get(composerId) === current) holds.delete(composerId);
  };
  settled.then(release, release);
}

/** Waits until nothing holds this composer's draft. Read the draft only after this. */
export async function draftWritesFree(composerId: string): Promise<void> {
  for (let current = holds.get(composerId); current; current = holds.get(composerId))
    await Promise.allSettled(current);
}
