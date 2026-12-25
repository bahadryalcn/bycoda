import { withTimeout } from "../../../shared/lib/withTimeout";

/** How long a Stop that the Host accepted may wait for the turn to end before it reads the run. */
export const REMOTE_STOP_CONFIRM_MS = 15_000;

/** What the Host reports about one conversation: enough to tell whether an exact run is over. */
export type StopRunState = { status: string; runId?: string; revision?: number };

/** The Host accepted the Stop, but the turn was still running when the wait ran out. */
export class StopUnconfirmedError extends Error {
  constructor() {
    super("The Host has not confirmed that the turn stopped.");
    this.name = "StopUnconfirmedError";
  }
}

/**
 * Whether the run a Stop named is over. A settled run keeps its id and says so in its status; a
 * different run id means a newer run replaced it. A snapshot read in the background may still be
 * older than the Stop, so a different id counts only once its revision passed `floor`; a read the
 * Host just answered is current and needs no floor.
 */
export function stopRunEnded(state: StopRunState, runId: string, floor?: number): boolean {
  if (state.runId === runId) return state.status !== "running";
  if (!state.runId) return false;
  return floor === undefined || (state.revision ?? 0) > floor;
}

type Attempt = { viewId: string; runId: string; floor?: number; finish: () => void };
const attempts = new Map<string, Attempt>();
const holds = new Map<symbol, string>();
const listeners = new Set<() => void>();

export function resetRemoteStopsForTests(): void {
  // End each wait too: its timer would otherwise read the Host in the middle of a later test.
  for (const attempt of attempts.values()) attempt.finish();
  attempts.clear();
  holds.clear();
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

export function subscribeRemoteStopping(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a Stop for this conversation is on its way: the Stop button shows its loading state. */
export function isRemoteTurnStopping(viewId: string): boolean {
  for (const attempt of attempts.values()) if (attempt.viewId === viewId) return true;
  for (const held of holds.values()) if (held === viewId) return true;
  return false;
}

/**
 * Marks a Stop as requested before its run is known (the message is still being sent or the
 * session still being created). The sending step ends it when it has sent that Stop; it also
 * expires, so a lost send can never leave the button loading.
 */
export function holdRemoteStopping(viewId: string, ms = REMOTE_STOP_CONFIRM_MS): () => void {
  const key = Symbol(viewId);
  holds.set(key, viewId);
  notify();
  const timer = setTimeout(release, ms);
  function release() {
    clearTimeout(timer);
    if (holds.delete(key)) notify();
  }
  return release;
}

/** The Host's snapshots feed this: a turn that ended settles its pending Stop. */
export function observeRemoteStop(viewId: string, state: StopRunState): void {
  for (const attempt of attempts.values())
    // Until the Host's answer fixes the floor, a snapshot of another run may be an older one.
    if (
      attempt.viewId === viewId &&
      stopRunEnded(state, attempt.runId, attempt.floor ?? Number.POSITIVE_INFINITY)
    )
      attempt.finish();
}

export type RemoteStopRequest = {
  /** The conversation the Stop button belongs to. */
  viewId: string;
  /** The exact run to stop, as the Host named it. */
  runId: string;
  /** Identity of that run on that Host; every Stop for it shares one attempt. */
  runKey: string;
  /** Sends the Stop. Called at most once per attempt. */
  dispatch: () => Promise<{ revision?: number } | void>;
  /** A fresh read of the conversation from the Host. */
  read: () => Promise<StopRunState>;
  /** The Host accepted the Stop, but the turn did not end in time. */
  onUnconfirmed: (error: StopUnconfirmedError) => void;
  confirmMs?: number;
};

/**
 * One Stop per run. A second request for the same run while one is on its way does nothing.
 * Resolves once the Host accepted the Stop, or the run is known to be over already (a Stop for a
 * finished or replaced run is not an error). Rejects when the Host could not be asked and the run
 * may still be going; the caller shows that, and Stop can be pressed again. After acceptance the
 * attempt stays until the turn ends so the button keeps loading; if the turn does not end in
 * time, `onUnconfirmed` is told and Stop is usable again.
 */
export async function requestRemoteStop(request: RemoteStopRequest): Promise<void> {
  if (attempts.has(request.runKey)) return;
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const attempt: Attempt = { viewId: request.viewId, runId: request.runId, finish };
  attempts.set(request.runKey, attempt);
  notify();
  const leave = () => {
    if (attempts.get(request.runKey) === attempt) attempts.delete(request.runKey);
    notify();
  };
  try {
    const receipt = await request.dispatch();
    attempt.floor = receipt?.revision;
  } catch (error) {
    // Ask the Host about the exact run instead of judging the failure by its text.
    const state = await request.read().catch(() => undefined);
    leave();
    if (state && stopRunEnded(state, request.runId)) return;
    throw error;
  }
  void waitForEnd(request, ended)
    .catch(() => request.onUnconfirmed(new StopUnconfirmedError()))
    .finally(leave);
}

async function waitForEnd(request: RemoteStopRequest, ended: Promise<void>): Promise<void> {
  try {
    await withTimeout(ended, request.confirmMs ?? REMOTE_STOP_CONFIRM_MS, "Host Stop confirmation");
  } catch {
    const state = await request.read().catch(() => undefined);
    if (!state || !stopRunEnded(state, request.runId)) throw new StopUnconfirmedError();
  }
}
