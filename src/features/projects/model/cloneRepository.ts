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

/** Destination directory that cloning will create inside `parent`. */
export function repositoryDestination(url: string, parent: string): string | null {
  const name = repositoryFolderName(url);
  const root = parent.trim().replace(/[\\/]+$/, "");
  if (!name || !root) return null;
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root}${separator}${name}`;
}

export type CloneRepositoryTarget = {
  machineId?: string;
  environmentId?: string;
  label: string;
};

export type CloneRepositoryOutcome =
  | { status: "opened"; path: string; name: string; existed: true }
  | { status: "started"; name: string; done: Promise<string | undefined> }
  | {
      status: "failed";
      reason: "invalid-url" | "missing-parent" | "exists" | "failed";
      destination?: string;
      details?: string;
    };

export type CloneRepositoryDeps = {
  url: string;
  parent: string;
  target: CloneRepositoryTarget;
  startClone: (input: {
    target: CloneRepositoryTarget;
    url: string;
    parent: string;
  }) => Promise<string | undefined>;
  isDirectory: (path: string) => Promise<boolean>;
  open: (path: string) => void;
};

/**
 * Validates the repository URL and parent directory. On this computer, opens an existing git
 * checkout already at the destination; otherwise starts a background clone job on `target` and
 * opens the resulting project once the clone finishes with a path.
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
  const isLocal = !deps.target.machineId && !deps.target.environmentId;
  try {
    if (isLocal && (await deps.isDirectory(dest))) {
      if (!(await deps.isDirectory(`${dest}/.git`))) {
        return { status: "failed", reason: "exists", destination: dest };
      }
      deps.open(dest);
      return { status: "opened", path: dest, name, existed: true };
    }
    const done = deps.startClone({ target: deps.target, url, parent }).then(
      (path) => {
        if (path) deps.open(path);
        return path;
      },
      () => undefined,
    );
    return { status: "started", name, done };
  } catch (error: unknown) {
    return {
      status: "failed",
      reason: "failed",
      details: errorText(error),
    };
  }
}
