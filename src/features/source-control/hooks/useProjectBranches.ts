import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { CheckoutCache } from "../model/checkoutCache";
import { useCallback, useSyncExternalStore } from "react";
import { createStore } from "../../../shared/lib/store";
import { errorText } from "../../../shared/lib/errors";
import {
  gitBranches,
  isGitWatched,
  subscribeGitChanged,
  type GitBranches,
} from "../../../platform/tauri/fs";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { reportRemoteLoad, subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import {
  readMachineAvailability,
  useMachineAvailability,
} from "../../connections/public/machineAvailability";
import { isRemoteProjectPath } from "../../projects/public/recents";

export type ProjectBranchesState = {
  branches: GitBranches | null;
  /** First lookup for this cwd has finished, repo or not. */
  settled: boolean;
  /** The branch could not be read (machine unreachable or the request failed), as opposed to a
   * successful read that found no repository. `branches` is then the last known value, if any. */
  unreachable: boolean;
  /** Safe error message when reading branches failed (null when healthy or machine is offline). */
  error?: string | null;
  /** True while a refresh the user asked for is running. Background reads stay silent: every
   * subscriber (the composer among them) would render again for each window focus. */
  refreshing?: boolean;
  /** Coalesced manual refresh that respects machine availability. */
  refresh?: () => Promise<void>;
};

const NOOP_REFRESH = async () => {};

const PENDING: ProjectBranchesState = {
  branches: null,
  settled: false,
  unreachable: false,
  error: null,
  refreshing: false,
  refresh: NOOP_REFRESH,
};

type Entry = {
  cwd: string;
  state: ProjectBranchesState;
  listeners: ReturnType<typeof createStore<[]>>;
  inFlight: Promise<void> | null;
  pending: boolean;
  /** A change arrived while the window was hidden. */
  missed: boolean;
  unsubscribeGit: (() => void) | null;
  unsubscribeRecovery: (() => void) | null;
  onResume: (() => void) | null;
  stopForeground: (() => void) | null;
};

const entries = new CheckoutCache<string, Entry>(
  (entry) => entry.listeners.size > 0 || !!entry.inFlight,
  (entry) => entry.state,
);

function branchesEqual(a: GitBranches | null, b: GitBranches | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.current !== b.current ||
    a.detached !== b.detached ||
    a.branches.length !== b.branches.length
  ) {
    return false;
  }
  return a.branches.every((branch, index) => {
    const other = b.branches[index];
    return (
      other != null &&
      branch.name === other.name &&
      branch.current === other.current &&
      branch.remote === other.remote
    );
  });
}

function isExplicitNonRepositoryError(error: unknown): boolean {
  const message = errorText(error).trim();
  return /not a git repository \(or any/i.test(message) || /^not a git repository$/i.test(message);
}

function entryFor(cwd: string): Entry {
  const existing = entries.get(cwd);
  if (existing) return existing;
  const entry: Entry = {
    cwd,
    state: PENDING,
    listeners: createStore(),
    inFlight: null,
    pending: false,
    missed: false,
    unsubscribeGit: null,
    unsubscribeRecovery: null,
    onResume: null,
    stopForeground: null,
  };
  const refresh = () => {
    if (!readMachineAvailability(cwd).available) return Promise.resolve();
    return load(entry, true, true);
  };
  entry.state = { ...PENDING, refresh };
  entries.set(cwd, entry);
  return entry;
}

function updateState(entry: Entry, next: ProjectBranchesState) {
  entry.state = { ...next, refresh: entry.state.refresh ?? NOOP_REFRESH };
  entries.refresh(entry.cwd);
  entry.listeners.notify();
}

function publish(entry: Entry, branches: GitBranches | null) {
  // `settled` still has to flip on a lookup that found nothing, so an
  // unchanged `null` is only a no-op once the first one has landed.
  if (
    entry.state.settled &&
    !entry.state.unreachable &&
    !entry.state.error &&
    !entry.state.refreshing &&
    branchesEqual(entry.state.branches, branches)
  ) {
    return;
  }
  updateState(entry, {
    branches,
    settled: true,
    unreachable: false,
    error: null,
    refreshing: false,
  });
}

/** A failed read keeps the last known branches and marks them unverified. */
function publishFailure(entry: Entry, error: string) {
  if (entry.state.unreachable && entry.state.error === error && !entry.state.refreshing) {
    return;
  }
  updateState(entry, {
    branches: entry.state.branches,
    settled: true,
    unreachable: true,
    error,
    refreshing: false,
  });
}

/** Carry an already loaded snapshot into a separate picker webview before
 * mounting its controls. Subscribing still revalidates against Git. */
export function seedProjectBranches(cwd: string, branches: GitBranches) {
  if (cwd && cwd !== "~") publish(entryFor(cwd), branches);
}

function load(entry: Entry, force = false, manual = false): Promise<void> {
  if (entries.get(entry.cwd) !== entry) return Promise.resolve();
  if (manual && entry.state.settled && !entry.state.refreshing)
    updateState(entry, { ...entry.state, refreshing: true });
  if (entry.inFlight) {
    entry.pending ||= force;
    return entry.inFlight;
  }
  if (!force && document.hidden) return Promise.resolve();
  if (!readMachineAvailability(entry.cwd).available) return Promise.resolve();
  const run = (async () => {
    try {
      publish(entry, await gitBranches(entry.cwd));
      if (isRemoteProjectPath(entry.cwd)) reportRemoteLoad(entry.cwd, "branches");
    } catch (error) {
      if (isRemoteProjectPath(entry.cwd)) reportRemoteLoad(entry.cwd, "branches", error);
      // Git explicitly answered that the folder is not a repository: definite "no repository".
      if (isExplicitNonRepositoryError(error)) return publish(entry, null);
      // Otherwise keep the branches last known; the lookup still counts as settled so callers
      // stop waiting, but distinguish this read failure from "no repository" and offline state.
      publishFailure(entry, presentRemoteError(error, { explicit: true }));
    } finally {
      entry.inFlight = null;
      if (entry.pending) {
        entry.pending = false;
        void load(entry, true);
      }
      entries.prune();
    }
  })();
  entry.inFlight = run;
  return run;
}

function start(entry: Entry) {
  if (entry.onResume) return;
  void load(entry, true);
  // A watched checkout reports its own branch changes; focus only catches up
  // on one that arrived while hidden.
  entry.onResume = () => {
    if (document.hidden || (!entry.missed && isGitWatched(entry.cwd))) return;
    entry.missed = false;
    void load(entry, true);
  };
  entry.stopForeground = subscribeAppForeground(entry.onResume);
  document.addEventListener("visibilitychange", entry.onResume);
  // A machine that answers again replaces a last-known branch without user action.
  entry.unsubscribeRecovery = subscribeRemoteRecovered(() => {
    if (entry.state.unreachable) void load(entry, true);
  });
  entry.unsubscribeGit = subscribeGitChanged(
    () => {
      if (document.hidden) entry.missed = true;
      else void load(entry, true);
    },
    { cwd: entry.cwd, refsOnly: true },
  );
}

function stop(entry: Entry) {
  if (entry.onResume) {
    entry.stopForeground?.();
    entry.stopForeground = null;
    document.removeEventListener("visibilitychange", entry.onResume);
  }
  entry.unsubscribeGit?.();
  entry.unsubscribeRecovery?.();
  entry.unsubscribeRecovery = null;
  entry.onResume = null;
  entry.unsubscribeGit = null;
}

/** Branch list plus whether git has answered yet, for callers that must not
 *  confuse "still looking" with "not a repo". */
export function useProjectBranchesState(cwd: string, enabled: boolean): ProjectBranchesState {
  const active = enabled && Boolean(cwd) && cwd !== "~";
  // The last branches stay shown, but a machine that cannot be asked is not read.
  const readable = useMachineAvailability(cwd).available;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active || !readable) return () => undefined;
      const entry = entryFor(cwd);
      const unsubscribe = entry.listeners.subscribe(listener);
      if (entry.listeners.size === 1) start(entry);
      return () => {
        unsubscribe();
        if (entry.listeners.size === 0) stop(entry);
        entries.prune();
      };
    },
    [active, readable, cwd],
  );
  const getSnapshot = useCallback(() => {
    return active ? entryFor(cwd).state : PENDING;
  }, [active, cwd]);

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (!active || readable) return state;
  // An unreadable machine is never "still loading" or "no repo": report the cached branch.
  return {
    branches: state.branches,
    settled: true,
    unreachable: true,
    error: null,
    refreshing: false,
    refresh: NOOP_REFRESH,
  };
}

export function useProjectBranches(cwd: string, enabled: boolean): GitBranches | null {
  return useProjectBranchesState(cwd, enabled).branches;
}
