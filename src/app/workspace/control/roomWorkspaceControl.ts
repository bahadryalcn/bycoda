import type { createVoiceWorkspaceActions } from "../bridges/useVoiceWorkspaceActions";
import { AppRequestRefusedError } from "./appRequest";

const actions = new Set([
  "workspace.projects.select",
  "workspace.sessions.create",
  "workspace.sessions.open",
  "workspace.sessions.stop",
]);
export const isRoomWorkspaceAction = (action: string) => actions.has(action);

/** Native request owns source, canonical project and deadline; recheck before dispatch. */
export async function handleRoomWorkspaceAction(
  action: string,
  input: Record<string, unknown>,
  target: { projectCwd: string; valid: () => boolean } | undefined,
  authorize: (preflight?: boolean) => Promise<boolean>,
  workspace: ReturnType<typeof createVoiceWorkspaceActions>,
  workspaceRequestId?: string,
) {
  if (!isRoomWorkspaceAction(action)) throw new Error("Unsupported Room workspace action.");
  if (!target || !target.valid() || !(await authorize()))
    throw new Error("Assistant Room target or authority is unavailable.");
  if (!target.valid())
    throw new AppRequestRefusedError("Target project is unavailable or private.");
  const args = { ...input, projectPath: target.projectCwd };
  return workspaceRequestId
    ? workspace.execute(action, args, workspaceRequestId)
    : workspace.execute(action, args);
}
