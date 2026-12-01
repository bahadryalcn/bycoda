type WorkBlock = {
  tool?: { status?: string };
  agentRun?: { endedAt?: unknown; unstarted?: boolean };
};

/** A tool call or subagent step that has not finished. */
export const isOpenStatus = (status: string | undefined): boolean =>
  ["running", "in_progress", "pending"].includes(status?.toLowerCase() ?? "");

/**
 * Whether a block's tool call or subagent run is still going. A run can be over without an end
 * time: it never started, or it was cut off, like the running work that a branch copies. Nothing
 * would ever end such a run, so a missing end time alone does not mean that it still runs.
 */
export function isWorkOpen({ tool, agentRun }: WorkBlock): boolean {
  if (isOpenStatus(tool?.status)) return true;
  if (!agentRun || agentRun.unstarted || agentRun.endedAt !== undefined) return false;
  return !["interrupted", "cancelled"].includes(tool?.status?.toLowerCase() ?? "");
}
