import {
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
  sessionExecutionClientForMachine,
} from "../../../features/connections/model/connections";
import { refreshLocalHostSessions } from "../../../features/connections/model/localHost";
import { isMachineEnabled } from "../../../features/connections/model/machineEnabled";
import type { HostSession } from "../../../features/connections/model/protocol";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import {
  remoteSessionProject,
  remoteSessionProjectKey,
} from "../../../features/connections/model/sessionMachineTarget";
import type { Session } from "../../../features/sessions/model/session";

/** Where the Host keeps a started chat. */
export type StartedChat = {
  machineId: string;
  environmentId: string;
  sessionId: string;
  projectId: string;
  /** The project key of this chat's saved, unconfirmed messages. */
  outboxKey: string;
  /** The chat runs on a connected computer. */
  connected: boolean;
};

async function connectedChat(session: Session): Promise<StartedChat | undefined> {
  const project = remoteSessionProject(session);
  const sessionId = remoteSessionFor(session.id);
  if (!project || !sessionId) return undefined;
  const machine = await remoteMachineFor(project.environmentId);
  if (!machine || !isMachineEnabled(project.environmentId))
    throw new Error("The computer that runs this chat is not connected.");
  return {
    machineId: machine.id,
    environmentId: project.environmentId,
    sessionId,
    projectId: project.projectId,
    outboxKey: remoteSessionProjectKey(session),
    connected: true,
  };
}

/**
 * Finds a chat that its Host has, without its pane. `connected` also finds chats on connected
 * computers; use it only for the owner's own actions. Throws when the Host cannot say.
 */
export async function findStartedChat(
  session: Session,
  connected = false,
): Promise<StartedChat | undefined> {
  if (connected && remoteSessionProject(session)) return connectedChat(session);
  if (!hostSessionBinding(session)?.created) await refreshLocalHostSessions();
  const binding = hostSessionBinding(session);
  if (!binding?.created) return undefined;
  const { machineId, environmentId, sessionId, projectId } = binding;
  return {
    machineId,
    environmentId,
    sessionId,
    projectId,
    outboxKey: session.cwd,
    connected: false,
  };
}

/** The Host's current copy of the chat. */
export function readStartedChat(chat: StartedChat): Promise<HostSession> {
  return remoteRequest<HostSession>(
    chat.machineId,
    "sessions.get",
    { sessionId: chat.sessionId },
    true,
    false,
    chat.environmentId,
  );
}

export const startedChatClient = (chat: StartedChat) =>
  sessionExecutionClientForMachine(chat.machineId, chat.environmentId, true);
