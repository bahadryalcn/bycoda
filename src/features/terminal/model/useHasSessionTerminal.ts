import { useSyncExternalStore } from "react";
import { subscribeHostSessionBindings } from "../../connections/public/sessionExecutionBinding";
import { useRemoteSessionBindings } from "../../connections/public/useRemoteSessionBinding";
import { sessionTerminalCwd, type TerminalSession } from "./sessionTerminal";

/** Whether `sessionTerminalCwd` has a folder, for render: follows the owner and the tab's checkout. */
export function useHasSessionTerminal(session: TerminalSession): boolean {
  useRemoteSessionBindings();
  return useSyncExternalStore(
    subscribeHostSessionBindings,
    () => !!sessionTerminalCwd(session),
    () => !!sessionTerminalCwd(session),
  );
}
