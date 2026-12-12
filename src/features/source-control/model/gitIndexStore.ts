import { CheckoutCache } from "./checkoutCache";
import {
  gitDiffFiles,
  gitDiffIndex,
  notifyGitChanged,
  subscribeGitChanged,
  type GitChangeScope,
  type GitDiffIndex,
} from "../../../platform/tauri/fs";
import { pathKey } from "../../../shared/lib/paths";

/**
 * One in-flight `git status` and one fresh result per checkout, shared by the
 * Changes panel, the file-tree decorations and the all-changes diff, which all
 * react to the same change event.
 */

/** How long a finished result still answers a request that names no age. */
export const GIT_INDEX_FRESH_MS = 300;

type Result = { value: GitDiffIndex; full: boolean; at: number; request: number };
type Flight = {
  promise: Promise<GitDiffIndex>;
  full: boolean;
  gen: number;
  startedAt: number;
};
type Entry = {
  gen: number;
  request: number;
  result: Result | null;
  flight: Flight | null;
  pendingReads: number;
};

const entries = new CheckoutCache<string, Entry>(
  (entry) => entry.pendingReads > 0,
  (entry) => entry.result,
);

function entryFor(cwd: string): Entry {
  let entry = entries.get(cwd);
  if (!entry) {
    entry = { gen: 0, request: 0, result: null, flight: null, pendingReads: 0 };
    entries.set(cwd, entry);
  }
  return entry;
}

export type GitIndexRequest = {
  /** Needs the branch/upstream sync fields, not just the file list. */
  full?: boolean;
  /** Oldest acceptable moment for a finished result or a started request. */
  since?: number;
};

/** Both local and full reads contain the complete file list and totals. */
export function peekGitIndex(cwd: string) {
  return entries.get(cwd)?.result ?? null;
}

/** A completed full index can also supply summary counts without another read. */
export function peekFullGitIndex(cwd: string) {
  const result = peekGitIndex(cwd);
  return result?.full ? result : null;
}

/**
 * A full index also answers a files-only request. A request is served by a
 * result that finished at or after `since`, else joins a request that started
 * at or after it, else starts a new one.
 */
export function fetchGitIndex(
  cwd: string,
  { full = false, since }: GitIndexRequest = {},
): Promise<GitDiffIndex> {
  const entry = entryFor(cwd);
  const floor = since ?? Date.now() - GIT_INDEX_FRESH_MS;
  const { result, flight } = entry;
  if (result && result.at >= floor && (result.full || !full)) {
    return Promise.resolve(result.value);
  }
  if (
    flight &&
    flight.gen === entry.gen &&
    (since === undefined || flight.startedAt >= since) &&
    (flight.full || !full)
  ) {
    return flight.promise;
  }
  const gen = entry.gen;
  const request = ++entry.request;
  const startedAt = Date.now();
  entry.pendingReads++;
  const started: Flight = {
    promise: (full ? gitDiffIndex(cwd) : gitDiffFiles(cwd))
      .then((value) => {
        const known = entry.result;
        // Completion order is not request order. Invalidation and a newer
        // accepted refresh both make this answer unfit to keep.
        if (entry.gen === gen && (!known || known.request < request)) {
          entry.result = { value, full, at: Date.now(), request };
        }
        return value;
      })
      .finally(() => {
        if (entry.flight === started) entry.flight = null;
        entry.pendingReads--;
        entries.refresh(cwd);
        entries.prune();
      }),
    full,
    gen,
    startedAt,
  };
  entry.flight = started;
  return started.promise;
}

/** Forget only the named checkout, or every result for an unscoped change. */
export function invalidateGitIndex(cwd?: string) {
  for (const [path, entry] of entries) {
    if (cwd !== undefined && pathKey(path) !== pathKey(cwd)) continue;
    entry.gen += 1;
    entry.result = null;
    entry.flight = null;
  }
}

/** For tests. */
export function resetGitIndexStore() {
  entries.clear();
}

/**
 * What a git-changed event says about itself, readable by its listeners while
 * the event is being delivered.
 * - `observed`: the announcer just read this state through the store, so the
 *   shared result is current and must not be dropped.
 * - `paths`: the only files whose contents may differ from what listeners last
 *   loaded. Absent means anything may have changed.
 */
export type GitChangeHint = {
  observed?: boolean;
  paths?: readonly string[];
  /** A user requested a fresh read without reporting a repository mutation. */
  refresh?: boolean;
};

let delivering: GitChangeHint | null = null;

export function notifyGitChangedWith(cwd: string, scope: GitChangeScope, hint: GitChangeHint) {
  const previous = delivering;
  delivering = hint;
  try {
    notifyGitChanged(cwd, scope);
  } finally {
    delivering = previous;
  }
}

/** Call synchronously from a git-changed listener. */
export function currentGitChangeHint(): GitChangeHint | null {
  return delivering;
}

// Registered when the module loads, ahead of every consumer's own listener, so
// a mutation drops the shared result before anyone asks for a fresh one.
if (typeof window !== "undefined") {
  try {
    subscribeGitChanged((change) => {
      // Refs can be shared by other worktrees. Their existing broadcast contract
      // stays global until notifications carry a common-repository identity.
      if (!delivering?.observed)
        invalidateGitIndex(change?.scope === "refs" ? undefined : change?.cwd);
    });
  } catch {
    // A partial fs mock in a test.
  }
}
