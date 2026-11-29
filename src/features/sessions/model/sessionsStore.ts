import { useLayoutEffect, useReducer, useRef } from "react";
import { createStore } from "zustand/vanilla";
import type { Block, Session } from "./session";
import {
  onlyRunningToolOutputChanged,
  streamingBlockUpdate,
  sameBlocksIgnoringStreamingText,
  sameSessionIgnoringStreamingText,
} from "./stableBlocks";

/**
 * Every session of this window. It lives outside `Workspace` so that a
 * streamed token re-renders the pane that shows it instead of the whole shell.
 */
const store = createStore<{ sessions: Session[]; revision: number }>(() => ({
  sessions: [],
  revision: 0,
}));

export function getSessions(): Session[] {
  return store.getState().sessions;
}

/** Monotonic per-window revision. Increments once per accepted sessions-array change,
 * including streaming text and reset; identity no-ops do not increment it.
 * Compare before expensive snapshots/fingerprints (Prompt 5); never use as a persisted ID.
 */
export function getSessionsRevision(): number {
  return store.getState().revision;
}

/** Same call shape as the React state setter it replaces; applies immediately. */
export function setSessions(update: SessionsUpdate): void {
  // An updater that itself sets sessions runs after the outer one has landed,
  // as a queued React update would, instead of being overwritten by it.
  if (applying) {
    nested.push(update);
    return;
  }
  applying = true;
  try {
    apply(update);
    while (nested.length > 0) apply(nested.shift()!);
  } finally {
    applying = false;
    nested.length = 0;
  }
}

type SessionsUpdate = Session[] | ((previous: Session[]) => Session[]);
let applying = false;
const nested: SessionsUpdate[] = [];
const sessionIndexes = new WeakMap<readonly Session[], Map<string, Session>>();
type SessionCommit = (
  previous: readonly Session[],
  next: readonly Session[],
  reset: boolean,
) => void;
const commitObservers = new Set<SessionCommit>();

/** Actual model commits, separate from the shell's throttled presentation. */
export function subscribeSessionCommits(observer: SessionCommit): () => void {
  commitObservers.add(observer);
  return () => {
    commitObservers.delete(observer);
  };
}
function notifySessionCommit(
  previous: readonly Session[],
  next: readonly Session[],
  reset: boolean,
) {
  for (const observer of commitObservers) {
    try {
      observer(previous, next, reset);
    } catch (error) {
      console.warn("Session commit observer failed", error);
    }
  }
}

function apply(update: SessionsUpdate): void {
  const previous = store.getState().sessions;
  const next = typeof update === "function" ? update(previous) : update;
  if (Object.is(next, previous)) return;
  try {
    store.setState({ sessions: next, revision: store.getState().revision + 1 });
  } finally {
    if (store.getState().sessions === next) notifySessionCommit(previous, next, false);
  }
}

/** Boot and tests: replaces the sessions and the shell's view of them. */
export function resetSessionsStore(initial: Session[]): void {
  const previous = store.getState().sessions;
  if (store.getState().sessions !== initial)
    store.setState({ sessions: initial, revision: store.getState().revision + 1 });
  notifySessionCommit(previous, initial, true);
  setShell(initial);
}

/** Subscribe to one session; re-renders only when that object's identity changes. */
export function selectSessionById(
  sessions: readonly Session[],
  id: string | undefined,
): Session | undefined {
  if (id === undefined) return undefined;
  let index = sessionIndexes.get(sessions);
  if (!index) {
    index = new Map();
    // Preserve find's first-match semantics, even for malformed duplicate IDs.
    for (const session of sessions) if (!index.has(session.id)) index.set(session.id, session);
    sessionIndexes.set(sessions, index);
  }
  return index.get(id);
}

/**
 * Re-renders through ordinary React state rather than `useSyncExternalStore`:
 * a store change then batches with the other `setState` calls made in the same
 * tick (tabs, focus, history), exactly as it did when sessions were component
 * state. A sync-lane store update would render sessions one step ahead of them.
 */
export function useStoreValue<State, Selected = State>(
  subscribe: (listener: () => void) => () => void,
  read: () => State,
  select: (state: State) => Selected = (state) => state as unknown as Selected,
  equal: (a: Selected, b: Selected) => boolean = Object.is,
): Selected {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const state = read();
  const selected = select(state);
  const latest = useRef({ read, select, equal, state, value: selected });
  const value = equal(latest.current.value, selected) ? latest.current.value : selected;
  useLayoutEffect(() => {
    latest.current = { read, select, equal, state, value };
    const currentState = read();
    if (!Object.is(currentState, state)) {
      const next = select(currentState);
      latest.current.state = currentState;
      if (!equal(next, value)) {
        latest.current.value = next;
        rerender();
      }
    }
  });
  useLayoutEffect(() => {
    const check = () => {
      const current = latest.current;
      const nextState = current.read();
      if (Object.is(current.state, nextState)) return;
      current.state = nextState;
      const next = current.select(nextState);
      if (!current.equal(next, current.value)) {
        current.value = next;
        rerender();
      }
    };
    const release = subscribe(check);
    check();
    return release;
  }, [subscribe]);
  return value;
}

/** Selector/equality subscriptions retain ordinary React batching, including tab changes. */
export function useSessionsSelector<T>(
  select: (sessions: Session[]) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  return useStoreValue(store.subscribe, getSessions, select, equal);
}

export function useSession(id: string | undefined): Session | undefined {
  return useStoreValue(store.subscribe, () => selectSessionById(store.getState().sessions, id));
}

/**
 * The shell can keep its snapshot while the transcript and open details sheet
 * follow streamed prose and tool output. Other block and session changes publish.
 */
export function isTextOnlyChange(shell: readonly Session[], next: readonly Session[]): boolean {
  if (shell === next) return true;
  if (shell.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    const a = shell[index];
    const b = next[index];
    if (a === b) continue;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    keys.delete("blocks");
    for (const key of keys) {
      if (!Object.is(a[key as keyof Session], b[key as keyof Session])) {
        return false;
      }
    }
    if (
      !sameBlocksIgnoringStreamedContent(a.blocks, b.blocks) &&
      !sameBlocksIgnoringLiveToolOutput(a.blocks, b.blocks)
    ) {
      return false;
    }
  }
  return true;
}

function sameBlocksIgnoringStreamedContent(previous: Block[], next: Block[]): boolean {
  return (
    streamingBlockUpdate(previous, next)?.kind === "tool-output" ||
    sameBlocksIgnoringStreamingText(previous, next)
  );
}

/**
 * True when `next` differs from `previous` only by the output of one tool call
 * that is still running: the same block with the same fields, except for the
 * output text growing. Like streamed text, the shell can skip these frames; the
 * pane showing the call reads the live store, and the call's completion changes
 * its status, which reaches the shell.
 */
function sameBlocksIgnoringLiveToolOutput(previous: Block[], next: Block[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  let changed = -1;
  for (let index = next.length - 1; index >= 0; index -= 1) {
    if (previous[index] === next[index]) continue;
    if (changed >= 0) return false;
    changed = index;
  }
  if (changed < 0) return true;
  return onlyRunningToolOutputChanged(previous[changed], next[changed]);
}

// The shell view: the last array handed to `Workspace`. It is compared against
// the store (not against the previous store value) so a non-text change after
// several text frames is detected relative to what the shell last saw, and the
// array it then adopts holds all the accumulated text.
let shell: Session[] = store.getState().sessions;
const shellListeners = new Set<() => void>();

function setShell(next: Session[]): void {
  if (shell === next) return;
  shell = next;
  for (const listener of [...shellListeners]) listener();
}

store.subscribe((state) => {
  if (!isTextOnlyChange(shell, state.sessions)) setShell(state.sessions);
});

export function subscribeShell(listener: () => void): () => void {
  shellListeners.add(listener);
  return () => {
    shellListeners.delete(listener);
  };
}

/** The array `useShellSessions` currently returns (also for tests). */
export function getShellSessions(): Session[] {
  return shell;
}
const getShell = getShellSessions;

/** What `Workspace` renders from: unchanged across text-only frames. */
export function useShellSessions(): Session[] {
  return useStoreValue(subscribeShell, getShell);
}

/**
 * Session fields that nothing rendered by `Workspace` reads: the pane's context
 * meter and cost line subscribe to their own session. Providers report them many
 * times per turn, so `Workspace` skips frames that change nothing else.
 */
const PANE_ONLY_METERS = new Set<string>(["usage", "context"]);

/** True when `next` differs from `previous` only in pane-only meter readings. */
export function isMeterOnlyChange(previous: readonly Session[], next: readonly Session[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    const a = previous[index];
    const b = next[index];
    if (a === b) continue;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (PANE_ONLY_METERS.has(key)) continue;
      if (!Object.is(a[key as keyof Session], b[key as keyof Session])) return false;
    }
  }
  return true;
}

/**
 * What `Workspace` renders from: the shell, minus meter-only frames. The array it
 * adopts on the next other change carries the accumulated readings. Code that
 * reacts to every change (persistence) listens with `subscribeShell`.
 */
export function useWorkspaceSessions(): Session[] {
  return useStoreValue<Session[]>(subscribeShell, getShell, undefined, isMeterOnlyChange);
}

/** `useSession` for a session pane. A hidden pane follows the shell instead of the
 * store: it skips streamed-text frames (its transcript is frozen while hidden) but
 * still receives status, approvals, tools and the accumulated text. */
export function usePaneSession(
  id: string | undefined,
  live: boolean,
  equal: (a: Session | undefined, b: Session | undefined) => boolean = Object.is,
): Session | undefined {
  return useStoreValue(
    live ? store.subscribe : subscribeShell,
    () => selectSessionById(live ? store.getState().sessions : shell, id),
    undefined,
    equal,
  );
}

/** A pane's transcript and open details sheet follow streamed content independently. */
export function sameOptionalSessionIgnoringStreamingText(
  a: Session | undefined,
  b: Session | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return sameSessionIgnoringStreamingText(a, b, sameBlocksIgnoringStreamedContent);
}

/**
 * The blocks `usePaneSession` would return, or `undefined` while `enabled` is
 * off. A disabled subscription never re-renders its component, so a caller can
 * take live blocks only while it needs them.
 */
export function usePaneSessionBlocks(
  id: string | undefined,
  live: boolean,
  enabled: boolean,
): Block[] | undefined {
  return useStoreValue(
    live ? store.subscribe : subscribeShell,
    () => (live ? store.getState().sessions : shell),
    (sessions) => (enabled ? selectSessionById(sessions, id)?.blocks : undefined),
  );
}

/** `useSessionsSelector` over the shell: skips streamed-text frames, so only use it
 * for selections that never read a block's text. */
export function useShellSessionsSelector<T>(
  select: (sessions: Session[]) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  return useStoreValue(subscribeShell, getShell, select, equal);
}

/**
 * Drop-in for the old `sessionsRef`: always reads the store's current sessions
 * (never the shell's lagging copy), and a write goes straight to the store.
 */
export const sessionsRef: { current: Session[] } = {
  get current() {
    return getSessions();
  },
  set current(value: Session[]) {
    setSessions(value);
  },
};

/** Every session with its live streamed text; re-renders on each store change. */
export function useLiveSessions(): Session[] {
  return useStoreValue(store.subscribe, getSessions);
}
