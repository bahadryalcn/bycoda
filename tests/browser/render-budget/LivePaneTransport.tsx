import type { ComponentProps } from "react";
import { usePaneSession } from "../../../src/features/sessions/model/sessionsStore";
import { RemoteSession as PaneTransport } from "../support/PaneTransport";

/** Like a Host's live snapshots: the pane gets every streamed change, not the shell's lagging copy. */
export function RemoteSession({ shell, render }: ComponentProps<typeof PaneTransport>) {
  const session = usePaneSession(shell.id, true) ?? shell;
  return <PaneTransport shell={session} render={render} />;
}
