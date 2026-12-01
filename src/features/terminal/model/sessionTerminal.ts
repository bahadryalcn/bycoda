import { remotePendingWorktree, remoteTabCwd } from "../../connections/public/connections";
import { parseRemotePath, remotePath } from "../../connections/public/remoteProjects";
import { sessionRunsHere } from "../../connections/public/sessionExecutionBinding";
import { canOpenTerminalIn } from "../../projects/public/recents";
import type { Session } from "../../sessions";
import { sessionWorkCwd } from "../../sessions/public/session";

export type TerminalSession = Pick<
  Session,
  | "id"
  | "cwd"
  | "worktreeCwd"
  | "worktreeRemoved"
  | "scratchWorkspace"
  | "hostBinding"
  | "remoteExecutionEnvironmentId"
>;

/**
 * The folder a conversation's terminal opens in: its worktree, otherwise its project. A folder on
 * another computer is always a `remote://` path, so it can never open a shell here. Undefined when
 * the conversation has no folder a terminal can reach: a removed worktree, or a conversation
 * without a project on another computer.
 */
export function sessionTerminalCwd(session: TerminalSession): string | undefined {
  if (session.worktreeRemoved) return undefined;
  const remote = parseRemotePath(session.cwd);
  if (remote) {
    const folder = session.worktreeCwd || remoteTabCwd(session.cwd, session.id) || session.cwd;
    const owner = parseRemotePath(folder);
    if (!owner) return remotePath(remote.environmentId, folder);
    return owner.environmentId === remote.environmentId ? folder : undefined;
  }
  if (!sessionRunsHere(session)) return undefined;
  // A worktree picked for an unsent conversation is not on its shell yet.
  const picked =
    session.cwd !== "~" && !session.worktreeCwd ? remotePendingWorktree(session.id) : undefined;
  const folder = picked ?? sessionWorkCwd(session);
  return canOpenTerminalIn(folder) ? folder : undefined;
}
