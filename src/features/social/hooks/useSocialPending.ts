import { useRef, useState } from "react";

/** Presentation follows one explicit action; the caller retains the host-wide mutex. */
export function useSocialPending() {
  const [action, setAction] = useState<string>();
  const occupied = useRef<string>(undefined);
  return {
    is: (key: string) => action === key,
    any: action !== undefined,
    /** The action that holds the lock right now, for a press that `run` would not start. */
    running: () => occupied.current,
    async run<T>(key: string, work: () => Promise<T>): Promise<T | undefined> {
      if (occupied.current !== undefined) return undefined;
      occupied.current = key;
      setAction(key);
      try {
        return await work();
      } finally {
        occupied.current = undefined;
        // Also while the screen is hidden: its state is kept, so it would come back locked.
        setAction(undefined);
      }
    },
  };
}
