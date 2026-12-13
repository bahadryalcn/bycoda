import { CheckoutCache } from "../model/checkoutCache";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import {
  subscribeGitChanged,
  type GitChangedFile,
  type GitChangeScope,
  type GitDiffIndex,
} from "../../../platform/tauri/fs";
import { invalidateWatchedFiles } from "../../files/public/fileWatch";
import { isRemoteProjectPath } from "../../projects/public/recents";
import { remotePollDue, reportRemoteLoad } from "../../connections/public/remoteHealth";
import { useMachineAvailability } from "../../connections/public/machineAvailability";
import { useGracedFailure } from "../../connections/public/transientFailure";
import { sameConflicts } from "../model/conflictSection";
import { gitPanelRuntime } from "../model/gitPanelState";
import {
  fetchGitIndex,
  peekGitIndex,
  peekFullGitIndex,
  notifyGitChangedWith,
  type GitChangeHint,
} from "../model/gitIndexStore";
import {
  ACTIVE_PROJECT_REFRESH_MS,
  GIT_PANEL_ENTRY_FRESH_MS,
  GIT_PANEL_FOCUS_FRESH_MS,
} from "../model/gitRefreshPolicy";
import { applyProjectIndexStats } from "./useProjectDiffStats";
import { syncWorktreeCheckoutStatus } from "./useProjectWorktrees";

function publishWorktreeStatus(cwd: string, index: GitDiffIndex) {
  if (index.repository === false) return;
  const changed = index.files.length + (index.conflicts?.length ?? 0) > 0;
  const unpushed = index.upstream ? Math.max(0, index.ahead) : index.headPushed ? 0 : undefined;
  syncWorktreeCheckoutStatus(cwd, {
    dirty: changed,
    ...(unpushed !== undefined ? { unpushed } : {}),
    branch: index.branch,
    head: index.head,
  });
}

const indexByCwd = new CheckoutCache<string, GitDiffIndex>();

/** Observations already contain a fresh index; mutations need a new read. */
let announcingObservedChange = false;

export function announceGitChange(cwd: string, scope: GitChangeScope, hint: GitChangeHint = {}) {
  announcingObservedChange = hint.observed === true;
  try {
    notifyGitChangedWith(cwd, scope, hint);
  } finally {
    announcingObservedChange = false;
  }
}

export function useDiffIndex(
  cwd: string,
  wanted: boolean,
  polling: boolean,
  panel: RefObject<HTMLDivElement | null>,
  previewFiles = false,
): {
  index: GitDiffIndex | null;
  fileIndex: GitDiffIndex | null;
  reload: () => void;
  /** Rereads fresh and announces only a change it finds. */
  recheck: () => void;
  showOptimistic: (next: GitDiffIndex, options?: { publishStats: boolean }) => void;
  error: string | null;
  loading: boolean;
  /** The read on entry or explicit refresh has not answered yet; a cached index may be stale. */
  checking: boolean;
} {
  // A remote project keeps its last good index when a load fails; the failure
  // is shown by `ChangedFiles`.
  const remote = isRemoteProjectPath(cwd);
  // A machine that cannot be asked gets no reads; they start once it is available again.
  const available = useMachineAvailability(cwd).available;
  const enabled = wanted && available;
  const [index, setIndex] = useState<GitDiffIndex | null>(() => peekDiffIndex(cwd));
  const [preview, setPreview] = useState<GitDiffIndex | null>(null);
  const [nonce, setNonce] = useState(0);
  const [failure, setFailure] = useState<{ cwd: string; cause: unknown } | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(enabled);
  const handledRefresh = useRef({ cwd, nonce: 0 });
  const retryRun = useRef<(() => Promise<void>) | null>(null);
  const failedRead = useRef<{ cwd: string; at: number } | null>(null);
  const indexRef = useRef(index);
  useLayoutEffect(() => {
    indexRef.current = index;
  }, [index]);
  // An optimistic index is on screen and its git command may still be
  // running: a poll that started earlier must not put the old rows back.
  const holdRef = useRef(false);
  // The caller of `reload` announces its change itself.
  const announcedRef = useRef(false);
  // The index on screen is this panel's own prediction of a finished action,
  // not a cached read that may be stale: its confirming reload shows no loader.
  const predictedRef = useRef(false);
  const reload = useCallback(() => {
    predictedRef.current = holdRef.current;
    holdRef.current = false;
    announcedRef.current = true;
    setNonce((value) => value + 1);
  }, []);
  // A fresh read after work that may have changed nothing (a background fetch): the read
  // announces only what it actually finds changed, as a poll does.
  const recheck = useCallback(() => {
    predictedRef.current = false;
    announcedRef.current = false;
    setNonce((value) => value + 1);
  }, []);
  const showOptimistic = useCallback(
    (predicted: GitDiffIndex, options?: { publishStats: boolean }) => {
      holdRef.current = true;
      setPreview(null);
      const next = reuseFiles(indexRef.current, predicted);
      indexByCwd.set(cwd, next);
      indexRef.current = next;
      setIndex(next);
      if (options?.publishStats) applyProjectIndexStats(cwd, next);
      publishWorktreeStatus(cwd, next);
    },
    [cwd],
  );

  useEffect(() => {
    if (!enabled || !cwd || cwd === "~") {
      // The read that met the outage failed; its retry backoff must not delay the recovery read.
      if (!available) failedRead.current = null;
      return;
    }
    const releaseCache = indexByCwd.retain(cwd);
    const cached = peekDiffIndex(cwd);
    if (cached && !sameIndex(indexRef.current, cached)) {
      indexRef.current = cached;
      setIndex(cached);
    }
    let cancelled = false;
    let inFlight = false;
    let pending = false;

    const load = async (fresh = false, maxAgeMs = ACTIVE_PROJECT_REFRESH_MS) => {
      if (inFlight) {
        pending ||= fresh;
        return;
      }
      if (document.hidden && !fresh) return;
      if (
        !fresh &&
        failedRead.current?.cwd === cwd &&
        Date.now() - failedRead.current.at < ACTIVE_PROJECT_REFRESH_MS
      )
        return;
      inFlight = true;
      if (fresh) setPreview(null);
      setLoading(!indexRef.current);
      let previewOpen = true;
      try {
        const since = fresh ? Date.now() : Date.now() - maxAgeMs + 1;
        // On first entry share the badge's local read. Only the full read can
        // enable branch actions or publish upstream state to other views.
        const cachedFiles = peekGitIndex(cwd);
        const recent = cachedFiles && cachedFiles.at >= since ? cachedFiles : null;
        if (previewFiles && !fresh && (recent ? !recent.full : !indexRef.current)) {
          // Start the full read immediately. A slow badge must not delay branch actions
          // or replace a newer full result when it eventually answers.
          const preview = async () => {
            try {
              const local = await fetchGitIndex(cwd, { since });
              if (
                previewOpen &&
                !cancelled &&
                !holdRef.current &&
                !pending &&
                peekGitIndex(cwd)?.value === local
              )
                setPreview(local);
            } catch {
              // Older hosts may only support the full read, which owns recovery.
            }
          };
          void preview();
        }
        // Reopening may reuse a recent full index; explicit refresh and known
        // changes always read beyond the shared cache.
        const read = await fetchGitIndex(cwd, {
          full: true,
          since,
        });
        if (cancelled || holdRef.current) return;
        setPreview(null);
        failedRead.current = null;
        setFailure(null);
        if (remote) reportRemoteLoad(cwd, "changes");
        const prev = indexRef.current;
        const announced = announcedRef.current;
        announcedRef.current = false;
        applyProjectIndexStats(cwd, read, peekFullGitIndex(cwd)?.at);
        publishWorktreeStatus(cwd, read);
        if (sameIndex(prev, read)) return;
        const next = reuseFiles(prev, read);
        indexByCwd.set(cwd, next);
        indexRef.current = next;
        setIndex(next);
        if (prev) {
          const paths = changedFilePaths(prev, next);
          invalidateWatchedFiles(paths);
          // Found by the poll (an agent, a terminal): tell the other git views,
          // and spare the commit graph when only files moved.
          if (!announced) {
            // The shared index was just read, so keep it; only an index change
            // can name the files whose contents moved.
            const index = sameRefs(prev, next);
            announceGitChange(cwd, index ? "index" : "refs", {
              observed: true,
              paths: index ? paths : undefined,
            });
          }
        }
      } catch (error) {
        if (cancelled) return;
        failedRead.current = { cwd, at: Date.now() };
        setFailure({ cwd, cause: error });
        if (remote) reportRemoteLoad(cwd, "changes", error);
      } finally {
        previewOpen = false;
        if (!cancelled) setLoading(false);
        inFlight = false;
        if (pending && !cancelled) {
          pending = false;
          void load(true);
        }
      }
    };

    retryRun.current = () => load(true);
    const explicitRefresh =
      handledRefresh.current.cwd === cwd && handledRefresh.current.nonce !== nonce;
    handledRefresh.current = { cwd, nonce };
    if (!(explicitRefresh && predictedRef.current)) setChecking(true);
    predictedRef.current = false;
    void load(explicitRefresh, GIT_PANEL_ENTRY_FRESH_MS).finally(() => {
      if (!cancelled) setChecking(false);
    });
    const pane = panel.current;
    const onPanelInteraction = () => {
      // Keep pending optimistic changes until their mutation confirms the index.
      if (document.hidden || holdRef.current || gitPanelRuntime(cwd).state.busy) return;
      void load(false, GIT_PANEL_FOCUS_FRESH_MS);
    };
    const onPanelFocus = (event: FocusEvent) => {
      // Moving between controls in this panel is not a new panel entry.
      if (event.relatedTarget instanceof Node && pane?.contains(event.relatedTarget)) return;
      onPanelInteraction();
    };
    pane?.addEventListener("focusin", onPanelFocus);
    pane?.addEventListener("pointerdown", onPanelInteraction);
    const fallback = polling
      ? startForegroundPolling(
          (wake) => {
            if (document.hidden) return;
            // Check on return even if a periodic local or remote read would be deferred.
            if (wake || (remote ? remotePollDue(cwd) : document.hasFocus())) return load();
          },
          ACTIVE_PROJECT_REFRESH_MS,
          { immediate: false, urgent: true },
        )
      : undefined;
    const unsubGit = subscribeGitChanged(
      () => {
        if (!announcingObservedChange) {
          // A mutation can finish in a panel that has already unmounted.
          // Release this mounted panel's optimistic hold and refresh it too.
          holdRef.current = false;
          announcedRef.current = true;
          if (polling && !document.hidden) void load(true);
        }
      },
      { cwd },
    );
    return () => {
      cancelled = true;
      retryRun.current = null;
      pane?.removeEventListener("focusin", onPanelFocus);
      pane?.removeEventListener("pointerdown", onPanelInteraction);
      fallback?.stop();
      unsubGit();
      releaseCache();
    };
  }, [cwd, enabled, available, nonce, remote, polling, panel, previewFiles]);

  const { visibleError, pending } = useGracedFailure({
    error: enabled && failure?.cwd === cwd ? failure.cause : undefined,
    retry: () => {
      if (!document.hidden && !holdRef.current && !gitPanelRuntime(cwd).state.busy)
        return retryRun.current?.();
    },
    scope: cwd,
  });
  return {
    index: preview ? null : index,
    fileIndex: preview ?? index,
    reload,
    recheck,
    showOptimistic,
    error: visibleError ?? null,
    loading: !preview && (loading || (pending && !index)),
    checking: enabled && checking,
  };
}

/** Whether HEAD, its branch and its upstream counts are unchanged. */
function sameRefs(prev: GitDiffIndex, next: GitDiffIndex): boolean {
  return (
    prev.branch === next.branch &&
    prev.head === next.head &&
    prev.upstream === next.upstream &&
    prev.ahead === next.ahead &&
    prev.behind === next.behind &&
    prev.aheadOfDefault === next.aheadOfDefault &&
    prev.headPushed === next.headPushed &&
    (prev.operation ?? null) === (next.operation ?? null)
  );
}

export function peekDiffIndex(cwd: string | undefined): GitDiffIndex | null {
  if (!cwd || cwd === "~") return null;
  return indexByCwd.get(cwd) ?? null;
}

function changedFilePaths(prev: GitDiffIndex, next: GitDiffIndex): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const previous = new Map(prev.files.map((file) => [file.relative, file]));
  const current = new Set(next.files.map((file) => file.relative));
  for (const file of next.files) {
    const before = previous.get(file.relative);
    if (!before || !sameFile(before, file)) {
      paths.push(file.path);
      seen.add(file.path);
    }
  }
  for (const file of prev.files) {
    if (!current.has(file.relative) && !seen.has(file.path)) {
      paths.push(file.path);
    }
  }
  // A file entering, leaving or changing kind has new contents on disk.
  const before = new Map((prev.conflicts ?? []).map((file) => [file.relative, file]));
  const after = new Map((next.conflicts ?? []).map((file) => [file.relative, file]));
  for (const [relative, file] of after) {
    if (before.get(relative)?.kind !== file.kind) paths.push(file.path);
  }
  for (const [relative, file] of before) if (!after.has(relative)) paths.push(file.path);
  return paths;
}

function sameIndex(prev: GitDiffIndex | null, next: GitDiffIndex): boolean {
  if (!prev) return false;
  if (
    prev.repository !== next.repository ||
    prev.branch !== next.branch ||
    prev.head !== next.head ||
    prev.additions !== next.additions ||
    prev.deletions !== next.deletions ||
    prev.files.length !== next.files.length ||
    prev.remote !== next.remote ||
    prev.upstream !== next.upstream ||
    prev.defaultBranch !== next.defaultBranch ||
    prev.ahead !== next.ahead ||
    prev.behind !== next.behind ||
    prev.aheadOfDefault !== next.aheadOfDefault ||
    prev.headPushed !== next.headPushed ||
    (prev.operation ?? null) !== (next.operation ?? null) ||
    !sameConflicts(prev.conflicts, next.conflicts)
  ) {
    return false;
  }
  return prev.files.every((file, i) => {
    const other = next.files[i];
    return other && file.relative === other.relative && sameFile(file, other);
  });
}

function sameFile(prev: GitChangedFile, next: GitChangedFile): boolean {
  return (
    prev.path === next.path &&
    prev.status === next.status &&
    prev.additions === next.additions &&
    prev.deletions === next.deletions &&
    prev.staged === next.staged &&
    prev.unstaged === next.unstaged
  );
}

/** `next` holding the file objects of `prev` that did not change (and its list when none did),
 *  so memoized rows and the derived folder tree survive a refresh that moved one file. */
function reuseFiles(prev: GitDiffIndex | null, next: GitDiffIndex): GitDiffIndex {
  if (!prev) return next;
  const previous = new Map(prev.files.map((file) => [file.relative, file]));
  let reused = 0;
  const files = next.files.map((file) => {
    const before = previous.get(file.relative);
    if (!before || !sameFile(before, file)) return file;
    reused += 1;
    return before;
  });
  if (reused === 0) return next;
  const unchanged =
    files.length === prev.files.length && files.every((file, i) => file === prev.files[i]);
  return { ...next, files: unchanged ? prev.files : files };
}
