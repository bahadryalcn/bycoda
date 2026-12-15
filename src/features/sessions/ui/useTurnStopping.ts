import { useSyncExternalStore } from "react";
import {
  isHarnessTurnStopping,
  subscribeHarnessStopping,
} from "../../../integrations/harness/core/registry";
import {
  isAdoptedTurnStopping,
  isRemoteTurnStopping,
  subscribeAdoptedStopping,
  subscribeRemoteStopping,
} from "../../connections/public/adoptedStopping";

/** The transcript and composer follow the same Stop attempt, including failed attempts. */
export function useTurnStopping(sessionId?: string): boolean {
  const harness = useSyncExternalStore(
    subscribeHarnessStopping,
    () => !!sessionId && isHarnessTurnStopping(sessionId),
    () => false,
  );
  const adopted = useSyncExternalStore(
    subscribeAdoptedStopping,
    () => !!sessionId && isAdoptedTurnStopping(sessionId),
    () => false,
  );
  const remote = useSyncExternalStore(
    subscribeRemoteStopping,
    () => !!sessionId && isRemoteTurnStopping(sessionId),
    () => false,
  );
  return harness || adopted || remote;
}
