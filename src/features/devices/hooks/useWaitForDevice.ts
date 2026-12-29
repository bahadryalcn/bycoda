import { useEffect, useEffectEvent } from "react";

const CHECK_MS = 4_000;

/**
 * Reads the device list again while `waiting`: a phone appears or becomes usable when someone
 * plugs it in or taps Allow on it, which the Host does not announce. One read at a time; a failed
 * one is tried again.
 */
export function useWaitForDevice<T>(
  waiting: boolean,
  list: () => Promise<T>,
  onList: (value: T) => void,
): void {
  const read = useEffectEvent(list);
  const listed = useEffectEvent(onList);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Holds the timer that asks the Host while no usable device is shown.
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        if (document.hidden) return schedule();
        void read()
          .then(
            (value) => {
              if (current) listed(value);
            },
            () => undefined,
          )
          .finally(() => {
            if (current) schedule();
          });
      }, CHECK_MS);
    };
    schedule();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [waiting]);
}
