import {
  remoteSessionFor,
  rememberRemotePendingWorktree,
} from "../../../features/connections/model/connections";
import { draftChoice } from "../../../features/connections/model/draftChoice";
import {
  draftSeededKey,
  renewDraftCreateRequest,
} from "../../../features/connections/model/draftCreation";
import {
  isLocalProjectCwd,
  localHostIdentity,
} from "../../../features/connections/model/localHostState";
import { remoteCreateIntent } from "../../../features/connections/model/remoteCreateIntent";
import {
  forgetUnsentHostSessionBinding,
  hostExecutionProject,
  hostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
import { removeSessionAdditionalDirs } from "../../../features/projects/model/additionalDirs";
import { isBlankSession } from "../../../features/projects/model/projectReturn";
import { hasActiveSubmit } from "../../../features/sessions/model/activeSubmits";
import { firstEnabledHarness } from "../../../features/sessions/model/models";
import { projectDefaultAccountId } from "../../../features/sessions/model/projectProviders";
import {
  HARNESS_LABEL,
  retargetSessionToProject,
  type Session,
} from "../../../features/sessions/model/session";
import { withAdvisorOnAccount } from "../../../shared/model/host-contracts/delegation";

/**
 * Whether a Host has this session, or is creating it. Every local session has an owner, sent or
 * not, so an owner alone never says this.
 */
export function sessionStarted(session: Session): boolean {
  return (
    !!hostSessionBinding(session)?.created ||
    !!session.providerSessionId ||
    !!remoteSessionFor(session.id) ||
    !!remoteCreateIntent(session.id) ||
    hasActiveSubmit(session.id)
  );
}

/** Whether an unsent session can still change its project or machine. */
export function canMoveDraft(session: Session): boolean {
  return (
    isBlankSession(session) &&
    !session.inboxAsk &&
    !session.historyLoading &&
    !session.historyPartial &&
    !session.worktreePreparing &&
    !session.queuedMessages?.length &&
    !sessionStarted(session)
  );
}

/**
 * The session as it is in `cwd`. It keeps its id, so its draft, cards and citations stay with it,
 * and it keeps the model, settings and permissions its pane shows when the new place can use
 * them. The account, workspace, branch and folders follow the new project. `environmentId` names
 * the machine of a session without a project; undefined means this computer.
 */
export function moveDraft(session: Session, cwd: string, environmentId?: string): Session {
  const base = retargetSessionToProject(session, cwd);
  const choice = keptChoice(session, cwd, environmentId);
  const providerAccountId = runsHere(cwd, environmentId)
    ? projectDefaultAccountId(cwd, choice?.harness ?? base.harness)
    : undefined;
  return {
    ...base,
    ...(choice
      ? {
          harness: choice.harness,
          model: choice.model,
          modelSettings: withAdvisorOnAccount(
            choice.harness,
            choice.settings,
            choice.providerAccountId,
            providerAccountId,
          ),
          runtimeMode: choice.mode,
          title: HARNESS_LABEL[choice.harness],
        }
      : {}),
    providerAccountId,
    cwd,
    scratchWorkspace: cwd === "~" ? true : undefined,
    remoteExecutionEnvironmentId: cwd === "~" ? environmentId : undefined,
    hostBinding: undefined,
    branch: undefined,
    worktreeCwd: undefined,
    worktreeRemoved: undefined,
    workspaceMode: undefined,
    worktreeBase: undefined,
    worktreeBaseRemote: undefined,
    worktreeRepositories: undefined,
    worktreeSlug: undefined,
  };
}

/** Clears what is stored about the place `session` leaves, and readies the place `moved` is in. */
export function leaveDraftPlace(session: Session, moved: Session): void {
  forgetUnsentHostSessionBinding(session.id);
  rememberRemotePendingWorktree(session.id);
  removeSessionAdditionalDirs(session.id);
  const target = hostExecutionProject(moved) ?? remoteSessionProject(moved);
  const here = runsHere(moved.cwd, moved.remoteExecutionEnvironmentId);
  const environmentId =
    target?.environmentId ?? (here ? localHostIdentity()?.environmentId : undefined);
  if (!environmentId) return;
  try {
    renewDraftCreateRequest(environmentId, moved);
    // The kept model is a choice, so the new machine's defaults must not replace it.
    if (keptChoice(session, moved.cwd, moved.remoteExecutionEnvironmentId))
      localStorage.setItem(draftSeededKey(environmentId, moved.id, target?.cwd ?? moved.cwd), "1");
  } catch (error) {
    console.warn("Could not save the moved draft's place", error);
  }
}

function runsHere(cwd: string, environmentId: string | undefined): boolean {
  return (
    isLocalProjectCwd(cwd) ||
    (cwd === "~" && (!environmentId || environmentId === localHostIdentity()?.environmentId))
  );
}

/** The pane's choice, unless the new project on this computer does not offer its provider. */
function keptChoice(session: Session, cwd: string, environmentId: string | undefined) {
  const choice = draftChoice(session.id);
  if (!choice) return undefined;
  // Another computer's Host checks the choice against its own models when the pane opens there.
  return !runsHere(cwd, environmentId) ||
    firstEnabledHarness(cwd, choice.harness) === choice.harness
    ? choice
    : undefined;
}
