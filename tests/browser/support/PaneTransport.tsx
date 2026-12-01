import type { ReactNode } from "react";
import type { Session } from "../../../src/features/sessions/model/session";
import type { RemoteSessionOverrides } from "../../../src/features/connections/ui/RemoteSession";

/**
 * Stands in for the pane's Host connection (`paneHostFixture`). Every chat is backed by a Host, so
 * without one a pane only shows "Connecting". The fixture owns the session and its callbacks.
 */
export function RemoteSession({
  shell,
  render,
}: {
  shell: Session;
  render: (overrides: Partial<RemoteSessionOverrides>) => ReactNode;
}) {
  return render({
    session: shell,
    remoteSession: true,
    remoteFeatures: { attachments: true, plan: true, draft: true, steer: true, agentText: true },
  });
}
