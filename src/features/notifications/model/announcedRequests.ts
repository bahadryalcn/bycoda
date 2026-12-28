import { AnnouncedRecord } from "./announcedRecord";

const WINDOWS_LOCK = "bycoda.notifications.windows";

/** Set once this window counts as open, so the record holds nothing from an earlier app start. */
let sharing = false;
const announced = new AnnouncedRecord("bycoda.notifications.requests.announced.v1", () => sharing);
let joining: Promise<void> | undefined;

/**
 * Every window holds this lock while it is open. One that finds it free is the first of an app
 * start: requests may have been answered and asked again meanwhile, so it starts a new record.
 * Without Web Locks each window keeps its own.
 */
function joinWindows(): Promise<void> {
  joining ??= new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.locks) return resolve();
    const { locks } = navigator;
    const stay = () => {
      locks
        .request(WINDOWS_LOCK, { mode: "shared" }, () => {
          sharing = true;
          resolve();
          return new Promise<never>(() => {});
        })
        .catch(() => resolve());
    };
    locks
      .request(WINDOWS_LOCK, { ifAvailable: true }, (free) => {
        if (free) {
          sharing = true;
          announced.clear();
        }
        // Queued before this lock is let go, so no other window gets it free in between.
        stay();
      })
      .catch(() => resolve());
  });
  return joining;
}

type RequestKind = "approval" | "question";

/** What a conversation asks the owner for, by its Host id. A list knows the run, a transcript the
 * request's id, and both know what a question says. */
export type AnnouncedRequest = {
  sessionId: string;
  kind: RequestKind;
  run?: string;
  prompt?: string;
  id?: number;
};

const requestKey = (sessionId: string, kind: RequestKind) => JSON.stringify([sessionId, kind]);
const differ = (a: string | undefined, b: string | undefined) => !!a && !!b && a !== b;

/** Whether the caller announces this request; of all windows and paths that ask, one gets yes. */
export async function claimRequest(request: AnnouncedRequest): Promise<boolean> {
  await joinWindows();
  const key = requestKey(request.sessionId, request.kind);
  const { run = "", prompt = "" } = request;
  const own = request.id === undefined ? [] : [String(request.id)];
  return announced.update((entries) => {
    const [knownRun, knownPrompt, ...ids] = entries.get(key) ?? [];
    const other = !entries.has(key) || differ(knownRun, run) || differ(knownPrompt, prompt);
    // One turn can ask twice at a time: a transcript that shows a second id has a second request.
    const second = !other && own.some((id) => ids.length && !ids.includes(id));
    entries.delete(key);
    if (other) entries.set(key, [run, prompt, ...own]);
    // Whether it still is the same run is only known again once a list says so.
    else if (second) entries.set(key, [run, prompt || knownPrompt, ...ids, ...own]);
    else entries.set(key, [run || knownRun, prompt || knownPrompt, ...new Set([...ids, ...own])]);
    return other || second;
  });
}

/** The request is answered: a loaded transcript no longer shows its `id`, or a fresh list row
 * stopped asking for it. The next one like it is new. */
export async function clearRequest(request: AnnouncedRequest): Promise<void> {
  await joinWindows();
  await announced.update((entries) => {
    const key = requestKey(request.sessionId, request.kind);
    const [run, prompt, ...ids] = entries.get(key) ?? [];
    if (request.id === undefined) {
      // A list that lags behind must not clear the request that came after its own.
      if (!differ(run, request.run) && !differ(prompt, request.prompt)) entries.delete(key);
      return false;
    }
    const id = String(request.id);
    if (!ids.includes(id)) return false;
    const open = ids.filter((other) => other !== id);
    if (open.length) entries.set(key, [run, prompt, ...open]);
    else entries.delete(key);
    return false;
  });
}

export function resetAnnouncedRequestsForTests(): void {
  sharing = false;
  joining = undefined;
  announced.clear();
}
