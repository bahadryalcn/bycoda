import { useEffect, useEffectEvent } from "react";

const CHECK_MS = 4_000;
/** The Host keeps a finished discovery for one second; a later read would start another one. */
const DISCOVERY_CHECK_MS = 750;

/**
 * Reads the device list again while `waiting`: a phone appears or becomes usable when someone
 * plugs it in or taps Allow on it, which the Host does not announce. One read at a time; a failed
 * one is tried again. While `discovering`, a slow source still owes its devices: the list is read
 * sooner and `onDiscoveryFailed` gets a failed read.
 */
export function useWaitForDevice<T>(
  waiting: boolean,
  discovering: boolean,
  list: () => Promise<T>,
  onList: (value: T) => void,
  onDiscoveryFailed: (cause: unknown) => void,
): void {
  const read = useEffectEvent(list);
  const listed = useEffectEvent(onList);
  const failed = useEffectEvent(onDiscoveryFailed);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Holds the timer that asks the Host while no usable device is shown.
  useEffect(() => {
    if (!waiting && !discovering) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(
        () => {
          if (document.hidden) return schedule();
          void read()
            .then(
              (value) => {
                if (current) listed(value);
              },
              (cause: unknown) => {
                if (current && discovering) failed(cause);
              },
            )
            .finally(() => {
              if (current) schedule();
            });
        },
        discovering ? DISCOVERY_CHECK_MS : CHECK_MS,
      );
    };
    schedule();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [waiting, discovering]);
}
