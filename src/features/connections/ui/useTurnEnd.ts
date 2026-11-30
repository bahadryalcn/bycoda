import { useEffect, useRef, useState } from "react";
import type { TurnOutcome } from "../../sessions";
import type { HostSession } from "../model/protocol";
import { turnOutcome } from "../model/turnOutcome";

type WatchedTurn = {
  sessionId: string;
  runId: string;
  blockId: string;
  onTurnEnded: (outcome: TurnOutcome) => void;
};

/** Watches one accepted turn and reports once how it ended, as the Host's snapshot shows it. */
export function useTurnEnd(snapshot: HostSession | undefined): (turn: WatchedTurn) => void {
  const [watched, setWatched] = useState<WatchedTurn>();
  const reported = useRef<WatchedTurn>(undefined);
  // The end can be in the snapshot before the receipt names the run, so either change looks again.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reports the turn's end, which only the Host's snapshot shows, to the caller that started it
  useEffect(() => {
    if (!watched || reported.current === watched || snapshot?.session.id !== watched.sessionId)
      return;
    const outcome = turnOutcome(snapshot, watched);
    if (!outcome) return;
    reported.current = watched;
    watched.onTurnEnded(outcome);
  }, [snapshot, watched]);
  return setWatched;
}
