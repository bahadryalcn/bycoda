import { invalidateProjectFiles } from "../../../features/files/model/fileIndex";
import { notifyDirsChanged } from "../../../features/files/model/fileTree";
import { invalidateWatchedFiles, nudgeWatchedFiles } from "../../../features/files/model/fileWatch";
import { notifyReviewChanged } from "../../../features/sessions/model/checkpoint";
import { type HarnessEvent } from "../../../integrations/harness";
import { isEditTool } from "../../../integrations/harness/core/preview";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { resolveWorkspacePath } from "../../../shared/lib/paths";

/** Keep synchronous subscriber ordering explicit for the two existing completion paths. */
export function notifyFinishedWorkspace(
  sessionId: string,
  cwd: string,
  defer: (callback: () => void, delay: number) => void,
  order: "git-first" | "workspace-first",
) {
  notifyReviewChanged(sessionId);
  // The turn's own refresh below supersedes a pending per-tool one.
  const pending = pendingRefresh.get(cwd);
  if (pending !== undefined) clearTimeout(pending);
  pendingRefresh.delete(cwd);
  if (order === "git-first") {
    notifyGitChanged(cwd, "index");
    nudgeWorkspace(cwd);
  } else {
    nudgeWorkspace(cwd);
    notifyGitChanged(cwd, "index");
  }
  nudgeWatchedFiles();
  defer(() => nudgeWatchedFiles(), 150);
}

const WORKSPACE_REFRESH_MS = 500;
const pendingRefresh = new Map<string, ReturnType<typeof setTimeout>>();

/** Git status and the file tree for `cwd`, coalesced: an agent finishing a burst
 * of tool calls refreshes them once, 500 ms after the last one. */
function refreshWorkspaceSoon(cwd: string) {
  const pending = pendingRefresh.get(cwd);
  if (pending !== undefined) clearTimeout(pending);
  pendingRefresh.set(
    cwd,
    setTimeout(() => {
      pendingRefresh.delete(cwd);
      notifyGitChanged(cwd, "index");
      nudgeWorkspace(cwd);
    }, WORKSPACE_REFRESH_MS),
  );
}

export function nudgeWorkspace(cwd?: string) {
  invalidateProjectFiles(cwd);
  notifyDirsChanged();
}

export function nudgeOpenEditors(
  event: HarnessEvent,
  cwd: string,
  defer: (callback: () => void, delay: number) => void,
) {
  if (event.type !== "tool.updated") return;
  const completed = event.status === "completed" || event.status === "success";

  const kind = event.kind?.trim().toLowerCase();
  if (kind === "execute" || event.preview?.kind === "shell") {
    if (!completed) return;
    nudgeWatchedFiles();
    defer(() => nudgeWatchedFiles(), 150);
    refreshWorkspaceSoon(cwd);
    return;
  }

  if (!isEditTool(event.kind, event.title, event.preview)) return;
  const resolved = [...(event.paths ?? []), ...(event.preview?.path ? [event.preview.path] : [])]
    .map((path) => resolveWorkspacePath(path, cwd) ?? path)
    .filter((path, index, paths) => paths.indexOf(path) === index);
  if (completed) {
    // A successful edit is authoritative. Reload it even if a startup race or
    // coarse filesystem timestamp makes the mtime appear unchanged.
    invalidateWatchedFiles(resolved.length > 0 ? resolved : undefined);
  } else if (resolved.length > 0) {
    nudgeWatchedFiles(resolved);
  }
  if (completed) {
    defer(() => nudgeWatchedFiles(resolved.length > 0 ? resolved : undefined), 150);
    refreshWorkspaceSoon(cwd);
  }
}
