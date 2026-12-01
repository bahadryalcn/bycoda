import type { BranchedChat } from "../../../features/connections/model/branchRequest";
import {
  rememberRemoteSession,
  remoteSessionFor,
  remoteShellBoundTo,
} from "../../../features/connections/model/connections";
import { localHostIdentity } from "../../../features/connections/model/localHostState";
import { saveHostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import { branchTitle } from "../../../features/sessions/model/conversationBranch";
import { newSession, type Session } from "../../../features/sessions/model/session";

/** The window's own id for a Host chat: an open tab of it, or one that was bound to it before. */
export function windowSessionFor(sessions: readonly Session[], hostSessionId: string): string {
  const open = sessions.find(
    (session) => session.id === hostSessionId || remoteSessionFor(session.id) === hostSessionId,
  );
  return open?.id ?? remoteShellBoundTo(hostSessionId) ?? hostSessionId;
}

/** The window's view of a new branch. Its pane loads the history from the Host. */
export function branchedSessionView(source: Session, chat: BranchedChat): Session {
  const runsHere = localHostIdentity()?.environmentId === chat.environmentId;
  const view: Session = {
    ...newSession(source.harness, source.cwd, source.model, source.runtimeMode),
    // A chat on this computer has the Host's id. Another Host's chat is bound to a tab instead.
    ...(runsHere ? { id: chat.sessionId } : {}),
    modelSettings: source.modelSettings,
    providerAccountId: source.providerAccountId,
    title: branchTitle(source),
    ...(source.remoteExecutionEnvironmentId
      ? { remoteExecutionEnvironmentId: source.remoteExecutionEnvironmentId }
      : {}),
  };
  if (!runsHere) {
    rememberRemoteSession(view.id, chat.sessionId);
    return view;
  }
  return saveHostSessionBinding(view, {
    kind: "local-host",
    machineId: chat.machineId,
    environmentId: chat.environmentId,
    projectId: chat.projectId,
    sessionId: chat.sessionId,
    authorityGeneration: chat.authorityGeneration ?? null,
    created: true,
  });
}
