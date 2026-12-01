import { assertNotCrewManaged } from "../crews/crew-managed-session";
import { HostDomainRefusalError } from "../domains/context";
import type { HostEngine } from "../engine";
import { hostWorktrees, resolveHostWorktreeAsync } from "../git/git-worktrees";
import { inManagedWorkspace } from "../managed/managed-workspace-runtime";
import { isTaskWorktreeRemoving } from "../tasks/task-worktree-cleanup";
import {
  appendReadyHandoff,
  buildDeterministicHandoff,
} from "../../src/features/sessions/public/headless";
import type {
  WorktreeReattachParams,
  WorktreeReattachResult,
} from "../../src/shared/model/host-contracts/worktree-sessions";

type Dependencies = {
  engine: Pick<HostEngine, "store" | "withRetiredProviderWriter" | "checkpoints">;
  /** Folders that only a chat with their managed identity may run in. */
  managedPaths: () => Promise<readonly string[]>;
  /** Checked again right before the write. */
  authorize: () => Promise<void>;
};

const refuse = (message: string) =>
  new HostDomainRefusalError("COMMAND_BUSY", "conflict", false, message);

/**
 * Continues a chat whose worktree was removed in another checkout of its project. Its provider
 * conversation belonged to the removed folder, so the next message carries a recap.
 */
export async function reattachWorktreeSession(
  { engine, managedPaths, authorize }: Dependencies,
  { projectId, sessionId, path, authorityGeneration }: WorktreeReattachParams,
): Promise<WorktreeReattachResult> {
  const { store } = engine;
  await assertNotCrewManaged(store, sessionId);
  const project = await store.project(projectId);
  const target = await resolveHostWorktreeAsync(project.cwd, path);
  if (
    target !== project.cwd &&
    (await managedPaths()).some((managed) => inManagedWorkspace(target, managed))
  )
    throw refuse("This worktree belongs to a managed workspace. Choose another one.");
  const tree = (await hostWorktrees(project.cwd)).worktrees.find((entry) => entry.path === target);
  const check = async () => {
    await store.assertAuthority(sessionId, authorityGeneration);
    const current = await store.session(sessionId);
    if (current.projectId !== projectId) throw refuse("Session does not belong to this project");
    if (current.status === "running")
      throw refuse("Wait for this session to finish before changing worktrees.");
    if (!current.session.worktreeRemoved && current.session.cwd !== target)
      throw refuse("The session changed. Try selecting the worktree again.");
    if (isTaskWorktreeRemoving(target))
      throw refuse("This worktree is being deleted. Select another worktree.");
    return current;
  };
  // The answer of an earlier request may have been lost; the chat is already there.
  if (!(await check()).session.worktreeRemoved) return { cwd: target };
  await engine.withRetiredProviderWriter(
    sessionId,
    () =>
      store.transaction(async () => {
        const current = await check();
        const { session } = current;
        if (!session.worktreeRemoved) return;
        await authorize();
        const recapped = session.blocks.some((block) => block.role === "user" && !block.draft)
          ? appendReadyHandoff(
              session,
              session.harness,
              session.harness,
              `The previous working copy was deleted. Continue this conversation in ${target}. Recheck the files before making changes.\n\n${buildDeterministicHandoff(session)}`,
            )
          : session;
        await store.save(
          {
            ...current,
            revision: current.revision + 1,
            session: {
              ...recapped,
              cwd: target,
              worktreeCwd: undefined,
              worktreeRemoved: undefined,
              // The managed checkout is gone with its folder.
              workspaceId: undefined,
              workspaceRevision: undefined,
              branch: tree?.branch ?? undefined,
              providerSessionId: undefined,
              context: undefined,
              pendingSwitch: undefined,
            },
          },
          { type: "session.worktreeReattached" },
        );
      }),
    async () => {
      await check();
    },
  );
  // The old checkout's baseline says nothing about this one.
  await engine.checkpoints
    .change(sessionId, target, undefined, false, undefined, authorityGeneration)
    .catch((error: unknown) =>
      console.warn("Could not settle the removed worktree's changes:", error),
    );
  return { cwd: target };
}
