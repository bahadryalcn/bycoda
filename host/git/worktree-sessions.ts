import type { ServerBindings } from "../server/bindings";
import { inManagedWorkspace } from "../managed/managed-workspace-runtime";
import { canonicalWorkspaceDirectory } from "../workspaces/workspace-paths";

type Dependencies = Pick<ServerBindings, "engine" | "terminals">;

/**
 * The conversations that work inside the worktree folder `target` (a conversation already
 * detached from it, `worktreeRemoved`, does not count), and whether an agent or a terminal runs
 * there. One owner for the removal review and the `worktrees.sessions` read.
 */
export async function sessionsInWorktree(deps: Dependencies, target: string) {
  const { store } = deps.engine;
  const states = await store.startupStates();
  // Git returns canonical paths; stored sessions may use a symlinked ancestor or an 8.3 name.
  const sessionPath = (session: { worktreeCwd?: string | null; cwd?: string | null }) =>
    session.worktreeCwd || session.cwd || "";
  const linkedPaths = new Set<string>();
  for (const path of new Set(states.map(sessionPath))) {
    if (
      path &&
      (inManagedWorkspace(path, target) ||
        inManagedWorkspace(await canonicalWorkspaceDirectory(path), target))
    )
      linkedPaths.add(path);
  }
  const linked = [];
  for (const state of states.filter((session) => linkedPaths.has(sessionPath(session)))) {
    if ((await store.session(state.id).catch(() => undefined))?.session.worktreeRemoved) continue;
    linked.push(state);
  }
  const sessionIds = [...new Set(linked.map((s) => s.id))].sort();
  return {
    sessionIds,
    sessions: linked.map((state) => ({
      sessionId: state.id,
      projectId: state.projectId,
      running: state.running || deps.engine.hasActiveRun(state.id),
      shellRunning: state.shellRunning,
    })),
    hasTerminals:
      linked.some((s) => s.shellRunning) || deps.terminals.runningInWorkspace(target).length > 0,
    hasAgents: linked.some((s) => s.running || deps.engine.hasActiveRun(s.id)),
  };
}
