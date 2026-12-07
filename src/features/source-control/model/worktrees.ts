import { invoke } from "@tauri-apps/api/core";
import { appendReadyHandoff, buildDeterministicHandoff } from "../../sessions/public/handoff";
import { newSession, sessionWorkCwd } from "../../sessions/public/session";
import { type Session } from "../../sessions";
import { normalizeWorktreeRecoveryError } from "../../sessions/public/sessionIssue";
import {
  invokeWorkspace,
  notifyGitChanged,
  resolveProjectLocation,
} from "../../../platform/tauri/fs";
import { isFilesystemTab, type FilePaneTab } from "../../workspace/model/layout";
import {
  isEqualOrInside,
  isRemoteProjectPath,
  pathKey,
  parentPath,
} from "../../../shared/lib/paths";
import {
  ensureLocalHostProject,
  isLocalProjectCwd,
  localHostRequest,
  localHostSessionRows,
  refreshLocalHostSessions,
} from "../../connections/public/localHost";
import {
  WORKTREE_SESSIONS_METHOD,
  type WorktreeSessionsResult,
} from "../../../shared/model/host-contracts/worktree-sessions";
import { isBlankSession } from "../../projects/public/projectReturn";
import { t } from "../../../shared/i18n/gitCore";

export type Worktree = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;
  missing: boolean;
  dirty: boolean | null;
  unpushed: number | null;
  sessionIds: string[];
};
export type Worktrees = { worktrees: Worktree[]; defaultRoot: string };

export type WorktreeRemovalReview = {
  projectCwd: string;
  commonDir: string;
  path: string;
  branch: string | null;
  head: string;
  status: string;
  unpushed: number;
  sessionIds: string[];
  hasTerminals: boolean;
  hasAgents: boolean;
  /** The Host still holds unsaved editor text inside the folder. */
  hasUnsavedEditors?: boolean;
};
/** Sessions of this computer's Host whose recorded working copy is `path` or inside it. */
function hostSessionIdsInWorktree(path: string): string[] {
  const ids: string[] = [];
  for (const [id, row] of localHostSessionRows())
    if (row.summary.worktreeCwd && isEqualOrInside(row.summary.worktreeCwd, path)) ids.push(id);
  return ids;
}

const withHostSessionIds = (ids: readonly string[], path: string) =>
  [...new Set([...ids, ...hostSessionIdsInWorktree(path)])].sort();

/**
 * The Host decides about unsaved editor text from its own draft store, which lags the editors by
 * a debounce. Hand every pending edit over first; when a file open inside `path` cannot be handed
 * over the removal stops (fail closed). Files open elsewhere do not block it.
 * The draft manager starts Tauri-bound state when it loads, so only a removal pays for it.
 */
export async function settleEditorDrafts(path: string) {
  try {
    const { flushEditorDrafts } = await import("../../files/public/editorDraftFlush");
    await flushEditorDrafts(path);
  } catch (cause) {
    throw new Error(t("Close the files and terminals open in this worktree first."), { cause });
  }
}

export const reviewWorktreeRemoval = async (cwd: string, path: string) => {
  assertLocalRemoval(cwd, path);
  await settleEditorDrafts(path);
  const [review, used] = await Promise.all([
    invoke<WorktreeRemovalReview>("git_worktree_removal_review", { cwd, path }),
    // The Rust review no longer knows sessions, agents or terminals: the Host does.
    localHostRequest<WorktreeSessionsResult>(WORKTREE_SESSIONS_METHOD, { path }),
  ]);
  return {
    ...review,
    sessionIds: [
      ...new Set([...review.sessionIds, ...used.sessions.map((row) => row.sessionId)]),
    ].sort(),
    hasTerminals: review.hasTerminals || used.hasTerminals,
    hasAgents: review.hasAgents || used.hasAgents,
    hasUnsavedEditors: used.openBuffers.length > 0,
  };
};

/**
 * A Host older than the state fields lists worktrees without `dirty`, `unpushed` and
 * `sessionIds`: those stay unknown (`null`), never clean.
 */
export function normalizeWorktrees(listed: {
  worktrees: (Omit<Worktree, "dirty" | "unpushed" | "sessionIds"> &
    Partial<Pick<Worktree, "dirty" | "unpushed" | "sessionIds">>)[];
  defaultRoot: string;
}): Worktrees {
  return {
    ...listed,
    worktrees: listed.worktrees.map((tree) => ({
      ...tree,
      locked: tree.locked ?? false,
      prunable: tree.prunable ?? false,
      dirty: tree.dirty ?? null,
      unpushed: tree.unpushed ?? null,
      sessionIds: tree.sessionIds ?? [],
    })),
  };
}

/**
 * `background` queues the read behind interactive Git work on a Host. `light` skips the per-checkout
 * dirty/unpushed probes (they stay `null`) for callers that only need path, branch, head and `missing`.
 */
export const listWorktrees = async (
  cwd: string,
  options: { background?: boolean; light?: boolean } = {},
) => {
  const listed = normalizeWorktrees(
    await invokeWorkspace<Parameters<typeof normalizeWorktrees>[0]>("git_worktrees", {
      cwd,
      ...(options.background ? { background: true } : {}),
      ...(options.light ? { light: true } : {}),
    }),
  );
  // A connected machine's Host lists its own sessions; this computer's come from its Host index.
  if (!isLocalProjectCwd(cwd)) return listed;
  return {
    ...listed,
    worktrees: listed.worktrees.map((tree) =>
      tree.isMain ? tree : { ...tree, sessionIds: withHostSessionIds(tree.sessionIds, tree.path) },
    ),
  };
};

/** A missing parent may be an unmounted volume, not a deleted worktree. */
export async function worktreeDeletedExternally(path: string): Promise<boolean> {
  const [tree, parent] = await Promise.all([
    resolveProjectLocation(path),
    resolveProjectLocation(parentPath(path)),
  ]);
  return !tree && !!parent;
}

export async function createWorktree(cwd: string, branch: string, base: string, existing: boolean) {
  const tree = await invoke<Worktree>("git_worktree_create", {
    cwd,
    branch,
    base,
    existing,
  });
  notifyGitChanged();
  return tree;
}

export async function createOrchestrationWorktree(cwd: string, branch: string) {
  const tree = await invoke<Worktree>("git_orchestration_worktree_create", {
    cwd,
    branch,
  });
  notifyGitChanged();
  return tree;
}

export async function renameWorktreeBranch(cwd: string, path: string, branch: string) {
  const tree = await invoke<Worktree>("git_worktree_rename_branch", {
    cwd,
    path,
    branch,
  });
  notifyGitChanged();
  return tree;
}

export function temporaryWorktreeBranchName(id: string = crypto.randomUUID()): string {
  const token = id
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toLowerCase();
  return `by/${token || Date.now().toString(36)}`;
}

export function orchestrationWorktreeBranchName(id: string): string {
  const token = id
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12)
    .toLowerCase();
  return `by/orch-${token || Date.now().toString(36)}`;
}

export { namedWorktreeBranch } from "./worktreeBranchName";

/** Native removal accepts only local paths. Remote removal routes through the owning Host. */
function assertLocalRemoval(...paths: string[]) {
  if (paths.some(isRemoteProjectPath))
    throw new Error(
      t(
        "Deleting worktrees runs on this computer, so it is unavailable for a project on a connected machine.",
      ),
    );
}

/** Whether two reviews describe the same folder, commit, changes and conversations. */
function sameRemovalState(expected: WorktreeRemovalReview, current: WorktreeRemovalReview) {
  const sessions = (review: WorktreeRemovalReview) => JSON.stringify([...review.sessionIds].sort());
  return (
    pathKey(expected.path) === pathKey(current.path) &&
    expected.head === current.head &&
    expected.branch === current.branch &&
    // The Host separates status entries differently, so only clean and changed are compared.
    !expected.status === !current.status &&
    expected.unpushed === current.unpushed &&
    sessions(expected) === sessions(current)
  );
}

export async function removeWorktree(
  cwd: string,
  path: string,
  force = false,
  keepSessions = false,
  expectedReview?: WorktreeRemovalReview,
  /** Safe-deletes the branch after removal; Git keeping it is reported in `branchNotice`. */
  deleteBranch = false,
) {
  assertLocalRemoval(cwd, path);
  await settleEditorDrafts(path);
  // This computer's Host removes the worktree and detaches the sessions that used it, like any
  // machine's Host; its review token is the one the removal needs.
  const project = await ensureLocalHostProject(cwd);
  let token = (expectedReview as { token?: string } | undefined)?.token;
  if (!token) {
    const current = await localHostRequest<WorktreeRemovalReview & { token: string }>(
      "git.worktreeRemovalReview",
      { projectId: project.id, path },
      true,
    );
    // A native review has no Host token. The token only covers what the Host sees now, so it
    // must still be what the owner approved.
    if (expectedReview && !sameRemovalState(expectedReview, current))
      throw new Error("Worktree changed. Review it again before removing it.");
    token = current.token;
  }
  const result = await localHostRequest<{
    sessionIds: string[];
    projectCwd: string;
    branchNotice?: string;
  }>(
    "git.worktreeRemove",
    {
      projectId: project.id,
      path,
      token,
      force,
      keepSessions,
      ...(deleteBranch ? { deleteBranch } : {}),
    },
    true,
  );
  notifyGitChanged();
  // The detached conversations changed on the Host: the session index must show them so.
  await refreshLocalHostSessions().catch(() => undefined);
  return result;
}

export async function removeOrchestrationWorktree(cwd: string, path: string) {
  await settleEditorDrafts(path);
  const result = await invoke<{ sessionIds: string[]; projectCwd: string }>(
    "git_orchestration_worktree_remove",
    { cwd, path },
  );
  notifyGitChanged();
  return result;
}

export async function removeOrchestrationBranch(cwd: string, branch: string) {
  await invoke<void>("git_orchestration_branch_remove", { cwd, branch });
  notifyGitChanged();
}

/** Read-only preflight; final removal must still recheck for new blockers. */
export const checkWorktreeRemoval: RemoveWorktree = async (cwd, path, force) => {
  assertLocalRemoval(cwd, path);
  return invoke("git_worktree_check_remove", { cwd, path, force });
};

export function assertWorktreeFilesClosed(path: string, files: readonly FilePaneTab[]) {
  if (
    files.some(
      (file) =>
        isEqualOrInside(file.cwd, path) ||
        (isFilesystemTab(file) && isEqualOrInside(file.path, path)),
    )
  ) {
    throw new Error(t("Close the files and terminals open in this worktree first."));
  }
}

export function worktreeSessionIds(
  tree: Worktree,
  sessions: readonly Pick<Session, "id" | "cwd" | "worktreeCwd" | "worktreeRemoved">[],
) {
  const ids = new Set(tree.sessionIds);
  for (const session of sessions) {
    // Live sessions override their last saved context.
    ids.delete(session.id);
    if (!session.worktreeRemoved && isEqualOrInside(session.worktreeCwd || session.cwd, tree.path))
      ids.add(session.id);
  }
  return [...ids];
}

/** Keep the transcript and project identity while requiring a new working copy. */
export function detachSessionWorktree<T extends { cwd: string; worktreeCwd?: string }>(
  session: T,
  projectCwd: string,
  path: string,
) {
  return {
    ...session,
    cwd: isEqualOrInside(session.cwd, path) ? projectCwd : session.cwd,
    worktreeCwd: session.worktreeCwd || session.cwd,
    worktreeRemoved: true,
    branch: undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
    pendingQuestion: undefined,
    busy: false,
    queueStatus: "paused" as const,
  };
}

/** Existing working copies stay bound; removed ones can be replaced in place. */
export function sessionInWorktree(session: Session, tree: Worktree): Session {
  if (!session.worktreeRemoved && pathKey(sessionWorkCwd(session)) === pathKey(tree.path))
    return session;
  const target =
    session.worktreeRemoved && !isBlankSession(session)
      ? appendReadyHandoff(
          session,
          session.harness,
          session.harness,
          `The previous working copy was deleted. Continue this conversation in ${tree.path}. Recheck the files before making changes.\n\n${buildDeterministicHandoff(session)}`,
        )
      : isBlankSession(session)
        ? session
        : {
            ...newSession(
              session.harness,
              session.cwd,
              session.model,
              session.runtimeMode,
              session.modelSettings,
            ),
            providerAccountId: session.providerAccountId,
          };
  return {
    ...target,
    blocks: session.worktreeRemoved ? normalizeWorktreeRecoveryError(target.blocks) : target.blocks,
    worktreeRemoved: undefined,
    worktreeCwd: pathKey(tree.path) === pathKey(session.cwd) ? undefined : tree.path,
    branch: tree.branch ?? undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
  };
}

export type RemoveWorktree = (
  cwd: string,
  path: string,
  force: boolean,
  keepSessions?: boolean,
  expectedReview?: WorktreeRemovalReview,
  deleteBranch?: boolean,
) => Promise<void | { sessionIds: string[]; projectCwd: string; branchNotice?: string }>;

/** Git refuses to delete these as a convenience; the dialog disables the option instead. */
const KEPT_BRANCHES = new Set(["main", "master"]);

/** Why "Also delete branch" is unavailable for this worktree, or undefined when it is offered. */
export function branchDeleteBlock(tree: Pick<Worktree, "branch" | "unpushed">) {
  if (!tree.branch) return undefined;
  if (tree.unpushed) return "unpushed" as const;
  if (KEPT_BRANCHES.has(tree.branch)) return "default" as const;
  return undefined;
}
