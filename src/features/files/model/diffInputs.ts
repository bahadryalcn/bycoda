import {
  statFiles,
  type GitChangedFile,
  type GitFileDiff,
  type GitFileDiffKind,
} from "../../../platform/tauri/fs";

/** Exactly what a shown diff was read from: blob ids and the working file's time. */
export type DiffInputs = {
  kind: GitFileDiffKind;
  originalOid: string | null;
  currentOid: string | null;
  worktreeMtimeMs: number | null;
};

/**
 * The inputs of `diff`, or null when git did not name them exactly (an older host, or a working
 * file that kept changing while it was read): such a diff is always read again.
 */
export function diffInputs(diff: GitFileDiff, kind: GitFileDiffKind): DiffInputs | null {
  if (diff.originalOid === undefined) return null;
  const originalOid = diff.originalOid ?? null;
  if (kind === "staged") {
    if (diff.currentOid === undefined) return null;
    return { kind, originalOid, currentOid: diff.currentOid ?? null, worktreeMtimeMs: null };
  }
  // A missing working file has no time; any other file must have been read at a known time.
  if (diff.worktreeMtimeMs == null && diff.status !== "deleted") return null;
  return { kind, originalOid, currentOid: null, worktreeMtimeMs: diff.worktreeMtimeMs ?? null };
}

/**
 * Whether a fresh listing entry and the working file on disk still name exactly the inputs of a
 * shown diff. Never a guess: a listing without blob ids, or a failed stat, answers false.
 */
export async function diffInputsUnchanged(
  held: DiffInputs,
  path: string,
  file: GitChangedFile,
): Promise<boolean> {
  const untracked = file.status === "untracked";
  if (!untracked && file.headOid === undefined && file.indexOid === undefined) return false;
  const head = untracked ? null : (file.headOid ?? null);
  const index = untracked ? null : (file.indexOid ?? null);
  if (held.kind === "staged") return held.originalOid === head && held.currentOid === index;
  if (held.originalOid !== index) return false;
  try {
    const [stat] = await statFiles([path]);
    return stat !== undefined && stat.mtimeMs === held.worktreeMtimeMs;
  } catch {
    return false;
  }
}
