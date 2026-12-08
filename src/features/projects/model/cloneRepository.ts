import { errorText } from "../../../shared/lib/errors";
import { repositoryFolderName } from "./contributeFlow";

/** Window event opening the Clone Git repository dialog. */
export const CLONE_REPOSITORY_EVENT = "bycoda:clone-repository";

const GIT_URL_PREFIX = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@)/i;

/** Mirrors native `is_git_url` in `src-tauri/src/fs.rs`. */
export function isCloneableGitUrl(url: string): boolean {
  const trimmed = url.trim();
  return GIT_URL_PREFIX.test(trimmed) && repositoryFolderName(trimmed) !== null;
}

/** Destination directory that `clone_repo` will create inside `parent`. */
export function repositoryDestination(url: string, parent: string): string | null {
  const name = repositoryFolderName(url);
  const root = parent.trim().replace(/[\\/]+$/, "");
  if (!name || !root) return null;
  return `${root}/${name}`;
}

export type CloneRepositoryOutcome =
  | { status: "opened"; path: string; name: string; existed: boolean }
  | {
      status: "failed";
      reason: "invalid-url" | "missing-parent" | "exists" | "git-missing" | "failed";
      destination?: string;
      details?: string;
    };

export type CloneRepositoryDeps = {
  url: string;
  parent: string;
  clone: (url: string, parent: string) => Promise<string>;
  isDirectory: (path: string) => Promise<boolean>;
  open: (path: string) => void;
};

/**
 * Validates the repository URL and parent directory, clones into `parent/<repo-name>` (or opens an
 * existing git checkout already at that destination), and opens the resulting project.
 */
export async function cloneAndOpenRepository(
  deps: CloneRepositoryDeps,
): Promise<CloneRepositoryOutcome> {
  const url = deps.url.trim();
  const parent = deps.parent.trim();
  const name = repositoryFolderName(url);
  if (!isCloneableGitUrl(url) || !name) {
    return { status: "failed", reason: "invalid-url" };
  }
  const dest = repositoryDestination(url, parent);
  if (!dest) {
    return { status: "failed", reason: "missing-parent" };
  }
  try {
    if (await deps.isDirectory(dest)) {
      if (!(await deps.isDirectory(`${dest}/.git`))) {
        return { status: "failed", reason: "exists", destination: dest };
      }
      deps.open(dest);
      return { status: "opened", path: dest, name, existed: true };
    }
    const clonedPath = await deps.clone(url, parent);
    deps.open(clonedPath);
    return { status: "opened", path: clonedPath, name, existed: false };
  } catch (error: unknown) {
    const details = errorText(error);
    return {
      status: "failed",
      reason: /git is not installed/i.test(details) ? "git-missing" : "failed",
      details,
    };
  }
}
