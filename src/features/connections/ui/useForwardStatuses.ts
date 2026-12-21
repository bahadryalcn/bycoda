import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { listenWindow } from "../../../platform/tauri/listenWindow";
import { t } from "../../../shared/i18n";
import { listSshForwards, retrySshForwardsNow, type ForwardStatus } from "../model/sshForwards";

export type ForwardChanged = {
  machine: string;
  connectionId: string;
  forwardId: string;
  generation: string;
  revision: number;
};

/** Native owns forwards in this window. A null source reads the whole catalog. */
export function useForwardStatuses(source: string | null, active: boolean) {
  const [result, setResult] = useState<{
    source: string | null;
    statuses: ForwardStatus[];
    error: string;
    verified: boolean;
  }>({ source, statuses: [], error: "", verified: false });
  const owner = useRef({ source, active });
  owner.current = { source, active };
  const sequence = useRef(0);
  const flight = useRef(false);
  const queued = useRef(false);
  const run = useRef<() => void>(() => {});
  const invalidateCurrent = useRef<() => void>(() => {});
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync visible SSH status with native invalidations and foreground changes.
  useEffect(() => {
    if (!active || source === "") return;
    const invalidate = () => {
      ++sequence.current;
      if (document.hidden) return;
      if (flight.current) queued.current = true;
      else run.current();
    };
    let disposed = false;
    run.current = () => {
      if (disposed || document.hidden || flight.current) return;
      const request = ++sequence.current;
      flight.current = true;
      void listSshForwards()
        .then((items) => {
          if (!Array.isArray(items)) throw new Error();
          return items;
        })
        .then(
          (statuses) => {
            if (
              !disposed &&
              request === sequence.current &&
              owner.current.source === source &&
              owner.current.active
            )
              setResult({
                source,
                statuses:
                  source === null
                    ? statuses
                    : statuses.filter((item) => item.connectionId === source),
                error: "",
                verified: true,
              });
          },
          () => {
            if (
              !disposed &&
              request === sequence.current &&
              owner.current.source === source &&
              owner.current.active
            )
              setResult((old) => ({
                source,
                statuses: old.source === source ? old.statuses : [],
                error: t("Couldn’t read forwarding status."),
                verified: false,
              }));
          },
        )
        .finally(() => {
          flight.current = false;
          if (queued.current) {
            queued.current = false;
            run.current();
          }
        });
    };
    invalidateCurrent.current = invalidate;
    invalidate();
    const release = isTauri()
      ? listenWindow<ForwardChanged>("ssh-forward-changed", ({ payload }) => {
          if (payload?.machine === "local" && (source === null || payload.connectionId === source))
            invalidate();
        })
      : () => {};
    const timer = window.setInterval(invalidate, 30_000);
    const onVisibility = () => {
      if (document.hidden) ++sequence.current;
    };
    // Native restarts a dropped forward on its own ladder; these only end the wait early.
    const onWake = () => {
      if (document.hidden) return;
      retrySshForwardsNow().catch(() => undefined);
      invalidate();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onWake);
    const stopAppForeground = subscribeAppForeground(onWake);
    return () => {
      disposed = true;
      release();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onWake);
      stopAppForeground();
    };
  }, [source, active]);
  return {
    statuses: result.source === source ? result.statuses : [],
    statusError: result.source === source ? result.error : "",
    verified: result.source === source && result.verified,
    refresh: (id: string) => {
      if (owner.current.active && (owner.current.source === null || owner.current.source === id))
        invalidateCurrent.current();
    },
  };
}
