import { rememberRemotePendingWorktree } from "../../../features/connections/model/connections";
import type { SessionContext } from "../../../features/connections/model/contextPreview";
import { HANDOFF_TITLE, buildHandoffComposerCard } from "../../../features/sessions/model/handoff";
import { mergeModelSettings, resolveModel } from "../../../features/sessions/model/models";
import {
  formatSessionTitle,
  newSession,
  type ModelTarget,
  type Session,
} from "../../../features/sessions/model/session";

/**
 * A new conversation in the source's project, on the same machine and in the same checkout when it
 * may be shared. Its provider account is the project's default for the chosen provider.
 */
export function sessionFromContext(
  source: Session,
  target: ModelTarget,
  context: SessionContext,
): Session {
  const { harness, model, modelSettings } = target;
  const session: Session = {
    ...newSession(harness, source.cwd, model, context.preview.runtimeMode),
    modelSettings: mergeModelSettings(resolveModel(harness, model), modelSettings),
    ...(source.remoteExecutionEnvironmentId
      ? { remoteExecutionEnvironmentId: source.remoteExecutionEnvironmentId }
      : {}),
    ...(target.providerAccountId ? { providerAccountId: target.providerAccountId } : {}),
    ...(context.checkout && source.worktreeCwd ? { worktreeCwd: source.worktreeCwd } : {}),
    ...(context.checkout?.branch ? { branch: context.checkout.branch } : {}),
  };
  // The pane reads the Host's path from here, for this computer and for a connected Host.
  if (context.checkout) rememberRemotePendingWorktree(session.id, context.checkout.cwd);
  return session;
}

/** The conversation a handoff opens, with the unsent summary attached to it. */
export function handoffSession(
  source: Session,
  target: ModelTarget,
  context: SessionContext,
): Session {
  const { preview } = context;
  const title = context.source.title;
  return {
    ...sessionFromContext(source, target, context),
    title: formatSessionTitle(target.harness, title === "New session" ? HANDOFF_TITLE : title),
    handoffCard: buildHandoffComposerCard({
      from: preview.sourceProvider,
      to: target.harness,
      brief: preview.contextText,
      userRequest: preview.request,
      files: preview.files,
      source: context.source,
    }),
  };
}
