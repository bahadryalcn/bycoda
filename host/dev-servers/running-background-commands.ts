import type { HostStore } from "../store";
import type { DevServerProject } from "./dev-servers";

export type RunningBackgroundCommand = {
  projectId: string;
  projectName: string;
  cwd: string;
  sessionId: string;
  sessionTitle: string;
  callId?: string;
  command: string;
  status: string;
};

const RUNNING_STATUSES = new Set(["running", "in_progress", "pending"]);

/**
 * Collects active background shell commands from currently running Host sessions
 * for the given projects. Gives models verified project/session attribution even
 * when OS process discovery cannot read a command's working directory (e.g. Windows).
 */
export async function listRunningBackgroundCommands(
  store: Pick<HostStore, "summaries" | "session">,
  projects: readonly DevServerProject[],
): Promise<RunningBackgroundCommand[]> {
  const results: RunningBackgroundCommand[] = [];
  for (const project of projects) {
    const summaries = await store.summaries(project.id);
    const running = summaries.filter((row) => row.status === "running");
    for (const row of running) {
      const full = await store.session(row.id).catch(() => undefined);
      if (!full || full.status !== "running") continue;
      const session = full.session;
      const cwd = session.worktreeCwd || session.cwd || project.path;
      const seenCommands = new Set<string>();
      for (const block of session.blocks) {
        if (!block.tool || block.agentRun) continue;
        if (block.tool.background !== true) continue;
        const status = block.tool.status ?? "";
        if (!RUNNING_STATUSES.has(status)) continue;
        const command = (block.tool.preview?.title || block.tool.title || "").trim();
        if (!command) continue;
        seenCommands.add(command);
        results.push({
          projectId: project.id,
          projectName: project.name,
          cwd,
          sessionId: session.id,
          sessionTitle: session.title,
          ...(block.tool.callId ? { callId: block.tool.callId } : {}),
          command,
          status,
        });
      }
      for (const task of session.backgroundTasks ?? []) {
        const command = task.trim();
        if (!command || seenCommands.has(command)) continue;
        results.push({
          projectId: project.id,
          projectName: project.name,
          cwd,
          sessionId: session.id,
          sessionTitle: session.title,
          command,
          status: "running",
        });
      }
    }
  }
  return results;
}
