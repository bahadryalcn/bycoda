import { HostDomainRefusalError } from "../domains/context";
import { gitText } from "../git/turn-git-history";
import type { HostStore } from "../store";
import type { ManagedWorkspace } from "../workspaces/workspace-contracts";

const SCOPE = "workspace.unused";

/**
 * Workspaces prepared for a conversation that was then refused. Releasing one saves a single
 * marker. From then on no conversation can be created in it, and retention removes it without the
 * usual wait, also after a restart. Its journal and every other removal check stay as they are.
 * Activity in the workspace, such as a resume, ends the marker.
 */
export function createPreparedWorkspaces(deps: {
  store: HostStore;
  /** Whether retention may remove an unused workspace: idle, not pinned and not kept forever. */
  removable(workspace: ManagedWorkspace): Promise<boolean>;
  /** No changes, and no ignored files that retention would keep. */
  clean(workspace: ManagedWorkspace): Promise<boolean>;
  inside(path: string, root: string): boolean;
  /** Starts the removal without waiting for it. */
  onReleased(workspaceId: string): void;
}) {
  const { store } = deps;
  const marker = (workspaceId: string) =>
    store.workspaceReceipt<{ lastActivityAt: number }>(SCOPE, workspaceId, { workspaceId });
  const released = async (workspace: ManagedWorkspace) =>
    (await marker(workspace.id))?.lastActivityAt === workspace.lastActivityAt;
  const hasConversation = async (workspace: ManagedWorkspace) =>
    (workspace.owner.kind === "session" && !!(await store.sessionAuthority(workspace.owner.id))) ||
    (await store.startupStates(workspace.id, workspace.path)).some(
      ({ workspaceId, worktreeCwd, cwd }) =>
        workspaceId === workspace.id ||
        [worktreeCwd, cwd].some((path) => !!path && deps.inside(path, workspace.path)),
    );
  /** Read from the project, so a removal that stopped halfway can still be recovered. */
  const withoutCommits = async (workspace: ManagedWorkspace) => {
    const { cwd } = await store.project(workspace.projectId);
    const head = await gitText(cwd, [
      "rev-parse",
      "--verify",
      `${workspace.branchRef}^{commit}`,
    ]).catch(() => "");
    return head.trim() === workspace.baseCommit;
  };
  return {
    /** Checked again by every step of the automatic removal. */
    unused: async (workspace: ManagedWorkspace) =>
      (await released(workspace)) &&
      !(await hasConversation(workspace)) &&
      (await withoutCommits(workspace)),
    /** Runs in the create's transaction, so a release and a new conversation cannot both win. */
    async assertAvailable(workspaceId: string) {
      const workspace = await store.managedWorkspace(workspaceId);
      if (workspace && (await released(workspace)))
        throw new HostDomainRefusalError(
          "CONTEXT_CHANGED",
          "conflict",
          false,
          "The workspace prepared for this request is no longer available. Try again.",
        );
    },
    /**
     * Releases what was prepared for a conversation that was refused and does not exist. Call it
     * outside the writer: it checks with Git first and takes the writer only for the marker. The
     * caller need not wait, because the marker's transaction checks again. A workspace that holds
     * work, or that retention must keep, stays as it is.
     */
    async releasePrepared(sessionId: string) {
      for (const workspace of await store.managedWorkspaces({
        ownerKind: "session",
        ownerId: sessionId,
        environmentId: store.environmentId,
      })) {
        if (
          workspace.state !== "idle" ||
          workspace.directoryState !== "present" ||
          !(await deps.removable(workspace)) ||
          !(await withoutCommits(workspace)) ||
          !(await deps.clean(workspace))
        )
          continue;
        const marked = await store.transaction(async () => {
          const current = await store.managedWorkspace(workspace.id);
          if (
            !current ||
            current.revision !== workspace.revision ||
            (await hasConversation(current))
          )
            return false;
          if (!(await marker(current.id)))
            await store.saveWorkspaceReceipt(
              SCOPE,
              current.id,
              { workspaceId: current.id },
              { lastActivityAt: current.lastActivityAt },
            );
          return released(current);
        }, "critical");
        if (marked) deps.onReleased(workspace.id);
      }
    },
  };
}

export type PreparedWorkspaces = ReturnType<typeof createPreparedWorkspaces>;
