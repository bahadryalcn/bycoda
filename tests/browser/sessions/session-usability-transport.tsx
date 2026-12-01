import { useLayoutEffect, type ReactNode } from "react";
import type { HostSession } from "../../../src/features/connections";
import {
  publishRemoteSessionActionSource,
  registerRemoteSessionActions,
} from "../../../src/features/connections/model/remoteSessionActions";
import type { RemoteSessionOverrides } from "../../../src/features/connections/ui/RemoteSession";
import { submitApprovalIntent } from "../../../src/features/sessions/model/approvalIntents";
import type { Session } from "../../../src/features/sessions/model/session";
import { RemoteSession as PaneTransport } from "../support/PaneTransport";
import { fixtureHost } from "./session-usability-host";

const unavailable = (): never => {
  throw new Error("Not answered by the session usability fixture");
};

const actions: Parameters<typeof registerRemoteSessionActions>[1] = {
  buildPlan: unavailable,
  submit: unavailable,
  saveDraft: unavailable,
  stop: unavailable,
  rewind: unavailable,
  compact: unavailable,
  answer: unavailable,
  approvalOccurrenceSupported: true,
  approve: (requestId, decision) => fixtureHost.approve(requestId, decision),
  approvalSource: () => {
    const session = fixtureHost.current();
    if (!session) return undefined;
    const snapshot = {
      session,
      projectId: "fixture-project",
      revision: 1,
      status: session.busy ? "running" : "idle",
      runId: "fixture-run",
    } as unknown as HostSession;
    return { session, snapshot };
  },
};

/**
 * The stand-in plus the part of the real one an approval goes through: the chat's registered
 * actions, and the decision that is sent only for the request the owner saw.
 */
export function RemoteSession({
  shell,
  render,
}: {
  shell: Session;
  render: (overrides: Partial<RemoteSessionOverrides>) => ReactNode;
}) {
  useLayoutEffect(() => registerRemoteSessionActions(shell.id, actions), [shell.id]);
  useLayoutEffect(() => publishRemoteSessionActionSource(shell.id, actions));
  return (
    <PaneTransport
      shell={shell}
      render={(overrides) =>
        render({
          ...overrides,
          onApproval: (_, requestId, decision, expected, allowForSession) =>
            submitApprovalIntent(
              fixtureHost.current(),
              requestId,
              decision,
              expected,
              fixtureHost.current,
              allowForSession,
            ),
        })
      }
    />
  );
}
