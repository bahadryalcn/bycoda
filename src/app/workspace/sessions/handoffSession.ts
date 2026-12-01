import { rememberRemotePendingWorktree } from "../../../features/connections/model/connections";
import type { SessionContext } from "../../../features/connections/model/contextPreview";
import { chooseDraftTarget, choosesHelpers } from "../../../features/connections/model/draftTarget";
import { HANDOFF_TITLE, buildHandoffComposerCard } from "../../../features/sessions/model/handoff";
import { mergeModelSettings, resolveModel } from "../../../features/sessions/model/models";
import { SECOND_OPINION_TITLE } from "../../../features/sessions/model/secondOpinion";
import {
  formatSessionTitle,
  newSession,
  type ModelTarget,
  type SentSecondOpinion,
  type Session,
} from "../../../features/sessions/model/session";

/**
 * A new conversation in the source's project, on the same machine and in the same checkout when it
 * may be shared. It keeps the chosen target. Unless the target names an account, it gets the one
 * that a new conversation in this project gets on the machine it runs on. The same goes for its
 * advisor and helpers, unless the target's settings choose any of them.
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
  // Only the target names a chosen account: `newSession` always fills in this computer's default.
  chooseDraftTarget(session, "model", target.providerAccountId, !choosesHelpers(modelSettings));
  // The pane reads the Host's path from here, for this computer and for a connected Host.
  if (context.checkout) rememberRemotePendingWorktree(session.id, context.checkout.cwd);
  return session;
}

/** The conversation a second opinion opens, and the request it starts with. */
export function secondOpinionSession(
  source: Session,
  target: ModelTarget,
  context: SessionContext,
): { session: Session; text: string; secondOpinion: SentSecondOpinion } {
  const { contextText, secondOpinion } = context.preview;
  // Without it the Host would read the quoted reply as the owner's own words.
  if (!secondOpinion) throw new Error("The Host did not return a second-opinion request.");
  const session: Session = {
    ...sessionFromContext(source, target, context),
    title: formatSessionTitle(target.harness, SECOND_OPINION_TITLE),
  };
  return {
    session,
    text: contextText,
    // The new chat can have another id than the target, such as for an alias.
    secondOpinion: { ...secondOpinion, model: session.model, source: context.source },
  };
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
