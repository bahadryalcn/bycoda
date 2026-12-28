const ANNOUNCED_KEY = "bycoda.notifications.issues.announced.v1";
const MAX_ANNOUNCED = 1000;

/**
 * Announced issue events, newest last: what identifies the event, and the ids of the error
 * blocks announced for it. No ids means only a Host's session summary was announced so far.
 * Kept on disk, because a failed conversation stays failed: without it every app start would
 * announce each old failure again.
 */
const announced = new Map<string, readonly string[]>();

function readStored(): Map<string, readonly string[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ANNOUNCED_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return new Map();
    return new Map(
      parsed.filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          Array.isArray(entry[1]) &&
          entry[1].every((id) => typeof id === "string"),
      ),
    );
  } catch {
    return new Map();
  }
}

/** The error ids announced for this event, or undefined when it was never announced. */
export function announcedIssueErrors(key: string): readonly string[] | undefined {
  // Storage is read only for an event this window has not met, not on every render.
  return announced.get(key) ?? readStored().get(key);
}

export function rememberAnnouncedIssue(key: string, errors: readonly string[]): void {
  const remember = (entries: Map<string, readonly string[]>) => {
    entries.delete(key);
    entries.set(key, errors);
    while (entries.size > MAX_ANNOUNCED) entries.delete(entries.keys().next().value!);
  };
  remember(announced);
  try {
    // Merge at write time: another window may have announced something since.
    const stored = readStored();
    remember(stored);
    localStorage.setItem(ANNOUNCED_KEY, JSON.stringify([...stored]));
  } catch {
    // Unwritable storage means an issue may be announced again after a restart.
  }
}
