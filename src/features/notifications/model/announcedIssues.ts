import { AnnouncedRecord, keepNewest, MAX_ANNOUNCED } from "./announcedRecord";

/**
 * Each issue, with the ids of the error blocks announced for it. No ids means only a Host's
 * session summary was announced so far. Kept on disk, because a failed conversation stays failed:
 * without it every app start would announce each old failure again.
 */
const issues = new AnnouncedRecord("bycoda.notifications.issues.announced.v1");
const finishes = new AnnouncedRecord("bycoda.notifications.finishes.announced.v1");

/** Decided in this window before, so a render that says the same again costs nothing. */
const settled = new Set<string>();

/**
 * Whether the caller announces this issue; of all windows and paths that ask, one gets yes.
 * `error` is the transcript's error block. A summary does not know it, so the first block after
 * a summary's announcement is that same issue.
 */
export async function claimIssue(key: string, error?: string): Promise<boolean> {
  const event = JSON.stringify([key, error]);
  if (settled.has(event)) return false;
  settled.add(event);
  keepNewest(settled);
  return issues.update((entries) => {
    const known = entries.get(key);
    if (known && (error === undefined || known.includes(error))) return false;
    entries.delete(key);
    const errors = [...(known ?? []), ...(error === undefined ? [] : [error])];
    entries.set(key, errors.slice(-MAX_ANNOUNCED));
    return !known || known.length > 0;
  });
}

/** What a source knows about a turn that ended. A list and a transcript share the first two. */
export type EndedTurn = {
  /** The Host's run. */
  run?: string;
  endedAt?: number;
  /** Names the turn when neither is known: its message, or when its row was last active. */
  otherwise: string;
};

export function endedTurnNames({ run, endedAt, otherwise }: EndedTurn): string[] {
  const names = [...(run ? [`run:${run}`] : []), ...(endedAt ? [`end:${endedAt}`] : [])];
  return names.length ? names : [`otherwise:${otherwise}`];
}

/** Whether nobody has dealt with the end of this turn yet, under any of the names it has here. */
export function claimFinish(sessionId: string, turn: EndedTurn): Promise<boolean> {
  const keys = endedTurnNames(turn).map((name) => JSON.stringify([sessionId, name]));
  return finishes.update((entries) => {
    const known = keys.some((key) => entries.has(key));
    for (const key of keys) entries.set(key, []);
    return !known;
  });
}
