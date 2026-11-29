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
