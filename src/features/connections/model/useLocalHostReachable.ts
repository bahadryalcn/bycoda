import { useEffect, useRef, type MutableRefObject } from "react";
import { ensureLocalHost } from "./localHost";
import { loadRemoteCapabilities } from "./connections";
import { supportsDesktopLive } from "./desktopLive";
import { notifyLocalHostReachable } from "./hostWake";

const REACHABLE_RECHECK_MS = 15_000;
const UNREACHABLE_RECHECK_MS = 5_000;

/**
 * Whether this computer's Host answers and speaks the desktop channel. The heartbeat and the
 * shared-queue dispatcher wait on it, and `notifyLocalHostReachable` wakes whatever waited when
 * it becomes true.
 */
export function useLocalHostReachable(): MutableRefObject<boolean> {
  const reachable = useRef(false);
  // Reason: one timer for the window's lifetime that keeps the ref current; the ref is read by interval loops.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- polling timer that keeps the ref in step with the local Host's reachability while mounted
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const set = (value: boolean) => {
      const was = reachable.current;
      reachable.current = value;
      if (value && !was) notifyLocalHostReachable();
    };
    const check = async () => {
      try {
        const host = await ensureLocalHost();
        const capabilities = await loadRemoteCapabilities(host.environmentId);
        if (!stopped) set(supportsDesktopLive(capabilities));
      } catch {
        if (!stopped) set(false);
      }
      if (!stopped)
        timer = setTimeout(
          () => void check(),
          reachable.current ? REACHABLE_RECHECK_MS : UNREACHABLE_RECHECK_MS,
        );
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return reachable;
}
