import {
  remoteSessionFor,
  rememberRemotePendingWorktree,
} from "../../../features/connections/model/connections";
import { renewDraftCreateRequest } from "../../../features/connections/model/draftCreation";
import {
  draftTarget,
  forgetDraftTarget,
  saveDraftTarget,
  type DraftTarget,
} from "../../../features/connections/model/draftTarget";
import {
  isLocalProjectCwd,
  localHostIdentity,
} from "../../../features/connections/model/localHostState";
import { openHelperAccounts } from "../../../features/connections/model/helperAccounts";
import { hasUnfinishedCreate } from "../../../features/connections/model/remoteOutbox";
import { remoteCreateIntent } from "../../../features/connections/model/remoteCreateIntent";
import { sendInProgress } from "../../../features/connections/model/sendInProgress";
import {
  forgetUnsentHostSessionBinding,
  hostExecutionProject,
  hostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import {
  remoteExecutionEnvironment,
  remoteSessionProject,
} from "../../../features/connections/model/sessionMachineTarget";
import { onlyDecidedHelpers } from "../../../shared/model/helperSettings";
import { removeSessionAdditionalDirs } from "../../../features/projects/model/additionalDirs";
import { isBlankSession } from "../../../features/projects/model/projectReturn";
import { firstEnabledHarness } from "../../../features/sessions/model/models";
import { projectDefaultAccountId } from "../../../features/sessions/model/projectProviders";
import {
  HARNESS_LABEL,
  retargetSessionToProject,
  type Session,
} from "../../../features/sessions/model/session";

/**
 * Whether a Host has this session, or is or may be creating it. After a restart only the saved
 * create still shows that. Every local session has an owner, sent or not, so an owner alone never
 * says this.
 */
export function sessionStarted(session: Session): boolean {
  return (
    !!hostSessionBinding(session)?.created ||
    !!session.providerSessionId ||
    !!remoteSessionFor(session.id) ||
    !!remoteCreateIntent(session.id) ||
    hasUnfinishedCreate(session.id) ||
    sendInProgress(session.id)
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
 * and it keeps its saved model, settings and permissions. The workspace, branch and folders
 * follow the new project, and so does the account unless somebody chose it on the same machine.
 * On another machine, no advisor or subagent keeps an account from the old one.
 * `environmentId` names the machine of a session without a project; undefined means this computer.
 */
export function moveDraft(session: Session, cwd: string, environmentId?: string): Session {
  const base = retargetSessionToProject(session, cwd);
  const choice = keptTarget(session, cwd, environmentId);
  const projectAccount = runsHere(cwd, environmentId)
    ? projectDefaultAccountId(cwd, choice?.harness ?? base.harness)
    : undefined;
  const providerAccountId =
    choice?.account === undefined ? projectAccount : (choice.account ?? undefined);
  return {
    ...base,
    ...(choice
      ? {
          harness: choice.harness,
          model: choice.model,
          modelSettings: choice.settings,
          runtimeMode: choice.mode,
          title: HARNESS_LABEL[choice.harness],
        }
      : sameMachine(session, cwd, environmentId)
        ? {}
        : // This computer's defaults can name its accounts, so none of their helpers move.
          { modelSettings: onlyDecidedHelpers(base.modelSettings ?? {}, []) }),
    providerAccountId,
    // Each names an account or provider of the old place.
    nextProviderAccountId: undefined,
    pendingSwitch: undefined,
    usageLimit: undefined,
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
  // Nothing says that the new place's defaults were used, so its account is still open.
  const kept = keptTarget(session, moved.cwd, moved.remoteExecutionEnvironmentId);
  // If the new target cannot be saved, a restart must not find the old place's accounts.
  forgetDraftTarget(moved.id);
  if (kept) saveDraftTarget(moved.id, kept);
  const target = hostExecutionProject(moved) ?? remoteSessionProject(moved);
  const here = runsHere(moved.cwd, moved.remoteExecutionEnvironmentId);
  const environmentId =
    target?.environmentId ?? (here ? localHostIdentity()?.environmentId : undefined);
  if (!environmentId) return;
  try {
    renewDraftCreateRequest(environmentId, moved);
  } catch (error) {
    console.warn("Could not save the moved draft's place", error);
  }
}

function sameMachine(session: Session, cwd: string, environmentId: string | undefined): boolean {
  const here = localHostIdentity()?.environmentId;
  const from = remoteExecutionEnvironment(session) ?? here;
  const to =
    remoteExecutionEnvironment({ cwd, remoteExecutionEnvironmentId: environmentId }) ?? here;
  return from === to;
}

function runsHere(cwd: string, environmentId: string | undefined): boolean {
  return (
    isLocalProjectCwd(cwd) ||
    (cwd === "~" && (!environmentId || environmentId === localHostIdentity()?.environmentId))
  );
}

/**
 * The saved target as it is in the new place. Without one, or when a project on this computer
 * hides a provider nobody chose, the new place's defaults apply. Accounts differ between
 * machines, so the chat's and its helpers' accounts are open again on another machine.
 */
function keptTarget(
  session: Session,
  cwd: string,
  environmentId: string | undefined,
): DraftTarget | undefined {
  const target = draftTarget(session.id);
  if (!target) return undefined;
  if (
    !target.chosen &&
    runsHere(cwd, environmentId) &&
    firstEnabledHarness(cwd, target.harness) !== target.harness
  )
    return undefined;
  if (sameMachine(session, cwd, environmentId)) return target;
  const { account: _account, ...open } = target;
  return openHelperAccounts(open);
}
