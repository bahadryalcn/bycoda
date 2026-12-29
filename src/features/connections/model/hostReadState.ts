import { pathKey } from "../../../shared/lib/paths";

/**
 * What this computer adds to the Hosts' `unread` marks: since when it follows each project, and
 * which marks it has just cleared itself.
 */
const SINCE_KEY = "bycoda.sessions.finishedSince.v1";

/** By project key, in the clock of the project's Host. Replaced on every change. */
let since: ReadonlyMap<string, number> | undefined;

/** When this window started, by this computer's clock. */
let startedAt = Date.now();

function readStoredSince(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SINCE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [rawKey, value] of Object.entries(parsed)) {
      if (!Number.isFinite(value)) continue;
      const key = pathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = value as number;
    }
    return out;
  } catch {
    return {};
  }
}

export function followedProjects(): ReadonlyMap<string, number> {
  since ??= new Map(Object.entries(readStoredSince()));
  return since;
}

/**
 * A turn of `project` counts as newly finished only when its Host saw it end after this time. A
 * project whose list was never read here has none yet, so its unread history does not light up.
 */
export function finishedSince(project: string, followed = followedProjects()): number {
  return followed.get(pathKey(project)) ?? Infinity;
}

/** Starts to follow the project, once, from the start of this window in the Host's clock: what
 * ended before is history, what ended since is new, however late the first list comes. */
export function followFinishedTurns(project: string, clockOffset: number): void {
  if (finishedSince(project) !== Infinity) return;
  const key = pathKey(project);
  const stored = readStoredSince();
  // Another window can have followed it first.
  const from = stored[key] ?? startedAt + clockOffset;
  since = new Map(followedProjects()).set(key, from);
  for (const listener of listeners) listener();
  try {
    localStorage.setItem(SINCE_KEY, JSON.stringify({ ...stored, [key]: from }));
  } catch {
    // Unwritable storage: the next start follows the project from then on.
  }
}

/** Replaced on every change, so a reader can subscribe to it. */
let viewed: ReadonlyMap<string, number> = new Map();
const listeners = new Set<() => void>();

function setViewed(next: ReadonlyMap<string, number>): void {
  viewed = next;
  for (const listener of listeners) listener();
}

/**
 * The owner looked at the session up to `revision` and its Host is being told. The list still
 * says unread until the Host answers, so without this the row would flash as Done.
 */
export function noteViewed(sessionId: string, revision: number): void {
  setViewed(new Map(viewed).set(sessionId, revision));
}

/** The Host refused: its mark decides again. */
export function forgetViewed(sessionId: string, revision: number): void {
  if (viewed.get(sessionId) !== revision) return;
  setViewed(new Map([...viewed].filter(([id]) => id !== sessionId)));
}

/** The revision each session was looked at here, by Host session id. */
export function viewedRevisions(): ReadonlyMap<string, number> {
  return viewed;
}

export function subscribeHostReadState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetHostReadStateForTests(): void {
  since = undefined;
  startedAt = Date.now();
  setViewed(new Map());
}
