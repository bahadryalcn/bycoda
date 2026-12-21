import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useMachineAvailability } from "../../connections/public/machineAvailability";
import { CheckoutCache } from "../model/checkoutCache";
import { useCallback, useSyncExternalStore } from "react";
import { createStore } from "../../../shared/lib/store";
import { isGitWatched, subscribeGitChanged } from "../../../platform/tauri/fs";
import { pathKey } from "../../../shared/lib/paths";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
import { currentGitChangeHint } from "../model/gitIndexStore";
import { listWorktrees, type Worktree, type Worktrees } from "../model/worktrees";
import { missingPathNamedIn } from "../model/checkoutSelection";

export type WorktreeStatusPatch = {
  dirty?: boolean | null;
  unpushed?: number | null;
  branch?: string | null;
  head?: string | null;
};

type Snapshot = { data?: Worktrees; error?: string; loading?: boolean };
type Entry = {
  key: string;
  light: boolean;
  cwd: string;
  snapshot: Snapshot;
  listeners: ReturnType<typeof createStore<[]>>;
  inFlight?: Promise<boolean>;
  activeLane?: "default" | "background";
  generation: number;
  pendingLane?: "default" | "background";
  stop?: () => void;
};

const EMPTY: Snapshot = {};
const entries = new CheckoutCache<string, Entry>(
  (entry) => entry.listeners.size > 0 || !!entry.inFlight,
  (entry) => entry.snapshot,
);
const OBSERVED_LIMIT = 256;
/** Fresh live status observed from diff index / diff stats / optimistic mutations, keyed by pathKey. */
const observedStatus = new Map<string, { patch: WorktreeStatusPatch; at: number }>();

function applyPatchToTree(tree: Worktree, patch: WorktreeStatusPatch): Worktree {
  const dirty = patch.dirty !== undefined ? patch.dirty : tree.dirty;
  const unpushed = patch.unpushed !== undefined ? patch.unpushed : tree.unpushed;
  const branch = patch.branch !== undefined ? patch.branch : tree.branch;
  const head = patch.head !== undefined && patch.head !== null ? patch.head : tree.head;
  if (
    dirty === tree.dirty &&
    unpushed === tree.unpushed &&
    branch === tree.branch &&
    head === tree.head
  )
    return tree;
  return { ...tree, dirty, unpushed, branch, head };
}

function overlayObserved(data: Worktrees, startedAt: number): Worktrees {
  if (observedStatus.size === 0) return data;
  let changed = false;
  const worktrees = data.worktrees.map((tree) => {
    const observed = observedStatus.get(pathKey(tree.path));
    if (!observed || observed.at <= startedAt) return tree;
    const next = applyPatchToTree(tree, observed.patch);
    if (next !== tree) changed = true;
    return next;
  });
  return changed ? { ...data, worktrees } : data;
}

/**
 * Push live status observed in `useDiffIndex`, `useProjectDiffStats` or optimistic mutations
 * directly into every cached worktree list so the header picker and overview stay in sync
 * without waiting for a full worktree re-probe.
 */
export function syncWorktreeCheckoutStatus(cwd: string, patch: WorktreeStatusPatch) {
  if (!cwd || cwd === "~") return;
  const key = pathKey(cwd);
  const previous = observedStatus.get(key)?.patch;
  const merged: WorktreeStatusPatch = {
    ...previous,
    ...(patch.dirty !== undefined ? { dirty: patch.dirty } : {}),
    ...(patch.unpushed !== undefined ? { unpushed: patch.unpushed } : {}),
    ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
    ...(patch.head !== undefined ? { head: patch.head } : {}),
  };
  observedStatus.delete(key);
  observedStatus.set(key, { patch: merged, at: monotonicNow() });
  while (observedStatus.size > OBSERVED_LIMIT)
    observedStatus.delete(observedStatus.keys().next().value as string);
  for (const entry of entries.values()) {
    const data = entry.snapshot.data;
    if (!data) continue;
    let changed = false;
    const worktrees = data.worktrees.map((tree) => {
      if (pathKey(tree.path) !== key) return tree;
      const next = applyPatchToTree(tree, patch);
      if (next !== tree) changed = true;
      return next;
    });
    if (changed) publish(entry, { ...entry.snapshot, data: { ...data, worktrees } });
  }
}

/** For tests. */
export function resetProjectWorktreesCache() {
  for (const entry of entries.values()) entry.stop?.();
  entries.clear();
  observedStatus.clear();
}

function entryFor(cwd: string, light: boolean): Entry {
  const key = `${light ? "light" : "full"}:${pathKey(cwd)}`;
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      light,
      cwd,
      snapshot: EMPTY,
      listeners: createStore(),
      generation: 0,
    };
    entries.set(key, entry);
  }
  return entry;
}

function publish(entry: Entry, snapshot: Snapshot) {
  const previous = entry.snapshot;
  entry.snapshot = snapshot;
  if (previous.data !== snapshot.data || previous.error !== snapshot.error)
    entries.refresh(entry.key);
  entry.listeners.notify();
}

function load(
  entry: Entry,
  lane: "default" | "background" = "default",
  invalidated = false,
): Promise<boolean> {
  if (entries.get(entry.key) !== entry) return Promise.resolve(false);
  if (entry.inFlight && !(lane === "default" && entry.activeLane === "background")) {
    // A Git mutation during a read needs a follow-up; repeated focus/open
    // events can share the request already in progress.
    if (invalidated && entry.pendingLane !== "default") entry.pendingLane = lane;
    return entry.inFlight;
  }
  const generation = ++entry.generation;
  const startedAt = monotonicNow();
  entry.activeLane = lane;
  entry.pendingLane = undefined;
  entry.inFlight = (async () => {
    let loaded = false;
    try {
      const raw = await listWorktrees(entry.cwd, {
        background: lane === "background",
        light: entry.light,
      });
      if (entry.generation !== generation) return false;
      const data = overlayObserved(raw, startedAt);
      publish(entry, { data, loading: false });
      loaded = true;
    } catch (error) {
      if (entry.generation !== generation) return false;
      // One listed worktree deleted from elsewhere fails the whole listing with a
      // "cannot change to" naming it: keep the list and mark that checkout missing.
      const listed = entry.snapshot.data;
      const vanished = missingPathNamedIn(
        presentRemoteError(error),
        listed?.worktrees.map((tree) => tree.path) ?? [],
      );
      if (listed && vanished) {
        publish(entry, {
          data: {
            ...listed,
            worktrees: listed.worktrees.map((tree) =>
              pathKey(tree.path) === pathKey(vanished) ? { ...tree, missing: true } : tree,
            ),
          },
          loading: false,
        });
        entry.inFlight = undefined;
        entries.prune();
        return true;
      }
      // A background failure must not replace a usable list with a loading or
      // error screen. The caller can still surface the error beside the list.
      publish(entry, { ...entry.snapshot, error: presentRemoteError(error), loading: false });
    }
    entry.inFlight = undefined;
    if (entry.pendingLane) {
      const pendingLane = entry.pendingLane;
      entry.pendingLane = undefined;
      return load(entry, pendingLane);
    }
    entries.prune();
    return loaded;
  })();
  publish(entry, { ...entry.snapshot, loading: true });
  return entry.inFlight;
}

function start(entry: Entry) {
  void load(entry);
  // A watched checkout reports worktree changes itself; focus only catches up
  // on one that arrived while hidden.
  let missed = false;
  const resume = () => {
    if (document.hidden || (!missed && isGitWatched(entry.cwd))) return;
    missed = false;
    void load(entry, "background");
  };
  const unsubscribe = subscribeGitChanged(
    () => {
      // Observed updates from useDiffIndex already pushed exact checkout state via
      // syncWorktreeCheckoutStatus; avoid firing a redundant full N-worktree probe.
      if (currentGitChangeHint()?.observed) return;
      if (document.hidden) missed = true;
      else void load(entry, "background", true);
    },
    { cwd: entry.cwd, refsOnly: true },
  );
  const stopAppForeground = subscribeAppForeground(resume);
  document.addEventListener("visibilitychange", resume);
  entry.stop = () => {
    unsubscribe();
    stopAppForeground();
    document.removeEventListener("visibilitychange", resume);
  };
}

/** Share cached working copies between settings and composers. Revalidation
 * never clears the last successful result, including across unmounts. */
export function useProjectWorktrees(cwd: string, enabled = true, mode: "light" | "full" = "full") {
  const light = mode === "light";
  const active = enabled && !!cwd && cwd !== "~";
  // The last worktrees stay shown, but a machine that cannot be asked is not read.
  const readable = useMachineAvailability(cwd).available;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active || !readable) return () => {};
      const entry = entryFor(cwd, light);
      const unsubscribe = entry.listeners.subscribe(listener);
      if (entry.listeners.size === 1) start(entry);
      return () => {
        unsubscribe();
        if (entry.listeners.size === 0) {
          entry.stop?.();
          entry.stop = undefined;
        }
        entries.prune();
      };
    },
    [active, readable, cwd, light],
  );
  const getSnapshot = useCallback(
    () => (active ? entryFor(cwd, light).snapshot : EMPTY),
    [active, cwd, light],
  );
  const refresh = useCallback(() => {
    return active && readable
      ? load(entryFor(cwd, light), "default", true)
      : Promise.resolve(false);
  }, [active, readable, cwd, light]);
  return {
    ...useSyncExternalStore(subscribe, getSnapshot, getSnapshot),
    refresh,
  };
}
