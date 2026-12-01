import { z } from "zod";

/**
 * Conversations that work in a worktree folder, for the removal review and for whoever wants to
 * warn before a folder disappears. `git.worktreeRemovalReview` reports the same ids; this is the
 * read without starting a review. Removal itself (`git.worktreeRemove` with keepSessions not
 * `false`) now detaches those conversations on the Host (`worktreeRemoved`).
 */
export const WORKTREE_SESSIONS_METHOD = "worktrees.sessions";
export const WORKTREE_SESSIONS_CAPABILITY = "worktrees.sessions.v1";

export const WorktreeSessionsParamsSchema = z.strictObject({
  /** Absolute worktree folder. Conversations inside it count, removed ones do not. */
  path: z.string().min(1).max(4096),
});

/** Continues a chat whose worktree was removed in another checkout of its project. */
export const WORKTREE_REATTACH_METHOD = "worktrees.reattach";
export const WORKTREE_REATTACH_CAPABILITY = "worktrees.reattach.v1";

export const WorktreeReattachParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(4096),
  /** The project folder or one of its worktrees. */
  path: z.string().min(1).max(4096),
  authorityGeneration: z.int().min(1).optional(),
});
export type WorktreeReattachParams = z.infer<typeof WorktreeReattachParamsSchema>;
export type WorktreeReattachResult = { cwd: string };

export type WorktreeSessionRow = {
  sessionId: string;
  projectId: string;
  running: boolean;
  shellRunning: boolean;
};
/** An editor file inside the folder with unsaved changes (an undismissed `editorDrafts` entry). */
export type WorktreeOpenBuffer = { documentId: string; path: string };
export type WorktreeSessionsResult = {
  sessions: WorktreeSessionRow[];
  /** Unsaved editor buffers in the folder; replaces the old open-buffers registry. */
  openBuffers: WorktreeOpenBuffer[];
  /** A conversation here runs a turn. */
  hasAgents: boolean;
  /** A terminal or shell runs in the folder. */
  hasTerminals: boolean;
};
