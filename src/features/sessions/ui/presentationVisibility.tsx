import { createContext, useContext, useSyncExternalStore } from "react";
import { subscribeWindowVisible, windowVisible } from "../../../shared/lib/observeVisible";
export const PresentationVisibility = createContext(true);

const subscribeIdle = () => () => {};
const serverVisible = () => true;

/** This gates display refreshes only; never use it for provider deadlines. */
export function usePresentationVisible(observeWindow = true): boolean {
  const paneVisible = useContext(PresentationVisibility);
  // Idle consumers still read the current snapshot when they render for new content.
  const shown = useSyncExternalStore(
    observeWindow ? subscribeWindowVisible : subscribeIdle,
    windowVisible,
    serverVisible,
  );
  return paneVisible && shown;
}
