import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { randomUUID } from "node:crypto";
import { assertDomainAuthority } from "../domains/context";
import { withHostGitMutation } from "../git/git-mutations";
import {
  deleteHostWorktreeBranch,
  inspectHostWorktreeRemoval,
  invalidateHostWorktrees,
  removeHostWorktreeDirectory,
} from "../git/git-worktrees";
import {
  assertNoUnsavedDrafts,
  UNSAVED_EDITORS_MESSAGE,
  unsavedDraftsInWorktree,
} from "../editor-drafts/worktree-drafts";
import { sessionsInWorktree } from "../git/worktree-sessions";
import { detachWorkspaceLinks, fingerprintSource } from "../workspace-cleanup";
import { entryMissing, type Link } from "../workspaces/workspace-cleanup-paths";
import { canonicalWorkspaceEntry, workspacePathKey } from "../workspaces/workspace-paths";
import { handleSessionsRpc } from "./rpc-sessions";

type GitRemovalBindings = Pick<
  ServerBindings,
  "engine" | "terminals" | "managed" | "withWorkspaceOwner" | "desktop" | "editorDrafts"
> &
  Parameters<typeof handleSessionsRpc>[0];
const hiddenChangesBlocker = "Managed cleanup cannot preserve changes hidden from Git status.";
const reparseBlocker = "Reparse points require junction-safe managed cleanup.";
const reviews = new Map<
  string,
  {
    owner: string;
    projectId: string;
    requested: string;
    commonDir: string;
    state: string;
    expiresAt: number;
    managedStatusHidden: boolean;
    managedPreservationRequired: boolean;
    managed?: { workspaceId: string; expectedRevision: number; planToken: string };
    /** The folder was already missing: the removal only drops its Git registration. */
    missing?: boolean;
  }
>();

async function worktreeRemoval(deps: GitRemovalBindings, request: OwnerRpcRequest) {
  const { projectId, path, token, force, keepSessions, deleteBranch } = request.params;
  if (
    typeof projectId !== "string" ||
    typeof path !== "string" ||
    (force !== undefined && typeof force !== "boolean") ||
    (deleteBranch !== undefined && typeof deleteBranch !== "boolean") ||
    (keepSessions !== undefined && typeof keepSessions !== "boolean")
  )
    throw new Error("Invalid worktree removal request.");
  const { cwd } = await deps.engine.store.project(projectId);
  const owner = request.tokenHash;
  const authorize = () => assertDomainAuthority(request.domainContext);
  const inspect = (allowMissing: boolean) =>
    inspectHostWorktreeRemoval(
      cwd,
      path,
      async (target) => {
        const { sessionIds, hasTerminals, hasAgents } = await sessionsInWorktree(deps, target);
        return { sessionIds, hasTerminals, hasAgents };
      },
      fingerprintSource,
      allowMissing,
    );
  const managedAt = async (target: string) =>
    (await deps.managed.list()).find(
      (item) =>
        workspacePathKey(item.path) === workspacePathKey(target) &&
        item.directoryState !== "removed",
    );
  if (request.input.method === "git.worktreeRemovalReview") {
    return withHostGitMutation(cwd, async () => {
      await authorize();
      const inspected = await inspect(request.thisComputer);
      const current = inspected.gone ? inspected.missing : inspected;
      if (!current || (current.gone && (await managedAt(current.path))))
        throw new Error("The worktree directory is missing.");
      const {
        state,
        gone,
        hasReparsePoints: _reparse,
        reparseBlocked,
        junctions: _junctions,
        ...review
      } = current;
      const workspace = await managedAt(review.path);
      const managed = workspace
        ? await deps.managed.removal.plan({
            workspaceId: workspace.id,
            expectedRevision: workspace.revision,
          })
        : undefined;
      const id = randomUUID();
      const managedStatusHidden = !!(managed && review.status && !managed.preservationRequired);
      const expiresAt = Date.now() + 120_000;
      for (const [key, value] of reviews) if (value.expiresAt <= Date.now()) reviews.delete(key);
      if (reviews.size >= 256) throw new Error("Too many pending worktree reviews.");
      reviews.set(id, {
        owner,
        projectId,
        requested: path,
        commonDir: review.commonDir,
        state,
        expiresAt,
        managedStatusHidden,
        managedPreservationRequired: managed?.preservationRequired ?? false,
        missing: gone,
        managed:
          workspace && managed
            ? {
                workspaceId: workspace.id,
                expectedRevision: workspace.revision,
                planToken: managed.token,
              }
            : undefined,
      });
      return {
        ...review,
        status: review.status || (managed?.preservationRequired ? "ignored-private-inputs" : ""),
        blockers: [
          ...review.blockers,
          ...(managed?.blockers ?? []),
          ...(managedStatusHidden ? [hiddenChangesBlocker] : []),
          ...(!workspace && reparseBlocked ? [reparseBlocker] : []),
          ...((await unsavedDraftsInWorktree(deps.editorDrafts, review.path)).length
            ? [UNSAVED_EDITORS_MESSAGE]
            : []),
        ],
        token: id,
        expiresAt,
      };
    });
  }
  return deps.engine.withIdleProject(projectId, () =>
    withHostGitMutation(cwd, async () => {
      await authorize();
      const expected = typeof token === "string" ? reviews.get(token) : undefined;
      if (
        !expected ||
        expected.owner !== owner ||
        expected.projectId !== projectId ||
        expected.requested !== path ||
        expected.expiresAt <= Date.now()
      )
        throw new Error("Worktree review expired or does not match. Review it again.");
      const target = await canonicalWorkspaceEntry(path);
      return deps.terminals.withWorktreeRemoval(target, async () => {
        const inspected = await inspect(true);
        const changed = "Worktree changed. Review it again before removing it.";
        const current = inspected.gone && expected.missing ? inspected.missing : inspected;
        if (
          !current ||
          current.commonDir !== expected.commonDir ||
          (expected.missing && !current.gone) ||
          ("state" in current && current.state !== expected.state)
        )
          throw new Error(changed);
        const workspace = await managedAt(current.path);
        if (
          workspace?.id !== expected.managed?.workspaceId &&
          !(current.gone && !workspace && expected.managed)
        )
          throw new Error("Worktree ownership changed. Review it again.");
        if (!("state" in current)) {
          // An absent directory needs no removal. Leave Git and managed registrations intact.
          invalidateHostWorktrees();
          reviews.delete(String(token));
          return { sessionIds: [], projectCwd: current.projectCwd };
        }
        if (expected.managedStatusHidden) throw new Error(hiddenChangesBlocker);
        if (current.blockers.length) throw new Error(current.blockers.join(" "));
        if (!workspace && current.reparseBlocked) throw new Error(reparseBlocker);
        if (current.hasTerminals || current.hasAgents)
          throw new Error("Stop active terminals and agents before removing the worktree.");
        await assertNoUnsavedDrafts(deps.editorDrafts, current.path);
        // The owner's own removal on this computer may leave unpushed commits on their branch.
        // A detached HEAD, a deleted branch and a managed workspace have nothing that keeps them.
        const branchKeepsCommits =
          request.thisComputer && !!current.branch && !deleteBranch && !workspace;
        if (current.unpushed && !branchKeepsCommits)
          throw new Error("Worktree has unpublished commits.");
        if (current.ignoredEntryCount > 0 && force !== true)
          throw new Error("Confirm removal of ignored local files.");
        if ((current.status || expected.managedPreservationRequired) && !force)
          throw new Error("Worktree has uncommitted changes.");
        const assertIdle = async (seen: { hasTerminals: boolean; hasAgents: boolean }) => {
          if (seen.hasTerminals || seen.hasAgents)
            throw new Error("Stop active terminals and agents before removing the worktree.");
          // Unsaved text may have reached the Host in the meantime.
          await assertNoUnsavedDrafts(deps.editorDrafts, current.path);
        };
        const mutate = async (
          assertLease: () => void,
          junctions: readonly Link[],
          leasedState: string,
        ) => {
          await authorize();
          assertLease();
          if (expected.managed) {
            const input = { ...expected.managed, idempotencyKey: String(token) };
            const receipt = await deps.withWorkspaceOwner(request.token, (authority) =>
              deps.managed.removal.apply(input, authority, assertLease),
            );
            if (receipt.directoryState !== "removed")
              throw new Error("Managed cleanup did not remove the worktree.");
            invalidateHostWorktrees();
          } else {
            if (expected.missing && !(await entryMissing(current.path))) throw new Error(changed);
            // Last step before Git removes the folder, after every check above: detach each
            // dependency junction itself so Git never walks into (and deletes) its target.
            detachWorkspaceLinks(current.path, junctions);
            await removeHostWorktreeDirectory(
              current.projectCwd,
              current.path,
              force === true && (!!current.status || current.ignoredEntryCount > 0),
              async () => {
                const read = async () => {
                  const seen = await inspect(false);
                  if (seen.gone) throw new Error(changed);
                  return seen;
                };
                let state = leasedState;
                if (junctions.length) {
                  // Detaching them changed the state, so note the one the copy starts from.
                  const start = await read();
                  if (start.status !== current.status || start.head !== current.head)
                    throw new Error(changed);
                  state = start.state;
                }
                return async () => {
                  const seen = await read();
                  await assertIdle(seen);
                  if (seen.state !== state) throw new Error(changed);
                  await authorize();
                  assertLease();
                };
              },
            );
          }
        };
        await deps.desktop.live.withRemovalLease(
          randomUUID(),
          current.path,
          async (assertLease) => {
            const inspectedAgain = await inspect(true);
            const leased =
              inspectedAgain.gone && expected.missing ? inspectedAgain.missing : inspectedAgain;
            if (
              !leased ||
              !("state" in leased) ||
              leased.gone !== current.gone ||
              leased.commonDir !== current.commonDir ||
              workspacePathKey(leased.path) !== workspacePathKey(current.path) ||
              leased.state !== current.state
            )
              throw new Error(changed);
            if (!workspace && leased.reparseBlocked) throw new Error(reparseBlocker);
            await assertIdle(leased);
            await mutate(assertLease, leased.junctions, leased.state);
          },
          async () => current.projectCwd,
          // Clean proof (checked above, re-bound by `leased.state`): nothing for force to delete,
          // so an unattended Host may remove it without a desktop; Git refuses anything dirty.
          {
            unattended:
              !current.status &&
              current.ignoredEntryCount === 0 &&
              !expected.managedPreservationRequired,
          },
        );
        if (keepSessions !== false) {
          // The kept conversations no longer point into the removed folder.
          try {
            for (const sessionId of current.sessionIds) {
              await authorize();
              await deps.engine.store.detachWorktreeSession(
                sessionId,
                current.projectCwd,
                current.path,
              );
            }
          } catch (cause) {
            throw new Error(
              "The worktree was removed, but some linked sessions could not be updated.",
              { cause },
            );
          }
        }
        if (keepSessions === false) {
          try {
            for (const sessionId of current.sessionIds) {
              await authorize();
              await handleSessionsRpc(deps, {
                ...request,
                input: { ...request.input, method: "sessions.delete" },
                params: { projectId, sessionId },
              });
            }
          } catch (cause) {
            throw new Error(
              "The worktree was removed, but some linked sessions could not be deleted.",
              { cause },
            );
          }
        }
        // Managed workspaces own their branch lifecycle; only plain worktrees offer the choice.
        const branchNotice =
          deleteBranch === true && current.branch && !expected.managed
            ? await deleteHostWorktreeBranch(current.projectCwd, current.branch)
            : undefined;
        return {
          sessionIds: current.sessionIds,
          projectCwd: current.projectCwd,
          ...(branchNotice ? { branchNotice } : {}),
        };
      });
    }),
  );
}
export async function handleGitRpc(
  dependencies: Pick<ServerBindings, "gitService"> & GitRemovalBindings,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "git.worktreeRemovalReview":
    case "git.worktreeRemove":
      request.result = await worktreeRemoval(dependencies, request);
      break;
    case "git.generateText":
      request.result = await dependencies.gitService.generateText(
        request.params,
        request.domainContext,
      );
      break;
    case "git.diff":
      request.result = await dependencies.gitService.diff(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "git.branches":
      request.result = await dependencies.gitService.branches(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "git.switch":
      request.result = await dependencies.gitService.switch(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "git.createBranch":
      request.result = await dependencies.gitService.createBranch(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "git.worktrees":
      request.result = await dependencies.gitService.worktrees(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "git.worktreeCreate":
      request.result = await dependencies.gitService.worktreeCreate(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "git.index":
      request.result = await dependencies.gitService.index(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "git.fileDiff":
      request.result = await dependencies.gitService.fileDiff(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "git.action":
      request.result = await dependencies.gitService.action(request.params, request.domainContext, {
        legacy: true,
      });
      break;
  }
}
