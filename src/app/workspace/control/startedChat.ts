import {
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
  sessionExecutionClientForMachine,
} from "../../../features/connections/model/connections";
import { refreshLocalHostSessions } from "../../../features/connections/model/localHost";
import { isMachineEnabled } from "../../../features/connections/model/machineEnabled";
import {
  localHostSessionRow,
  sameLocalHostFolder,
} from "../../../features/connections/model/localHostState";
import type { HostSession } from "../../../features/connections/model/protocol";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import {
  remoteSessionProject,
  remoteSessionProjectKey,
} from "../../../features/connections/model/sessionMachineTarget";
import type { Session } from "../../../features/sessions/model/session";
import { sameProjectPath } from "../../../shared/lib/paths";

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
  // A worktree chat can be known by its worktree; the Host's list names its project folder.
  const folder = localHostSessionRow(session.id)?.cwd;
  return {
    machineId,
    environmentId,
    sessionId,
    projectId,
    outboxKey: folder && !sameProjectPath(folder, session.cwd) ? folder : session.cwd,
    connected: false,
  };
}

/**
 * The Host's copy with the project folder as `cwd`, like the app's own chats. The Host keeps the
 * folder that the chat works in there, which can be a worktree. The project itself is compared by
 * its Host id: a chat of another project gets no folder, so every project check refuses it, while
 * Stop still works. Only a connected chat keeps its paths; its project is checked by its id.
 */
export function withProjectFolder(chat: StartedChat, host: HostSession): HostSession {
  if (chat.connected) return host;
  const { session } = host;
  if (!sameLocalHostFolder(host.projectId, chat.projectId))
    return { ...host, session: { ...session, cwd: "", worktreeCwd: undefined } };
  const cwd = chat.outboxKey;
  const worktreeCwd =
    session.worktreeCwd || (sameProjectPath(session.cwd, cwd) ? undefined : session.cwd);
  return { ...host, session: { ...session, cwd, worktreeCwd } };
}

/** The Host's current copy of the chat. */
export async function readStartedChat(chat: StartedChat): Promise<HostSession> {
  const host = await remoteRequest<HostSession>(
    chat.machineId,
    "sessions.get",
    { sessionId: chat.sessionId },
    true,
    false,
    chat.environmentId,
  );
  return withProjectFolder(chat, host);
}

/**
 * The chat's state and owners without its conversation; only a few blocks come along. Undefined
 * when nothing changed since `revision`.
 */
export async function readStartedChatState(
  chat: StartedChat,
  revision?: number,
): Promise<HostSession | undefined> {
  const host = await remoteRequest<HostSession | null>(
    chat.machineId,
    "sessions.get",
    {
      sessionId: chat.sessionId,
      preview: true,
      summary: true,
      ...(revision === undefined ? {} : { revision }),
    },
    true,
    false,
    chat.environmentId,
  );
  return host ? withProjectFolder(chat, host) : undefined;
}

export const startedChatClient = (chat: StartedChat) =>
  sessionExecutionClientForMachine(chat.machineId, chat.environmentId, true);
