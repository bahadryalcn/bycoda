import { useEffect } from "react";
import { isProjectLocked } from "../../group-lock/public/projectLock";
import { loadRecents, sameProjectPath } from "../../projects/public/recents";
import { savedProjectLinks } from "../../projects/public/projectRepositories";
import { groupLayout, groupPaths, nativeLayout } from "./sessionOrganizationCache";

export async function refreshSessionLayout(cwd: string) {
  if (!nativeLayout() || !cwd || cwd === "~" || isProjectLocked(cwd)) return;
  const { syncLayout } = await import("./sessionOrganizationHost");
  const paths = groupPaths(cwd);
  for (const path of paths) {
    if (!sameProjectPath(path, cwd)) void syncLayout(path, true).catch(() => undefined);
  }
  await syncLayout(cwd, paths.length > 1);
}

/** Retire successful paths immediately. Pause while hidden, including between two reads. */
export function startLegacyTransfer() {
  let disposed = false;
  let running = false;
  let delay = 60_000;
  const remaining = new Map<string, boolean>();
  let initialized = false;
  let retry: ReturnType<typeof setTimeout>;
  async function transfer() {
    const { legacyPaths, syncLayout } = await import("./sessionOrganizationHost");
    if (!initialized) {
      const links = savedProjectLinks(loadRecents());
      for (const key of legacyPaths()) {
        const paths = links.copiesOf(key);
        for (const path of paths) if (path && path !== "~") remaining.set(path, paths.length > 1);
      }
      initialized = true;
    }
    for (const [path, linked] of remaining) {
      if (disposed || document.hidden) return;
      if (isProjectLocked(path)) continue;
      const outcome = await syncLayout(path, linked).catch(() => false);
      if (outcome === true || outcome === "blocked") remaining.delete(path);
    }
  }
  function start() {
    clearTimeout(retry);
    if (disposed || document.hidden || running || (initialized && !remaining.size)) return;
    running = true;
    void transfer()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (disposed || document.hidden || (initialized && !remaining.size)) return;
        retry = setTimeout(start, delay);
        delay = Math.min(delay * 2, 15 * 60_000);
      })
      .catch(() => undefined);
  }
  document.addEventListener("visibilitychange", start);
  start();
  return () => {
    disposed = true;
    clearTimeout(retry);
    document.removeEventListener("visibilitychange", start);
  };
}

export function useSessionOrganizationSync(cwd: string, copies: string) {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hands legacy folders to their owning Hosts once the project index is available.
  useEffect(() => {
    if (nativeLayout()) return startLegacyTransfer();
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the visible linked row current across desktop and phone edits.
  useEffect(() => {
    if (!nativeLayout() || !cwd || cwd === "~") return;
    groupLayout(cwd, copies ? copies.split("\n") : []);
    let disposed = false;
    let refreshing = false;
    let pendingReturnRefresh = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clearTimer() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
    }
    function schedule() {
      clearTimer();
      if (disposed || document.hidden || refreshing) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 4000);
    }
    async function refresh() {
      if (disposed || refreshing || document.hidden) return;
      refreshing = true;
      pendingReturnRefresh = false;
      clearTimer();
      try {
        await refreshSessionLayout(cwd);
      } catch {
        // Keep the last confirmed cache. Edits report their own failures.
      } finally {
        refreshing = false;
        if (pendingReturnRefresh && !disposed && !document.hidden) {
          pendingReturnRefresh = false;
          void refresh();
        } else {
          schedule();
        }
      }
    }
    function onVisibilityChange() {
      if (document.hidden) {
        pendingReturnRefresh = false;
        clearTimer();
        return;
      }
      if (refreshing) {
        pendingReturnRefresh = true;
        return;
      }
      void refresh();
    }
    function onFocus() {
      void refresh();
    }
    if (!document.hidden) void refresh();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      clearTimer();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cwd, copies]);
}
