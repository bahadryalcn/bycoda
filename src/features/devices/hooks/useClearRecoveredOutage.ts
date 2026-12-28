import { useEffect, useEffectEvent } from "react";
import {
  isPresentedConnectionOutage,
  isTransientTransportError,
} from "../../connections/public/remoteFailure";

/** Time between checks; also the shortest time a connection error stays readable. */
const OUTAGE_CHECK_MS = 3_000;

/**
 * A shown connection error stops being true once the Host answers. While `error` is one, asks
 * through `probe` (a read on the same request path as input) and calls `onRecovered` on the first
 * answer, a refusal included. Errors about the device or the action itself are left alone.
 */
export function useClearRecoveredOutage(
  error: string | undefined,
  active: boolean,
  probe: () => Promise<unknown>,
  onRecovered: () => void,
): void {
  const check = useEffectEvent(probe);
  const recovered = useEffectEvent(onRecovered);
  const outage = active && !!error && isPresentedConnectionOutage(error);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Holds the timer that asks the Host while a connection error is shown.
  useEffect(() => {
    if (!outage) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        if (document.hidden) return schedule();
        void check().then(
          () => {
            if (current) recovered();
          },
          (cause: unknown) => {
            if (!current) return;
            if (isTransientTransportError(cause)) schedule();
            else recovered();
          },
        );
      }, OUTAGE_CHECK_MS);
    };
    schedule();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [outage, error]);
}
