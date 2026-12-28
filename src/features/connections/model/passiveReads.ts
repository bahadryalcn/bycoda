import { getHostRpcMethod } from "../../../shared/model/host-contracts";
import { isColdRouteRead } from "./coldRouteReads";

/** Read-only `workspace.run` commands. Anything that writes, starts a process or takes an
 * operation id stays out, so it is never delayed or sent a second time. */
const WORKSPACE_READS = new Set([
  "session_checkpoint_status",
  "session_checkpoint_file_diff",
  "browse_dir",
  "detect_project_logo",
  "read_binary_file",
  "read_folder_entry",
  "read_file_chunk",
  "read_file_preview",
  "read_text_file_slice",
  "git_diff_index",
  "git_diff_files",
  "git_head_message",
  "git_pr_status",
  "git_pr_destination",
  "git_management_snapshot",
  "git_commit_files",
  "git_commit_file_diff",
  "git_staged_context",
  "git_range_context",
  "git_stash_list",
  "git_tags",
  "git_operation_state",
  "git_operation_status",
  "git_remotes",
  "git_conflicts",
  "git_conflict_stages",
  "git_file_history",
  "git_blame",
  "list_skills",
  "list_skill_start_costs",
  "list_skill_reach",
  "skill_groups_get",
  "list_claude_commands",
  "skill_catalog_install_status",
]);

/** A read with no answer deadline in the RPC contract waits at most this long. */
const DEFAULT_READ_DEADLINE_MS = 30_000;

/** An idempotent read that may wait for a reconnect and be sent afterwards. `machine.changes` is
 * not one: its channel pauses itself, and its empty form releases a native subscription. */
export function isPassiveRead(method: string, params: unknown): boolean {
  if (isColdRouteRead(method, params)) return true;
  if (method === "workspace.run") {
    const command =
      params && typeof params === "object" && "command" in params ? params.command : undefined;
    return typeof command === "string" && WORKSPACE_READS.has(command);
  }
  return getHostRpcMethod(method)?.retry === "safe-query";
}

/** How long a read of this method waits for an answer, and so for a reconnect. */
export function readDeadlineMs(method: string): number {
  return getHostRpcMethod(method)?.responseTimeoutMs ?? DEFAULT_READ_DEADLINE_MS;
}
