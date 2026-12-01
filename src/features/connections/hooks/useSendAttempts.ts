import { useEffect, useState, useSyncExternalStore } from "react";
import { sendAttemptEnded, sendAttemptRunning, subscribeSendAttempts } from "../model/sendAttempts";
import { refreshUnsentMessages } from "../model/unsentMessageStore";

const NONE: readonly string[] = [];

/**
 * Which of these unsent messages a window is sending, so they get no Try again. A message counts
 * as being sent until its lock was checked, also after a restart.
 */
export function useSendAttempts(
  environmentId: string,
  commandIds: readonly string[],
): readonly string[] {
  const ids = JSON.stringify(commandIds);
  const runningHere = useSyncExternalStore(subscribeSendAttempts, () =>
    JSON.stringify(commandIds.filter((id) => sendAttemptRunning(environmentId, id))),
  );
  const [free, setFree] = useState(NONE);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- waits for other windows' locks on the listed messages, then reads what those windows did with them
  useEffect(() => {
    const stop = new AbortController();
    const check = async (id: string) => {
      const waited = await sendAttemptEnded(environmentId, id, stop.signal).catch(() => false);
      if (stop.signal.aborted) return;
      // The other window may have sent or returned it. Read that before offering Try again.
      if (waited) await refreshUnsentMessages();
      if (!stop.signal.aborted)
        setFree((current) => (current.includes(id) ? current : [...current, id]));
    };
    for (const id of JSON.parse(ids) as string[])
      void check(id).catch((error: unknown) =>
        console.warn("The unsent messages could not be read again", error),
      );
    return () => stop.abort();
  }, [environmentId, ids]);
  const here = JSON.parse(runningHere) as string[];
  return commandIds.filter((id) => here.includes(id) || !free.includes(id));
}
