import { Text } from "../../../shared/ui/Text";
import { setSessions } from "../../sessions/public/sessionsStore";
import { useDelegatedChildrenRunning } from "../../sessions/public/delegatedChildrenRunning";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { Toast } from "../../../shared/ui/ToastRegion";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { Button } from "../../../shared/ui/Button";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { RemoteSessionFrame, RemoteSessionContent } from "./RemoteSessionFrame";
import { FailureState } from "../../../shared/ui/FailureState";
import { MachineUnavailable } from "./MachineUnavailable";
import { isApprovalOccurrenceId } from "../../../shared/model/approvalOccurrence";
import {
  SESSION_APPROVAL_GRANTS_CAPABILITY,
  type SessionApprovalGrant,
} from "../../../shared/model/sessionApprovalGrant";
import { SessionApprovalGrantsDialog } from "./SessionApprovalGrantsDialog";
import { isLocalSyncMachine } from "../model/localSync";
import {
  isAttachmentFolder,
  localPathReferences,
  MAX_EMBED_BYTES,
} from "../../sessions/public/attachments";
import { machineLabel } from "../model/machineIdentity";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountsStorageRevision,
  sessionProviderAccountId,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { distinctProviderAccounts } from "../../providers/public/providerAccountId";
import {
  acknowledgeHostSessionBinding,
  hostExecutionProject,
  hostSessionBinding,
  saveHostSessionBinding,
} from "../model/sessionExecutionBinding";
import { applyStreamSync, providerSteerCapability } from "../model/protocol";
import { RemoteSessionStream } from "../model/remoteSessionStream";
import { useRemotePaneOverrides } from "./useRemotePaneOverrides";
import { useHostSessionBinding } from "../model/useHostSessionBinding";
import { refreshLocalHostSessions } from "../model/localHost";
import { isLocalProjectCwd, localHostMachine } from "../model/localHostState";
import { mergePreviewBlocks } from "../model/mergePreviewBlocks";
import { resolveQuestionDraft } from "../../sessions/public/questionDrafts";
import {
  submitApprovalIntent,
  observeRemoteApprovalResolutions,
  observeRemoteApprovalSourceExpansion,
} from "../../sessions/public/approvalIntents";
import type {
  UserQuestionDelivery,
  UserQuestionPrompt,
  SessionPaneProps,
  Attachment,
  Block,
  ComposerTurnOptions,
  HarnessId,
  Session,
  WorkspaceMode,
  PlanBuildTarget,
} from "../../sessions";
import { t, useLocale } from "../../../shared/i18n";
import { remotePendingRequestNotice, remoteQueueReadNotice } from "../model/remoteSessionNotice";
import { useDesktopSessionViewed } from "../model/useDesktopSessionViewed";
import { useAppCommands } from "./useAppCommands";
import { SessionWorkStrip } from "./SessionWorkStrip";
import { SESSION_WORK_CAPABILITY } from "../../../shared/model/host-contracts/session-work";
import { useTurnEnd } from "./useTurnEnd";
import { reportTurnEnd, stopWatchingTurn, watchTurnEnd } from "../model/turnEnds";
import {
  handOverUnsentMessage,
  savedUnsentState,
  unsentMessages,
  unsentTurnEnd,
} from "../model/unsentMessageStore";
import { unsentFate } from "../model/unsentFate";
import { beginSavedSend, type SavedSend } from "../model/savedSend";
import { beginSendAttempt } from "../model/sendAttempts";
import { holdDraftWrites } from "../../sessions/public/draftHandover";
import { flushComposerDraft } from "../../sessions/public/composerDraftStore";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import {
  agentTextMark,
  agentTextRefusal,
  agentTextUnsupported,
  hasAgentText,
  sendsAgentDraft,
  takesAgentText,
  type AgentTextOptions,
  type SaveDraftAction,
} from "../model/agentText";
import {
  admitFirstRequest,
  firstRequestMark,
  refuseFirstRequest,
  refuseUnsavedFirstRequest,
  type SubmitFirstRequest,
} from "../model/firstRequest";
import { hostTakesFirstRequest, startFirstRequest } from "../model/paneFirstRequest";
import {
  commandMessageId,
  isPlainMessage,
  refusedCommandTurn,
  sendsMessage,
  unsentBlock,
} from "../model/unsentMessages";
import { UnsentMessages } from "./UnsentMessages";
import { WaitingSend } from "./WaitingSend";
import { useUnsentMessages } from "./useUnsentMessages";
import { canonicalJson } from "../../sync/model/canonicalJson";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  holdRemoteStopping,
  isRemoteTurnStopping,
  observeRemoteStop,
  requestRemoteStop,
  subscribeRemoteStopping,
} from "../model/remoteTurnStop";
import { questionReplyText, savedRunRequest, savedSendState } from "../model/savedRunRequest";
import { RemoteOutboxNotice } from "./RemoteOutboxNotice";
import { RemoteDataStatus } from "./RemoteDataStatus";
import type { RemoteDataState } from "../model/remoteDataState";
import {
  remoteIntentAuthority,
  remoteIntentAuthorityMatches,
  useDurableRemoteOutboxIssues,
  readDurableRemoteCommand,
  admitDurableRemoteCommand,
  readDurableRemoteEntry,
  remoteOutcomeUnknownMessage,
  remoteRequestPastRetryLimit,
  markDurableRemoteCommandStopped,
  noSavedRequestHoldsChat,
  settleDurableRemoteCommand,
  subscribeOutbox,
} from "../model/remoteOutbox";
import { uploadRemoteAttachments } from "../model/remoteAttachments";
import { uploadQuestionAttachments } from "../model/remoteQuestionAttachments";
import {
  assertDesktopControlReceipts,
  requiresDesktopControlReceipts,
} from "../model/desktopControlCapability";
import {
  ATTACHMENT_OWNERSHIP_CAPABILITY,
  attachmentOwnerId,
  attachmentOwnershipScope,
  retryAttachmentOwnershipReleases,
} from "../model/attachmentOwnership";
import {
  getComposerAttachments,
  returnToComposer,
  subscribeComposerDrafts,
} from "../../sessions/public/draftCache";
import { deleteRemotePageCache, flushRemotePageCache } from "../model/remotePageCache";
import { samePreviewContent } from "../model/remotePreview";
import { canApplyRemotePreview } from "../model/remotePreviewBinding";
import { createRemoteHistoryGeneration } from "../model/remoteHistoryGeneration";
import {
  beginSessionPerformanceTrace,
  sessionPerformanceTrace,
  startPerformanceSpan,
  recordPerformanceEvent,
} from "../../../shared/lib/performanceTrace";
import {
  prepareSessionWorkspaceDetailed,
  sessionWorktreeSnapshot,
} from "../../workspaces/model/sessionWorkspace";
import { applyWorkspaceRewind, planWorkspaceRewind } from "../../workspaces/model/rewindClient";
import {
  clearWorkspaceRewindUndo,
  requestWorkspaceRewindPreview,
  registerWorkspaceRewindUndoHandler,
  type WorkspaceRewindUndoIdentity,
} from "../../workspaces/ui/WorkspaceRewindPreview";
import { RemoteBindingGeneration } from "../model/remoteBindingGeneration";
import { useRemoteModelCatalog } from "../model/useRemoteModelCatalog";
import { remoteSessionPollDelay } from "../model/remotePollingPolicy";
import { remoteSessionAdditionalDirs } from "../model/remoteSessionDirs";
import {
  loadProjectBaseRemote,
  saveProjectBaseRemote,
  saveSessionExtraWorktrees,
} from "../../projects/public/additionalDirs";
import { newCreationProgressId } from "../../workspaces/model/creationProgress";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  withAdvisorOnSwitch,
} from "../../../shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../../../shared/model/host-contracts/image-models";
import {
  WORKTREE_REATTACH_CAPABILITY,
  WORKTREE_REATTACH_METHOD,
  type WorktreeReattachResult,
} from "../../../shared/model/host-contracts/worktree-sessions";
import { HOST_ADDITIONAL_DIRS_CAPABILITY } from "../../../shared/model/host-contracts/session-additional-dirs";
import {
  MachineChannelStreamError,
  subscribeRemoteMachineChannel,
} from "../model/remoteMachineChannel";
import { ModelSourceContext, type ModelSource } from "../../sessions/public/modelSource";
import {
  cachedDescriptors,
  cachedSessionSnapshots,
  describeSessionHost,
  invalidateValidatedDescriptors,
  rememberSessionSnapshot,
  snapshotKey,
} from "../model/remoteSessionSnapshotCache";
import { buildRemoteModelSource } from "../model/remoteModelSource";
import type { Configuration, OptimisticTurn } from "../model/remoteSessionTypes";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import type { Worktree } from "../../source-control";
import { useProjectBranchesState } from "../../source-control/public/useProjectBranches";
import {
  registerRemoteSessionActions,
  publishRemoteSessionActionSource,
} from "../model/remoteSessionActions";
import {
  SESSION_PROVIDER_ACCOUNT,
  SESSION_REWIND,
  SESSION_SHELL,
} from "../model/remoteCapabilities";
import { canRewindConversation } from "../../sessions/public/conversationRewind";
import { parseShellCommand, SHELL_FOLLOW_UP_PROMPT } from "../../sessions/public/shellRun";
import { loadResumeAtReset } from "../../settings/public/settings";
import {
  cachedRemoteSessionIds,
  loadRemoteBlock,
  loadRemoteHistoryPage,
  loadRemoteSession,
  rememberRemotePendingWorktree,
  rememberRemoteSession,
  REMOTE_TAB_BINDING_CHANGE,
  remoteRequest,
  reportRemoteMachineStatus,
  remotePendingWorktree,
  remoteSessionFor,
  remoteShellBoundTo,
  sessionAccessForMachine,
  sessionExecutionClientForMachine,
  useRemoteMachines,
} from "../model/connections";
import { beginRemoteCreate, endRemoteCreate } from "../model/remoteCreateIntent";
import { isResuming } from "../model/resumeAttempts";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { parseGithubWorkItemUrl } from "../../../shared/lib/githubWorkItem";
import { blocksSending, needsSignIn, sendAfterReconnect } from "../model/remoteConnection";
import {
  CONTINUE_PROMPT,
  RESUME_PROMPT,
  usageLimitAfterTargetChange,
} from "../../sessions/public/inFlight";
import { consumeOperatorCommand } from "../../sessions/public/operatorCommand";
import {
  queuedRowWaitsForTurn,
  rowsBesideReports,
  sameQueuedModelTarget,
} from "../../sessions/public/messageQueue";
import { createBranchAttempt } from "../model/branchRequest";
import { requestSessionContext, type SessionContextRequest } from "../model/contextPreview";
import { sendSubagentMessage } from "../model/subagentMessage";
import type { SubagentMessageRequest } from "../../sessions/public/subagentRelay";
import { useSideQuestions } from "./useSideQuestions";
import { SIDE_THREADS_CAPABILITY } from "../../../shared/model/host-contracts/side-threads";
import {
  copySessionTaskRecords,
  keepRecordsOnDiscard,
} from "../../tasks/public/sessionTaskReceipts";
import {
  canReturnCards,
  cardsCanQueue,
  cardsWaitForTurn,
  contextCapability,
  hasMessageCards,
  hostTakesCards,
  messageCardBlock,
  messageCards,
  submittedCards,
  withReturnedCards,
  type MessageCards,
} from "../model/messageCards";
import {
  canEnqueueRemoteMessage,
  nextRemoteQueuedMessage,
  queueSessionFields,
  shouldQueueRemoteMessage,
  steeringQueuedIds,
  leaseRetryDelay,
  type RemoteQueueDraft,
} from "../model/remoteQueue";
import { isLeaseHeld } from "../../sync/model/runLease";
import { remoteTurnInterrupted } from "../model/remoteRecovery";
import { discardRemoteQueue, forgetRemoteQueue } from "../model/useRemoteQueue";
import { useAttachmentOwnerReconcile } from "../model/useAttachmentOwnerReconcile";
import { useQueuedSendDrain } from "../model/useQueuedSendDrain";
import { useRemotePageCacheRestore } from "../model/useRemotePageCacheRestore";
import { localSessionPagePreview } from "../model/localSessionPagePreview";
import { registerRemoteStatusReader } from "../model/remoteStatusReads";
import { REMOTE_QUEUE_READ_GRACE_MS, useSharedRemoteQueue } from "../model/useSharedRemoteQueue";
import {
  registerDeliveryResolver,
  requestDeliveryReview,
} from "../../sessions/public/deliveryReview";
import { useRemoteRecovery } from "../model/useRemoteRecovery";
import {
  recordRemoteConnection,
  reportRemoteConnection,
  subscribeRemoteRecovered,
  TIMEOUTS_BEFORE_UNREACHABLE,
} from "../model/remoteHealth";
import { useRemoteConnection } from "../model/useRemoteConnection";
import { useEnvironmentAvailability } from "../model/machineAvailability";
import {
  classifyRemoteError,
  describeRemoteError,
  isConnectionOrConnectingError,
  isPresentedConnectionOutage,
  isTransientTransportError,
  presentRemoteError,
  remoteErrorText,
} from "../model/remoteFailure";
import { errorText } from "../../../shared/lib/errors";
import { blockingUsageBudgets } from "../../usage/public/sendBudgetGate";
import { gateSendBudget, keepUnsentAsDraft, type SendBudgetVerdict } from "../model/sendBudgetGate";
import { useGracedFailure } from "../model/transientFailure";
import { isQueueRecordPending } from "../model/remoteQueueReadFailure";
import {
  classifyCommandFailure,
  COMMAND_RETRY_AUTOMATIC_LIMIT,
  createCommandRetryBackoff,
  type CommandFailureClass,
  type CommandRetryBackoff,
} from "../model/remoteCommandRetry";
import { RemoteConnectionNotice } from "./RemoteConnectionFeedback";
import {
  parseRemotePath,
  remotePath,
  verifyRemoteProjectAlias,
  type RemoteProject,
} from "../model/remoteProjects";
import { carryModelSettings, findRemoteModel, sameModelSettings } from "../model/remoteModels";
import { configurationAccountId } from "../model/configurationAccount";
import {
  draftCreateRequestKey,
  draftCreationKey,
  forgetDraftCreation,
} from "../model/draftCreation";
import { draftTarget } from "../model/draftTarget";
import {
  type ProviderSwitchDefaults,
  withMachineRunDefaults,
  withPendingProviderDefaults,
} from "../model/machineDraftDefaults";
import { checkFirstSend, type FirstSendCheck } from "../model/firstSend";
import { useDraftTarget } from "../hooks/useDraftTarget";
import { usePreparingSend, useSendInProgress } from "../hooks/useSendInProgress";
import { saveRecentModelChoice } from "../../sessions/public/models";
import {
  isRemoteProvider,
  type CommandReceipt,
  type HostCommand,
  type HostDescriptor,
  type HostSession,
  type RemoteAttachment,
  type RemoteMachine,
  type RemoteProvider,
} from "../model/protocol";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { SessionMachinePicker } from "./SessionMachinePicker";
import { hasForeignMachineAttachment, remoteSessionProject } from "../model/sessionMachineTarget";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../../shared/model/host-contracts/projectless-sessions";

export type RemoteSessionOverrides = Partial<SessionPaneProps> & {
  remoteSession: boolean;
  remoteFeatures: {
    attachments: boolean;
    questionAttachments?: boolean;
    plan: boolean;
    draft: boolean;
    steer?: boolean;
    agentText?: boolean;
  };
  remoteSessionLoading: boolean;
  remoteSessionUnavailable?: ReactNode;
  remoteSessionStarted: boolean;
  remoteSessionRetargetBlocked?: boolean;
  managedWorkspaceCreationReady: boolean;
  /** The host recorded that this chat's last turn was lost; Continue is offered. */
  interruptedTurn: boolean;
  sendBlockedReason?: string;
  sendRefusedReason?: string;
  /** The refusal above ends by itself (loading, a retried read). */
  sendWaiting?: boolean;
  /** A message is on its way to the Host; the Send button shows progress under this name. */
  sendingLabel?: string;
  draftUnconfirmed?: boolean;
  fileEnvironmentId?: string;
  allowedModelHarnesses: readonly HarnessId[];
};

const noop = () => {};
/** A tab in a project on another machine. The host owns the session; this
 * renders the normal session pane with actions routed to the host. */
export function RemoteSession({
  shell,
  visible,
  onSnapshot,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  onSelectMachine,
  render,
  compactPresentation = false,
}: {
  /** The tab's local session, which provides its ID and new-session defaults. */
  shell: Session;
  visible: boolean;
  onSnapshot?: (shellId: string, snapshot?: HostSession) => void;
  onOpenFile: SessionPaneProps["onOpenFile"];
  onOpenDiff: SessionPaneProps["onOpenDiff"];
  onOpenPlan: SessionPaneProps["onOpenPlan"];
  onSelectMachine?: (environmentId: string | undefined) => void;
  render: (overrides: RemoteSessionOverrides) => ReactNode;
  compactPresentation?: boolean;
}) {
  useLocale();
  const owner = useHostSessionBinding(shell);
  const project = hostExecutionProject(shell) ?? remoteSessionProject(shell);
  const { machines, loaded } = useRemoteMachines(!!project);
  // A local folder's owner is this computer's Host; it is known once the Host answered.
  if (!project && (isLocalProjectCwd(shell.cwd) || shell.cwd === "~"))
    return <LoadingText layout="fill">{t("Connecting to the machine…")}</LoadingText>;
  const localMachine = localHostMachine();
  const machine = project
    ? (machines.find(
        (entry) =>
          entry.environmentId === project.environmentId &&
          (!owner || (entry.id === owner.machineId && isLocalSyncMachine(entry))),
      ) ??
      (owner &&
      localMachine &&
      localMachine.id === owner.machineId &&
      localMachine.environmentId === project.environmentId &&
      isLocalSyncMachine(localMachine)
        ? localMachine
        : undefined))
    : undefined;
  if (!project)
    return (
      <FailureState
        context={compactPresentation ? "list" : "page"}
        illustration="not-found"
        title={t("This project’s machine details are missing")}
        description={t(
          "This project’s machine details are missing. Add the project again from the project rail.",
        )}
      />
    );
  if (!machine)
    return loaded ? (
      <div className="flex h-full flex-col">
        {onSelectMachine ? (
          <div className="p-2">
            <SessionMachinePicker
              environmentId={project.environmentId}
              onSelect={remoteSessionFor(shell.id) || owner ? undefined : onSelectMachine}
            />
          </div>
        ) : null}
        <MachineUnavailable
          cwd={project.key}
          reason="not-added"
          size={compactPresentation ? "panel" : "page"}
        />
      </div>
    ) : (
      <LoadingText layout="fill">{t("Connecting to the machine…")}</LoadingText>
    );
  return (
    <DurableRemoteSessionGate
      key={`${machine.id}:${project.key}:${shell.id}`}
      shell={shell}
      visible={visible}
      onSnapshot={onSnapshot}
      onOpenFile={onOpenFile}
      onOpenDiff={onOpenDiff}
      onOpenPlan={onOpenPlan}
      machine={machine}
      hostLabel={machineLabel(machines, machine)}
      project={project}
      render={render}
      compactPresentation={compactPresentation}
    />
  );
}
function DurableRemoteSessionGate(props: Parameters<typeof ConnectedRemoteSession>[0]) {
  const { project, machine, shell, compactPresentation } = props;
  const owner = hostSessionBinding(shell);
  const session = owner?.created ? owner.sessionId : remoteSessionFor(shell.id);
  const chat = { sessionId: session ?? null, shellId: shell.id };
  const [state, setState] = useState<{
    ready: boolean;
    pending?: HostCommand;
    error?: string;
  }>(() => ({
    // Storage can answer late while the computer is busy. The conversation does not wait for it
    // when the last scan already ruled this chat out; the read below still confirms that.
    ready: noSavedRequestHoldsChat(project.key, machine.environmentId, chat),
  }));
  const [attempt, setAttempt] = useState(0);
  const issues = useDurableRemoteOutboxIssues(project.key, machine.environmentId, chat);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads any saved durable outbox command from storage before mounting the session.
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => {
        const owner = hostSessionBinding(shell);
        const session = owner?.created ? owner.sessionId : remoteSessionFor(shell.id);
        return readDurableRemoteCommand(
          project.key,
          machine.environmentId,
          session ?? null,
          shell.id,
        );
      })
      .then((result) => {
        // An open pane follows the outbox itself and keeps its state.
        if (active)
          setState((current) =>
            current.ready ? current : { ready: true, pending: result.command },
          );
      })
      .catch((error: unknown) => {
        if (active) setState({ ready: false, error: errorText(error) });
      });
    return () => {
      active = false;
    };
  }, [project.key, machine.environmentId, shell.id, attempt]);
  const retry = () => (setState({ ready: false }), setAttempt((value) => value + 1));
  const review = t("Saved requests need review before continuing.");
  if (!state.ready)
    return (
      <div
        className={
          compactPresentation ? "flex flex-col gap-2 p-2" : "flex h-full flex-col gap-3 p-4"
        }
      >
        {state.error ? (
          <>
            {issues.length ? (
              <RemoteOutboxNotice
                project={project.key}
                environment={machine.environmentId}
                chat={chat}
                onArchived={retry}
              />
            ) : (
              <ErrorNotice
                tone="warning"
                title={review}
                detail={state.error}
                action={{ label: t("Retry"), onClick: retry }}
              />
            )}
            {issues[0]?.unavailable && !issues[0].loading ? (
              <div>
                <Button onClick={retry}>{t("Retry")}</Button>
              </div>
            ) : null}
          </>
        ) : (
          <LoadingText>{t("Checking saved requests…")}</LoadingText>
        )}
      </div>
    );
  return <ConnectedRemoteSession {...props} initialDurablePending={state.pending} />;
}
function ConnectedRemoteSession({
  shell,
  visible,
  onSnapshot,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  machine,
  hostLabel,
  project,
  render,
  initialDurablePending,
  compactPresentation,
}: {
  shell: Session;
  visible: boolean;
  onSnapshot?: (shellId: string, snapshot?: HostSession) => void;
  onOpenFile: SessionPaneProps["onOpenFile"];
  onOpenDiff: SessionPaneProps["onOpenDiff"];
  onOpenPlan: SessionPaneProps["onOpenPlan"];
  machine: RemoteMachine;
  /** The machine name, with its address when another machine shares the name. */
  hostLabel: string;
  project: RemoteProject;
  render: (overrides: RemoteSessionOverrides) => ReactNode;
  initialDurablePending?: HostCommand;
  compactPresentation?: boolean;
}) {
  useLocale();
  const visibleRef = useRef(visible),
    owner = hostSessionBinding(shell);
  // On this computer too, where the shell names no other machine.
  const projectless = shell.cwd === "~";
  const consumedContextReplay = useRef<string | undefined>(undefined);
  const displayPath = (path: string) => (owner ? path : remotePath(machine.environmentId, path));
  const executionClient = sessionExecutionClientForMachine(
    machine.id,
    machine.environmentId,
    false,
    true,
  );
  const ownerRequest = <T,>(method: string, params: unknown = {}) =>
    remoteRequest<T>(machine.id, method, params, false, false, machine.environmentId);
  const wake = useRef<() => void>(() => {});
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the stream poller's visibility ref in sync and wakes it when the tab becomes visible.
  useEffect(() => {
    visibleRef.current = visible;
    wake.current();
  }, [visible]);
  const [descriptor, setDescriptor] = useState<HostDescriptor | undefined>(() => {
    const cached = cachedDescriptors.get(machine.id);
    return cached?.environmentId === machine.environmentId ? cached : undefined;
  });
  const canSelectProviderAccount =
    descriptor?.capabilities.includes(SESSION_PROVIDER_ACCOUNT) === true;
  const [attachmentOwner] = useState(() => attachmentOwnerId("desktop-composer", shell.id));
  const ownsAttachments = !!descriptor?.capabilities.includes(ATTACHMENT_OWNERSHIP_CAPABILITY);
  const ownership = useMemo(
    () =>
      ownsAttachments
        ? attachmentOwnershipScope(
            machine.id,
            machine.environmentId,
            attachmentOwner,
            (method, params) => ownerRequest(method, params),
          )
        : undefined,
    [ownsAttachments, machine.id, machine.environmentId, attachmentOwner],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Acquires Host attachment ownership for draft attachments and tracks draft store changes while mounted.
  useEffect(() => {
    if (!ownership) return;
    // Text and tag edits also notify this subscription. A claim writes the ledger
    // and contacts the Host, so only repeat it for changed IDs or a failed claim.
    let previous: string[] | undefined;
    const claim = (source: "draft" | "draft-live") => {
      const ids = getComposerAttachments(shell.id)
        .map((file) => file.id)
        .sort();
      if (previous?.length === ids.length && ids.every((id, i) => previous?.[i] === id)) return;
      previous = ids;
      if (!ids.length) return;
      void ownership.acquire(source, ids).catch((error: unknown) => {
        if (previous === ids) previous = undefined;
        console.warn(error);
      });
    };
    claim("draft");
    return subscribeComposerDrafts((id) => {
      if (id === shell.id) claim("draft-live");
    });
  }, [ownership, shell.id]);
  const [online, setOnline] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Retries queued Host attachment ownership releases once the machine comes online.
  useEffect(() => {
    if (ownership && online)
      void retryAttachmentOwnershipReleases(machine.id, machine.environmentId, (method, params) =>
        ownerRequest(method, params),
      ).catch(console.warn);
  }, [ownership, online, machine.id, machine.environmentId]);
  const connection = useRemoteConnection(owner?.environmentId ?? project.key);
  const machineAvailability = useEnvironmentAvailability(
    isLocalSyncMachine(machine) ? undefined : machine.environmentId,
  );
  // A resolved machine is readable until its connection is known down or disabled.
  const machineReadable =
    machineAvailability.available || machineAvailability.reason === "not-added";
  const connectionRefusal =
    !machineReadable || blocksSending(connection.status)
      ? !machineReadable && machineAvailability.reason === "turned-off"
        ? t(
            "The machine is turned off on this computer. Turn it on in Settings → Devices & sharing.",
          )
        : needsSignIn(connection.status)
          ? t("{p0} needs you to sign in first.", { p0: hostLabel })
          : t("Can’t reach {p0}. Reconnect before sending.", { p0: hostLabel })
      : undefined;
  const connectionStatusRef = useRef(connection.status);
  connectionStatusRef.current = connection.status;
  const machineReadableRef = useRef(machineReadable);
  machineReadableRef.current = machineReadable;
  const connectionIssueHandled =
    !machineReadable ||
    (connection.status !== "connected" &&
      (connection.status !== "connecting" || connection.reconnecting));
  const [error, setError] = useState("");
  const [sessionId, setSessionId] = useState(() =>
    owner?.created ? owner.sessionId : remoteSessionFor(shell.id),
  );
  const remoteBindingKey = JSON.stringify([machine.id, machine.environmentId, sessionId]);
  // One writer (this component) owns the binding generation; reads and
  // operations capture its version/token and re-check before applying results.
  const [bindingGen] = useState(() => new RemoteBindingGeneration(sessionId, remoteBindingKey));
  bindingGen.track(remoteBindingKey);
  const boundOwner = useRef(`${machine.id}:${machine.environmentId}`);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to tab-binding window events to keep the active Host session ID in sync.
  useEffect(() => {
    const changed = () => {
      const binding = hostSessionBinding(shell);
      const next = binding?.created ? binding.sessionId : remoteSessionFor(shell.id);
      const owner = `${machine.id}:${machine.environmentId}`;
      if (owner !== boundOwner.current) {
        boundOwner.current = owner;
        bindingGen.clearDeleted();
        setRemoteDeleted(false);
      }
      if (next !== bindingGen.session) {
        bindingGen.advance();
        historyPageRequest.current = null;
        forceTailRead.current = true;
        setPageCacheOnly(false);
        setRemoteHistoryLoading(false);
        bindingGen.bind(next);
        setStarting(undefined);
        setUnseenSend(undefined);
        setChanges(undefined);
        applied.current = undefined;
        appliedDelegation.current = undefined;
        failedConfiguration.current = undefined;
        setError("");
        contentRefreshInFlight.current = false;
        const cached = next ? cachedSessionSnapshots.get(snapshotKey(machine.id, next)) : undefined;
        publishRemoteDataState(
          cached ? { phase: "refreshing" } : next ? { phase: "loading" } : { phase: "empty" },
        );
        setRemovingDraft(undefined);
        preparingRef.current = false;
        setFollowUpPreparing(false);
        setUploadProgress(undefined);
        setSnapshot(next ? cachedSessionSnapshots.get(snapshotKey(machine.id, next)) : undefined);
      }
      setSessionId(next);
    };
    window.addEventListener(REMOTE_TAB_BINDING_CHANGE, changed);
    changed();
    return () => window.removeEventListener(REMOTE_TAB_BINDING_CHANGE, changed);
  }, [shell.id, machine.id, machine.environmentId]);
  const [initialPage] = useState(() =>
    sessionId && !cachedSessionSnapshots.has(snapshotKey(machine.id, sessionId))
      ? localSessionPagePreview(shell.id, owner)?.page
      : undefined,
  );
  const [sessionStream] = useState(
    () =>
      new RemoteSessionStream(
        sessionId
          ? (cachedSessionSnapshots.get(snapshotKey(machine.id, sessionId)) ??
              (initialPage as HostSession | undefined))
          : undefined,
      ),
  );
  const snapshot = useSyncExternalStore(
    sessionStream.subscribePane,
    sessionStream.getPane,
    sessionStream.getPane,
  );
  const setSnapshot = sessionStream.replace;
  const [pageCacheOnly, setPageCacheOnly] = useState(!!initialPage);
  const diskPage = useRef<HostSession | undefined>(initialPage as HostSession | undefined);
  const [remoteDeleted, setRemoteDeleted] = useState(false);
  // A cached transcript is shown while its first owner read is in flight; that
  // read is a refresh, and only its failure makes the content unverified.
  const [remoteDataState, setRemoteDataState] = useState<RemoteDataState>(() =>
    !sessionId ? { phase: "empty" } : snapshot ? { phase: "refreshing" } : { phase: "loading" },
  );
  const remoteDataStateRef = useRef(remoteDataState);
  const contentRefreshInFlight = useRef(false);
  const publishRemoteDataState = (next: RemoteDataState) => {
    remoteDataStateRef.current = next;
    setRemoteDataState(next);
  };
  const markContentVerified = (next: HostSession | undefined, updatedAt?: number) => {
    const phase = next?.session.blocks.length ? "ready" : "empty";
    const verified = { phase, updatedAt } as const;
    // Healthy text frames refresh the receipt time without updating the notice.
    const previous = remoteDataStateRef.current;
    if (
      previous.phase !== phase ||
      previous.error ||
      Boolean(previous.updatedAt) !== Boolean(updatedAt)
    )
      publishRemoteDataState(verified);
    else remoteDataStateRef.current = verified;
  };
  const [remoteHistoryLoading, setRemoteHistoryLoading] = useState(false);
  const [remoteHistoryError, setRemoteHistoryError] = useState("");
  const historyPageRequest = useRef<{
    revision: number;
    before?: number;
    binding: number;
  } | null>(null);
  const forceTailRead = useRef(false);
  const loadingRemoteBlocks = useRef(new Set<string>());
  const [refresh, setRefresh] = useState(0);
  const beginOwnerVerification = () => {
    contentRefreshInFlight.current = true;
    const current = remoteDataStateRef.current;
    publishRemoteDataState({
      phase: sessionStream.current || current.updatedAt ? "refreshing" : "loading",
      error: isTransientTransportError(current.error) ? current.error : undefined,
      updatedAt: current.updatedAt,
    });
  };
  const refreshOwnerContent = () => {
    if (bindingGen.currentDeleted() || contentRefreshInFlight.current) return;
    beginOwnerVerification();
    setRefresh((value) => value + 1);
  };
  useRemotePageCacheRestore({
    environmentId: machine.environmentId,
    sessionId,
    shellId: shell.id,
    owner,
    hasSnapshot: () => !!sessionStream.current,
    isDeleted: () => bindingGen.currentDeleted(),
    restore: (cached) => {
      // The disk projection has a clipped block window. Only a live owner read
      // can be the baseline of a delta.
      forceTailRead.current = true;
      diskPage.current = cached;
      setSnapshot(cached);
      setPageCacheOnly(true);
      publishRemoteDataState({ phase: "refreshing" });
    },
  });
  const {
    catalog,
    providerErrors,
    error: catalogError,
    loading: catalogLoading,
    refresh: refreshCatalog,
    retry: retryCatalog,
  } = useRemoteModelCatalog({
    scope: {
      machineId: machine.id,
      environmentId: machine.environmentId,
      projectId: projectless ? undefined : project.projectId,
    },
    enabled: !!descriptor && visible,
    hostEnvironmentId: descriptor?.environmentId,
    request: ownerRequest,
  });
  const [selectedCwd, setSelectedCwd] = useState(() => {
    const worktree = parseRemotePath(shell.worktreeCwd ?? "");
    return (
      remotePendingWorktree(shell.id) ??
      (worktree?.environmentId === machine.environmentId ? worktree.hostPath : undefined) ??
      (owner ? shell.worktreeCwd : undefined) ??
      project.cwd
    );
  });
  const [draftWorkspaceMode, setDraftWorkspaceMode] = useState<WorkspaceMode | undefined>(
    shell.workspaceMode,
  );
  // This identity survives preparation failures/reloads, before a create receipt
  // exists. Hosts advertising managedCreation validate it before binding ownership. The project
  // is part of the key: switching the draft's project after a failed send starts a new identity.
  const creationIdentityKey = draftCreationKey(machine.environmentId, shell);
  const managedCreateId = () => {
    if (owner) return owner.sessionId;
    const existing = localStorage.getItem(creationIdentityKey);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(creationIdentityKey, id);
    return id;
  };
  // A create the Host refused keeps its session and workspace but takes a new request id: a
  // settled id is never sent again, not even after a restart.
  const createRequestKey = draftCreateRequestKey(creationIdentityKey);
  const createRequestId = (reservedSessionId: string) =>
    localStorage.getItem(createRequestKey) ?? reservedSessionId;
  // The repositories and slug frozen for this creation identity's first prepare, so a retry after
  // a timeout repeats the same Host request. Dropped once the workspace exists.
  const creationSnapshotKey = `${creationIdentityKey}:snapshot`;
  const creationSnapshot = (): Pick<Session, "worktreeRepositories" | "worktreeSlug"> => {
    try {
      const stored = JSON.parse(localStorage.getItem(creationSnapshotKey) ?? "null") as {
        worktreeRepositories?: unknown;
        worktreeSlug?: unknown;
      } | null;
      if (
        Array.isArray(stored?.worktreeRepositories) &&
        stored.worktreeRepositories.every((dir) => typeof dir === "string") &&
        typeof stored.worktreeSlug === "string"
      )
        return stored as { worktreeRepositories: string[]; worktreeSlug: string };
    } catch {
      // A damaged snapshot is replaced by a fresh one.
    }
    const fresh = sessionWorktreeSnapshot({ ...shell, cwd: project.key });
    localStorage.setItem(creationSnapshotKey, JSON.stringify(fresh));
    return fresh;
  };
  const [draftWorktreeBase, setDraftWorktreeBase] = useState<string | undefined>(
    shell.worktreeBase,
  );
  const [draftWorktreeBaseRemote, setDraftWorktreeBaseRemote] = useState<boolean | undefined>(
    shell.worktreeBaseRemote,
  );
  // Id of the running `workspaces.prepare`, so the creation progress card can poll it.
  const [creationProgressId, setCreationProgressId] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const [rewinding, setRewinding] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    offset: number;
    size: number;
  }>();
  const sendingRef = useRef(false);
  const sendingOwner = useRef<symbol | undefined>(undefined);
  const rewindOwner = useRef<symbol | undefined>(undefined);
  // Shared with the rest of the app: a chat that is taking a message must not move.
  const preparingRef = usePreparingSend(shell.id);
  const sendActive = useSendInProgress(shell.id);
  // The submission whose create has its final target; the account can no longer change for it.
  const creating = useRef<number | undefined>(undefined);
  const [followUpPreparing, setFollowUpPreparing] = useState(false);
  /** The typed steer on its way to the Host, shown until the Host's copy (block or row) is here. */
  const [steering, setSteering] = useState<OptimisticTurn & { sessionId: string }>();
  const submissionGeneration = useRef(0);
  const preparingTurn = useRef<OptimisticTurn | undefined>(undefined);
  /** Sends saved as unsent until the outbox has them. Each ends in one place only. */
  const savedSends = useRef(new Map<string, SavedSend>());
  /** The same sends, for what is shown. */
  const [ownSends, setOwnSends] = useState<readonly string[]>([]);
  /** A saved message that waits before its preparation. */
  const [waitingSend, setWaitingSend] = useState<{ id: string; name: string }>();
  /** Refusals that could not be saved or settled yet. Their requests must not be sent again. */
  const unsettledRefusals = useRef(new Map<string, () => Promise<unknown>>());
  const [unseenSend, setUnseenSend] = useState<
    Pick<
      OptimisticTurn,
      | "commandId"
      | "text"
      | "startedAt"
      | "turnModel"
      | "attachments"
      | "draftBlockId"
      | "noteCard"
      | "inboxCard"
      | "handoffCard"
      | "secondOpinion"
      | "ciContext"
      | "agentText"
      | "authorityGeneration"
    > & {
      sessionId: string;
      runId?: string;
    }
  >();
  // A first message waits here while its session is created on the host.
  const [starting, setStarting] = useState<OptimisticTurn & { failed?: boolean }>();
  const [pending, setPending] = useState(initialDurablePending);
  // Why the last Send was not taken; shown until the next one is.
  const [refusal, setRefusal] = useState("");
  const lastCommandFailure = useRef<{ commandId: string; kind: CommandFailureClass } | undefined>(
    undefined,
  );
  const commandFailureKind = (commandId: string) => {
    const failure = lastCommandFailure.current;
    return failure?.commandId === commandId ? failure.kind : undefined;
  };
  // Ticks that re-run the pending check: machine back, window focused, or backoff fired.
  const [recoveryTick, setRecoveryTick] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const commandRetry = useRef<
    | {
        commandId: string;
        backoff: CommandRetryBackoff;
        running: boolean;
        stopped: boolean;
        reviewed?: "idle" | "delivered";
      }
    | undefined
  >(undefined);
  // Changes to a started session, applied when it is idle.
  const [requestedChanges, setChanges] = useState<
    Configuration & { switchDefaults?: ProviderSwitchDefaults }
  >();
  const failedConfiguration = useRef<
    { config: Configuration; retryAfterRevision?: number } | undefined
  >(undefined);
  const alive = useRef(true);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks mounted lifetime for async Host RPC callbacks.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Fetches the Host environment descriptor and refreshes it when connection/recovery events fire.
  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const version = ++generation;
      void readDurableRemoteCommand(project.key, machine.environmentId, sessionId ?? null, shell.id)
        .then((result) => {
          if (active && version === generation) setPending(result.command);
        })
        .catch((reason: unknown) => {
          if (active && version === generation) setError(errorText(reason));
        });
    };
    const unsubscribe = subscribeOutbox(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [project.key, machine.environmentId, sessionId]);

  const hostSession = snapshot && snapshot.session.id === sessionId ? snapshot.session : undefined;
  const [grantDialogOwner, setGrantDialogOwner] = useState<string | null>(null);
  const sessionApprovalGrantsSupported =
    descriptor?.capabilities.includes(SESSION_APPROVAL_GRANTS_CAPABILITY) === true;
  const grantOwner =
    hostSession?.harness === "claude" &&
    sessionApprovalGrantsSupported &&
    !pageCacheOnly &&
    !remoteDeleted
      ? JSON.stringify([machine.environmentId, hostSession.id, snapshot?.authorityGeneration])
      : null;
  const questionDraftScope = `${shell.id}:${machine.id}:${sessionId ?? ""}`;
  const previousQuestions = useRef<{ scope: string; questions: UserQuestionPrompt[] } | undefined>(
    undefined,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resolves persisted question drafts in storage once the Host confirms submitted/answered questions.
  useEffect(() => {
    if (!hostSession || pageCacheOnly) return;
    const questions = [
      ...(hostSession.submittedQuestions ?? []),
      ...(hostSession.pendingQuestion ? [hostSession.pendingQuestion] : []),
    ];
    const previous = previousQuestions.current;
    if (previous?.scope === questionDraftScope) {
      for (const question of previous.questions) {
        if (
          !questions.some(
            (current) =>
              current.requestId === question.requestId &&
              current.callId === question.callId &&
              current.providerTurnId === question.providerTurnId,
          )
        )
          resolveQuestionDraft(questionDraftScope, question);
      }
    }
    previousQuestions.current = { scope: questionDraftScope, questions };
  }, [hostSession, pageCacheOnly, questionDraftScope]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears remembered pending worktree choice once the Host session exists.
  useEffect(() => {
    if (hostSession) rememberRemotePendingWorktree(shell.id);
  }, [hostSession?.id, shell.id]);
  const executionCwd = hostSession?.cwd ?? selectedCwd;
  const { branches } = useProjectBranchesState(displayPath(executionCwd), online && !projectless);
  const activeSessionId = hostSession?.id ?? sessionId;
  const hasHostBlock = (commandId: string) =>
    !!hostSession?.blocks.some((block) => block.id === commandId);
  const unseenActive =
    !!unseenSend && unseenSend.sessionId === activeSessionId && !hasHostBlock(unseenSend.commandId);
  const startingActive = !!starting && !starting.failed && !hasHostBlock(starting.commandId);
  const pendingSendActive =
    (pending?.type === "send" || pending?.type === "compact") &&
    pending.sessionId === activeSessionId &&
    !hasHostBlock(pending.commandId);
  const busy =
    (!!hostSession && snapshot?.status === "running" && !(pageCacheOnly && connectionRefusal)) ||
    rewinding ||
    unseenActive ||
    (startingActive && !starting?.draft) ||
    pendingSendActive;
  // A conversation the host confirmed deleted has no queue to read: asking again only
  // repeats the refusal. Its saved local copy stays readable through the fallback.
  const sharedQueueEnabled =
    !!descriptor?.capabilities.includes("sessions.queue") && !remoteDeleted;
  const queue = useSharedRemoteQueue(
    activeSessionId,
    machine.id,
    machine.environmentId,
    sharedQueueEnabled,
    // A turn started or ended: the queue is read now, not on the next timer. The Host gives every
    // turn its own run id, so a queued message it starts right as the last turn ends (the status
    // stays "running") still changes this. Not the snapshot revision, which moves with every
    // streamed flush.
    `${snapshot?.status ?? ""}:${snapshot?.runId ?? ""}`,
    {
      visible,
      live: busy || snapshot?.status === "interrupted",
    },
  );
  // The inline delivered / send again / keep / discard choice of an unconfirmed row
  // decides through the shared queue of this host, not through a store that does not own it.
  const resolveDeliveryRef = useRef(queue.resolveDelivery);
  resolveDeliveryRef.current = queue.resolveDelivery;
  const subagentsRunning = useDelegatedChildrenRunning(shell.id);
  // Rows the owner sent or steered: when the turn ends first they go out at once, while a row
  // the owner queued waits for the subagents.
  const sendNowRows = useRef(new Set<string>());
  for (const id of steeringQueuedIds(queue.queue) ?? []) sendNowRows.current.add(id);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Registers this session's shared-queue delivery resolver while mounted.
  useEffect(
    () =>
      sharedQueueEnabled && activeSessionId
        ? registerDeliveryResolver(activeSessionId, (id, outcome) =>
            resolveDeliveryRef.current(id, outcome),
          )
        : undefined,
    [sharedQueueEnabled, activeSessionId],
  );
  useAttachmentOwnerReconcile({
    ownership,
    online,
    queueLoaded: queue.loaded,
    machineId: machine.id,
    environmentId: machine.environmentId,
    shellId: shell.id,
    projectKey: project.key,
    sharedQueueEnabled,
    activeSessionId,
    request: (method, params) => ownerRequest(method, params),
  });
  useDesktopSessionViewed({
    visible,
    online: online && !remoteDeleted,
    snapshot,
    request: (method, params) => ownerRequest(method, params),
  });
  const followUpGeneration = useRef(0);
  // A queued row the owner sent now while nothing runs, that needs another model: it is sent
  // alone once the host switched to its saved model. Stop forgets it. A Steer on such a row during
  // a turn never sets it: the row waits in the queue.
  const [steeredId, setSteeredId] = useState<string>();
  const remoteCanSteer =
    !!hostSession &&
    !!descriptor?.capabilities.includes(providerSteerCapability(hostSession.harness));
  // A removed draft leaves the transcript at once and returns if the host refuses.
  const [removingDraft, setRemovingDraft] = useState<string>();
  // An accepted turn stays on screen until a sync shows the host's copy, so
  // the transcript never drops it for a moment in between. What is shown is
  // already derived from the snapshot (`startingActive`, `unseenActive`,
  // `leavingDrafts`); the stored overlays are released here, during render and
  // not in an effect, the moment the snapshot confirms the block (or, for a
  // removed draft, no longer has it). Releasing is permanent on purpose: if a
  // later rewind drops the block again, the overlay must not come back as a
  // phantom message that keeps the chat busy. Failure paths clear their own
  // overlay in the handlers (`launch`, `run`, `removeDraft`, `discardSession`).
  if (starting && hasHostBlock(starting.commandId)) setStarting(undefined);
  // Its sender gets the failure. "Try again" by the owner could send it a second time.
  if (starting?.failed && isAppRequestId(starting.commandId)) setStarting(undefined);
  if (removingDraft && !hostSession?.blocks.some((block) => block.id === removingDraft))
    setRemovingDraft(undefined);
  if (
    unseenSend &&
    hostSession?.id === unseenSend.sessionId &&
    hostSession.blocks.some((block) => block.id === unseenSend.commandId)
  )
    setUnseenSend(undefined);

  // Reads the app asked this tab for: its machine lists a different state. They belong to one
  // session and outlive a restart of the effect below; only an accepted read answers them.
  const statusReads = useRef({ key: "", requested: 0, answered: 0 });
  // Asks the Host whether a conversation it no longer knows was deleted.
  const confirmDeletion = useRef<() => void>(() => {});

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Owns the Host session stream subscription, polling timers and transcript sync while mounted.
  useEffect(() => {
    if (!machineReadable) {
      const currentData = remoteDataStateRef.current;
      if (currentData.phase === "loading" || currentData.phase === "refreshing") {
        publishRemoteDataState({ phase: "stale", updatedAt: currentData.updatedAt });
      }
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let contentRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeChannel: (() => void) | undefined;
    const bindingKey = remoteBindingKey;
    let deletedOnHost = bindingGen.isDeleted(bindingKey);
    let controlChannelFailed = false;
    let failed = 0;
    let polling = false;
    if (statusReads.current.key !== bindingKey)
      statusReads.current = { key: bindingKey, requested: 0, answered: 0 };
    const asked = statusReads.current;
    const statusReadNeeded = () => asked.requested > asked.answered;
    let ownerReadPending = false;
    let ownerResetGeneration = 0;
    const historyGeneration = createRemoteHistoryGeneration();
    const token = bindingGen.capture(bindingKey, sessionId);
    const stale = () => disposed || bindingGen.isStale(token);
    // Every request carries the expected host identity; describe again only
    // when this connection has not proved it or after a failure, when the host
    // may have been replaced.
    let described = false;
    const verifiedProjects = new Set([project.projectId]);
    const markDeleted = () => {
      sessionStream.invalidate();
      deletedOnHost = true;
      bindingGen.markDeleted(bindingKey);
      clearTimeout(timer);
      if (contentRetryTimer) clearTimeout(contentRetryTimer);
      unsubscribeChannel?.();
      unsubscribeChannel = undefined;
      historyPageRequest.current = null;
      setRemoteHistoryLoading(false);
      setRemoteDeleted(true);
    };
    confirmDeletion.current = () => {
      if (!sessionId || stale()) return;
      // A failed or older Host's answer proves nothing: the pane keeps waiting as before.
      ownerRequest<unknown>("sessions.deletedIds", { sessionIds: [sessionId] }).then(
        (ids) => {
          if (!stale() && Array.isArray(ids) && ids.includes(sessionId)) markDeleted();
        },
        () => undefined,
      );
    };
    // The only place that schedules the next read after one ended, also when it ended early.
    const scheduleRead = (active: boolean) => {
      clearTimeout(timer);
      // A content retry is already waiting, with the same back-off.
      if (stale() || deletedOnHost || contentRetryTimer) return;
      const hidden = !visibleRef.current || document.hidden;
      const capabilities = cachedDescriptors.get(machine.id)?.capabilities;
      // The machine channel says when there is something to read.
      if (
        !statusReadNeeded() &&
        (unsubscribeChannel || (capabilities?.includes("machine.changes") && hidden))
      )
        return;
      timer = setTimeout(
        () => void poll(),
        active && !hidden && failed === 0 && capabilities?.includes("sessions.longPoll")
          ? 100
          : remoteSessionPollDelay(active, visibleRef.current, document.hidden, failed),
      );
    };
    const poll = async (application?: { isCurrent(): boolean }) => {
      if (disposed || bindingGen.isDeleted(bindingKey) || application?.isCurrent() === false)
        return;
      if (polling) {
        // A control hint can arrive while the initial tail or a delta is still
        // loading. Coalesce it into one follow-up read instead of losing it.
        ownerReadPending = true;
        return;
      }
      // This read replaces the ones that were waiting.
      clearTimeout(timer);
      clearTimeout(contentRetryTimer);
      contentRetryTimer = undefined;
      polling = true;
      let active = false;
      let readGeneration = ownerResetGeneration;
      try {
        if (!described) {
          const host = await describeSessionHost(machine.id, machine.environmentId);
          if (stale() || application?.isCurrent() === false) return;
          setDescriptor(host);
          described = true;
        }
        const host = cachedDescriptors.get(machine.id);
        if (
          host?.capabilities.includes("machine.changes") &&
          visibleRef.current &&
          !document.hidden &&
          sessionId &&
          !unsubscribeChannel
        ) {
          const lastActiveAt = Date.now();
          unsubscribeChannel = subscribeRemoteMachineChannel(
            machine.id,
            () => ({
              active: { projectId: project.projectId, sessionId, lastActiveAt },
              sessions: [
                {
                  sessionId,
                  revision: sessionStream.current?.revision ?? 0,
                  sourceEpoch: sessionStream.current?.sourceEpoch,
                },
              ],
              inlineSync:
                visibleRef.current &&
                !document.hidden &&
                host.capabilities.includes("machine.changes.inlineSync") &&
                !!sessionStream.current &&
                !sessionStream.current.history &&
                !sessionStream.current.historyLoading,
            }),
            async (changes, application) => {
              if (stale() || application?.isCurrent() === false) return;
              const recoveredControlChannel = controlChannelFailed;
              controlChannelFailed = false;
              const hint = changes.sessions.find((entry) => entry.sessionId === sessionId);
              const sourceChanged =
                !!hint?.sourceEpoch &&
                !!sessionStream.current &&
                hint.sourceEpoch !== sessionStream.current.sourceEpoch;
              if (hint?.deleted) {
                markDeleted();
                return;
              }
              if (changes.reset || sourceChanged) {
                ownerResetGeneration++;
                forceTailRead.current = true;
                historyPageRequest.current = null;
                sessionStream.invalidate();
                cachedSessionSnapshots.delete(snapshotKey(machine.id, sessionId));
                await deleteRemotePageCache({ environmentId: machine.environmentId, sessionId });
                if (stale() || application?.isCurrent() === false) return;
                setRemoteHistoryLoading(false);
              }
              const current = sessionStream.current;
              if (
                !changes.reset &&
                !sourceChanged &&
                !recoveredControlChannel &&
                failed === 0 &&
                visibleRef.current &&
                !document.hidden &&
                hint?.sync?.kind === "delta" &&
                current &&
                !polling &&
                !forceTailRead.current
              ) {
                if (
                  hint.sync.value.revision <= current.revision &&
                  current.session.id === sessionId &&
                  verifiedProjects.has(current.projectId)
                )
                  return { appliedRevision: current.revision };
                if (
                  // A windowed session takes only a tail stream's partial deltas.
                  (!current.history || hint.sync.partial) &&
                  !current.historyLoading &&
                  hint.sync.base === current.revision
                ) {
                  try {
                    const next = applyStreamSync(current, hint.sync);
                    if (
                      !verifiedProjects.has(next.projectId) ||
                      next.projectId !== current.projectId ||
                      next.session.id !== sessionId
                    )
                      throw new Error("Inline sync does not match this host session");
                    observeRemoteApprovalResolutions(shell.id, current, next);
                    sessionStream.stage(next, hint.sync.blocks, (published) => {
                      if (stale()) return false;
                      try {
                        onSnapshot?.(shell.id, published);
                      } catch {
                        // A rejected owner projection needs a fresh read, not another inline delta.
                        sessionStream.invalidate();
                        forceTailRead.current = true;
                        void poll();
                        return false;
                      }
                      rememberSessionSnapshot(
                        snapshotKey(machine.id, sessionId),
                        published,
                        machine.environmentId,
                      );
                      setOnline(true);
                      reportRemoteMachineStatus(machine.id, true);
                      markContentVerified(published, Date.now());
                      return true;
                    });
                    return sessionStream.current === next
                      ? { appliedRevision: next.revision }
                      : { deferred: true as const };
                  } catch {
                    /* A history/window mismatch uses the normal sync path. */
                  }
                }
              }
              const ownerReadNeeded =
                recoveredControlChannel ||
                changes.reset ||
                sourceChanged ||
                // A content request can fail while the control lane stays
                // healthy. An unchanged host has no revision hint to wake us.
                failed > 0 ||
                (hint !== undefined && hint.revision !== sessionStream.current?.revision);
              if (ownerReadNeeded) {
                const currentData = remoteDataStateRef.current;
                if (failed === 0 && currentData.phase !== "refreshing")
                  publishRemoteDataState({
                    phase:
                      sessionStream.current || currentData.updatedAt ? "refreshing" : "loading",
                    updatedAt: currentData.updatedAt,
                  });
                if (failed === 0) {
                  const hydration = poll(application);
                  if (hint?.sync)
                    return hydration.then(() => {
                      const applied = sessionStream.current;
                      if (
                        !stale() &&
                        application?.isCurrent() !== false &&
                        applied?.session.id === sessionId &&
                        verifiedProjects.has(applied.projectId) &&
                        applied.revision >= hint.revision
                      )
                        return { appliedRevision: applied.revision };
                      // The read finished older than the delta; its follow-up read commits it.
                      return stale() ? undefined : { deferred: true as const };
                    });
                } else if (!contentRetryTimer)
                  contentRetryTimer = setTimeout(
                    () => {
                      contentRetryTimer = undefined;
                      void poll();
                    },
                    remoteSessionPollDelay(
                      sessionStream.current?.status === "running",
                      visibleRef.current,
                      document.hidden,
                      failed,
                    ),
                  );
              }
              if (
                hint?.sync &&
                !stale() &&
                sessionStream.current?.session.id === sessionId &&
                verifiedProjects.has(sessionStream.current.projectId) &&
                sessionStream.current.revision >= hint.revision
              )
                return { appliedRevision: sessionStream.current.revision };
              // An in-flight read refused this delta; it was queued as a follow-up read.
              if (hint?.sync && !stale() && (polling || ownerReadNeeded))
                return { deferred: true as const };
            },
            (reason) => {
              if (stale()) return;
              sessionStream.flush();
              if (reason instanceof MachineChannelStreamError) {
                // One stream refused this consumer; the machine still answers, so
                // refresh over HTTP without reporting an outage.
                void poll().catch(() => undefined);
                return;
              }
              controlChannelFailed = true;
              setOnline(false);
              reportRemoteMachineStatus(machine.id, false, reason);
              const currentData = remoteDataStateRef.current;
              publishRemoteDataState({
                phase: currentData.updatedAt ? "stale" : "error",
                error: remoteErrorText(reason),
                updatedAt: currentData.updatedAt,
              });
            },
          );
        }
        if (
          !statusReadNeeded() &&
          cachedDescriptors.get(machine.id)?.capabilities.includes("machine.changes") &&
          (!visibleRef.current || document.hidden)
        ) {
          // The machine channel carries control hints; background tabs do not
          // need their own transcript-content polling loop.
          setOnline(true);
          reportRemoteMachineStatus(machine.id, true);
          return;
        }
        // A request that arrives while this read runs needs a newer one.
        const answers = asked.requested;
        const known = historyGeneration.known(
          sessionStream.current !== diskPage.current &&
            !forceTailRead.current &&
            sessionStream.current?.session.id === sessionId
            ? sessionStream.current
            : undefined,
        );
        readGeneration = ownerResetGeneration;
        let next = sessionId
          ? await loadRemoteSession(machine.id, sessionId, known, {
              executionClient,
              deferPreviews: !visibleRef.current || document.hidden,
              waitMs:
                !unsubscribeChannel &&
                visibleRef.current &&
                !document.hidden &&
                cachedDescriptors.get(machine.id)?.capabilities.includes("sessions.longPoll")
                  ? 10_000
                  : 0,
              pages:
                cachedDescriptors.get(machine.id)?.capabilities.includes("sessions.lazyHistory") ||
                cachedDescriptors.get(machine.id)?.capabilities.includes("sessions.pages"),
              partialHistory: cachedDescriptors
                .get(machine.id)
                ?.capabilities.includes("sessions.lazyHistory"),
              isCurrent: () =>
                !stale() &&
                application?.isCurrent() !== false &&
                readGeneration === ownerResetGeneration,
              onHistoryError: (reason) => {
                if (
                  stale() ||
                  application?.isCurrent() === false ||
                  readGeneration !== ownerResetGeneration
                )
                  return;
                // A changed revision restarts tail loading without overwriting
                // the transcript that has already been displayed.
                sessionStream.invalidate();
                forceTailRead.current = true;
                historyGeneration.failed();
                setError(
                  t("History loading failed: {p0}. Retrying.", {
                    p0: describeRemoteError(reason).message,
                  }),
                );
              },
              onPreviews: (preview) => {
                const current = sessionStream.current;
                if (
                  stale() ||
                  application?.isCurrent() === false ||
                  readGeneration !== ownerResetGeneration ||
                  !canApplyRemotePreview(current, preview) ||
                  !current
                )
                  return;
                const blocks = mergePreviewBlocks(current.session.blocks, preview.session.blocks);
                if (blocks === current.session.blocks) return;
                const merged = { ...current, session: { ...current.session, blocks } };
                observeRemoteApprovalSourceExpansion(shell.id, current, merged);
                rememberSessionSnapshot(
                  snapshotKey(machine.id, sessionId),
                  merged,
                  machine.environmentId,
                );
                setSnapshot(merged);
                onSnapshot?.(shell.id, merged);
              },
            })
          : undefined;
        // A reset invalidates replies from the previous host generation even
        // when its revision happens to match the replacement host.
        if (
          stale() ||
          application?.isCurrent() === false ||
          readGeneration !== ownerResetGeneration
        )
          return;
        if (next && !verifiedProjects.has(next.projectId)) {
          await verifyRemoteProjectAlias(
            (method, params) => ownerRequest(method, params),
            { projectId: project.projectId, cwd: project.cwd },
            next.projectId,
          );
          if (
            stale() ||
            application?.isCurrent() === false ||
            readGeneration !== ownerResetGeneration
          )
            return;
          verifiedProjects.add(next.projectId);
        }
        const latest = sessionStream.current;
        if (
          latest !== diskPage.current &&
          known &&
          next &&
          latest &&
          latest !== known &&
          latest.session.id === sessionId
        ) {
          if (latest.revision === next.revision) {
            // A page or full-block request expanded this same revision while
            // the poll was in flight. Keep that wider snapshot, then continue
            // through the normal scheduling path (legacy hosts have no hint
            // channel to schedule the next content read).
            next = latest;
          } else {
            setRefresh((value) => value + 1);
            return;
          }
        }
        if (
          historyPageRequest.current &&
          next &&
          next.revision !== historyPageRequest.current.revision
        ) {
          historyPageRequest.current = null;
          setRemoteHistoryLoading(false);
        }
        asked.answered = answers;
        historyGeneration.loaded();
        setOnline(true);
        reportRemoteMachineStatus(machine.id, true);
        // A catalog request that failed while offline is retried on recovery.
        if (failed) refreshCatalog();
        failed = 0;
        if (next && sessionId)
          rememberSessionSnapshot(snapshotKey(machine.id, sessionId), next, machine.environmentId);
        if (next && sessionStream.current && sessionStream.current !== diskPage.current)
          observeRemoteApprovalResolutions(shell.id, sessionStream.current, next);
        sessionStream.commit(next);
        diskPage.current = undefined;
        forceTailRead.current = false;
        setPageCacheOnly(false);
        setRemoteDeleted(false);
        if (next)
          recordPerformanceEvent(
            "renderer-receive",
            { revision: next.revision, blocks: next.session.blocks.length },
            sessionPerformanceTrace(shell.id),
          );
        if (next) onSnapshot?.(shell.id, next);
        markContentVerified(next, next ? Date.now() : remoteDataStateRef.current.updatedAt);
        // A `!command` still running on the host changes the transcript too.
        active =
          !next?.historyLoading &&
          (next?.status === "running" ||
            !!next?.session.blocks.some((block) => block.shell?.running));
      } catch (reason) {
        if (
          stale() ||
          application?.isCurrent() === false ||
          readGeneration !== ownerResetGeneration
        )
          return;
        failed++;
        sessionStream.flush();
        if (isQueueRecordPending(remoteErrorText(reason))) confirmDeletion.current();

        // One timeout or busy reply proves nothing: the shared connection state ignores it,
        // so keep the last data and online status. Going offline on a blip would make the
        // next success announce a recovery that reloads every view of this machine.
        const blip =
          classifyRemoteError(reason).kind === "temporary" && failed < TIMEOUTS_BEFORE_UNREACHABLE;
        if (!blip) {
          const currentData = remoteDataStateRef.current;
          publishRemoteDataState({
            phase: "error",
            error: remoteErrorText(reason),
            updatedAt: currentData.updatedAt,
          });
          setOnline(false);
          reportRemoteMachineStatus(machine.id, false, reason);
        } else recordRemoteConnection(machine.environmentId, reason); // a timeout here is counted by the request path
        described = false;
        invalidateValidatedDescriptors(machine.environmentId);
      } finally {
        polling = false;
        contentRefreshInFlight.current = false;
        if (ownerReadPending && !stale()) {
          ownerReadPending = false;
          if (contentRetryTimer) clearTimeout(contentRetryTimer);
          contentRetryTimer = setTimeout(
            () => {
              contentRetryTimer = undefined;
              void poll();
            },
            failed === 0
              ? 0
              : remoteSessionPollDelay(
                  sessionStream.current?.status === "running",
                  visibleRef.current,
                  document.hidden,
                  failed,
                ),
          );
        }
        scheduleRead(active);
      }
    };
    const onVisibility = () => {
      if (bindingGen.isDeleted(bindingKey)) return;
      if (document.hidden) sessionStream.flush();
      clearTimeout(timer);
      if (visibleRef.current && !document.hidden) beginOwnerVerification();
      if (polling) {
        ownerReadPending = true;
        return;
      }
      // The active channel stays subscribed; pending reads use current visibility.
      if (visibleRef.current && !document.hidden) void poll();
      else
        timer = setTimeout(
          () => void poll(),
          remoteSessionPollDelay(
            sessionStream.current?.status === "running",
            visibleRef.current,
            true,
            failed,
          ),
        );
    };
    wake.current = onVisibility;
    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    const unregisterStatusReader = registerRemoteStatusReader(shell.id, () => {
      if (bindingGen.isDeleted(bindingKey)) return;
      asked.requested += 1;
      void poll();
    });
    return () => {
      unregisterStatusReader();
      sessionStream.flush();
      disposed = true;
      wake.current = () => {};
      confirmDeletion.current = () => {};
      clearTimeout(timer);
      if (contentRetryTimer) clearTimeout(contentRetryTimer);
      unsubscribeChannel?.();
      document.removeEventListener("visibilitychange", onVisibility);
      if (sessionId) void flushRemotePageCache({ environmentId: machine.environmentId, sessionId });
    };
  }, [
    machine.id,
    machine.environmentId,
    project.projectId,
    project.cwd,
    sessionId,
    refresh,
    onSnapshot,
    machineReadable,
  ]);

  // When the machine comes back, the poll starts again at once instead of
  // waiting out its back-off, and re-attaches this session from its snapshot.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to machine recovery notifications to wake polling and re-attach the session.
  useEffect(
    () =>
      subscribeRemoteRecovered((environmentId) => {
        if (environmentId && environmentId !== machine.environmentId) return;
        if (bindingGen.currentDeleted()) return;
        beginOwnerVerification();
        setRefresh((value) => value + 1);
        setRecoveryTick((value) => value + 1);
        refreshCatalog();
      }),
    [machine.environmentId],
  );

  const providers = useMemo(
    () => (descriptor?.providers ?? []).filter(isRemoteProvider),
    [descriptor],
  );
  const shellAccount = supportsProviderAccounts(shell.harness)
    ? sessionProviderAccountId(shell.harness, shell)
    : undefined;
  // A chosen target stays. An account nobody chose comes from this project on this machine.
  const {
    draft: resolvedDraft,
    defaults: machineDefaults,
    retryDefaults,
    choose: chooseDraft,
    gate: draftGate,
  } = useDraftTarget({
    chatId: shell.id,
    initial: {
      harness: isRemoteProvider(shell.harness) ? shell.harness : "codex",
      model: shell.model,
      settings: shell.modelSettings ?? {},
      mode: shell.runtimeMode,
    },
    sessionId,
    readExistingDefaults: !!requestedChanges?.switchDefaults,
    machineId: machine.id,
    environmentId: machine.environmentId,
    capabilities: descriptor?.capabilities,
    online,
    hostPath: projectless ? undefined : project.cwd,
    projectKey: projectless ? undefined : project.key,
    catalog,
    providers,
    shellAccount:
      owner && shellAccount
        ? {
            harness: shell.harness,
            account: shellAccount === DEFAULT_PROVIDER_ACCOUNT_ID ? null : shellAccount,
          }
        : undefined,
  });
  const draft = resolvedDraft.configuration;

  const saved: Configuration | undefined = hostSession && {
    harness: hostSession.harness as RemoteProvider,
    model: hostSession.model,
    settings: hostSession.modelSettings ?? {},
    mode: hostSession.runtimeMode,
    providerAccountId: hostSession.providerAccountId ?? null,
  };
  const localAccountsVersion = useSyncExternalStore(
    subscribeProviderAccounts,
    providerAccountsStorageRevision,
    providerAccountsStorageRevision,
  );
  const modelSource = useMemo<ModelSource>(() => {
    void localAccountsVersion;
    return buildRemoteModelSource({
      catalog,
      machineId: machine.id,
      environmentId: machine.environmentId,
      hostLabel,
      local: Boolean(machine.localHost),
      hostSession,
      descriptor,
      providers,
      refreshCatalog,
    });
  }, [
    catalog,
    catalogError,
    refreshCatalog,
    descriptor,
    providers,
    machine.id,
    machine.environmentId,
    machine.localHost,
    hostLabel,
    localAccountsVersion,
    hostSession?.harness,
    hostSession?.model,
    hostSession?.modelSettings,
    hostSession?.providerAccountId,
    hostSession?.providerSessionId,
  ]);
  const modelSourceRef = useRef(modelSource);
  modelSourceRef.current = modelSource;
  const resolveCreateAccountId = (target: Configuration): string | undefined => {
    if (!canSelectProviderAccount || !supportsProviderAccounts(target.harness)) return undefined;
    if (target.providerAccountId === null) return undefined;
    if (target.providerAccountId) return target.providerAccountId;
    const profiles = distinctProviderAccounts(
      modelSourceRef.current.accounts?.[target.harness] ?? [],
    );
    const resolved =
      profiles.find((account) => account.isDefault)?.id ??
      profiles.find((account) => account.id === DEFAULT_PROVIDER_ACCOUNT_ID)?.id ??
      profiles[0]?.id;
    return resolved && resolved !== DEFAULT_PROVIDER_ACCOUNT_ID ? resolved : undefined;
  };
  const waitingForSwitchDefaults =
    !!requestedChanges?.switchDefaults &&
    machineDefaults.kind !== "none" &&
    machineDefaults.kind !== "ready";
  const changes =
    requestedChanges?.switchDefaults && machineDefaults.kind === "ready"
      ? withMachineRunDefaults(requestedChanges, requestedChanges.switchDefaults, {
          document: machineDefaults.document,
          hostPath: projectless ? undefined : project.cwd,
          projectKey: projectless ? undefined : project.key,
          models: modelSource.modelsFor(requestedChanges.harness),
          model: modelSource.resolve(requestedChanges.harness, requestedChanges.model),
          accountId: configurationAccountId(requestedChanges, saved),
        })
      : requestedChanges;
  // Between a create's receipt and the chat's first snapshot, the chat has what its create used,
  // not what the draft says by now. The ref is for code that runs after the receipt.
  const [createdWith, setCreatedWith] = useState<{
    sessionId: string;
    configuration: Configuration;
  }>();
  const createdWithRef = useRef(createdWith);
  const configuration = saved
    ? (changes ?? saved)
    : sessionId && createdWith?.sessionId === sessionId
      ? createdWith.configuration
      : draft;
  const selectedProviderAccountId =
    configuration.providerAccountId === null
      ? DEFAULT_PROVIDER_ACCOUNT_ID
      : (configuration.providerAccountId ??
        (configuration.harness === saved?.harness
          ? (saved.providerAccountId ?? undefined)
          : undefined));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Persists unsent draft harness/model settings to session storage before the Host creates the session.
  useEffect(() => {
    const binding = hostSessionBinding(shell);
    if (!binding || binding.created) return;
    try {
      saveHostSessionBinding(
        {
          ...shell,
          harness: draft.harness,
          model: draft.model,
          modelSettings: draft.settings,
          runtimeMode: draft.mode,
          providerAccountId: draft.providerAccountId ?? undefined,
          workspaceMode: draftWorkspaceMode,
          worktreeBase: draftWorktreeBase,
          worktreeBaseRemote: draftWorktreeBaseRemote,
          worktreeCwd: selectedCwd === project.cwd ? undefined : selectedCwd,
        },
        binding,
      );
    } catch (reason) {
      setError(describeRemoteError(reason).message);
    }
  }, [
    shell.id,
    draft.harness,
    draft.model,
    draft.settings,
    draft.mode,
    draft.providerAccountId,
    draftWorkspaceMode,
    draftWorktreeBase,
    draftWorktreeBaseRemote,
    selectedCwd,
  ]);
  const updateConfiguration = (
    update: (current: Configuration) => Configuration,
    accountChosen = false,
    repicked?: string,
  ) => {
    failedConfiguration.current = undefined;
    if (saved) {
      const current = changes ?? saved;
      const next = update(current);
      setChanges({
        ...next,
        switchDefaults: withPendingProviderDefaults(
          current,
          next,
          waitingForSwitchDefaults ? requestedChanges?.switchDefaults : undefined,
          repicked,
        ),
        authorityGeneration: remoteIntentAuthority(snapshot).authorityGeneration,
      });
    } else chooseDraft(update, accountChosen, repicked);
  };

  const accountAvailable = (
    provider: "codex" | "claude" | "grok" | "antigravity",
    accountId: string,
  ): boolean => {
    // A send that still waits for its account takes the one the owner picks.
    if (
      !canSelectProviderAccount ||
      (preparingRef.current && (sessionId || creating.current !== undefined))
    )
      return false;
    const accounts = catalog?.accounts?.[provider];
    if (accounts && !accounts.some((account) => account.id === accountId)) {
      setError(t("This account is not available on the owning Host."));
      return false;
    }
    if (
      !accounts &&
      accountId !== (hostSession?.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID)
    ) {
      setError(t("Update the Host to load its available accounts."));
      return false;
    }
    return true;
  };
  const selectAccount = (
    provider: "codex" | "claude" | "grok" | "antigravity",
    accountId: string,
  ): boolean => {
    if (provider !== configuration.harness || !accountAvailable(provider, accountId)) return false;
    updateConfiguration(
      (current) => ({
        ...current,
        providerAccountId: accountId === DEFAULT_PROVIDER_ACCOUNT_ID ? null : accountId,
      }),
      true,
    );
    return true;
  };

  const selectedTurnModel = (
    target: Configuration = configuration,
  ): NonNullable<Block["turnModel"]> => ({
    harness: target.harness,
    id: target.model,
    name:
      findRemoteModel(catalog?.models[target.harness] ?? [], target.model)?.name ??
      modelDisplayName(target.model, target.harness),
  });
  const optimisticTurn = (
    text: string,
    attachments: Attachment[] = [],
    intent: OptimisticTurn["intent"] = "default",
    draft = false,
    draftBlockId?: string,
    planBlockId?: string,
  ): OptimisticTurn => ({
    ...remoteIntentAuthority(hostSession ? snapshot : undefined),
    commandId: newRequestId(),
    text,
    attachments,
    intent,
    draft,
    draftBlockId,
    planBlockId,
    startedAt: Date.now(),
    turnModel: selectedTurnModel(),
  });

  const setWatchedTurn = useTurnEnd(snapshot);
  /** Why the last command did not reach the host, for what its queue should do next. */
  const lastRunFailure = useRef<string>(undefined);
  /** The last failure together with its message, so no other message shows its reason. */
  const lastTurnFailure = useRef<{ messageId: string; message: string }>(undefined);
  const approvalOccurrenceError = (occurrenceId?: string) =>
    !descriptor?.capabilities.includes("sessions.approvalOccurrence.v1")
      ? t(
          "This Host cannot verify which request you are answering. Update the Host before responding.",
        )
      : !isApprovalOccurrenceId(occurrenceId)
        ? t(
            "This request cannot be verified. Refresh the conversation or update its execution client.",
          )
        : undefined;
  // Stop requested while its message was still being sent: the sending step ends the hold.
  const stopHolds = useRef(new Map<string, () => void>());
  // The Stop button shows the loading state while this conversation's Stop is on its way.
  const stopRequested = useSyncExternalStore(
    subscribeRemoteStopping,
    () => isRemoteTurnStopping(shell.id),
    () => false,
  );
  // A turn the Host reports as ended settles its pending Stop, which ends the button's loading state.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the Stop store, which the composer button reads, in step with the Host's snapshots while mounted.
  useEffect(() => {
    if (snapshot) observeRemoteStop(shell.id, snapshot);
  }, [snapshot, shell.id]);
  /**
   * The one way to stop a Host run from here. Every Stop for the same run (a second click, Esc, a
   * Stop that waited for its send to be acknowledged) shares one attempt, and a Stop that fails
   * is judged by what the Host says about that exact run, never by its error text.
   */
  const stopHostRun = (
    target: { sessionId: string; runId: string },
    authority: ReturnType<typeof remoteIntentAuthority>,
  ) => {
    const command = {
      type: "cancel",
      commandId: newRequestId(),
      ...target,
      ...authority,
    } as const;
    assertDesktopControlReceipts(command, descriptor?.capabilities);
    return requestRemoteStop({
      viewId: shell.id,
      runId: target.runId,
      runKey: `${machine.environmentId}:${target.sessionId}:${target.runId}`,
      dispatch: () => executionClient.dispatchCommand(command),
      read: () =>
        remoteRequest<HostSession>(
          machine.id,
          "sessions.get",
          { sessionId: target.sessionId },
          true,
          true,
          machine.environmentId,
        ),
      onUnconfirmed: () => setError(t("Could not stop it. Try again.")),
    });
  };
  const run = async (
    command: HostCommand,
    optimistic?: OptimisticTurn,
    followup?: HostCommand,
    recoveredReceipt?: CommandReceipt,
    generation?: number,
  ): Promise<CommandReceipt | undefined> => {
    const failedWith = (message: string) => {
      lastRunFailure.current = message;
      lastTurnFailure.current = { messageId: commandMessageId(command, followup), message };
    };
    const sentTurn =
      command.type === "send"
        ? command
        : command.type === "create" && command.firstTurn?.type === "send"
          ? command.firstTurn
          : undefined;
    const contextReplay = sentTurn?.contextReplay;
    if (
      (contextReplay && !descriptor?.capabilities.includes("sessions.contextReplay.v1")) ||
      !hostTakesCards(descriptor, sentTurn) ||
      (sentTurn?.ciContext && !descriptor?.capabilities.includes("sessions.ciContext.v1"))
    ) {
      const message = t("Update the Host to preserve this conversation's context before sending.");
      failedWith(message);
      setError(message);
      return undefined;
    }
    if (
      !recoveredReceipt &&
      (hasAgentText(command) || hasAgentText(followup)) &&
      !takesAgentText(descriptor?.capabilities)
    ) {
      const message = agentTextUnsupported();
      failedWith(message);
      setError(message);
      return undefined;
    }
    if (!recoveredReceipt) {
      try {
        assertDesktopControlReceipts(command, descriptor?.capabilities);
      } catch (reason) {
        const message = errorText(reason);
        failedWith(message);
        setError(message);
        return undefined;
      }
    }
    if (!recoveredReceipt && command.type === "approve") {
      const refusal = approvalOccurrenceError(command.approvalOccurrenceId);
      if (refusal) {
        setError(refusal);
        return undefined; // Preserve the exact persisted original; never add a newer nonce.
      }
    }
    if (optimistic?.queued && ["send", "compact"].includes(command.type))
      command = { ...command, queued: optimistic.queued };
    if (sendingRef.current || pageCacheOnly || remoteDeleted) return undefined;
    if (
      !recoveredReceipt &&
      generation !== undefined &&
      generation !== submissionGeneration.current
    )
      return undefined;
    const version = bindingGen.version;
    let priorPending: boolean;
    try {
      priorPending =
        (
          await readDurableRemoteCommand(
            project.key,
            machine.environmentId,
            sessionId ?? null,
            shell.id,
          )
        ).command?.commandId === command.commandId;
    } catch (reason) {
      failedWith(errorText(reason));
      setError(errorText(reason));
      return undefined;
    }
    if (!alive.current || version !== bindingGen.version || sendingRef.current) return undefined;
    let persisted = priorPending;
    let notDispatched = false;
    /** The Host took it, but the Stop cannot be finished. Only the owner can check that. */
    let stopUnfinished = false;
    if (priorPending && optimistic) optimistic.saved = true;
    const owner = Symbol();
    sendingOwner.current = owner;
    sendingRef.current = true;
    setSending(true);
    setError("");
    lastRunFailure.current = undefined;
    if (command.type === "send" || command.type === "compact")
      setUnseenSend((current) =>
        current?.commandId === command.commandId
          ? current
          : {
              sessionId: command.sessionId,
              commandId: command.commandId,
              ...remoteIntentAuthority(command),
              text: command.type === "send" ? command.text : "/compact",
              attachments: optimistic?.attachments ?? [],
              startedAt: optimistic?.startedAt ?? Date.now(),
              turnModel: optimistic?.turnModel ?? selectedTurnModel(),
              draftBlockId: command.type === "send" ? command.draftBlockId : undefined,
              ...(command.type === "send" ? messageCards(command) : {}),
              ciContext: command.type === "send" ? command.ciContext : undefined,
              ...(command.type === "send" ? agentTextMark(command) : {}),
            },
      );
    // Keep the original ID across disconnects and app restarts. An ambiguous
    // response is retried explicitly instead of silently sending a new prompt.
    try {
      if (!recoveredReceipt) {
        const isCurrent = () =>
          alive.current &&
          version === bindingGen.version &&
          (generation === undefined || generation === submissionGeneration.current);
        await admitFirstRequest(optimistic?.commandId, isCurrent);
        // Stop kept the message meanwhile. Nothing may save its request now.
        if (optimistic?.stopped) return undefined;
        if (optimistic) optimistic.admitting = true;
        const save = optimistic && savedSends.current.get(optimistic.commandId);
        if (optimistic && save && !priorPending) {
          if (!(await save.admit()))
            throw new Error(
              t("This message was already sent, deleted or put back into the message box."),
            );
          // A Stop during that read. Nothing is saved in the outbox yet.
          if (!isCurrent()) {
            optimistic.admitting = undefined;
            return undefined;
          }
        }
        try {
          await admitDurableRemoteCommand(
            project.key,
            machine.environmentId,
            command,
            shell.id,
            followup,
          );
        } catch (reason) {
          // Nothing can send the request if nothing was saved, here or in another window.
          if (!priorPending && command.type === "create")
            await refuseUnsavedFirstRequest(
              command.firstTurn?.commandId,
              errorText(reason),
              async () =>
                (await readDurableRemoteCommand(project.key, machine.environmentId, null, shell.id))
                  .command,
            );
          throw reason;
        }
        persisted = true;
        // From here on the outbox owns the message, whatever happens to this attempt or this pane.
        if (optimistic) {
          optimistic.saved = true;
          if (optimistic.onTurnEnded)
            watchTurnEnd({
              machineId: machine.id,
              environmentId: machine.environmentId,
              commandId: command.commandId,
              blockId: optimistic.commandId,
              onEnded: optimistic.onTurnEnded,
            });
        }
        if (optimistic && save && !isCurrent()) {
          // Both copies stay, so recovery knows that this was never dispatched.
          endSave(optimistic.commandId);
          await save.keep(unsentReason(optimistic, true));
          return undefined;
        }
        // Every resend takes its message out of the unsent list before anything is dispatched.
        if (sendsMessage(command) && (priorPending || optimistic?.unsent)) {
          try {
            const next = priorPending
              ? (
                  await readDurableRemoteEntry(
                    project.key,
                    machine.environmentId,
                    command.commandId,
                  )
                ).entry?.followup
              : followup;
            await (save
              ? save.handOver()
              : handOverUnsentMessage(
                  machine.environmentId,
                  commandMessageId(command, next ?? followup),
                ));
          } catch (reason) {
            notDispatched = true;
            throw reason;
          } finally {
            if (optimistic) endSave(optimistic.commandId);
          }
        }
        const current = await readDurableRemoteEntry(
          project.key,
          machine.environmentId,
          command.commandId,
        );
        if (!current.entry || canonicalJson(current.entry.command) !== canonicalJson(command))
          throw new Error("The pending request changed; check the host before continuing.");
        if (
          !alive.current ||
          version !== bindingGen.version ||
          current.entry?.stopRequested ||
          (generation !== undefined && generation !== submissionGeneration.current)
        ) {
          // Another window may already have offered this exact command. Without a
          // receipt, keep its original evidence even when this attempt did not send.
          return undefined;
        }
        try {
          await admitFirstRequest(optimistic?.commandId, isCurrent);
        } catch (reason) {
          // Nothing may send the saved create now. A Stop or another window's entry stays saved.
          if (!priorPending && isCurrent()) {
            await settleDurableRemoteCommand(project.key, machine.environmentId, command);
            persisted = false;
            if (optimistic) optimistic.saved = false;
            localStorage.setItem(createRequestKey, newRequestId());
          }
          throw reason;
        }
      }
      setPending(command);
      const traceId = sessionPerformanceTrace(shell.id);
      let receipt = recoveredReceipt;
      if (!receipt) {
        const dispatchDone = startPerformanceSpan("dispatch", {}, traceId);
        try {
          receipt = await executionClient.dispatchCommand(command);
        } finally {
          dispatchDone();
        }
      }
      if (!receipt) throw new Error(t("The host did not confirm the request."));
      // The model that was sent. A queue row or a recovered request is not a new choice.
      if (sentTurn && optimistic && !optimistic.queued)
        saveRecentModelChoice(optimistic.turnModel.harness, optimistic.turnModel.id);
      if (contextReplay) {
        consumedContextReplay.current = contextReplay;
        setSessions((sessions) =>
          sessions.map((session) =>
            session.id === shell.id && session.pendingContextReplay === contextReplay
              ? { ...session, pendingContextReplay: undefined }
              : session,
          ),
        );
      }
      if (owner)
        acknowledgeHostSessionBinding(shell, receipt.sessionId, receipt.authorityGeneration);
      if (command.type === "create" && command.sessionId && receipt.sessionId !== command.sessionId)
        throw new Error(t("The host did not confirm the request."));
      recordPerformanceEvent("host-ack", { revision: receipt.revision }, traceId);
      const stopped =
        (generation !== undefined && generation !== submissionGeneration.current) ||
        (await readDurableRemoteEntry(project.key, machine.environmentId, command.commandId)).entry
          ?.stopRequested;
      if (stopped) {
        await markDurableRemoteCommandStopped(
          project.key,
          machine.environmentId,
          command.commandId,
        );
        if (receipt.runId) {
          // A newer turn may already exist. Cancel only the run this command
          // accepted, never whichever run happens to be in the latest snapshot.
          await stopHostRun(
            { sessionId: receipt.sessionId, runId: receipt.runId },
            remoteIntentAuthority(receipt),
          );
        } else if (
          // Only the Host's mark says that nothing is left to stop. A missing run id does not.
          receipt.turn !== "none" &&
          (command.type === "send" ||
            command.type === "compact" ||
            (command.type === "create" && command.firstTurn?.type === "send"))
        ) {
          stopUnfinished = true;
          throw new Error(
            t(
              "The host confirmed the stopped request without its run ID. It was kept for recovery; check the host before retrying.",
            ),
          );
        }
        // The host made the session even though the turn was stopped: keep it
        // reachable from this tab unless a newer turn is already creating its own.
        if (command.type === "create" && !preparingTurn.current)
          adoptCreatedSession(
            command,
            receipt.sessionId,
            alive.current && version === bindingGen.version,
          );
        // A create without `firstTurn` carries its message as a follow-up that was never sent.
        // Keep it as an unsent message before the settle deletes it, as every other Stop does.
        if (command.type === "create" && !command.firstTurn) {
          const stoppedMessage = (
            await readDurableRemoteEntry(project.key, machine.environmentId, command.commandId)
          ).entry?.followup;
          const turn = stoppedMessage
            ? refusedCommandTurn(
                command,
                stoppedMessage,
                machine.environmentId,
                optimistic?.turnModel ?? selectedTurnModel(),
              )
            : undefined;
          if (turn && !isAppRequestId(turn.commandId))
            await unsent.saveRefused(
              shell.id,
              { ...turn, refused: true },
              t("The turn was stopped before this message was sent."),
            );
        }
        await settleDurableRemoteCommand(project.key, machine.environmentId, command);
        const handedOff =
          command.type === "create" ? command.firstTurn?.commandId : command.commandId;
        if (handedOff && ownership) {
          ownership.finishJob(`submit:${handedOff}`);
          void ownership.replaceDurable(`submit:${handedOff}`, []).catch(console.warn);
        }
        if (alive.current && version === bindingGen.version) {
          setStarting((current) =>
            current?.commandId === commandMessageId(command, followup) ? undefined : current,
          );
          setUnseenSend((current) =>
            current?.commandId === command.commandId ? undefined : current,
          );
          setPending(
            (
              await readDurableRemoteCommand(
                project.key,
                machine.environmentId,
                bindingGen.session ?? null,
                shell.id,
              )
            ).command,
          );
          if (receipt.turn === "none")
            setRefusal(
              sentTurn?.intent === "orchestrate"
                ? t("The epic was already created before Stop. Cancel it in the chat.")
                : t("The task was already created before Stop."),
            );
          setRefresh((value) => value + 1);
        }
        return receipt;
      }
      if (command.type === "create") {
        const next = (
          await readDurableRemoteEntry(project.key, machine.environmentId, command.commandId)
        ).entry?.followup;
        await settleDurableRemoteCommand(
          project.key,
          machine.environmentId,
          command,
          next && next.type !== "create" ? { ...next, sessionId: receipt.sessionId } : undefined,
          shell.id,
        );
        adoptCreatedSession(command, receipt.sessionId, version === bindingGen.version);
      } else await settleDurableRemoteCommand(project.key, machine.environmentId, command);
      const handedOff =
        command.type === "create" ? command.firstTurn?.commandId : command.commandId;
      if (handedOff && ownership) {
        ownership.finishJob(`submit:${handedOff}`);
        void ownership.replaceDurable(`submit:${handedOff}`, []).catch(console.warn);
      }
      if (!alive.current || version !== bindingGen.version) return receipt;
      if (receipt.runId && optimistic?.onTurnEnded)
        setWatchedTurn({
          sessionId: receipt.sessionId,
          runId: receipt.runId,
          blockId: optimistic.commandId,
          onTurnEnded: (outcome) => reportTurnEnd(optimistic.commandId, outcome),
        });
      if (receipt.runId) {
        setUnseenSend((current) =>
          current?.commandId === command.commandId ? { ...current, runId: receipt.runId } : current,
        );
        if (command.type === "create")
          setStarting((current) =>
            current && optimistic && current.commandId === optimistic.commandId
              ? {
                  ...current,
                  acceptedRun: {
                    sessionId: receipt.sessionId,
                    runId: receipt.runId!,
                    ...remoteIntentAuthority(receipt),
                  },
                }
              : current,
          );
      }
      if (command.type === "draft") {
        // Accepted drafts are actionable before the next snapshot arrives.
        const current = sessionStream.current;
        const created =
          !saved && createdWithRef.current?.sessionId === command.sessionId
            ? createdWithRef.current.configuration
            : undefined;
        const used = created ?? configuration;
        const next: HostSession = {
          ...(current?.session.id === command.sessionId
            ? current
            : {
                projectId: project.projectId,
                revision: 0,
                updatedAt: Date.now(),
              }),
          status: "idle",
          session: {
            ...(current?.session.id === command.sessionId
              ? current.session
              : {
                  ...shell,
                  ...(created ? { providerAccountId: created.providerAccountId ?? undefined } : {}),
                }),
            id: command.sessionId,
            cwd: selectedCwd,
            harness: used.harness,
            model: used.model,
            modelSettings: used.settings,
            runtimeMode: used.mode,
            busy: false,
            blocks: [
              ...(current?.session.id === command.sessionId ? current.session.blocks : []).filter(
                (block) =>
                  (!block.draft || !!block.followUpDelivery) && block.id !== command.commandId,
              ),
              {
                id: command.commandId,
                role: "user",
                text: command.text,
                draft: true,
                ...agentTextMark(command),
                attachments: optimistic?.attachments ?? [],
              },
            ],
          },
        };
        if (current) observeRemoteApprovalSourceExpansion(shell.id, current, next);
        setSnapshot(next);
        setStarting((current) => (current?.commandId === command.commandId ? undefined : current));
      }
      setPending(
        (
          await readDurableRemoteCommand(
            project.key,
            machine.environmentId,
            command.type === "create" ? receipt.sessionId : (sessionId ?? null),
            shell.id,
          )
        ).command,
      );
      setRefresh((value) => value + 1);
      return receipt;
    } catch (reason) {
      const message = String(reason);
      const failureClass = notDispatched ? "not-sent" : classifyCommandFailure(reason);
      if (optimistic && !persisted) optimistic.admitting = undefined;
      const blockedRetry =
        priorPending &&
        requiresDesktopControlReceipts(command) &&
        typeof reason === "object" &&
        reason !== null &&
        "code" in reason &&
        reason.code === "RPC_WS_UNSUPPORTED";
      const stoppedByOwner =
        !priorPending &&
        (command.type === "send" || command.type === "compact" || command.type === "create") &&
        ((generation !== undefined && generation !== submissionGeneration.current) ||
          (persisted
            ? !!(
                await readDurableRemoteEntry(
                  project.key,
                  machine.environmentId,
                  command.commandId,
                ).catch(() => undefined)
              )?.entry?.stopRequested
            : false));
      const cancelledBeforeSend = stoppedByOwner && failureClass === "not-sent";
      const refusedForGood =
        cancelledBeforeSend ||
        (!notDispatched &&
          failureClass === "definitive" &&
          message.includes("Host rejected request:") &&
          !blockedRetry);
      const here = alive.current && version === bindingGen.version;
      let onTurnEnded: OptimisticTurn["onTurnEnded"];
      /** Saves a refused message and only then settles its request. Can be repeated. */
      const settleRefused = async () => {
        if (command.type === "create") refuseFirstRequest(command.firstTurn?.commandId, message);
        const saved = persisted
          ? await readDurableRemoteEntry(project.key, machine.environmentId, command.commandId)
          : undefined;
        const messageId = commandMessageId(command, saved?.entry?.followup);
        onTurnEnded ??= stopWatchingTurn(messageId) ?? optimistic?.onTurnEnded;
        // Nothing for a queued row, which keeps its own text.
        const sent = refusedCommandTurn(
          command,
          saved?.entry?.followup ?? followup,
          machine.environmentId,
          optimistic?.turnModel ?? selectedTurnModel(),
        );
        const own = optimistic && optimistic.commandId === sent?.commandId ? optimistic : undefined;
        // The live message still has its local files.
        const turn = here && !priorPending ? (own ?? sent) : sent;
        const chat = command.type === "create" ? shell.id : command.sessionId;
        const refused =
          turn && !isAppRequestId(turn.commandId)
            ? { ...turn, refused: true, onTurnEnded }
            : undefined;
        const why = cancelledBeforeSend
          ? t("The turn was stopped before this message was sent.")
          : describeRemoteError(reason).message;
        // This rejects when the message isn't saved. Its request then stays in the outbox.
        if (refused) await unsent.saveRefused(chat, refused, why);
        if (refused && own) {
          own.unsent = true;
          own.refused = true;
        }
        if (persisted)
          await settleDurableRemoteCommand(project.key, machine.environmentId, command);
        if (command.type === "create") localStorage.setItem(createRequestKey, newRequestId());
        // Only a request without a live submission: that one keeps or returns its own message.
        if (refused && here && !optimistic && (await unsent.toComposer(shell.id, chat, refused)))
          setRefusal(why);
        return messageId;
      };
      if (!here) {
        // No pane is left to check this request again, so its refusal is recorded now.
        if (refusedForGood)
          await settleRefused().catch((error: unknown) => {
            unsettledRefusals.current.set(command.commandId, settleRefused);
            console.warn("A refused request could not be settled", error);
          });
        return undefined;
      }
      if (
        !persisted &&
        !priorPending &&
        String(reason).includes("Cannot save remote requests.") &&
        !optimistic?.unsent &&
        optimistic?.onSendRejected?.()
      ) {
        optimistic.restoredDraft = true;
        setStarting((current) =>
          current?.commandId === optimistic.commandId ? undefined : current,
        );
        setUnseenSend((current) =>
          current?.commandId === command.commandId ? undefined : current,
        );
      }
      reportRemoteConnection(remotePath(machine.environmentId, project.cwd), "session", reason);
      failedWith(message);
      lastCommandFailure.current = { commandId: command.commandId, kind: failureClass };
      if (refusedForGood) {
        if (command.type === "send" || command.type === "compact")
          setUnseenSend((current) =>
            current?.commandId === command.commandId ? undefined : current,
          );
        let messageId: string;
        try {
          messageId = await settleRefused();
        } catch (settlementError) {
          unsettledRefusals.current.set(command.commandId, settleRefused);
          setError(errorText(settlementError));
          return undefined;
        }
        // Nothing sends it again now. A queued message is still a row, held for the owner instead
        // of being offered in a loop; any other stays on screen as unsent, with Try again.
        const queuedTurn =
          (command.type === "send" || command.type === "compact") && !!command.queued;
        if (queuedTurn && !isLeaseHeld(message)) queue.pause();
        if (optimistic) {
          optimistic.saved = false;
          optimistic.refused = true;
        } else setStarting((current) => (current?.commandId === messageId ? undefined : current));
        try {
          setPending(
            (
              await readDurableRemoteCommand(
                project.key,
                machine.environmentId,
                sessionId ?? null,
                shell.id,
              )
            ).command,
          );
        } catch (storageError) {
          setError(errorText(storageError));
          return undefined;
        }
      }
      // Another computer runs a turn of this conversation: a wait, not an error.
      // The message goes to the queue and is sent when that turn is over.
      if (
        !cancelledBeforeSend &&
        (stopUnfinished || (!isLeaseHeld(message) && !(persisted && failureClass !== "definitive")))
      )
        setError(describeRemoteError(reason).message);
      return undefined;
    } finally {
      // The outbox never took it, so it is not a sent message that the Host still has to show.
      if (!persisted && !recoveredReceipt)
        setUnseenSend((current) =>
          current?.commandId === command.commandId ? undefined : current,
        );
      // Whatever Stop was waiting on this send has been sent (or failed) by now.
      stopHolds.current.get(command.commandId)?.();
      stopHolds.current.delete(command.commandId);
      ownership?.finishJob(
        `submit:${command.type === "create" ? command.firstTurn?.commandId : command.commandId}`,
      );
      if (sendingOwner.current === owner) {
        sendingOwner.current = undefined;
        sendingRef.current = false;
        if (alive.current) setSending(false);
      }
    }
  };

  // A conversation that was only a draft goes with it, as a local one does,
  // and the tab starts over as a new conversation.
  const discardSession = async (id: string) => {
    const version = bindingGen.version;
    bindingGen.beginDiscard(id);
    try {
      // The messages must be saved with the tab before their chat is deleted.
      await unsent.move(id, shell.id);
      // Right before the delete, which also removes the chat's own records.
      const recordsKept = keepRecordsOnDiscard(id, shell.id);
      try {
        await sessionAccessForMachine(machine.id, false, true, machine.environmentId).delete(
          id,
          project.projectId,
          snapshot?.session.id === id ? snapshot.authorityGeneration : undefined,
        );
      } finally {
        recordsKept();
      }
      cachedSessionSnapshots.delete(snapshotKey(machine.id, id));
      // The Host never accepts a deleted session id again, so the tab's next create needs new ones.
      // The tab is bound to the deleted conversation, so no create of its own is in flight.
      forgetDraftCreation(creationIdentityKey);
      // Takes along what was kept meanwhile. The store doesn't clear rows that are still moving.
      void unsent.move(id, shell.id).catch((error: unknown) => console.warn(error));
      // A chat on this computer has its tab's id, so its unsent messages are the tab's.
      if (id === shell.id) discardRemoteQueue(id);
      else forgetRemoteQueue(id);
      if (!alive.current || version !== bindingGen.version) return;
      setSnapshot(undefined);
      rememberRemoteSession(shell.id);
      onSnapshot?.(shell.id, undefined);
    } catch (reason) {
      if (!alive.current || version !== bindingGen.version) return;
      bindingGen.endDiscard();
      setRefresh((value) => value + 1);
      setRemovingDraft(undefined);
      setError(describeRemoteError(reason).message);
    }
  };

  // Not a reset for the REMOTE_TAB_BINDING_CHANGE handler above: `bindingGen.session` is
  // set first, so the binding it then reads is already ours and the optimistic
  // turn, `starting` and the snapshot survive our own bind.
  const openSession = (id: string) => {
    bindingGen.bind(id);
    rememberRemoteSession(shell.id, id);
    copySessionTaskRecords(shell.id, id);
    // The store tries a failed move again, and the pane also shows what is still with the tab.
    void unsent.move(shell.id, id).catch((error: unknown) => console.warn(error));
    setSessionId(id);
  };

  // An older Host refuses unknown fields. A discussion needs its rules, so it waits for an update;
  // a chat that only has a link starts without it.
  const takesAbout = descriptor?.capabilities.includes("sessions.inboxAsk.v1") ?? false;
  /** Why this tab cannot start a discussion. */
  const aboutRefusal = () =>
    !shell.inboxAsk
      ? undefined
      : shell.inboxAsk.fromList
        ? // Only the item's key is known here, so a new chat would have neither item nor rules.
          t("This conversation could not be opened. Try again.")
        : descriptor && !takesAbout
          ? t("Update the Host to preserve this conversation's context before sending.")
          : undefined;
  const createAbout = () => {
    const problem = aboutRefusal();
    if (problem) throw new Error(problem);
    if (!takesAbout) return {};
    // The Host takes only the exact form of a link. One it would refuse must not stop the chat.
    const link = shell.linkedWorkItem && parseGithubWorkItemUrl(shell.linkedWorkItem.url);
    return {
      ...(shell.inboxAsk ? { inboxAsk: shell.inboxAsk } : {}),
      ...(link ? { linkedWorkItem: link } : {}),
    };
  };

  // Binds the host session a create made to this tab. When the tab's binding
  // changed while the create ran (`current` false), the session is still bound if
  // the tab has none and no other tab shows it: skipping would orphan it. Only a
  // tab meanwhile bound to another session, or the session open elsewhere, keeps it.
  const adoptCreatedSession = (
    command: Extract<HostCommand, { type: "create" }>,
    id: string,
    current: boolean,
  ) => {
    if (!current && (remoteSessionFor(shell.id) || remoteShellBoundTo(id, shell.id))) return;
    createdWithRef.current = {
      sessionId: id,
      configuration: {
        harness: command.harness,
        model: command.model,
        settings: command.modelSettings ?? {},
        mode: command.runtimeMode,
        providerAccountId: command.providerAccountId ?? null,
      },
    };
    setCreatedWith(createdWithRef.current);
    openSession(id);
    if (machine.localHost) void refreshLocalHostSessions().catch(() => undefined);
  };

  // Model, effort and permission changes apply directly, as locally. A
  // running turn keeps its settings; the change is sent once it finishes.
  // Helper/delegation changes apply immediately even while a turn runs.
  const applying = useRef(false);
  // The last change the host accepted, until a sync reflects it.
  const applied = useRef<Configuration>(undefined);
  const appliedDelegation = useRef<Configuration>(undefined);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sends pending harness/model configuration updates to the Host when the draft or switch defaults settle.
  useEffect(() => {
    if (!changes || !saved || !hostSession) return;
    if (waitingForSwitchDefaults) {
      if (machineDefaults.kind === "failed")
        setError(describeRemoteError(machineDefaults.reason).message);
      return;
    }
    if (requestedChanges?.switchDefaults) {
      setChanges((current) =>
        current === requestedChanges ? { ...changes, switchDefaults: undefined } : current,
      );
      return;
    }
    const same = (a: Configuration, b: Configuration) =>
      a.harness === b.harness &&
      a.model === b.model &&
      a.mode === b.mode &&
      (a.providerAccountId === undefined || a.providerAccountId === b.providerAccountId) &&
      sameModelSettings(a.settings, b.settings);
    if (same(changes, saved)) {
      applied.current = undefined;
      appliedDelegation.current = undefined;
      setChanges(undefined);
      return;
    }
    const failed = failedConfiguration.current;
    if (
      failed &&
      same(changes, failed.config) &&
      (failed.retryAfterRevision === undefined || snapshot?.revision === failed.retryAfterRevision)
    )
      return;
    if (
      applied.current &&
      same(changes, applied.current) &&
      remoteIntentAuthorityMatches(changes, applied.current)
    )
      return;
    if (!online || pending || applying.current) return;
    if (busy) {
      const delegationKeys = [
        CROSS_SUBAGENTS_KEY,
        CROSS_ADVISOR_KEY,
        CROSS_SUBAGENT_MAX_EFFORT_KEY,
        IMAGE_MODELS_KEY,
      ] as const;
      let hasDelegationChange = false;
      const delegationSettings: Record<string, string> = { ...saved.settings };
      for (const key of delegationKeys) {
        const nextValue = changes.settings[key];
        if (nextValue === saved.settings[key]) continue;
        hasDelegationChange = true;
        if (nextValue === undefined) delete delegationSettings[key];
        else delegationSettings[key] = nextValue;
      }
      if (!hasDelegationChange) return;
      if (
        saved.harness === "claude" &&
        changes.settings[CROSS_ADVISOR_KEY] === "null" &&
        changes.settings.advisor === "off"
      ) {
        delegationSettings.advisor = "off";
      }
      const sentDelegation: Configuration = {
        ...changes,
        harness: saved.harness,
        model: saved.model,
        mode: saved.mode,
        providerAccountId: saved.providerAccountId,
        settings: delegationSettings,
      };
      if (
        appliedDelegation.current &&
        same(sentDelegation, appliedDelegation.current) &&
        remoteIntentAuthorityMatches(sentDelegation, appliedDelegation.current)
      )
        return;
      if (
        failed &&
        same(sentDelegation, failed.config) &&
        (failed.retryAfterRevision === undefined ||
          snapshot?.revision === failed.retryAfterRevision)
      )
        return;
      if (!remoteIntentAuthorityMatches(changes, snapshot)) {
        setError(
          t(
            "This pending request belongs to an earlier session authority. It was kept for recovery; review it before creating a new request.",
          ),
        );
        return;
      }
      applying.current = true;
      void run({
        type: "configure",
        ...remoteIntentAuthority(changes),
        commandId: newRequestId(),
        sessionId: hostSession.id,
        ...(descriptor?.capabilities.includes("sessions.harnessSwitch")
          ? { harness: saved.harness }
          : {}),
        model: saved.model,
        modelSettings: delegationSettings,
        runtimeMode: saved.mode,
      })
        .then((receipt) => {
          if (receipt) {
            failedConfiguration.current = undefined;
            appliedDelegation.current = sentDelegation;
          } else {
            failedConfiguration.current = { config: sentDelegation };
          }
        })
        .finally(() => {
          applying.current = false;
        });
      return;
    }
    if (!remoteIntentAuthorityMatches(changes, snapshot)) {
      setError(
        t(
          "This pending request belongs to an earlier session authority. It was kept for recovery; review it before creating a new request.",
        ),
      );
      return;
    }
    applying.current = true;
    const sent = changes;
    const sentRevision = snapshot?.revision;
    const changesAccount =
      sent.providerAccountId !== undefined &&
      (sent.harness !== saved.harness || sent.providerAccountId !== saved.providerAccountId);
    void run({
      type: "configure",
      ...remoteIntentAuthority(changes),
      commandId: newRequestId(),
      sessionId: hostSession.id,
      ...(descriptor?.capabilities.includes("sessions.harnessSwitch")
        ? { harness: changes.harness }
        : {}),
      model: changes.model,
      modelSettings: changes.settings,
      runtimeMode: changes.mode,
      ...(changesAccount ? { providerAccountId: sent.providerAccountId } : {}),
    })
      .then((receipt) => {
        if (receipt) {
          failedConfiguration.current = undefined;
          applied.current = sent;
          return;
        }
        const reason = lastRunFailure.current ?? "";
        const retryAfterTurn =
          /Wait for the current turn before changing settings|A conversation change is in progress|Wait for the branch switch to finish|LEASE_HELD/i.test(
            reason,
          );
        failedConfiguration.current = {
          config: sent,
          retryAfterRevision: retryAfterTurn ? sentRevision : undefined,
        };
        if (
          !retryAfterTurn &&
          classifyCommandFailure(reason) === "definitive" &&
          reason.includes("Host rejected request:")
        ) {
          setChanges((current) => (current && same(current, sent) ? undefined : current));
        }
      })
      .finally(() => {
        applying.current = false;
      });
  });

  const turnFailure = (turn: OptimisticTurn): string | undefined =>
    lastTurnFailure.current?.messageId === turn.commandId
      ? lastTurnFailure.current.message
      : undefined;
  /** Why a message was not sent: the last refusal, or a Stop that came before it. */
  const unsentReason = (turn: OptimisticTurn, stopped: boolean): string => {
    if (stopped && !turn.refused) return t("The turn was stopped before this message was sent.");
    const failure = turnFailure(turn);
    if (failure) return describeRemoteError(failure).message;
    return sendingRef.current ? t("This conversation is busy. Your message is kept.") : "";
  };
  /**
   * A send ended without a receipt. Only a message that certainly did not go out is kept, with its
   * reason, also after Stop or when the pane has closed. The outbox still owns a saved one.
   */
  const notSent = (turn: OptimisticTurn, chat: string, reason: string) => {
    if (turn.saved || turn.stopped) return;
    setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
    const save = endSave(turn.commandId);
    if (save) void save.keep(reason);
    // It never brings back a row that was taken.
    else if (turn.unsent) unsent.explain(turn, reason);
    // The queue or the composer still has it.
    else if (!turn.queued && !turn.restoredDraft) void unsent.keep(chat, turn, reason);
  };
  /** Returns the text to the composer, or keeps the message. A saved one is locked first. */
  const giveTurnBack = (
    turn: OptimisticTurn,
    chat: string,
    reason: string,
    give: () => boolean,
  ) => {
    if (turn.saved || turn.stopped || turn.restoredDraft) return;
    if (!turn.unsent) {
      if (!give()) notSent(turn, chat, reason);
      return;
    }
    // A saved send ends in `notSent`. Saving the draft proves that the text arrived, but not its
    // files or cards.
    if (savedSends.current.has(turn.commandId) || !turn.refused || !isPlainMessage(turn))
      return notSent(turn, chat, reason);
    void unsent
      .handBack(turn, give, () => flushComposerDraft(shell.id))
      .then((taken) => {
        if (!taken) notSent(turn, chat, reason);
      });
  };
  /** Takes a saved send over from this pane, so that only the caller can end it. */
  const endSave = (commandId: string): SavedSend | undefined => {
    const save = savedSends.current.get(commandId);
    savedSends.current.delete(commandId);
    setWaitingSend((current) => (current?.id === commandId ? undefined : current));
    setOwnSends((ids) => (ids.includes(commandId) ? ids.filter((id) => id !== commandId) : ids));
    return save;
  };
  /**
   * Saves a message before anything waits. Call it in the same step in which the composer lets go
   * of it. A retry is saved already: this takes its lock, so no other window acts on it.
   */
  const beginSave = (turn: OptimisticTurn, retry: boolean): SavedSend | undefined => {
    const save = beginSavedSend({
      environmentId: machine.environmentId,
      chat: sessionId ?? shell.id,
      turn,
      retry,
      composer: {
        put: (text) => returnToComposer(shell.id, text),
        saveDraft: () => flushComposerDraft(shell.id),
      },
    });
    if (!save) return undefined;
    // From here on `savedSend.ts` keeps it, also when saving fails.
    turn.unsent = true;
    savedSends.current.set(turn.commandId, save);
    setOwnSends((ids) => [...ids, turn.commandId]);
    if (!retry) holdDraftWrites(shell.id, save.saved);
    return save;
  };
  /** The save failed, so nothing starts. `savedSend.ts` put the message back or listed it. */
  const saveFailed = (turn: OptimisticTurn, generation: number, problem: string) => {
    endSave(turn.commandId);
    turn.stopped = true;
    setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
    if (generation !== submissionGeneration.current) return;
    preparingRef.current = false;
    preparingTurn.current = undefined;
    setRefusal(problem);
  };
  /** Shows that a saved message waits. Its preparation ends this. */
  const showWaiting = (turn: OptimisticTurn) =>
    setWaitingSend({
      id: turn.commandId,
      name: turn.text || turn.attachments.map((file) => file.name).join(", "),
    });
  /** Ends the waits. False if the message was cancelled meanwhile, so nothing may start. */
  const endWaits = (turn: OptimisticTurn): boolean => {
    if (turn.stopped) return false;
    setWaitingSend((current) => (current?.id === turn.commandId ? undefined : current));
    return savedSends.current.get(turn.commandId)?.start() ?? true;
  };
  /** Only during the waits. Later, the attempt sees the Stop itself, after its upload ends. */
  const cancelWaiting = (turn: OptimisticTurn, reason: string, toComposer: boolean): boolean => {
    const cancelled = savedSends.current.get(turn.commandId)?.cancel(reason, toComposer);
    if (!cancelled) return false;
    // It handles its own failures.
    void cancelled;
    endSave(turn.commandId);
    turn.stopped = true;
    setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
    onlineWaiters.current.forEach((wake) => wake());
    onlineWaiters.current.clear();
    return true;
  };
  const takeBack = () => {
    const turn = preparingTurn.current;
    if (
      !turn ||
      turn.commandId !== waitingSend?.id ||
      !cancelWaiting(turn, t("You took this message back before it was sent."), true)
    )
      return;
    submissionGeneration.current += 1;
    preparingRef.current = false;
    preparingTurn.current = undefined;
  };

  const dispatchTurn = async (
    id: string,
    turn: OptimisticTurn,
    uploaded?: RemoteAttachment[],
    generation = submissionGeneration.current,
  ) => {
    const version = bindingGen.version;
    // Send draft on another author's card sends the Host's copy unchanged: no list, its own files.
    // Otherwise the message box decides, and the draft's files it still has are already there.
    const asSaved = !!turn.draftBlockId && (!!turn.agentText || isAppRequestId(turn.draftBlockId));
    const savedFiles = turn.draftBlockId
      ? hostSession?.blocks.find((block) => block.id === turn.draftBlockId)?.attachments
      : undefined;
    const files = turn.attachments.map((file) =>
      savedFiles?.some(({ id }) => id === file.id)
        ? { ...file, hostEnvironmentId: machine.environmentId }
        : file,
    );
    const refs = asSaved
      ? undefined
      : (uploaded ??
        (await uploadRemoteAttachments(machine.id, files, {
          ownership,
          ownershipSource: `submit:${turn.commandId}`,
          environmentId: machine.environmentId,
          resumable: descriptor?.capabilities.includes("attachments.resume"),
          onProgress: (_id, offset, size) => {
            if (
              alive.current &&
              version === bindingGen.version &&
              generation === submissionGeneration.current
            )
              setUploadProgress({ offset, size });
          },
        })));
    if (
      !alive.current ||
      version !== bindingGen.version ||
      generation !== submissionGeneration.current
    ) {
      ownership?.finishJob(`submit:${turn.commandId}`);
      return undefined;
    }
    setUploadProgress(undefined);
    return run(
      turn.draft
        ? {
            type: "draft",
            ...remoteIntentAuthority(turn),
            commandId: turn.commandId,
            sessionId: id,
            text: turn.text,
            ...agentTextMark(turn),
            attachments: refs,
          }
        : message(
            id,
            turn.text,
            turn.commandId,
            refs,
            turn.intent,
            turn.draftBlockId,
            turn.planBlockId,
            turn.authorityGeneration,
            turn,
            turn,
          ),
      turn,
      undefined,
      undefined,
      generation,
    );
  };

  const startSession = async (
    turn: OptimisticTurn,
    generation: number,
    /** Checked for this send; a later choice in the pane does not change it. */
    target: Configuration,
  ) => {
    const version = bindingGen.version;
    // The host lists the new session before the create receipt binds it to this
    // tab; the intent keeps the rail, openers and tab cleanup from claiming it.
    const createIntent = beginRemoteCreate(
      shell.id,
      project.key,
      machine.environmentId,
      cachedRemoteSessionIds(project.key),
    );
    creating.current = generation;
    try {
      const managedCreation = descriptor?.capabilities.includes("sessions.managedCreation.v1");
      if (!descriptor || (!managedCreation && draftWorkspaceMode === "worktree"))
        throw new Error(t("Update bycoda to create managed sessions on this remote Host."));
      const reservedSessionId = managedCreateId();
      const progressId = newCreationProgressId();
      // The Host creates the primary worktree and one per chosen repository; a retry recovers
      // the same workspace through the idempotency key. An old Host raises the update error.
      const prepared = projectless
        ? undefined
        : await prepareSessionWorkspaceDetailed(
            {
              ...shell,
              id: reservedSessionId,
              cwd: project.key,
              workspaceMode: draftWorkspaceMode,
              worktreeBase: draftWorktreeBase,
              worktreeBaseRemote: draftWorktreeBaseRemote,
              worktreeCwd: selectedCwd !== project.cwd ? selectedCwd : undefined,
              ...creationSnapshot(),
            },
            !!managedCreation,
            {
              progressId,
              onProgressStart: (id) => {
                if (
                  alive.current &&
                  version === bindingGen.version &&
                  generation === submissionGeneration.current
                )
                  setCreationProgressId(id);
              },
            },
          ).finally(() => setCreationProgressId(undefined));
      if (prepared) localStorage.removeItem(creationSnapshotKey);
      const workspace = prepared?.workspace ?? null;
      if (
        !alive.current ||
        version !== bindingGen.version ||
        generation !== submissionGeneration.current
      )
        return notSent(turn, shell.id, unsentReason(turn, true));
      const uploaded = await uploadRemoteAttachments(machine.id, turn.attachments, {
        environmentId: machine.environmentId,
        ownership,
        ownershipSource: `submit:${turn.commandId}`,
        resumable: descriptor?.capabilities.includes("attachments.resume"),
        onProgress: (_id, offset, size) => {
          if (
            alive.current &&
            version === bindingGen.version &&
            generation === submissionGeneration.current
          )
            setUploadProgress({ offset, size });
        },
      });
      if (
        !alive.current ||
        version !== bindingGen.version ||
        generation !== submissionGeneration.current
      )
        return notSent(turn, shell.id, unsentReason(turn, true));
      setUploadProgress(undefined);
      if (workspace) saveSessionExtraWorktrees(shell.id, prepared?.extraWorktrees ?? {});
      const worktreeCwd = workspace?.path ?? selectedCwd;
      const followup: Exclude<HostCommand, { type: "create" }> = turn.draft
        ? {
            type: "draft",
            ...remoteIntentAuthority(turn),
            commandId: turn.commandId,
            sessionId: "",
            text: turn.text,
            ...agentTextMark(turn),
            attachments: uploaded,
          }
        : message(
            "",
            turn.text,
            turn.commandId,
            uploaded,
            turn.intent,
            turn.draftBlockId,
            turn.planBlockId,
            turn.authorityGeneration,
            turn,
            turn,
          );
      const createAccountId = resolveCreateAccountId(target);
      const atomic = descriptor?.capabilities.includes("sessions.createFirstTurn") ?? false;
      const receipt = await run(
        {
          type: "create",
          commandId: createRequestId(reservedSessionId),
          ...(managedCreation || projectless ? { sessionId: reservedSessionId } : {}),
          projectId: project.projectId,
          ...(workspace ? { workspaceId: workspace.id } : {}),
          ...(!projectless && draftWorkspaceMode === "current"
            ? { workspaceMode: "current" as const }
            : {}),
          ...(!projectless && worktreeCwd !== project.cwd ? { worktreeCwd } : {}),
          harness: target.harness,
          ...(createAccountId ? { providerAccountId: createAccountId } : {}),
          model: target.model,
          modelSettings: target.settings,
          runtimeMode: target.mode,
          ...createAbout(),
          ...(atomic
            ? {
                firstTurn: {
                  ...followup,
                  ...firstRequestMark(turn.commandId),
                } as Extract<HostCommand, { type: "send" | "draft" }>,
              }
            : {}),
        },
        turn,
        atomic ? undefined : followup,
        undefined,
        generation,
      );
      const stopped = () => generation !== submissionGeneration.current;
      if (!receipt) return notSent(turn, shell.id, unsentReason(turn, stopped()));
      if (version !== bindingGen.version || stopped()) return;
      if (atomic) return;
      const sent = await run(
        { ...followup, sessionId: receipt.sessionId },
        turn,
        undefined,
        undefined,
        generation,
      );
      if (!sent) notSent(turn, receipt.sessionId, unsentReason(turn, stopped()));
    } catch (reason) {
      notSent(turn, shell.id, describeRemoteError(reason).message);
    } finally {
      // The receipt has bound the session by now, or the create failed with its
      // outbox entry (which keeps the tab pending) still saved.
      endRemoteCreate(shell.id, createIntent);
      ownership?.finishJob(`submit:${turn.commandId}`);
      if (creating.current === generation) creating.current = undefined;
      if (generation === submissionGeneration.current) {
        preparingRef.current = false;
        preparingTurn.current = undefined;
      }
    }
  };
  const startSessionRef = useRef(startSession);
  startSessionRef.current = startSession;

  const message = (
    id: string,
    text: string,
    commandId: string,
    /** Unset: the Host takes the files of the draft it sends. */
    attachments: RemoteAttachment[] | undefined,
    intent: OptimisticTurn["intent"] = "default",
    draftBlockId?: string,
    planBlockId?: string,
    authorityGeneration?: number,
    cards?: MessageCards,
    from?: Pick<OptimisticTurn, "ciContext" | "agentText" | "automatic">,
  ): Extract<HostCommand, { type: "send" | "compact" }> =>
    text.trim().toLowerCase() === "/compact" &&
    !attachments?.length &&
    !draftBlockId &&
    !hasMessageCards(cards) &&
    !from?.agentText &&
    intent === "default"
      ? {
          type: "compact",
          ...remoteIntentAuthority({ authorityGeneration }),
          commandId,
          sessionId: id,
          resumeAtReset: loadResumeAtReset(),
        }
      : {
          type: "send",
          ...remoteIntentAuthority({ authorityGeneration }),
          commandId,
          sessionId: id,
          resumeAtReset: loadResumeAtReset(),
          text,
          ...(shell.pendingContextReplay &&
          shell.pendingContextReplay !== consumedContextReplay.current
            ? { contextReplay: shell.pendingContextReplay }
            : {}),
          ...(attachments ? { attachments } : {}),
          intent,
          ...(draftBlockId ? { draftBlockId } : {}),
          ...(planBlockId ? { planBlockId } : {}),
          ...messageCards(cards),
          ...(from?.ciContext ? { ciContext: from.ciContext } : {}),
          ...agentTextMark(from),
          ...(from?.automatic && descriptor?.capabilities.includes("sessions.automaticSend.v1")
            ? { automatic: true as const }
            : {}),
          // An older Host rejects unknown fields, so only a Host that advertises it gets the list.
          ...(descriptor?.capabilities.includes(HOST_ADDITIONAL_DIRS_CAPABILITY)
            ? {
                additionalDirs: remoteSessionAdditionalDirs(shell.id, project.key),
              }
            : {}),
        };

  // The desktop that owns this conversation is running a turn (`LEASE_HELD`):
  // the message waits in the shared queue, never paused, and goes out afterwards.
  // A row that came from the queue is still there; a new one is added.
  const leaseRetries = useRef(0);
  const leaseTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The queue does not offer its head again before this time (a refused `LEASE_HELD`). */
  const leaseWait = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the queue lease-retry timer on unmount.
  useEffect(() => () => clearTimeout(leaseTimer.current), []);
  // The turn the other computer runs shows in the snapshot as running; when that
  // changes, the queue looks again at once instead of waiting out the delay.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resets lease backoff timer when the Host run state changes.
  useEffect(() => {
    leaseWait.current = 0;
    leaseRetries.current = 0;
    clearTimeout(leaseTimer.current);
  }, [busy]);
  // The snapshot normally shows that turn as running and the queue waits for it
  // to end. If it has not yet, look again, each wait longer up to a cap; the
  // queue keeps that pace instead of giving up and sitting there.
  const retryAfterLease = () => {
    const delay = leaseRetryDelay(leaseRetries.current++);
    leaseWait.current = Date.now() + delay;
    clearTimeout(leaseTimer.current);
    leaseTimer.current = setTimeout(() => {
      if (alive.current) retryDrain();
    }, delay);
  };
  const queueForLease = (turn: OptimisticTurn): boolean => {
    if (turn.queued) return true;
    // A queued row cannot carry CI evidence or a second opinion, report its end, or say that an AI
    // wrote its text, so that message stays on screen with Try again. So does any message when
    // the queue is only in memory, which cannot confirm a save.
    if (
      !sharedQueueEnabled ||
      turn.onTurnEnded ||
      turn.draft ||
      turn.draftBlockId ||
      turn.planBlockId ||
      turn.ciContext ||
      !cardsCanQueue(turn) ||
      turn.agentText ||
      !queue.loaded
    )
      return false;
    const id = crypto.randomUUID();
    sendNowRows.current.add(id);
    return (
      queue.enqueue({
        ...remoteIntentAuthority(turn),
        id,
        text: turn.text,
        attachments: turn.attachments,
        intent: turn.intent,
        ...messageCards(turn),
        modelTarget: {
          harness: configuration.harness,
          model: configuration.model,
          modelSettings: { ...configuration.settings },
          ...(canSelectProviderAccount && supportsProviderAccounts(configuration.harness)
            ? {
                providerAccountId:
                  selectedProviderAccountId ??
                  resolveCreateAccountId(configuration) ??
                  DEFAULT_PROVIDER_ACCOUNT_ID,
              }
            : {}),
        },
      }) !== false
    );
  };
  /** The row stays locked until the Host has saved the queue. The message is added only once. */
  const moveToQueue = (turn: OptimisticTurn) =>
    unsent.handBack(
      turn,
      () => queueForLease(turn),
      async () => {
        // This waits for the save that `enqueue` started. It never adds the message again.
        await queue.retryRead();
        const failure = queue.currentError();
        if (failure) throw new Error(failure);
      },
    );

  /** The chat as it would start with this configuration, which is what budgets match on. */
  const draftSession = (target: Configuration): Session => ({
    ...shell,
    cwd: selectedCwd,
    harness: target.harness,
    model: target.model,
    modelSettings: target.settings,
    runtimeMode: target.mode,
    providerAccountId: target.providerAccountId ?? undefined,
  });
  const budgetTarget = (): Session => hostSession ?? draftSession(draft);
  const budgetTargetRef = useRef(budgetTarget);
  budgetTargetRef.current = budgetTarget;
  const draftSessionRef = useRef(draftSession);
  draftSessionRef.current = draftSession;
  /** Settles what a new chat starts with: its account, then the budgets for exactly that. */
  const checkDraft = (budgets: boolean, isCurrent: () => boolean) =>
    checkFirstSend({
      draft: draftGate,
      session: (target) => draftSessionRef.current(target),
      budgets,
      isCurrent,
    });

  const hasSideThreads = !!descriptor?.capabilities.includes(SIDE_THREADS_CAPABILITY);
  const sideQuestions = useSideQuestions({
    environmentId: machine.environmentId,
    sessionId: hostSession?.id ?? "",
    enabled: hasSideThreads && online && !pageCacheOnly,
    request: ownerRequest,
    budgetBlock: async () => {
      const target = budgetTarget();
      const matching = blockingUsageBudgets(target);
      if (!matching.length) return undefined;
      const verdict = await gateSendBudget({
        target,
        matching,
        current: () => budgetTargetRef.current(),
        isCurrent: () => true,
      });
      return verdict.kind === "blocked" ? verdict.reason : undefined;
    },
    notify: setRefusal,
  });

  /** Attaches the cards of a message that went back to the composer, so it can be sent again. */
  const returnCards = (cards: MessageCards) => {
    if (!hasMessageCards(cards)) return;
    setSessions((sessions) =>
      sessions.map((session) =>
        session.id === shell.id ? withReturnedCards(session, cards) : session,
      ),
    );
  };
  /** A Stop, a newer send or a closed pane ended this send before anything went out. */
  const keepStale = (
    turn: OptimisticTurn,
    onAcceptance?: (accepted: boolean) => void,
    chat = sessionId ?? shell.id,
  ) => {
    // A draft holds only text and files. A message with cards stays unsent with them.
    const keptAsDraft =
      !alive.current &&
      !turn.unsent &&
      !turn.stopped &&
      !turn.queued &&
      !turn.ciContext &&
      !turn.agentText &&
      !hasMessageCards(turn) &&
      keepUnsentAsDraft(shell.id, turn);
    if (!keptAsDraft) notSent(turn, chat, unsentReason(turn, true));
    onAcceptance?.(false);
  };
  /** Nothing went out: the text goes back, or the message is kept with the reason. */
  const rejectSend = (
    turn: OptimisticTurn,
    reason: string,
    onAcceptance?: (accepted: boolean) => void,
  ) => {
    onAcceptance?.(false);
    // A Stop or Take back kept it already. A newer send may be preparing now.
    if (turn.stopped) return;
    preparingRef.current = false;
    preparingTurn.current = undefined;
    setRefusal(reason);
    if (turn.queued) queue.pause();
    // Its sender's callback is never used: that could offer a second way to send the message.
    const save = endSave(turn.commandId);
    if (save) {
      setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
      void save.giveBack(reason);
      return;
    }
    if (turn.onSendRejected?.())
      setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
    else notSent(turn, sessionId ?? shell.id, reason);
  };
  const startChecked = (
    result: FirstSendCheck,
    turn: OptimisticTurn,
    generation: number,
    /** Waits for the connection if it was lost during the check. */
    reconnect: boolean,
    onAcceptance?: (accepted: boolean) => void,
  ) => {
    if (result.kind === "stale") return keepStale(turn, onAcceptance);
    if (result.kind === "refused") return rejectSend(turn, result.reason, onAcceptance);
    if (result.warning) setRefusal(result.warning);
    // After the wait, `launch` checks the target again.
    if (reconnect && !canCheckDraft)
      return void sendWhenConnected(
        turn,
        { onSendRejected: turn.onSendRejected },
        generation,
        true,
      );
    if (!endWaits(turn)) return;
    const target = result.configuration;
    turn.turnModel = selectedTurnModel(target);
    // The owner's newer choice is the one that is asked. Nothing else may change the target.
    if (turn.secondOpinion && draftTarget(shell.id)?.chosen === "owner")
      turn.secondOpinion = { ...turn.secondOpinion, to: target.harness, model: target.model };
    const { turnModel, secondOpinion } = turn;
    setStarting((current) =>
      current?.commandId === turn.commandId ? { ...current, turnModel, secondOpinion } : current,
    );
    void startSessionRef.current(turn, generation, target);
  };
  const startCheckedRef = useRef(startChecked);
  startCheckedRef.current = startChecked;

  // Starts a turn whose optimistic bubble is already in `starting`. Gives up,
  // clearing it, when the session cannot take a message now. A new chat first
  // settles its account and budgets, at once when nothing has to be read.
  const launch = (
    turn: OptimisticTurn,
    generation = submissionGeneration.current,
    onAcceptance?: (accepted: boolean) => void,
    reconnect = true,
  ): boolean => {
    if (generation !== submissionGeneration.current) return false;
    if (!hostSession) {
      if (sessionId || !draft.model) {
        preparingRef.current = false;
        setStarting(undefined);
        return false;
      }
      const version = bindingGen.version;
      const checked = checkDraft(
        !turn.draft,
        () =>
          alive.current &&
          version === bindingGen.version &&
          generation === submissionGeneration.current,
      );
      if (checked instanceof Promise)
        void checked
          .then((result) =>
            startCheckedRef.current(result, turn, generation, reconnect, onAcceptance),
          )
          .catch((reason: unknown) =>
            rejectSend(turn, describeRemoteError(reason).message, onAcceptance),
          );
      else startChecked(checked, turn, generation, false, onAcceptance);
      return true;
    }
    if (changes || hostSession.busy || pending || sendingRef.current) {
      preparingRef.current = false;
      setStarting(undefined);
      return false;
    }
    const version = bindingGen.version;
    if (!endWaits(turn)) return true;
    void dispatchTurn(hostSession.id, turn, undefined, generation)
      .then(async (receipt) => {
        onAcceptance?.(!!receipt);
        if (receipt) {
          leaseRetries.current = 0;
          leaseWait.current = 0;
        }
        const isCurrent = () =>
          alive.current &&
          version === bindingGen.version &&
          generation === submissionGeneration.current;
        if (
          isCurrent() &&
          !receipt &&
          !turn.saved &&
          isLeaseHeld(turnFailure(turn)) &&
          (turn.queued ? queueForLease(turn) : turn.unsent && (await moveToQueue(turn)))
        ) {
          // The queue has it, also when something newer owns the pane by now.
          if (!isCurrent()) return;
          setStarting(undefined);
          retryAfterLease();
        } else if (!receipt)
          notSent(
            turn,
            hostSession.id,
            unsentReason(turn, generation !== submissionGeneration.current),
          );
      })
      .catch((reason) => {
        onAcceptance?.(false);
        notSent(turn, hostSession.id, describeRemoteError(reason).message);
      })
      .finally(() => {
        if (generation === submissionGeneration.current) {
          preparingRef.current = false;
          preparingTurn.current = undefined;
        }
      });
    return true;
  };
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  // A new chat can still have a cached descriptor after the machine goes offline.
  const canCheckDraft = online && !blocksSending(connection.status);
  const canCheckDraftRef = useRef(canCheckDraft);
  canCheckDraftRef.current = canCheckDraft;
  const onlineWaiters = useRef(new Set<() => void>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Wakes async operations waiting for the Host connection to come back online.
  useEffect(() => {
    if (!canCheckDraft) return;
    onlineWaiters.current.forEach((wake) => wake());
    onlineWaiters.current.clear();
  }, [canCheckDraft]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- ends the wait of a send when its pane closes, so its message is kept
  useEffect(() => () => onlineWaiters.current.forEach((wake) => wake()), []);
  // Send while the machine is out of reach. The message is saved to the outbox at
  // once; the pending check below sends it when the machine answers again, so it
  // never waits here for a timeout. Only a refused start (nothing saved) goes back
  // to the composer or stays as a failed message with Try again.
  const sendWhenConnected = async (
    turn: OptimisticTurn,
    options?: ComposerTurnOptions,
    generation = submissionGeneration.current,
    recheckDraft = false,
  ) => {
    const version = bindingGen.version;
    // A conversation whose machine descriptor or snapshot is not loaded yet cannot
    // start a turn. That waits for the poll to reach the machine, with no time limit.
    const viewReady = !!descriptor && (!sessionId || !!hostSession);
    const outcome = await sendAfterReconnect({
      status: connection.status,
      reconnect: () => connection.reconnect(),
      wake: () => wake.current(),
      ready: () =>
        (recheckDraft ? canCheckDraftRef.current : viewReady && canCheckDraftRef.current)
          ? true
          : new Promise<boolean>((resolve) => {
              onlineWaiters.current.add(() => resolve(true));
            }),
      send: () =>
        alive.current &&
        version === bindingGen.version &&
        generation === submissionGeneration.current &&
        machineReadableRef.current &&
        !blocksSending(connectionStatusRef.current) &&
        // Here a lost connection must not start another wait for it.
        launchRef.current(turn, generation, undefined, false),
    });
    if (outcome.sent) return;
    const chat = sessionId ?? shell.id;
    if (
      !alive.current ||
      version !== bindingGen.version ||
      generation !== submissionGeneration.current
    )
      return notSent(turn, chat, unsentReason(turn, true));
    if (savedSends.current.has(turn.commandId))
      return rejectSend(turn, t("The host is not connected."));
    preparingRef.current = false;
    preparingTurn.current = undefined;
    if (turn.stopped) return;
    // The connection banner already says why a reconnect failed.
    if (options?.onSendRejected?.())
      setStarting((current) => (current?.commandId === turn.commandId ? undefined : current));
    else notSent(turn, chat, "");
  };
  const sendWhenConnectedRef = useRef(sendWhenConnected);
  sendWhenConnectedRef.current = sendWhenConnected;

  // `!commands` this window sent; the agent carries on once each one finishes.
  const shellFollowUps = useRef(new Map<string, { authorityGeneration?: number }>());
  const dispatchShell = (
    id: string,
    command: string,
    authorityGeneration?: number,
    optimistic?: OptimisticTurn,
    generation?: number,
  ) => {
    const version = bindingGen.version;
    const commandId = optimistic?.commandId ?? newRequestId();
    /** It did not run. From the composer, Send can run it; nothing else may. */
    const returnCommand = (reason: string) => {
      if (optimistic)
        giveTurnBack(
          optimistic,
          id,
          reason,
          () => alive.current && version === bindingGen.version && !!optimistic.onSendRejected?.(),
        );
    };
    return run(
      {
        type: "shell",
        ...remoteIntentAuthority({ authorityGeneration }),
        commandId,
        sessionId: id,
        line: command,
      },
      optimistic,
      undefined,
      undefined,
      generation,
    ).then(
      (receipt) => {
        if (!receipt) {
          const stopped = generation !== undefined && generation !== submissionGeneration.current;
          if (optimistic) returnCommand(unsentReason(optimistic, stopped));
          return;
        }
        shellFollowUps.current.set(commandId, remoteIntentAuthority({ authorityGeneration }));
        if (alive.current) setRefresh((value) => value + 1);
      },
      (reason: unknown) => {
        returnCommand(describeRemoteError(reason).message);
        throw reason;
      },
    );
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cleans up finished shell follow-up authorities once their Host shell blocks stop running.
  useEffect(() => {
    for (const [id, authority] of Array.from(shellFollowUps.current)) {
      const block = hostSession?.blocks.find((entry) => entry.id === id);
      if (!block?.shell || block.shell.running) continue;
      shellFollowUps.current.delete(id);
      if (!remoteIntentAuthorityMatches(authority, snapshot)) {
        setError(
          t(
            "This queued request belongs to an earlier session authority. Review it and create a new message to continue.",
          ),
        );
        continue;
      }
      submit(SHELL_FOLLOW_UP_PROMPT);
    }
  }, [hostSession, snapshot?.authorityGeneration]);

  /** Runs a `!command` on the host. It is not a turn: nothing is queued or
   * retried, and a refused one stays in the composer. */
  const runShell = (command: string, options?: ComposerTurnOptions): boolean => {
    if (connectionRefusal) {
      setError(connectionRefusal);
      return false;
    }
    if (!descriptor) {
      setError(t("This project’s machine isn’t connected yet."));
      return false;
    }
    if (!descriptor.capabilities.includes(SESSION_SHELL)) {
      setError(
        t(
          "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
        ),
      );
      return false;
    }
    if (sendingRef.current || preparingRef.current) return false;
    const version = bindingGen.version;
    const optimistic = optimisticTurn(`!${command}`, [], "default", false);
    // As unsent it only goes back to the message box. Try again never runs it or sends its text.
    optimistic.command = true;
    optimistic.onSendRejected = options?.onSendRejected;
    const failed = (reason: unknown) => {
      if (alive.current && version === bindingGen.version) {
        reportRemoteConnection(remotePath(machine.environmentId, project.cwd), "session", reason);
        setError(describeRemoteError(reason).message);
      }
    };
    setError("");
    if (hostSession) {
      void dispatchShell(hostSession.id, command, snapshot?.authorityGeneration, optimistic).catch(
        failed,
      );
      return true;
    }
    // A new conversation: the command needs a session to run in.
    if (sessionId || !draft.model || projectless) return false;
    const aboutProblem = aboutRefusal();
    if (aboutProblem) {
      setError(aboutProblem);
      return false;
    }
    const managedCreation = descriptor.capabilities.includes("sessions.managedCreation.v1");
    if (!managedCreation && draftWorkspaceMode === "worktree") {
      setError(t("Update bycoda to create managed sessions on this remote Host."));
      return false;
    }
    // The create below does not contain the command, so this copy stays until the request that
    // runs it is in the outbox. `openSession` moves it to the new chat.
    const save = beginSave(optimistic, false);
    if (!save) return false;
    preparingRef.current = true;
    preparingTurn.current = optimistic;
    const generation = submissionGeneration.current;
    const isCurrent = () =>
      alive.current &&
      version === bindingGen.version &&
      generation === submissionGeneration.current;
    /** The command did not run. It stays listed, with its way back to the message box. */
    const keepCommand = (reason = unsentReason(optimistic, true)) =>
      notSent(optimistic, shell.id, reason);
    void (async () => {
      const problem = await save.saved;
      if (problem !== undefined) {
        saveFailed(optimistic, generation, problem);
        return undefined;
      }
      if (!isCurrent()) {
        keepCommand();
        return undefined;
      }
      showWaiting(optimistic);
      const checked = await checkDraft(false, isCurrent);
      if (checked.kind === "stale") {
        keepCommand();
        return undefined;
      }
      if (checked.kind === "refused") {
        rejectSend(optimistic, checked.reason);
        return undefined;
      }
      if (!endWaits(optimistic)) return undefined;
      const target = checked.configuration;
      creating.current = generation;
      const reservedSessionId = managedCreateId();
      const progressId = newCreationProgressId();
      const prepared = await prepareSessionWorkspaceDetailed(
        {
          ...shell,
          id: reservedSessionId,
          cwd: project.key,
          workspaceMode: draftWorkspaceMode,
          worktreeBase: draftWorktreeBase,
          worktreeBaseRemote: draftWorktreeBaseRemote,
          worktreeCwd: selectedCwd !== project.cwd ? selectedCwd : undefined,
          ...creationSnapshot(),
        },
        !!managedCreation,
        {
          progressId,
          onProgressStart: (id) => {
            if (isCurrent()) setCreationProgressId(id);
          },
        },
      ).finally(() => setCreationProgressId(undefined));
      localStorage.removeItem(creationSnapshotKey);
      const workspace = prepared.workspace;
      if (!isCurrent()) {
        keepCommand();
        return undefined;
      }
      if (workspace) saveSessionExtraWorktrees(shell.id, prepared.extraWorktrees);
      const cwd = workspace?.path ?? selectedCwd;
      const createAccountId = resolveCreateAccountId(target);
      const receipt = await run(
        {
          type: "create",
          commandId: createRequestId(reservedSessionId),
          ...(managedCreation ? { sessionId: reservedSessionId } : {}),
          projectId: project.projectId,
          ...(workspace ? { workspaceId: workspace.id } : {}),
          ...(draftWorkspaceMode === "current" ? { workspaceMode: "current" as const } : {}),
          ...(cwd !== project.cwd ? { worktreeCwd: cwd } : {}),
          harness: target.harness,
          ...(createAccountId ? { providerAccountId: createAccountId } : {}),
          model: target.model,
          modelSettings: target.settings,
          runtimeMode: target.mode,
          ...createAbout(),
        },
        undefined,
        undefined,
        undefined,
        generation,
      );
      // After a Stop or a closed pane, the chat may exist, but its command never runs.
      if (!isCurrent()) {
        keepCommand();
        return undefined;
      }
      if (!receipt) {
        const failure = lastRunFailure.current;
        keepCommand(failure ? describeRemoteError(failure).message : "");
        return undefined;
      }
      return receipt;
    })()
      .catch((reason) => {
        failed(reason);
        keepCommand(describeRemoteError(reason).message);
        return undefined;
      })
      .then((receipt) =>
        receipt
          ? dispatchShell(
              receipt.sessionId,
              command,
              receipt.authorityGeneration,
              optimistic,
              generation,
            )
          : undefined,
      )
      .catch(failed)
      .finally(() => {
        if (creating.current === generation) creating.current = undefined;
        // After a Stop, a newer send may already be preparing.
        if (generation === submissionGeneration.current) {
          preparingRef.current = false;
          preparingTurn.current = undefined;
        }
      });
    return true;
  };

  const sessionContext = (request: SessionContextRequest) =>
    requestSessionContext(request, {
      descriptor,
      snapshot: pageCacheOnly ? undefined : sessionStream.current,
      capability: contextCapability(request.mode),
      request: ownerRequest,
    });
  const branch = (turn: readonly Block[]) =>
    createBranchAttempt(turn, {
      descriptor,
      snapshot: pageCacheOnly ? undefined : sessionStream.current,
      machine,
      request: ownerRequest,
    });
  const subagentMessage = (message: SubagentMessageRequest) =>
    sendSubagentMessage(message, {
      descriptor,
      snapshot: pageCacheOnly ? undefined : sessionStream.current,
      request: ownerRequest,
    });

  // Every refusal keeps the composer's text and says why, so Send is never silent.
  const refused = (reason: string): false => {
    setRefusal(reason);
    return false;
  };
  const { runAppCommand, retryKeptTask, taskNotice, dismissTaskNotice } = useAppCommands({
    session: {
      ...shell,
      id: sessionId ?? shell.id,
      harness: configuration.harness,
      model: configuration.model,
      modelSettings: configuration.settings,
      runtimeMode: configuration.mode,
      providerAccountId: selectedProviderAccountId,
    },
    shellId: shell.id,
    alive,
    refuse: refused,
  });
  const cardSlotsFree = useStableCallback((cards: MessageCards) => canReturnCards(shell, cards));
  const submit = (
    text: string,
    attachments: Attachment[] = [],
    requested?: AgentTextOptions,
    asDraft = false,
    planBlockId?: string,
    queuedId?: string,
    onAcceptance?: (accepted: boolean) => void,
  ): boolean => {
    // A card cannot go out with a draft: that is another message, and the draft stays.
    const submitted =
      requested?.draftBlockId && hasMessageCards(messageCards(requested))
        ? { ...requested, draftBlockId: undefined }
        : requested;
    const refuse = (reason: string): false => {
      submitted?.onRefused?.(reason);
      return refused(reason);
    };
    const agentText =
      !!submitted?.agentText ||
      sendsAgentDraft(
        submitted?.draftBlockId
          ? hostSession?.blocks.find((block) => block.id === submitted.draftBlockId)
          : undefined,
        text,
      );
    const agentRefusal = agentText
      ? agentTextRefusal(text, {
          capabilities: descriptor?.capabilities,
          busy: busy || sending || preparingRef.current || !!pending,
        })
      : undefined;
    if (agentRefusal) return refuse(agentRefusal);
    // An unsent message keeps its id, so it never becomes a command or a queued row.
    const unsentId = submitted?.unsentId;
    const queuedRow = queuedId
      ? queue.current().messages.find((row) => row.id === queuedId)
      : undefined;
    const cards = queuedId
      ? messageCards(queuedRow)
      : submittedCards(submitted, { asDraft, planBlockId });
    const hasCards = hasMessageCards(cards);
    const options: AgentTextOptions | undefined = agentText
      ? {
          ...submitted,
          // A composer would make the text the owner's, so it stays on screen with Try again.
          // Only a sender that set the mark itself hears of it (Retry frees its button).
          onSendRejected:
            submitted?.agentText && submitted.onSendRejected
              ? () => {
                  submitted.onSendRejected?.();
                  return false;
                }
              : undefined,
        }
      : hasCards && !queuedId && submitted?.onSendRejected
        ? {
            ...submitted,
            onSendRejected: () => {
              // The message stays unsent with its card; a newer card keeps the slot.
              if (!cardSlotsFree(cards)) return false;
              const restored = !!submitted.onSendRejected?.();
              if (restored) returnCards(cards);
              return restored;
            },
          }
        : submitted;
    // Any other intent would silently become a normal turn.
    if (!asDraft && options?.intent === "orchestrate")
      return refuse(t("Orchestrator is off. Edit or remove this message."));
    if (!asDraft && !planBlockId && !queuedId && !agentText && !unsentId) {
      const handled = runAppCommand(text, attachments, options);
      if (handled !== undefined) {
        // An earlier refusal no longer says what happened to this message.
        if (handled) setRefusal("");
        return handled;
      }
    }
    if (
      projectless &&
      descriptor &&
      !descriptor.capabilities.includes(PROJECTLESS_SESSIONS_CAPABILITY)
    )
      return refuse(
        t("This host cannot start sessions without a project. Update it and try again."),
      );
    if (hasForeignMachineAttachment(attachments, machine.environmentId))
      return refuse(
        t("This file belongs to another machine. Remove it or switch back before sending."),
      );
    const aboutProblem = sessionId ? undefined : aboutRefusal();
    if (aboutProblem) return refuse(aboutProblem);
    if (
      descriptor &&
      ((!asDraft &&
        shell.pendingContextReplay &&
        shell.pendingContextReplay !== consumedContextReplay.current &&
        !descriptor.capabilities.includes("sessions.contextReplay.v1")) ||
        !hostTakesCards(descriptor, cards) ||
        (options?.ciContext && !descriptor.capabilities.includes("sessions.ciContext.v1")))
    )
      return refuse(t("Update the Host to preserve this conversation's context before sending."));
    if (rewindOwner.current) return refuse(t("A rewind is in progress. Your message is kept."));
    // Repeated Send must keep its draft while the preceding send is preparing
    // or awaiting acknowledgement. Explicit Queue remains available.
    if (
      (preparingRef.current || sendingRef.current || pending) &&
      options?.followUpBehavior !== "queue"
    )
      return refuse(t("The previous message is still being sent. Your message is kept."));
    // CI evidence, a second opinion and a message that reports its end start their own turn: they
    // never join a running one or wait in the queue.
    if (
      (options?.ciContext || options?.onTurnEnded || !cardsCanQueue(cards)) &&
      (busy || sending || preparingRef.current || pending)
    )
      return refuse(t("This conversation is busy. Your message is kept."));
    if (remoteDeleted)
      return refuse(t("This conversation was deleted on the machine. Your message is kept."));
    if (pageCacheOnly)
      return refuse(
        t("The latest messages have not loaded from the machine yet. Your message is kept."),
      );
    if (connectionRefusal) return refuse(connectionRefusal);
    if (sessionStream.current?.historyLoading)
      return refuse(t("This conversation is still loading. Send again in a moment."));
    if (queue.error)
      return refuse(
        t("Queued messages could not be read, so sending is held. Your message is kept."),
      );
    if (queuedId && !queuedRow) return refuse(t("This queued message is no longer available."));
    const authority = remoteIntentAuthority(
      queuedId ? queuedRow : hostSession ? snapshot : undefined,
    );
    if (queuedRow && !remoteIntentAuthorityMatches(queuedRow, snapshot)) {
      const reason = t(
        "This queued request belongs to an earlier session authority. Review it and create a new message to continue.",
      );
      submitted?.onRefused?.(reason);
      setError(reason);
      queue.pause();
      return false;
    }
    const hostDraft = options?.draftBlockId
      ? hostSession?.blocks.find((block) => block.id === options.draftBlockId)
      : undefined;
    // A host-accepted follow-up is already owned by its delivery chain. Until
    // it settles, sending its draft action must not queue a second copy.
    if (
      hostDraft?.followUpDelivery &&
      (hostDraft.followUpDelivery === "pending" || busy || pending || !online)
    )
      return refuse(t("This follow-up is already being delivered. Your message is kept."));
    setRefusal("");
    beginSessionPerformanceTrace(shell.id);
    // Only the composer knows that the owner typed a command. A quote, a card, a plan, a retry or
    // a saved message can also start with "!", and that text must never run.
    const shellCommand =
      !options?.shell ||
      asDraft ||
      agentText ||
      queuedId ||
      attachments.length ||
      options.draftBlockId ||
      planBlockId ||
      unsentId
        ? undefined
        : parseShellCommand(text);
    if (shellCommand) return runShell(shellCommand, options);
    // Resolve references after command detection, including on retry of an old unsent turn.
    if (attachments.length && isLocalSyncMachine(machine)) {
      ({ text, attachments } = localPathReferences(text, attachments, MAX_EMBED_BYTES));
    }
    if (attachments.some(isAttachmentFolder))
      return refuse(
        t("This file belongs to another machine. Remove it or switch back before sending."),
      );
    // A choice made during the turn (`changes`) waits for the next one. A steer joins the running
    // turn on that turn's own settings, so a waiting choice never turns Steer off.
    if (
      busy &&
      remoteCanSteer &&
      queue.loaded &&
      online &&
      !sending &&
      !pending &&
      !preparingRef.current &&
      !asDraft &&
      !options?.draftBlockId &&
      !planBlockId &&
      // A running turn cannot take a card: the message waits in the queue below.
      !hasCards &&
      (!options?.intent || options.intent === "default") &&
      !consumeOperatorCommand(text).matched &&
      options?.followUpBehavior !== "queue" &&
      hostSession &&
      snapshot?.runId &&
      (text.trim() || attachments.length)
    ) {
      const generation = followUpGeneration.current;
      const submission = submissionGeneration.current;
      const version = bindingGen.version;
      const targetSessionId = hostSession.id;
      const runId = snapshot.runId;
      // The Host stores an accepted steer as a queue row, so a new one must fit in the queue.
      if (
        !queuedId &&
        !canEnqueueRemoteMessage(queue.current(), { ...authority, id: "steer", text, attachments })
      ) {
        const reason = t(
          "Remote queue is full. Send or remove queued messages before adding more.",
        );
        submitted?.onRefused?.(reason);
        setError(reason);
        return false;
      }
      // The composer let go of the text. Only a Host refusal (or a stale pane) gives it back: the
      // text returns to an empty composer, otherwise it stays on screen with "Try again". A message
      // the Host accepted is never handed back; it is a queue row from then on.
      const turn = {
        ...optimisticTurn(text, attachments, "default"),
        ...(unsentId ? { commandId: unsentId } : {}),
        ...(agentText ? { agentText: true as const } : {}),
        authorityGeneration: authority.authorityGeneration,
      };
      const save = unsentId ? beginSave(turn, true) : undefined;
      if (unsentId && !save)
        return refuse(t("This message is already being sent. Wait until that is finished."));
      const giveBack = (reason: string) => {
        // A queued row that was not steered is still queued: there is nothing to give back.
        // One in the outbox may have been sent: it stays there and is looked up under its id.
        if (queuedId) return;
        giveTurnBack(
          turn,
          targetSessionId,
          reason,
          () => alive.current && version === bindingGen.version && !!options?.onSendRejected?.(),
        );
      };
      preparingRef.current = true;
      setFollowUpPreparing(true);
      if (!queuedId) setSteering({ ...turn, sessionId: targetSessionId });
      void (async () => {
        const { commandId } = turn;
        let accepted = false;
        try {
          const problem = await save?.saved;
          if (problem !== undefined) {
            endSave(commandId);
            turn.stopped = true;
            if (alive.current && version === bindingGen.version) setRefusal(problem);
            return;
          }
          if (!endWaits(turn)) return;
          const files = await uploadRemoteAttachments(machine.id, attachments, {
            ownership,
            ownershipSource: `submit:${commandId}`,
            environmentId: machine.environmentId,
            resumable: descriptor?.capabilities.includes("attachments.resume"),
            onProgress: (_id, offset, size) => {
              if (
                alive.current &&
                version === bindingGen.version &&
                generation === followUpGeneration.current
              )
                setUploadProgress({ offset, size });
            },
          });
          if (
            !alive.current ||
            version !== bindingGen.version ||
            generation !== followUpGeneration.current
          ) {
            giveBack(unsentReason(turn, true));
            return;
          }
          const receipt = await run(
            {
              type: "steer",
              ...authority,
              commandId,
              sessionId: targetSessionId,
              runId,
              text,
              attachments: files,
              ...(queuedId ? { queued: queue.dispatch(queuedId) } : {}),
            },
            turn,
          );
          accepted = !!receipt;
          // The Host now holds the message as a queue row. Read the queue before the preparing
          // state ends, so the composer never shows an empty gap before the row appears.
          if (receipt) await queue.retryRead().catch(() => {});
          // Explicit rejection clears the outbox: the text goes back. An ambiguous response
          // stays there under its original command ID and is looked up, never sent twice.
          else giveBack(unsentReason(turn, false));
        } catch (reason) {
          if (alive.current && version === bindingGen.version)
            setError(t("Could not deliver the follow-up: {p0}", { p0: errorText(reason) }));
          giveBack(describeRemoteError(reason).message);
        } finally {
          onAcceptance?.(accepted);
          ownership?.finishJob(`submit:${commandId}`);
          if (alive.current)
            setSteering((current) => (current?.commandId === commandId ? undefined : current));
          if (submission === submissionGeneration.current) {
            preparingRef.current = false;
            if (alive.current && version === bindingGen.version) {
              setFollowUpPreparing(false);
              setUploadProgress(undefined);
            }
          }
        }
      })();
      return true;
    }
    if (
      (text.trim() || attachments.length || hasCards) &&
      shouldQueueRemoteMessage({
        busy,
        working: sending || preparingRef.current || !!pending,
        asDraft,
        behindSubagents:
          subagentsRunning && !queuedId && !unsentId && options?.followUpBehavior === "queue",
      })
    ) {
      // Before the saved queue is read, or without a session to key it by,
      // the composer keeps the message.
      if (unsentId) return refuse(t("This conversation is busy. Your message is kept."));
      if (queuedId || !queue.loaded || !activeSessionId) return false;
      const queued = {
        ...authority,
        id: crypto.randomUUID(),
        text,
        attachments,
        intent: options?.intent,
        ...cards,
        modelTarget: {
          harness: configuration.harness,
          model: configuration.model,
          modelSettings: { ...configuration.settings },
          ...(canSelectProviderAccount && supportsProviderAccounts(configuration.harness)
            ? {
                providerAccountId:
                  selectedProviderAccountId ??
                  resolveCreateAccountId(configuration) ??
                  DEFAULT_PROVIDER_ACCOUNT_ID,
              }
            : {}),
        },
      };
      if (!canEnqueueRemoteMessage(queue.current(), queued)) {
        const reason = t(
          "Remote queue is full. Send or remove queued messages before adding more.",
        );
        submitted?.onRefused?.(reason);
        setError(reason);
        return false;
      }
      return queue.enqueue(queued) !== false;
    }
    if (!text.trim() && !attachments.length && !hasCards) return false;
    if (sending || preparingRef.current || pending || busy)
      return refuse(t("This conversation is busy. Your message is kept."));
    // A new chat's account may still be unknown, so `launch` settles that and checks its budgets.
    const unsentDraft = hostSession || sessionId ? undefined : draftGate.read();
    if (unsentDraft?.kind === "refused") return refuse(unsentDraft.reason);
    // Budgets set to block stop a new turn (not a saved draft). A send with no matching rule
    // stays synchronous; one with a rule waits for the reading. A rule that cannot be read
    // refuses before anything starts.
    let blockingBudgets: ReturnType<typeof blockingUsageBudgets> = [];
    if (!asDraft && (!unsentDraft || unsentDraft.kind === "ready")) {
      try {
        blockingBudgets = blockingUsageBudgets(budgetTarget());
      } catch (reason) {
        return refuse(errorText(reason));
      }
    }
    const intent =
      options?.intent === "plan" || options?.intent === "build" ? options.intent : "default";
    const turn = optimisticTurn(
      text,
      attachments,
      intent,
      asDraft,
      options?.draftBlockId,
      planBlockId,
    );
    turn.authorityGeneration = authority.authorityGeneration;
    Object.assign(turn, cards);
    turn.ciContext = options?.ciContext;
    if (options?.automatic) turn.automatic = true;
    if (agentText) turn.agentText = true;
    turn.onTurnEnded = options?.onTurnEnded;
    turn.onSendRejected = options?.onSendRejected;
    if (unsentId) turn.commandId = unsentId;
    if (queuedId) turn.queued = queue.dispatch(queuedId, options?.followUpBehavior === "steer");
    // Everything that can wait before the outbox has the message is saved first. A queued row is
    // saved already. A retry is too, but it takes its lock here.
    const savesFirst =
      !queuedId && (!!unsentId || !!unsentDraft || !online || blockingBudgets.length > 0);
    const save = savesFirst ? beginSave(turn, !!unsentId) : undefined;
    if (savesFirst && !save)
      return refuse(t("This message is already being sent. Wait until that is finished."));
    const generation = ++submissionGeneration.current;
    preparingRef.current = true;
    preparingTurn.current = turn;
    setStarting(turn);
    const version = bindingGen.version;
    // After the save, this runs in a later render, so it reads the current one.
    const proceed = (): boolean => {
      if (unsentDraft && bindingGen.session) return false;
      if (!unsentDraft && blockingBudgets.length) {
        void sendAfterBudgetCheckRef.current(
          turn,
          options,
          generation,
          blockingBudgets,
          onAcceptance,
        );
        return true;
      }
      if (!onlineRef.current) {
        void sendWhenConnectedRef.current(turn, options, generation);
        return true;
      }
      return launchRef.current(turn, generation, onAcceptance);
    };
    if (!save) return proceed();
    void save.saved
      .then((problem) => {
        if (problem !== undefined) {
          onAcceptance?.(false);
          saveFailed(turn, generation, problem);
          return;
        }
        if (
          !alive.current ||
          version !== bindingGen.version ||
          generation !== submissionGeneration.current
        )
          return keepStale(turn, onAcceptance);
        showWaiting(turn);
        if (!proceed())
          rejectSend(turn, t("This conversation is busy. Your message is kept."), onAcceptance);
      })
      .catch((reason: unknown) =>
        rejectSend(turn, describeRemoteError(reason).message, onAcceptance),
      );
    return true;
  };

  // Skips `submit` and `launch`: a request never runs a command, steers or waits in the queue.
  const submitRequest: SubmitFirstRequest = (request) => {
    if (
      !owner ||
      hostSession ||
      sessionId ||
      !draft.model ||
      !online ||
      pageCacheOnly ||
      remoteDeleted ||
      changes ||
      pending ||
      starting ||
      unsent.list.length ||
      sendingRef.current ||
      preparingRef.current ||
      followUpPreparing ||
      queue.queue.messages.length ||
      !hostTakesFirstRequest(descriptor?.capabilities, request) ||
      (projectless && !descriptor?.capabilities.includes(PROJECTLESS_SESSIONS_CAPABILITY))
    )
      return undefined;
    const turn: OptimisticTurn = {
      ...optimisticTurn(request.text, [], "default", request.draft),
      ...agentTextMark(request),
      commandId: request.commandId,
    };
    const version = bindingGen.version;
    const generation = ++submissionGeneration.current;
    preparingRef.current = true;
    preparingTurn.current = turn;
    setStarting(turn);
    const isCurrent = () =>
      alive.current &&
      version === bindingGen.version &&
      generation === submissionGeneration.current;
    return startFirstRequest(request, {
      check: () => checkDraft(!request.draft, isCurrent),
      isCurrent,
      start: (target) => {
        turn.turnModel = selectedTurnModel(target);
        return startSessionRef.current(turn, generation, target);
      },
      release: () => {
        preparingRef.current = false;
        preparingTurn.current = undefined;
        setStarting(undefined);
      },
    });
  };
  /**
   * Holds a send to a chat the Host has until its blocking usage budgets are read (at most a few
   * seconds), then sends it like any other. The pane stays "preparing", so a second Send is refused instead of sent twice.
   * A blocked send hands its text back to the composer, or marks the message failed, and a queued
   * message pauses the queue instead of being tried again in a loop.
   */
  const sendAfterBudgetCheck = async (
    turn: OptimisticTurn,
    options: ComposerTurnOptions | undefined,
    generation: number,
    matching: ReturnType<typeof blockingUsageBudgets>,
    onAcceptance?: (accepted: boolean) => void,
  ) => {
    const version = bindingGen.version;
    const isCurrent = () =>
      alive.current &&
      version === bindingGen.version &&
      generation === submissionGeneration.current;
    const verdict = await gateSendBudget({
      target: budgetTarget(),
      matching,
      current: () => budgetTargetRef.current(),
      isCurrent,
    }).catch((): SendBudgetVerdict => ({
      kind: "blocked",
      reason: t("Session changed while checking its usage budget. Try again."),
    }));
    if (verdict.kind === "stale") return keepStale(turn, onAcceptance);
    if (verdict.kind === "blocked") return rejectSend(turn, verdict.reason, onAcceptance);
    if (verdict.warning) setRefusal(verdict.warning);
    if (
      !onlineRef.current ||
      blocksSending(connectionStatusRef.current) ||
      !machineReadableRef.current
    )
      return void sendWhenConnectedRef.current(turn, options, generation);
    // `launch` clears its own preparing state when it cannot start; the text goes back too.
    if (!launchRef.current(turn, generation, onAcceptance)) {
      if (savedSends.current.has(turn.commandId))
        return rejectSend(
          turn,
          t("This conversation is busy. Your message is kept."),
          onAcceptance,
        );
      onAcceptance?.(false);
      if (!options?.onSendRejected?.())
        notSent(turn, sessionId ?? shell.id, t("This conversation is busy. Your message is kept."));
    }
  };
  const sendAfterBudgetCheckRef = useRef(sendAfterBudgetCheck);
  sendAfterBudgetCheckRef.current = sendAfterBudgetCheck;

  const unsent = useUnsentMessages({
    environmentId: machine.environmentId,
    chat: sessionId ?? shell.id,
    tab: shell.id,
    online,
    check: (turn) =>
      unsentFate({
        project: project.key,
        environmentId: machine.environmentId,
        sessionId: sessionId ?? null,
        shellId: shell.id,
        turn,
        status: (commandId) => executionClient.commandStatus(commandId),
      }),
    // The outbox takes the saved row before this id is dispatched.
    send: ({ turn }) =>
      submit(
        turn.text,
        turn.attachments,
        {
          intent: turn.intent,
          ...messageCards(turn),
          draftBlockId: turn.draftBlockId,
          ciContext: turn.ciContext,
          ...agentTextMark(turn),
          onTurnEnded: unsentTurnEnd(turn.commandId),
          unsentId: turn.commandId,
        },
        !!turn.draft,
        turn.planBlockId,
      ),
    reportError: (reason) => setError(describeRemoteError(reason).message),
  });
  const working = sending || !!pending || followUpPreparing;
  const queuedSession: Session = {
    ...(hostSession ?? shell),
    busy,
    ...queueSessionFields(queue.queue),
  };
  const nextQueued = nextRemoteQueuedMessage({
    session: queuedSession,
    loaded: queue.loaded && queue.canDrain,
    online,
    canSend: connection.canSend && !snapshot?.historyLoading && !pageCacheOnly && !remoteDeleted,
    working,
    changing: !!changes,
    canSteer: remoteCanSteer && !!snapshot?.runId,
    subagentsRunning,
    sendNow: sendNowRows.current,
  });
  const steered = steeredId ? queue.queue.messages.find((row) => row.id === steeredId) : undefined;
  const steeredReady =
    !!steered &&
    queue.loaded &&
    !queue.error &&
    online &&
    connection.canSend &&
    !snapshot?.historyLoading &&
    !pageCacheOnly &&
    !remoteDeleted &&
    !working &&
    !changes &&
    !busy;
  // Send the head of the queue once the turn is over and the machine is
  // reachable. A held queue loses nothing: it simply waits for both. The send
  // itself stays in `submit`; the hook only schedules it. A steered row goes first.
  const { retryDrain } = useQueuedSendDrain({
    next: steered ? (steeredReady ? steered : undefined) : nextQueued,
    selected: !!steered,
    steer: !steered && busy,
    pageCacheOnly,
    remoteDeleted,
    authorityGeneration: snapshot?.authorityGeneration,
    saved,
    providers,
    capabilities: descriptor?.capabilities,
    queue,
    leaseWait,
    submit,
    requestChange: setChanges,
    reportError: setError,
  });

  // After a restart or a reconnect: a run this app saw working that the host
  // now reports as lost is continued once, when the setting says so.
  const hostSnapshot = snapshot && snapshot.session.id === sessionId ? snapshot : undefined;
  useRemoteRecovery({
    environmentId: machine.environmentId,
    shellId: shell.id,
    hostSessionId: hostSession?.id,
    status: hostSnapshot?.status,
    runId: hostSnapshot?.runId,
    fresh: online && !pageCacheOnly && !remoteDeleted,
    providerSessionId: hostSession?.providerSessionId,
    queueLoaded: queue.loaded,
    queuedCount: rowsBesideReports(queue.queue.messages).length,
    ready:
      online &&
      !pageCacheOnly &&
      !remoteDeleted &&
      connection.canSend &&
      !busy &&
      !working &&
      !changes,
    send: () => submit(CONTINUE_PROMPT, [], { automatic: true }),
  });
  const interruptedTurn = remoteTurnInterrupted({
    status: hostSnapshot?.status,
    providerSessionId: hostSession?.providerSessionId,
    busy,
  });

  // Show a message the host has not confirmed yet in the transcript.
  // A draft being sent is replaced by its message at once, as locally.
  const leavingDrafts = new Set(
    [
      removingDraft,
      startingActive ? starting?.draftBlockId : undefined,
      pendingSendActive && pending?.type === "send" ? pending.draftBlockId : undefined,
      unseenActive ? unseenSend?.draftBlockId : undefined,
    ].filter(Boolean),
  );
  // A steer keeps its queue row until the Host has written it into the turn, and the Host adds its
  // transcript block (pending, then uncertain) a moment before that. One of them shows, never both:
  // the transcript message while it is sent and once it is delivered, the queue row while it waits
  // or its delivery is in doubt.
  const queuedRowIds = new Set(queue.queue.messages.map((row) => row.id));
  const doubtedRowIds = new Set(
    queue.queue.messages.filter((row) => row.deliveryUnknown).map((row) => row.id),
  );
  const hostBlocks = hostSession?.blocks ?? [];
  const deliveredIds = new Set(
    hostBlocks
      .filter(
        (block) =>
          block.role === "user" &&
          (!block.draft || (block.followUpDelivery === "pending" && !doubtedRowIds.has(block.id))),
      )
      .map((block) => block.id),
  );
  const blocks: Block[] = hostBlocks.filter(
    (block) =>
      !leavingDrafts.has(block.id) &&
      !(block.followUpDelivery && queuedRowIds.has(block.id) && !deliveredIds.has(block.id)),
  );
  const steeringShown =
    steering?.sessionId === activeSessionId &&
    steering &&
    !hasHostBlock(steering.commandId) &&
    !queuedRowIds.has(steering.commandId)
      ? steering
      : undefined;
  const steeredPrompt = [...hostBlocks]
    .reverse()
    .find((block) => block.role === "user" && !block.draft);
  const shownQueue = {
    ...queue.queue,
    messages: queue.queue.messages.filter((row) => !deliveredIds.has(row.id)),
  };
  const unconfirmed: Block | undefined =
    unseenActive && unseenSend
      ? {
          id: unseenSend.commandId,
          role: "user",
          text: unseenSend.text,
          attachments: unseenSend.attachments,
          ...messageCardBlock(unseenSend),
          ...(unseenSend.ciContext ? { ciContext: unseenSend.ciContext } : {}),
          ...agentTextMark(unseenSend),
          startedAt: unseenSend.startedAt,
          turnModel: unseenSend.turnModel,
        }
      : pendingSendActive && pending
        ? {
            id: pending.commandId,
            role: "user",
            text: pending.type === "send" ? pending.text : "/compact",
            ...(pending.type === "send" ? messageCardBlock(pending) : {}),
            ...(pending.type === "send" && pending.ciContext
              ? { ciContext: pending.ciContext }
              : {}),
            ...(pending.type === "send" ? agentTextMark(pending) : {}),
          }
        : (startingActive || (starting?.failed && !starting.draft)) && starting
          ? {
              id: starting.commandId,
              role: "user",
              text: starting.text,
              attachments: starting.attachments,
              ...messageCardBlock(starting),
              ...(starting.ciContext ? { ciContext: starting.ciContext } : {}),
              ...agentTextMark(starting),
              draft: starting.draft,
              startedAt: starting.startedAt,
              turnModel: starting.turnModel,
            }
          : undefined;
  const session: Session = {
    ...(hostSession ?? {
      title: shell.title,
      blocks: [],
    }),
    id: shell.id,
    // The app attaches these to the conversation here; the Host does not store them.
    composerSeed: shell.composerSeed,
    inboxCard: shell.inboxCard,
    noteCard: shell.noteCard,
    handoffCard: shell.handoffCard,
    linkedWorkItemUpdateCard: shell.linkedWorkItemUpdateCard,
    linkedWorkItem: shell.linkedWorkItem ?? hostSession?.linkedWorkItem,
    // The shell's may only know the item's key.
    inboxAsk: hostSession?.inboxAsk ?? shell.inboxAsk,
    adoptedAuthorityGeneration: hostSession ? snapshot?.authorityGeneration : undefined,
    hostBinding: hostSessionBinding(shell),
    providerAccountId: selectedProviderAccountId,
    usageLimit: hostSession
      ? usageLimitAfterTargetChange(hostSession, {
          ...configuration,
          providerAccountId: selectedProviderAccountId,
        })
      : undefined,
    cwd: projectless ? "~" : displayPath(project.cwd),
    remoteExecutionEnvironmentId: shell.remoteExecutionEnvironmentId,
    worktreeCwd:
      projectless || executionCwd === project.cwd ? undefined : displayPath(executionCwd),
    scratchCwd: projectless ? hostSession?.cwd : undefined,
    workspaceMode: hostSession ? undefined : draftWorkspaceMode,
    worktreeBase: hostSession ? undefined : draftWorktreeBase,
    worktreeBaseRemote: hostSession ? undefined : draftWorktreeBaseRemote,
    worktreeProgressId: hostSession ? undefined : creationProgressId,
    branch: branches?.current ?? hostSession?.branch,
    harness: configuration.harness,
    model: configuration.model,
    modelSettings: configuration.settings,
    runtimeMode: configuration.mode,
    busy,
    ...(hostSession?.pendingQuestion &&
    pending?.type === "answer" &&
    pending.sessionId === hostSession.id &&
    pending.runId === snapshot?.runId &&
    pending.requestId === hostSession.pendingQuestion.requestId
      ? {
          pendingQuestion: {
            ...hostSession.pendingQuestion,
            delivery: sending ? "sending" : "unknown",
            error: sending
              ? undefined
              : t(
                  "Answer delivery could not be confirmed. Check the connection before continuing.",
                ),
          },
        }
      : {}),
    blocks: [
      ...blocks,
      ...unsent.list
        // A saved draft that was not sent is still in the conversation itself.
        .filter(
          ({ turn }) =>
            turn.commandId !== unconfirmed?.id &&
            turn.commandId !== steeringShown?.commandId &&
            !hasHostBlock(turn.commandId) &&
            !(turn.draftBlockId && hasHostBlock(turn.draftBlockId)),
        )
        .map(({ turn }) => unsentBlock(turn)),
      ...(unconfirmed ? [unconfirmed] : []),
      ...(steeringShown
        ? [
            {
              id: steeringShown.commandId,
              role: "user" as const,
              text: steeringShown.text,
              attachments: steeringShown.attachments,
              ...agentTextMark(steeringShown),
              // A steer joins the running turn; it is no new prompt.
              continuationOf: steeredPrompt?.continuationOf ?? steeredPrompt?.id,
              startedAt: steeringShown.startedAt,
              draft: true,
              followUpDelivery: "pending" as const,
            },
          ]
        : []),
    ],
    historyPartial: snapshot?.history?.before !== undefined,
    historyLoading: !!snapshot?.historyLoading || remoteHistoryLoading,
    ...queueSessionFields(shownQueue),
  };

  const catalogFailure =
    catalogError ||
    (!catalog?.pending?.includes(configuration.harness) && providerErrors?.[configuration.harness]);
  // Temporary probe failures leave the last good catalog usable across providers.
  const retainedCatalogProbeTimeout =
    !!catalog?.models[configuration.harness]?.length &&
    !!catalogFailure &&
    (/\btimed out\b/i.test(catalogFailure) ||
      classifyRemoteError(catalogFailure).kind === "temporary");
  const { visibleError: catalogProblem } = useGracedFailure({
    error: visible && !retainedCatalogProbeTimeout ? catalogFailure : undefined,
    loading: catalogLoading,
    scope: JSON.stringify([questionDraftScope, configuration.harness]),
    backgroundRead: true,
  });
  const sendEvidence = savedSendState(pending, hostSession ? snapshot : undefined);
  type PendingCheck = "manual" | "automatic" | "verify";
  /** Reconciles a pending command. Automatic dispatch requires proof it never left the client. */
  const retryPending = async (
    check: PendingCheck = "manual",
  ): Promise<"settled" | "retry" | "stop"> => {
    if (!pending || sendingRef.current) return "retry";
    const request = pending;
    // The Host has already refused this one. It only has to be saved, never sent again.
    const settle = unsettledRefusals.current.get(request.commandId);
    if (settle) {
      const settling = bindingGen.version;
      try {
        const messageId = await settle();
        unsettledRefusals.current.delete(request.commandId);
        const next = await readDurableRemoteCommand(
          project.key,
          machine.environmentId,
          sessionId ?? null,
          shell.id,
        );
        if (alive.current && settling === bindingGen.version) {
          setStarting((current) => (current?.commandId === messageId ? undefined : current));
          setPending(next.command);
          setError("");
        }
        return "settled";
      } catch (reason) {
        setError(errorText(reason));
        return "retry";
      }
    }
    if (!sendsMessage(request)) return reconcilePending(request, check);
    // Another window may be between saving this message in the outbox and handing it over.
    const version = bindingGen.version;
    const { entry } = await readDurableRemoteEntry(
      project.key,
      machine.environmentId,
      request.commandId,
    );
    const attempt = beginSendAttempt(
      machine.environmentId,
      commandMessageId(request, entry?.followup),
    );
    try {
      const owned = !!attempt && (await attempt.owned);
      if (version !== bindingGen.version) return "retry";
      if (owned) return await reconcilePending(request, check);
      if (check === "manual")
        setError(t("This message is already being sent. Wait until that is finished."));
      return "retry";
    } finally {
      attempt?.end();
    }
  };
  /** Only `retryPending` calls this: it holds the lock of the request's message. */
  const reconcilePending = async (
    pending: HostCommand,
    check: PendingCheck,
  ): Promise<"settled" | "retry" | "stop"> => {
    if (sendingRef.current) return "retry";
    const automatic = check !== "manual";
    const risky =
      pending.type === "shell" ||
      pending.type === "cancel" ||
      pending.type === "approve" ||
      pending.type === "answer";
    const stored = await readDurableRemoteEntry(
      project.key,
      machine.environmentId,
      pending.commandId,
    );
    const needsVerification = !stored.entry?.savedAt;
    const stopped = !!stored.entry?.stopRequested;
    let recovered: CommandReceipt | null | undefined;
    const version = bindingGen.version;
    if (descriptor?.capabilities.includes("commands.status")) {
      try {
        recovered = await executionClient.commandStatus(pending.commandId);
      } catch (reason) {
        if (!automatic)
          setError(
            t("Couldn’t check whether the host accepted this request: {p0}", {
              p0: describeRemoteError(reason).message,
            }),
          );
        return "retry";
      }
    }
    // The Host says it has no receipt. Its own state then tells whether an answer, approval or
    // Stop can still do anything; a state that cannot be read proves nothing.
    const reviewSend =
      pending.type === "send" &&
      !pending.queued &&
      !isAppRequestId(pending.commandId) &&
      !!stored.entry &&
      (check !== "automatic" || stopped || needsVerification) &&
      pending.sessionId === hostSession?.id;
    const current =
      recovered === null && hostSession && ((risky && pending.type !== "shell") || reviewSend)
        ? await remoteRequest<HostSession>(
            machine.id,
            "sessions.get",
            { sessionId: hostSession.id },
            true,
            true,
            machine.environmentId,
          ).catch(() => undefined)
        : undefined;
    if (version !== bindingGen.version) return "retry";
    const savedState = current ? savedRunRequest(pending, current) : "unknown";
    const messageId = commandMessageId(pending, stored.entry?.followup);
    let row: Awaited<ReturnType<typeof savedUnsentState>>;
    try {
      row =
        recovered || !sendsMessage(pending)
          ? undefined
          : await savedUnsentState(machine.environmentId, messageId);
      // Stop came before the handover, so this was never dispatched. Its id is used up. A command
      // also ends here: only the owner may run it, from the message box.
      const kept =
        row === "unused" && (stopped || pending.type === "shell")
          ? [sessionId ?? shell.id, shell.id]
              .flatMap((chat) => unsentMessages(machine.environmentId, chat))
              .find(({ turn }) => turn.commandId === messageId)
          : undefined;
      if (kept) {
        await unsent.saveRefused(sessionId ?? shell.id, kept.turn, kept.reason);
        row = "refused";
      }
    } catch (reason) {
      setError(errorText(reason));
      return "retry";
    }
    if (version !== bindingGen.version) return "retry";
    // Its row was saved as refused, but its request was not settled yet, for example before a
    // restart. Try again saves a new id first, so a newer request never has the id of this row.
    // A missing receipt alone proves nothing. A matching transcript row proves delivery.
    // Otherwise keep the text and files for manual review before releasing an idle chat.
    const verified = reviewSend ? savedSendState(pending, current) : undefined;
    const delivered = verified === "delivered";
    if (
      current &&
      verified === "idle" &&
      sendEvidence !== "delivered" &&
      !row &&
      commandFailureKind(pending.commandId) !== "not-sent"
    ) {
      const turn = refusedCommandTurn(
        pending,
        undefined,
        machine.environmentId,
        selectedTurnModel(),
      );
      if (turn) {
        const reason = remoteRequestPastRetryLimit(pending.commandId)
          ? remoteOutcomeUnknownMessage()
          : t("Remote outcome is unknown. Check the target before another run.");
        await unsent.saveRefused(current.session.id, turn, reason);
        row = "refused";
      }
    }
    // `configure` updates session settings and its receipt in one Host transaction.
    // If the Host reports no receipt, the change never took effect and must not
    // block future turns or configuration changes.
    const unappliedConfigure = pending.type === "configure" && recovered === null;
    const refusedBefore = row === "refused";
    if (savedState === "over" || refusedBefore || delivered || unappliedConfigure) {
      await settleDurableRemoteCommand(project.key, machine.environmentId, pending);
      const next = await readDurableRemoteCommand(
        project.key,
        machine.environmentId,
        sessionId ?? null,
        shell.id,
      );
      if (version !== bindingGen.version) return "settled";
      if (refusedBefore || delivered) {
        setStarting((current) => (current?.commandId === messageId ? undefined : current));
        setUnseenSend((current) => (current?.commandId === messageId ? undefined : current));
      }
      if (unappliedConfigure) {
        setChanges((current) =>
          current &&
          (!pending.harness || current.harness === pending.harness) &&
          current.model === pending.model &&
          current.mode === pending.runtimeMode &&
          sameModelSettings(current.settings, pending.modelSettings)
            ? undefined
            : current,
        );
      }
      setPending(next.command);
      const unsentAnswer = pending.type === "answer" ? questionReplyText(pending.reply) : "";
      setError(
        unsentAnswer
          ? t("The question closed before your answer arrived. Your answer: {p0}", {
              p0: unsentAnswer,
            })
          : "",
      );
      return "settled";
    }
    // Only a press may send an answer again. Its id is the same, so the Host takes it once.
    const sendAgain = !automatic && !stopped && savedState === "open";
    if (!recovered && remoteRequestPastRetryLimit(pending.commandId)) {
      setError(remoteOutcomeUnknownMessage());
      return "stop";
    }
    if (!recovered && hostSession && !remoteIntentAuthorityMatches(pending, snapshot)) {
      setError(
        t(
          "This pending request belongs to an earlier session authority. It was kept for recovery; review it before creating a new request.",
        ),
      );
      return "stop";
    }
    if (
      (recovered === null || recovered === undefined) &&
      !sendAgain &&
      (risky || needsVerification || stopped || check === "verify")
    ) {
      setError(
        t(
          "The host cannot confirm whether this request ran. Check the host before clearing it; it was kept for recovery.",
        ),
      );
      return "stop";
    }
    // The sender's check cannot run any more, so only the owner may send the saved create again.
    if (
      !recovered &&
      automatic &&
      pending.type === "create" &&
      isAppRequestId(pending.firstTurn?.commandId)
    ) {
      setError(t("Remote outcome is unknown. Check the target before another run."));
      return "retry";
    }
    const failedBeforeSending = commandFailureKind(pending.commandId) === "not-sent";
    // After a restart, only the owner may send it: its row proves that it never went out.
    if (!recovered && automatic && row === "unused" && !failedBeforeSending) {
      setError(t("The send did not finish, so this message was not sent."));
      return "stop";
    }
    const knownNotSent = row === "unused" || failedBeforeSending;
    if (!recovered && !knownNotSent && !sendAgain) {
      setError(t("Remote outcome is unknown. Check the target before another run."));
      return automatic && descriptor?.capabilities.includes("commands.status") ? "retry" : "stop";
    }
    if (!stopped)
      setStarting((current) =>
        current?.commandId === messageId ? { ...current, failed: false } : current,
      );
    lastCommandFailure.current = undefined;
    const receipt = recovered
      ? await run(pending, undefined, undefined, recovered)
      : await run(pending);
    // The Host's answer to a stopped request will not change, so it waits for the owner.
    if (!receipt)
      return commandFailureKind(pending.commandId) === "definitive" || (recovered && stopped)
        ? "stop"
        : "retry";
    if (receipt && pending.type === "shell")
      shellFollowUps.current.set(pending.commandId, remoteIntentAuthority(pending));
    if (receipt && pending.type === "create" && !stopped && version === bindingGen.version) {
      const next = (
        await readDurableRemoteCommand(
          project.key,
          machine.environmentId,
          receipt.sessionId,
          shell.id,
        )
      ).command;
      if (next) await run(next);
    }
    return "settled";
  };

  // Check the Host receipt, or send a proven undelivered command with its original
  // ID. The check runs while the machine answers, on going online or
  // recovering, on window focus, and on a backoff timer that starts at 2 s and stops
  // at 30 s. It never runs while a send is in flight, and stops for good once the
  // Host refuses the request or its ID is past the replay horizon.
  const pendingId = pending?.commandId;
  // While the outbox has a message, its unsent row has no actions of its own: deleting that row
  // would leave the other copy. A new chat's first message can have its own id.
  const [pendingMessage, setPendingMessage] = useState<{ requestId: string; id: string }>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads from the outbox which message the saved request sends
  useEffect(() => {
    if (!pending || !sendsMessage(pending)) return;
    let current = true;
    void readDurableRemoteEntry(project.key, machine.environmentId, pending.commandId)
      .then(({ entry }) => {
        if (current)
          setPendingMessage({
            requestId: pending.commandId,
            id: commandMessageId(pending, entry?.followup),
          });
      })
      .catch((reason: unknown) =>
        console.warn("The message of a saved request could not be read", reason),
      );
    return () => {
      current = false;
    };
  }, [project.key, machine.environmentId, pending]);
  const pendingMessageId =
    pending &&
    (pendingMessage?.requestId === pending.commandId
      ? pendingMessage.id
      : commandMessageId(pending));
  const pendingHostBlock = !!pendingId && hasHostBlock(pendingId);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Drives durable command submission and backoff retry timers against the Host outbox.
  useEffect(() => {
    if (!pendingId || sending || sendingRef.current || pageCacheOnly || remoteDeleted) return;
    if (!online && !pendingHostBlock) return;
    let state = commandRetry.current;
    if (state?.commandId !== pendingId) {
      state = {
        commandId: pendingId,
        backoff: createCommandRetryBackoff(),
        running: false,
        stopped: false,
      };
      commandRetry.current = state;
    }
    if (state.running) return;
    // A stopped check must not strand a chat when the run subsequently ends
    // or its message arrives. Check each new signal once, even across renders.
    const newEvidence =
      sendEvidence && state.reviewed !== "delivered" && state.reviewed !== sendEvidence;
    if (state.stopped && !newEvidence) return;
    const wait = state.backoff.remainingMs();
    if (wait > 0 && !newEvidence) {
      const timer = setTimeout(() => setRetryTick((value) => value + 1), wait);
      return () => clearTimeout(timer);
    }
    const current = state;
    if (newEvidence) current.reviewed = sendEvidence;
    current.running = true;
    void retryPending(state.stopped || sendEvidence === "delivered" ? "verify" : "automatic")
      .then(
        (outcome) => {
          if (outcome === "settled") current.backoff.reset();
          else if (
            outcome === "stop" ||
            current.backoff.failures + 1 >= COMMAND_RETRY_AUTOMATIC_LIMIT
          )
            current.stopped = true;
          else current.backoff.failed();
        },
        () => {
          current.backoff.failed();
        },
      )
      .finally(() => {
        current.running = false;
        if (alive.current) setRetryTick((value) => value + 1);
      });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retryPending reads this render's state; the ticks say when to look again.
  }, [
    pendingId,
    pendingHostBlock,
    sendEvidence,
    sending,
    online,
    pageCacheOnly,
    remoteDeleted,
    connection.status,
    recoveryTick,
    focusTick,
    retryTick,
  ]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listens for window focus events to re-check durable command retries.
  useEffect(() => {
    const focus = () => setFocusTick((value) => value + 1);
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);
  const retryStopped =
    pending &&
    commandRetry.current?.commandId === pending.commandId &&
    commandRetry.current.stopped;
  const pendingNeedsConfirmation =
    pending &&
    (["shell", "cancel", "approve", "answer"].includes(pending.type) ||
      commandFailureKind(pending.commandId) !== "not-sent");
  // While the central notice says the machine is reconnecting, a saved request waiting for it adds no
  // second alert; the request stays saved and goes out by itself.
  const outageShownCentrally = useConnectionErrorShownCentrally(error);
  const waitingForReconnect =
    !!pending && !sending && !retryStopped && !online && !pendingNeedsConfirmation;
  // A busy host (deadline, overload) or a conversation whose Host record is not written yet
  // is read again quietly first; only a lasting failure is shown. Sending stays held meanwhile.
  const queueRecordPending = isQueueRecordPending(queue.error);
  // The same refusal means "not written yet" for a new conversation and "gone" for a deleted one.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Asks the Host which of the two a refused queue read means.
  useEffect(() => {
    if (queueRecordPending) confirmDeletion.current();
  }, [queueRecordPending, sessionId]);
  const { pending: queueRetrying, visibleError: queueProblem } = useGracedFailure({
    error: queue.error,
    retry: queue.retryRead,
    defer: queueRecordPending,
    backgroundRead: true,
    graceMs: REMOTE_QUEUE_READ_GRACE_MS,
    scope: questionDraftScope,
  });
  const conversationTransientFailure =
    remoteDataState.phase === "error" &&
    !!remoteDataState.error &&
    isTransientTransportError(remoteDataState.error);
  const queueCoveredByConversationNotice =
    conversationTransientFailure && !!queue.error && isTransientTransportError(queue.error);
  const queueNoticeActive =
    !!queueProblem && !pendingNeedsConfirmation && !queueCoveredByConversationNotice;
  const notice = queueNoticeActive
    ? remoteQueueReadNotice(queueProblem, queue.retry, queue.failure, machine.name)
    : pending &&
        !sending &&
        !(waitingForReconnect && (outageShownCentrally || connectionIssueHandled))
      ? remotePendingRequestNotice(
          retryStopped,
          online,
          pendingNeedsConfirmation,
          error,
          () =>
            void retryPending().catch((reason) => setError(describeRemoteError(reason).message)),
        )
      : refusal && !unsent.list.some(({ reason }) => reason === refusal)
        ? {
            text: refusal,
            action: {
              kind: "dismiss",
              get label() {
                return t("Dismiss");
              },
              run: () => setRefusal(""),
            },
          }
        : taskNotice
          ? {
              text: taskNotice.text,
              detail: taskNotice.detail,
              id: taskNotice.id,
              tone: taskNotice.tone,
              choices: taskNotice.createNew
                ? [{ label: t("Create new task"), onClick: taskNotice.createNew }]
                : [],
              action: taskNotice.retry
                ? {
                    kind: "retry",
                    get label() {
                      return t("Try again");
                    },
                    run: taskNotice.retry,
                  }
                : taskNotice.open
                  ? {
                      kind: "open",
                      get label() {
                        return t("Open");
                      },
                      run: taskNotice.open,
                    }
                  : {
                      kind: "dismiss",
                      get label() {
                        return t("Dismiss");
                      },
                      run: dismissTaskNotice,
                    },
            }
          : error && !unsent.list.some(({ reason }) => reason === error)
            ? {
                text: error,
                action: {
                  kind: "dismiss",
                  get label() {
                    return t("Dismiss");
                  },
                  run: () => setError(""),
                },
              }
            : !hostSession && !sessionId && resolvedDraft.kind === "refused"
              ? {
                  text: resolvedDraft.reason,
                  action: {
                    kind: "dismiss",
                    get label() {
                      return t("Dismiss");
                    },
                    run: () => setClosedNotice(noticeKey),
                  },
                }
              : catalogProblem
                ? {
                    text: t("Couldn’t load models from {p0}.", { p0: hostLabel }),
                    detail: catalogProblem,
                    action: {
                      kind: "retry",
                      get label() {
                        return t("Retry");
                      },
                      run: retryCatalog,
                    },
                  }
                : undefined;

  // The notice the owner closed; different text or detail, or another task, shows again.
  const [closedNotice, setClosedNotice] = useState("");
  const noticeKey: string = notice
    ? JSON.stringify([notice.text, notice.detail ?? "", "id" in notice ? notice.id : ""])
    : "";
  const deletedNotice = remoteDeleted ? t("This conversation was deleted on the host.") : "";

  // A transport failure has one recovery owner above the conversation. Keep
  // independent queue/storage and command failures actionable in their own notice.
  const noticeRawError = !notice
    ? undefined
    : queueNoticeActive
      ? queue.error || queue.failure?.message || notice.detail || notice.text
      : catalogProblem && notice.detail === catalogProblem
        ? catalogFailure
        : notice.detail || notice.text;
  const noticeHandledByConnection =
    connectionIssueHandled &&
    !pendingNeedsConfirmation &&
    !!notice &&
    // A task's result or question holds the owner's words, which can look like such a failure.
    !("choices" in notice && (!!notice.choices?.length || notice.tone !== "warning")) &&
    (isConnectionOrConnectingError(noticeRawError) ||
      isPresentedConnectionOutage(noticeRawError) ||
      (!!connectionRefusal && notice.text === connectionRefusal));

  const selectWorktree = async (tree: Worktree) => {
    const parsed = owner
      ? { environmentId: owner.environmentId, hostPath: tree.path }
      : parseRemotePath(tree.path);
    if (!parsed || parsed.environmentId !== machine.environmentId)
      throw new Error(t("Choose a worktree on this machine"));
    if (sessionId) {
      if (
        !snapshot ||
        !hostSession?.worktreeRemoved ||
        !descriptor?.capabilities.includes(WORKTREE_REATTACH_CAPABILITY)
      )
        throw new Error(t("This session’s worktree is fixed. Start a new session to use another."));
      const version = bindingGen.version;
      await remoteRequest<WorktreeReattachResult>(
        machine.id,
        WORKTREE_REATTACH_METHOD,
        {
          projectId: snapshot.projectId,
          sessionId: hostSession.id,
          path: parsed.hostPath,
          ...remoteIntentAuthority(snapshot),
        },
        false,
        true,
        machine.environmentId,
      );
      if (!alive.current || bindingGen.version !== version) return;
      notifyGitChanged();
      refreshOwnerContent();
      return;
    }
    if (parsed.hostPath === executionCwd) return;
    rememberRemotePendingWorktree(shell.id, parsed.hostPath);
    setSelectedCwd(parsed.hostPath);
  };

  const buildPlan = (blockId: string, target?: PlanBuildTarget) => {
    const block = hostSession?.blocks.find(
      (entry) => entry.id === blockId && entry.role === "plan",
    );
    if (!block || !block.text.trim() || block.streaming || busy) return;
    if (
      target &&
      (target.harness !== configuration.harness ||
        target.model !== configuration.model ||
        !sameModelSettings(target.modelSettings, configuration.settings))
    ) {
      setError(t("Select that model in the composer before building this remote plan."));
      return;
    }
    submit(`Build the approved plan:\n\n${block.text}`, [], { intent: "build" }, false, blockId);
  };

  const stopTurnAsync = async () => {
    followUpGeneration.current += 1;
    setSteeredId(undefined);
    submissionGeneration.current += 1;
    const stoppedTurn = preparingTurn.current;
    preparingTurn.current = undefined;
    preparingRef.current = false;
    setFollowUpPreparing(false);
    setUploadProgress(undefined);
    if (stoppedTurn)
      setStarting((current) =>
        current?.commandId === stoppedTurn.commandId ? { ...current, failed: true } : current,
      );
    queue.pause();
    onlineWaiters.current.forEach((wake) => wake());
    onlineWaiters.current.clear();
    const cancelledSaved =
      stoppedTurn && savedSends.current.has(stoppedTurn.commandId)
        ? // Once its preparation started, the attempt ends by itself. Until then its lock stays, so
          // Try again never runs beside its upload.
          cancelWaiting(stoppedTurn, unsentReason(stoppedTurn, true), false)
        : false;
    if (
      stoppedTurn &&
      !cancelledSaved &&
      !stoppedTurn.saved &&
      !stoppedTurn.admitting &&
      !stoppedTurn.queued &&
      !stoppedTurn.unsent &&
      !stoppedTurn.restoredDraft
    ) {
      // `run` sets `admitting` before the outbox takes the request, so only one of them can win.
      // A new id on Try again, so this attempt's upload can't release the files of the next one.
      const { commandId } = stoppedTurn;
      void unsent.keep(
        sessionId ?? shell.id,
        { ...stoppedTurn, refused: true },
        unsentReason(stoppedTurn, true),
      );
      stoppedTurn.stopped = true;
      setStarting((current) => (current?.commandId === commandId ? undefined : current));
    }
    const version = bindingGen.version;
    const inFlight = (
      await readDurableRemoteCommand(
        project.key,
        machine.environmentId,
        bindingGen.session ?? null,
        shell.id,
      )
    ).command;
    let settledInFlight = false;
    let reportedStopBlocked = false;
    if (inFlight?.type === "send" || inFlight?.type === "compact" || inFlight?.type === "create") {
      const stored = await readDurableRemoteEntry(
        project.key,
        machine.environmentId,
        inFlight.commandId,
      );
      const messageId = commandMessageId(inFlight, stored.entry?.followup);
      const unsentState =
        !sendingRef.current && sendsMessage(inFlight)
          ? await savedUnsentState(machine.environmentId, messageId).catch(() => undefined)
          : undefined;
      const knownNotSent =
        !sendingRef.current &&
        (commandFailureKind(inFlight.commandId) === "not-sent" || unsentState === "unused");
      if (knownNotSent) {
        const stopReason = t("The turn was stopped before this message was sent.");
        const chat = inFlight.type === "create" ? shell.id : inFlight.sessionId;
        const turn = refusedCommandTurn(
          inFlight,
          stored.entry?.followup,
          machine.environmentId,
          selectedTurnModel(),
        );
        const refused =
          turn && !isAppRequestId(turn.commandId) ? { ...turn, refused: true } : undefined;
        if (refused) await unsent.saveRefused(chat, refused, stopReason);
        await settleDurableRemoteCommand(project.key, machine.environmentId, inFlight);
        if (inFlight.type === "create") localStorage.setItem(createRequestKey, newRequestId());
        const next = await readDurableRemoteCommand(
          project.key,
          machine.environmentId,
          bindingGen.session ?? null,
          shell.id,
        );
        if (alive.current && version === bindingGen.version) {
          setStarting((current) => (current?.commandId === messageId ? undefined : current));
          setUnseenSend((current) =>
            current?.commandId === inFlight.commandId ? undefined : current,
          );
          setPending(next.command);
          if (refused && (await unsent.toComposer(shell.id, chat, refused))) setRefusal(stopReason);
        }
        settledInFlight = true;
      } else {
        await markDurableRemoteCommandStopped(
          project.key,
          machine.environmentId,
          inFlight.commandId,
        );
        if (sendingRef.current) {
          // Its run is not known yet: the button already loads, and the send that sees this Stop
          // cancels exactly the run the Host accepted for it.
          if (!stopHolds.current.has(inFlight.commandId))
            stopHolds.current.set(inFlight.commandId, holdRemoteStopping(shell.id));
        } else if (
          inFlight.type === "send" &&
          pending?.commandId === inFlight.commandId &&
          !pageCacheOnly &&
          !connectionRefusal &&
          snapshot?.status === "idle"
        ) {
          if (!stopHolds.current.has(inFlight.commandId))
            stopHolds.current.set(inFlight.commandId, holdRemoteStopping(shell.id));
          try {
            await retryPending();
          } finally {
            stopHolds.current.get(inFlight.commandId)?.();
            stopHolds.current.delete(inFlight.commandId);
          }
        } else if (pageCacheOnly || connectionRefusal) {
          setError(
            t("Could not stop the turn: {p0}", {
              p0:
                connectionRefusal ??
                t(
                  "The latest messages have not loaded from the machine yet. Your message is kept.",
                ),
            }),
          );
          reportedStopBlocked = true;
        }
      }
    }
    const target =
      !settledInFlight && unseenActive && unseenSend?.runId
        ? {
            sessionId: unseenSend.sessionId,
            runId: unseenSend.runId,
            ...remoteIntentAuthority(unseenSend),
          }
        : !settledInFlight && startingActive && starting?.acceptedRun
          ? starting.acceptedRun
          : snapshot?.status === "running" && hostSession && snapshot.runId
            ? {
                sessionId: hostSession.id,
                runId: snapshot.runId,
                ...remoteIntentAuthority(snapshot),
              }
            : undefined;
    if (target) {
      if (pageCacheOnly || connectionRefusal) {
        if (!reportedStopBlocked)
          setError(
            t("Could not stop the turn: {p0}", {
              p0:
                connectionRefusal ??
                t(
                  "The latest messages have not loaded from the machine yet. Your message is kept.",
                ),
            }),
          );
        return;
      }
      // What is queued waits for the user instead of sending as the turn ends.
      // Stop must reach the host even while a follow-up is being acknowledged.
      const { sessionId: stoppedSessionId, runId, ...authority } = target;
      let stopping: Promise<void>;
      try {
        stopping = stopHostRun({ sessionId: stoppedSessionId, runId }, authority);
      } catch (reason) {
        setError(t("Could not stop the turn: {p0}", { p0: errorText(reason) }));
        return;
      }
      void stopping.catch((reason) =>
        setError(t("Could not stop the turn: {p0}", { p0: describeRemoteError(reason).message })),
      );
    }
  };
  const stopTurn = () => {
    void stopTurnAsync().catch((reason) =>
      setError(t("Could not stop the turn: {p0}", { p0: describeRemoteError(reason).message })),
    );
  };
  const stopBackgroundWork = async (callId?: string) => {
    if (!hostSession || !snapshot?.runId || snapshot.status !== "running")
      throw new Error(t("Could not stop it. Try again."));
    const block = callId
      ? snapshot.session.blocks.find((entry) => entry.tool?.callId === callId)
      : undefined;
    if (callId && !block) throw new Error(t("Could not stop it. Try again."));
    const command = {
      type: "stopItem" as const,
      commandId: newRequestId(),
      sessionId: hostSession.id,
      runId: snapshot.runId,
      ...(block && callId ? { blockId: block.id, callId } : {}),
      ...remoteIntentAuthority(snapshot),
    };
    assertDesktopControlReceipts(command, descriptor?.capabilities);
    await executionClient.dispatchCommand(command);
  };
  const approve = (
    requestId: number,
    decision: Parameters<SessionPaneProps["onApproval"]>[2],
    approvalOccurrenceId?: string,
    allowForSession?: true,
  ) => {
    if (allowForSession && !sessionApprovalGrantsSupported)
      throw new Error("Session grants require the original Host tool request");
    const refusal = approvalOccurrenceError(approvalOccurrenceId);
    if (refusal) throw new Error(refusal);
    if (!hostSession || !snapshot?.runId) return;
    return run({
      type: "approve",
      ...remoteIntentAuthority(snapshot),
      commandId: newRequestId(),
      sessionId: hostSession.id,
      runId: snapshot.runId,
      requestId,
      decision,
      approvalOccurrenceId,
      ...(allowForSession ? { allowForSession } : {}),
    });
  };
  // The host owns the limit; a local edit would be undone by its next snapshot.
  const usageLimit = (action: "arm" | "disarm" | "dismiss") => {
    if (!hostSession?.usageLimit) return;
    void run({
      type: "usageLimit",
      ...remoteIntentAuthority(snapshot),
      commandId: newRequestId(),
      sessionId: hostSession.id,
      action,
    });
  };
  const answer = async (
    requestId: number,
    reply: Parameters<SessionPaneProps["onQuestionReply"]>[2],
  ) => {
    if (!hostSession || !snapshot?.runId) return;
    const sessionId = hostSession.id;
    const runId = snapshot.runId;
    const commandId = newRequestId();
    const updateDelivery = (delivery: UserQuestionDelivery, error?: string) => {
      const current = sessionStream.current;
      if (
        current?.session.id !== sessionId ||
        current.runId !== runId ||
        current.session.pendingQuestion?.requestId !== requestId
      )
        return;
      const next = {
        ...current,
        session: {
          ...current.session,
          pendingQuestion: { ...current.session.pendingQuestion, delivery, error },
        },
      };
      observeRemoteApprovalSourceExpansion(shell.id, current, next);
      setSnapshot(next);
    };
    if (
      ["sending", "queued", "unknown"].includes(
        sessionStream.current?.session.pendingQuestion?.delivery ?? "",
      )
    )
      return;
    let heldCommand: HostCommand | undefined;
    try {
      heldCommand = (
        await readDurableRemoteCommand(project.key, machine.environmentId, sessionId, shell.id)
      ).command;
    } catch (reason) {
      updateDelivery("failed", errorText(reason));
      return;
    }
    if (
      heldCommand?.type === "answer" &&
      heldCommand.runId === runId &&
      heldCommand.requestId === requestId
    ) {
      updateDelivery(
        "unknown",
        t("Answer delivery could not be confirmed. Check the connection before continuing."),
      );
      return;
    }
    if (sendingRef.current || pageCacheOnly || remoteDeleted || !online) {
      updateDelivery("failed", t("The host did not confirm the request."));
      return;
    }
    try {
      assertDesktopControlReceipts({ type: "answer", runId, commandId }, descriptor?.capabilities);
    } catch (reason) {
      updateDelivery("failed", errorText(reason));
      return;
    }
    updateDelivery("sending");
    const targetVersion = bindingGen.version;
    const targetMachine = machine.id;
    const authority = remoteIntentAuthority(snapshot);
    const originalQuestion = sessionStream.current?.session.pendingQuestion;
    const questionIdentity = JSON.stringify([
      originalQuestion?.occurrenceId,
      originalQuestion?.questions,
    ]);
    let dispatched = false;
    const prepareReply = async () => {
      if (reply.kind !== "answered" || !reply.attachments) return reply;
      if (!descriptor?.capabilities.includes("sessions.questionAttachments"))
        throw new Error(t("This host cannot upload attachments."));
      return uploadQuestionAttachments(targetMachine, reply, {
        ownership,
        ownershipSource: `question:${commandId}`,
        environmentId: machine.environmentId,
        resumable: descriptor?.capabilities.includes("attachments.resume"),
        ...(descriptor?.capabilities.includes("sessions.questionAttachments.v2")
          ? { questionSessionId: sessionId, questionRequestId: requestId, questionRunId: runId }
          : {}),
      });
    };
    void prepareReply()
      .then((preparedReply) => {
        if (
          !alive.current ||
          bindingGen.version !== targetVersion ||
          sessionStream.current?.session.id !== sessionId ||
          sessionStream.current.runId !== runId ||
          sessionStream.current.session.pendingQuestion?.requestId !== requestId ||
          JSON.stringify([
            sessionStream.current.session.pendingQuestion.occurrenceId,
            sessionStream.current.session.pendingQuestion.questions,
          ]) !== questionIdentity
        )
          throw new Error(t("The original question changed before the attachments were ready."));
        dispatched = true;
        return run({
          type: "answer",
          ...authority,
          commandId,
          sessionId,
          runId,
          requestId,
          reply: preparedReply,
        });
      })
      .then((receipt) => {
        if (receipt) return; // Host acceptance is followed by the provider's authoritative snapshot.
        // Only an explicit host refusal proves the answer was not accepted.
        // A receipt or snapshot failure must never turn into an automatic resend.
        const refusal = lastRunFailure.current;
        const uncertain = !refusal?.includes("Host rejected request:");
        updateDelivery(
          uncertain ? "unknown" : "failed",
          uncertain
            ? t("Answer delivery could not be confirmed. Check the connection before continuing.")
            : // The Host's own reason (for example an answer that is too long) tells the owner what to change.
              describeRemoteError(refusal).message || t("The host did not confirm the request."),
        );
      })
      .catch((error: unknown) => {
        updateDelivery(dispatched ? "unknown" : "failed", describeRemoteError(error).message);
      })
      .finally(() => ownership?.finishJob(`question:${commandId}`));
  };
  const compact = () => {
    if (!hostSession || busy || pending || changes || !online) return false;
    void run({
      ...message(hostSession.id, "/compact", crypto.randomUUID(), undefined),
      ...remoteIntentAuthority(snapshot),
    });
    return true;
  };
  const undoManaged = async (
    requestedSessionId: string,
    { workspaceId, operationId }: WorkspaceRewindUndoIdentity,
  ) => {
    const current = sessionStream.current;
    if (
      requestedSessionId !== shell.id ||
      !current ||
      current.session.workspaceId !== workspaceId ||
      current.session.id !== bindingGen.session ||
      current.status === "running" ||
      sendingRef.current ||
      preparingRef.current ||
      !onlineRef.current ||
      pageCacheOnly ||
      remoteDeleted ||
      (sharedQueueEnabled && (!queue.loaded || rowsBesideReports(queue.current().messages).length))
    )
      throw new Error(t("Wait for this session to finish before undoing the rewind."));
    const targetSessionId = current.session.id;
    const version = bindingGen.version;
    const owner = Symbol();
    rewindOwner.current = owner;
    sendingOwner.current = owner;
    sendingRef.current = true;
    setSending(true);
    setRewinding(true);
    const stillCurrent = () =>
      alive.current &&
      bindingGen.session === targetSessionId &&
      bindingGen.version === version &&
      rewindOwner.current === owner;
    try {
      const undoSession = { ...current.session, id: shell.id, cwd: project.key };
      const plan = await planWorkspaceRewind(
        undoSession,
        workspaceId,
        { operationId },
        { authorityGeneration: current.authorityGeneration },
      );
      const key = crypto.randomUUID();
      await requestWorkspaceRewindPreview(
        plan,
        async () => {
          if (
            !stillCurrent() ||
            sessionStream.current?.revision !== current.revision ||
            sessionStream.current?.authorityGeneration !== current.authorityGeneration
          )
            throw new Error(t("The conversation changed. Close this preview and try again."));
          await deleteRemotePageCache({
            environmentId: machine.environmentId,
            sessionId: targetSessionId,
          });
          const undone = await applyWorkspaceRewind(undoSession, plan, key, {
            authorityGeneration: current.authorityGeneration,
          });
          if (!stillCurrent() || !undone.snapshot)
            throw new Error(
              t("The complete conversation could not be loaded. Retry the rewind preview."),
            );
          setSnapshot(undone.snapshot);
          rememberSessionSnapshot(
            snapshotKey(machine.id, targetSessionId),
            undone.snapshot,
            machine.environmentId,
          );
          onSnapshot?.(shell.id, undone.snapshot);
          clearWorkspaceRewindUndo(shell.id);
        },
        shell.id,
      );
    } finally {
      if (rewindOwner.current === owner) rewindOwner.current = undefined;
      if (sendingOwner.current === owner) {
        sendingOwner.current = undefined;
        sendingRef.current = false;
        if (alive.current) setSending(false);
      }
      if (alive.current) setRewinding(false);
    }
  };
  const undoManagedRef = useRef(undoManaged);
  undoManagedRef.current = undoManaged;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Registers the workspace rewind-undo handler for this session while mounted.
  useEffect(
    () =>
      registerWorkspaceRewindUndoHandler(shell.id, (id, identity) =>
        undoManagedRef.current(id, identity),
      ),
    [shell.id],
  );

  const rewind = async (blockId: string): Promise<boolean> => {
    if (
      !hostSession ||
      !snapshot ||
      busy ||
      pending ||
      changes ||
      !online ||
      pageCacheOnly ||
      remoteDeleted ||
      sendingRef.current ||
      preparingRef.current ||
      snapshot.history?.before !== undefined ||
      !descriptor?.capabilities.includes(SESSION_REWIND) ||
      (sharedQueueEnabled &&
        (!queue.loaded || rowsBesideReports(queue.queue.messages).length > 0)) ||
      !canRewindConversation(hostSession, blockId)
    )
      return false;
    const owner = Symbol();
    const targetSessionId = hostSession.id;
    const targetBindingVersion = bindingGen.version;
    const targetBinding = remoteBindingKey;
    const known = snapshot;
    rewindOwner.current = owner;
    sendingOwner.current = owner;
    sendingRef.current = true;
    setSending(true);
    setRewinding(true);
    forceTailRead.current = true;
    try {
      await deleteRemotePageCache({
        environmentId: machine.environmentId,
        sessionId: targetSessionId,
      });
      const receipt = await executionClient.dispatchCommand({
        type: "rewind",
        ...remoteIntentAuthority(known),
        commandId: newRequestId(),
        sessionId: targetSessionId,
        blockId,
        expectedRevision: known.revision,
      });
      if (receipt.sessionId !== targetSessionId || receipt.revision <= known.revision) return false;
      const stillCurrent = () =>
        alive.current &&
        bindingGen.session === targetSessionId &&
        bindingGen.version === targetBindingVersion &&
        bindingGen.key === targetBinding &&
        rewindOwner.current === owner;
      const pages =
        !!descriptor.capabilities.includes("sessions.pages") ||
        !!descriptor.capabilities.includes("sessions.lazyHistory");
      const partialHistory = !!descriptor.capabilities.includes("sessions.lazyHistory");
      let updated: HostSession | undefined;
      for (let attempt = 0; attempt < 3 && stillCurrent(); attempt += 1) {
        const candidate = await loadRemoteSession(machine.id, targetSessionId, known, {
          executionClient,
          deferPreviews: true,
          waitMs: 0,
          pages,
          partialHistory,
          isCurrent: stillCurrent,
        });
        if (!stillCurrent()) return false;
        if (candidate.revision >= receipt.revision) {
          updated = candidate;
          break;
        }
      }
      if (!updated || !stillCurrent()) {
        forceTailRead.current = true;
        setRefresh((value) => value + 1);
        return false;
      }
      const latest = sessionStream.current;
      if (
        latest?.session.id === targetSessionId &&
        latest.revision > updated.revision &&
        latest.revision >= receipt.revision
      )
        updated = latest;
      forceTailRead.current = false;
      setPageCacheOnly(false);
      setRemoteDeleted(false);
      setSnapshot(updated);
      rememberSessionSnapshot(
        snapshotKey(machine.id, targetSessionId),
        updated,
        machine.environmentId,
      );
      onSnapshot?.(shell.id, updated);
      publishRemoteDataState({ phase: updated.session.blocks.length ? "ready" : "empty" });
      return true;
    } catch (reason) {
      if (
        alive.current &&
        bindingGen.version === targetBindingVersion &&
        bindingGen.session === targetSessionId
      ) {
        reportRemoteConnection(remotePath(machine.environmentId, project.cwd), "session", reason);
        setError(describeRemoteError(reason).message);
      }
      return false;
    } finally {
      if (rewindOwner.current === owner) rewindOwner.current = undefined;
      if (sendingOwner.current === owner) {
        sendingOwner.current = undefined;
        sendingRef.current = false;
        if (alive.current) setSending(false);
      }
      if (alive.current) setRewinding(false);
    }
  };
  const saveDraft: SaveDraftAction = (text, attachments, mark) =>
    submit(text, attachments, mark, true);
  const removeDraft = (draftBlockId: string) => {
    if (!hostSession || busy || pending || !online || removingDraft) return false;
    // A message may be waiting or being sent, and the discard could delete its chat.
    if (preparingRef.current || sendingRef.current) return false;
    if (
      hostSession.blocks.find((block) => block.id === draftBlockId)?.followUpDelivery === "pending"
    )
      return false;
    setRemovingDraft(draftBlockId);
    // After a rewind the draft can be the only block while every turn is in the rewound history.
    if (
      hostSession.blocks.every((block) => block.id === draftBlockId) &&
      !hostSession.rewindHistory?.length &&
      !hostSession.rewindHistoryTruncated
    )
      void discardSession(hostSession.id);
    else
      void run({
        type: "removeDraft",
        ...remoteIntentAuthority(snapshot),
        commandId: newRequestId(),
        sessionId: hostSession.id,
        draftBlockId,
      }).then((receipt) => {
        if (!receipt && alive.current) setRemovingDraft(undefined);
      });
    return true;
  };
  const actionOwnerKey = JSON.stringify([
    remoteBindingKey,
    bindingGen.version,
    snapshot?.runId,
    snapshot?.authorityGeneration,
  ]);
  const committedActions = useRef<
    | {
        key: string;
        session: Session;
        snapshot: HostSession | undefined;
        pageCacheOnly: boolean;
        actions: Parameters<typeof registerRemoteSessionActions>[1];
      }
    | undefined
  >(undefined);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publishes the latest committed action handlers to the module ref read by global session commands.
  useLayoutEffect(() => {
    committedActions.current = {
      key: actionOwnerKey,
      session,
      snapshot,
      pageCacheOnly,
      actions: {
        buildPlan,
        submit,
        submitRequest,
        saveDraft,
        removeDraft,
        selectAccount,
        stop: stopTurn,
        ownerActing: () =>
          preparingRef.current ||
          sendingRef.current ||
          !!pending ||
          followUpPreparing ||
          !!changes ||
          !!rewindOwner.current,
        rewind,
        compact,
        sessionContext,
        branch,
        subagentMessage,
        approve,
        sessionApprovalGrantsSupported,
        approvalOccurrenceSupported:
          descriptor?.capabilities.includes("sessions.approvalOccurrence.v1") === true,
        answer,
      },
    };
  });
  const registeredActions = useMemo(() => {
    const token = bindingGen.capture(remoteBindingKey, sessionId);
    const current = () => {
      const value = committedActions.current;
      return alive.current &&
        bindingGen.key === token.key &&
        bindingGen.isBound(token) &&
        value?.key === actionOwnerKey
        ? value
        : undefined;
    };
    const source = () => {
      const value = current();
      const latest = sessionStream.actionSnapshot(value?.snapshot);
      if (!value || value.pageCacheOnly || !latest) return undefined;
      const blocks = sessionStream.transcript.getSnapshot()(value.session.blocks);
      const session =
        blocks === value.session.blocks ? value.session : { ...value.session, blocks };
      return { session, snapshot: latest };
    };
    return {
      buildPlan: (...args: Parameters<typeof buildPlan>) => current()?.actions.buildPlan(...args),
      submit: (...args: Parameters<Parameters<typeof registerRemoteSessionActions>[1]["submit"]>) =>
        current()?.actions.submit(...args),
      submitRequest: (...args: Parameters<SubmitFirstRequest>) =>
        current()?.actions.submitRequest?.(...args),
      saveDraft: (...args: Parameters<SaveDraftAction>) => current()?.actions.saveDraft(...args),
      removeDraft: (...args: Parameters<typeof removeDraft>) =>
        current()?.actions.removeDraft?.(...args) ?? false,
      selectAccount: (...args: Parameters<typeof selectAccount>) =>
        current()?.actions.selectAccount?.(...args) ?? false,
      stop: () => current()?.actions.stop(),
      ownerActing: () => current()?.actions.ownerActing?.() ?? false,
      rewind: (...args: Parameters<typeof rewind>) =>
        current()?.actions.rewind(...args) ?? Promise.resolve(false),
      compact: () => current()?.actions.compact() ?? false,
      sessionContext: (request: SessionContextRequest) =>
        current()?.actions.sessionContext?.(request) ??
        Promise.reject(new Error(t("Wait for this conversation to load, then try again."))),
      branch: (turn: readonly Block[]) => {
        const attempt = current()?.actions.branch?.(turn);
        if (!attempt) throw new Error(t("Wait for this conversation to load, then try again."));
        return attempt;
      },
      subagentMessage: (message: SubagentMessageRequest) =>
        current()?.actions.subagentMessage?.(message) ??
        Promise.resolve({
          state: "refused" as const,
          reason: t("Wait for this conversation to load, then try again."),
        }),
      get approvalOccurrenceSupported() {
        return current()?.actions.approvalOccurrenceSupported === true;
      },
      get sessionApprovalGrantsSupported() {
        return current()?.actions.sessionApprovalGrantsSupported === true;
      },
      approve: (
        requestId: number,
        decision: Parameters<typeof approve>[1],
        approvalOccurrenceId?: string,
        allowForSession?: true,
      ) => {
        if (!source())
          throw new Error("Approval connection is unavailable. This decision was not sent.");
        return current()!.actions.approve(
          requestId,
          decision,
          approvalOccurrenceId,
          allowForSession,
        );
      },
      approvalSource: source,
      answer: (...args: Parameters<typeof answer>) => current()?.actions.answer(...args),
    };
  }, [shell.id, actionOwnerKey]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Registers and releases this session's remote action handlers in the global registry while mounted.
  useLayoutEffect(() => {
    const release = registerRemoteSessionActions(shell.id, registeredActions);
    return release;
  }, [shell.id, registeredActions]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Republishes the committed action source so global request handlers capture the latest callbacks.
  useLayoutEffect(() => {
    // Both the pane and global request center must recapture the committed source.
    publishRemoteSessionActionSource(shell.id, registeredActions);
  });

  const hostFilePath = (path: string) => {
    const existing = parseRemotePath(path);
    if (existing) return path;
    const absolute =
      path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(path)
        ? path
        : `${executionCwd.replace(/[\\/]+$/, "")}/${path.replace(/^\.\//, "")}`;
    return displayPath(absolute);
  };

  const outboxChat = { sessionId: sessionId ?? null, shellId: shell.id };
  const outboxIssues = useDurableRemoteOutboxIssues(project.key, machine.environmentId, outboxChat);
  const loadEarlierRemote = async (): Promise<number> => {
    const current = sessionStream.current;
    if (!sessionId || !current?.history || historyPageRequest.current) return 0;
    const token = bindingGen.capture(remoteBindingKey, sessionId);
    const binding = token.version;
    const request = { revision: current.revision, before: current.history.before, binding };
    historyPageRequest.current = request;
    const stillCurrent = () =>
      alive.current &&
      bindingGen.isBound(token) &&
      historyPageRequest.current === request &&
      sessionStream.current?.revision === current.revision &&
      sessionStream.current?.history?.before === current.history?.before;
    setRemoteHistoryLoading(true);
    setRemoteHistoryError("");
    try {
      const next = await loadRemoteHistoryPage(
        machine.id,
        sessionId,
        current,
        stillCurrent,
        executionClient,
      );
      if (!stillCurrent()) return 0;
      if (!next) {
        setRemoteHistoryError(
          t(
            "The conversation changed while loading. Try again to continue from its current version.",
          ),
        );
        setRefresh((value) => value + 1);
        return 0;
      }
      const added = Math.max(0, next.session.blocks.length - current.session.blocks.length);
      observeRemoteApprovalSourceExpansion(shell.id, current, next);
      setSnapshot(next);
      onSnapshot?.(shell.id, next);
      rememberSessionSnapshot(snapshotKey(machine.id, sessionId), next, machine.environmentId);
      return added;
    } catch (reason) {
      if (alive.current && bindingGen.isCurrent(token) && historyPageRequest.current === request)
        setRemoteHistoryError(
          t("Couldn’t load earlier messages: {p0}", {
            p0: describeRemoteError(reason).message,
          }),
        );
      return 0;
    } finally {
      if (historyPageRequest.current === request) {
        historyPageRequest.current = null;
        if (alive.current && bindingGen.isCurrent(token)) setRemoteHistoryLoading(false);
      }
    }
  };
  const loadLargeRemoteBlock = async (blockId: string, previewRevision: number) => {
    const current = sessionStream.current;
    if (!sessionId || !current || loadingRemoteBlocks.current.has(blockId)) return;
    // The preview keeps its own revision across deltas; the read pins the session's.
    const revision = current.revision;
    const token = bindingGen.capture(remoteBindingKey, sessionId);
    const ownerSessionId = current.session.id;
    const stub = current.session.blocks.find((block) => block.id === blockId);
    if (!stub?.remoteContent || stub.remoteContent.revision !== previewRevision) return;
    loadingRemoteBlocks.current.add(blockId);
    try {
      const full = await loadRemoteBlock(machine.id, sessionId, blockId, revision, executionClient);
      const latest = sessionStream.current;
      if (
        !alive.current ||
        !bindingGen.isBound(token) ||
        !full ||
        !latest ||
        latest.session.id !== ownerSessionId ||
        // The turn may have moved the session on meanwhile; only this block has to be the same.
        !samePreviewContent(
          stub,
          latest.session.blocks.find((block) => block.id === blockId),
        )
      )
        return;
      const next = {
        ...latest,
        session: {
          ...latest.session,
          blocks: latest.session.blocks.map((block) => (block.id === blockId ? full : block)),
        },
      };
      observeRemoteApprovalSourceExpansion(shell.id, latest, next);
      setSnapshot(next);
      onSnapshot?.(shell.id, next);
    } catch (reason) {
      if (alive.current && bindingGen.isCurrent(token))
        setRemoteHistoryError(
          t("Couldn’t load full output: {p0}", { p0: describeRemoteError(reason).message }),
        );
      throw reason;
    } finally {
      loadingRemoteBlocks.current.delete(blockId);
    }
  };
  // While a Stop is on its way the Stop button is the progress.
  const messageSending =
    !stopRequested &&
    (followUpPreparing ||
      // Once accepted, the turn only waits for the next sync: that is not sending any more.
      (online && startingActive && !starting?.acceptedRun && !unseenActive) ||
      (sending && (pendingSendActive || unseenActive)));
  const sendingLabel = !messageSending
    ? undefined
    : uploadProgress
      ? `${t("Uploading attachment: ")}${Math.round(
          uploadProgress.size ? (uploadProgress.offset / uploadProgress.size) * 100 : 100,
        )}%`
      : t("Sending…");
  // What `submit` refuses for every new message, whatever it holds. A message that only has
  // to wait for the connection is not here: it is saved and sent after the reconnect.
  // `waiting` ends by itself, so the composer does not warn about it.
  const hostHold: { reason: string; waiting?: boolean } | undefined =
    projectless && descriptor && !descriptor.capabilities.includes(PROJECTLESS_SESSIONS_CAPABILITY)
      ? { reason: t("This host cannot start sessions without a project. Update it and try again.") }
      : deletedNotice
        ? { reason: deletedNotice }
        : pageCacheOnly
          ? // Opening from the saved preview while the host answers is loading, not a problem.
            blocksSending(connection.status)
            ? {
                reason: t(
                  "Showing a saved transcript preview. Reconnect to confirm the host before sending.",
                ),
              }
            : { reason: t("Loading conversation…"), waiting: true }
          : queue.error
            ? queueRetrying
              ? {
                  reason: t(
                    "Queued messages could not be read, so sending is held. Your message is kept.",
                  ),
                  waiting: true,
                }
              : { reason: t("Could not load queued messages.") }
            : connectionRefusal
              ? { reason: connectionRefusal }
              : snapshot?.historyLoading
                ? { reason: t("Loading earlier messages…"), waiting: true }
                : undefined;
  const hostRefusal = hostHold?.reason;
  // Only a new turn needs the replay: other actions that reach the host stay available.
  const sendRefusedReason =
    hostRefusal ??
    (descriptor &&
    shell.pendingContextReplay &&
    !descriptor.capabilities.includes("sessions.contextReplay.v1")
      ? t("Update the Host to preserve this conversation's context before sending.")
      : undefined);
  const paneOverrides: RemoteSessionOverrides = {
    questionDraftScope,
    session,
    remoteTranscript: sessionStream.transcript,
    remoteSession: true,
    remoteFeatures: {
      attachments: !!descriptor?.capabilities.includes("attachments.upload"),
      questionAttachments: !!descriptor?.capabilities.includes("sessions.questionAttachments"),
      plan: !!descriptor?.capabilities.includes("sessions.plan"),
      draft: !!descriptor?.capabilities.includes("sessions.draft"),
      steer: remoteCanSteer,
      agentText: descriptor && takesAgentText(descriptor.capabilities),
    },
    remoteSessionLoading: !!sessionId && !hostSession && !session.blocks.length && machineReadable,
    remoteSessionUnavailable:
      !!sessionId && !hostSession && !session.blocks.length && !machineReadable ? (
        <MachineUnavailable cwd={project.key} size={compactPresentation ? "panel" : "page"} />
      ) : undefined,
    remoteSessionStarted: !!sessionId,
    remoteSessionRetargetBlocked: !!pending || sending || startingActive || sendActive,
    remoteLifecycleTarget:
      hostSession && !remoteDeleted && !pageCacheOnly && !blocksSending(connection.status)
        ? {
            machineId: machine.id,
            sessionId: hostSession.id,
            projectKey: project.key,
            lastActivityAt: snapshot?.lastActivityAt,
          }
        : undefined,
    managedWorkspaceCreationReady: !!descriptor?.capabilities.includes(
      "sessions.managedCreation.v1",
    ),
    remoteHistoryHasMore: snapshot?.history?.before !== undefined,
    remoteHistoryLoading,
    remoteHistoryError: remoteHistoryError || undefined,
    onLoadRemoteHistory: loadEarlierRemote,
    onLoadRemoteBlock: loadLargeRemoteBlock,
    inlineVisualHost:
      !activeSessionId || isLocalSyncMachine(machine)
        ? undefined
        : {
            machineId: machine.id,
            environmentId: machine.environmentId,
            sessionId: activeSessionId,
          },
    sendingLabel,
    draftUnconfirmed: !!unconfirmed?.draft,
    fileEnvironmentId: machine.environmentId,
    sendRefusedReason,
    sendWaiting: !!hostHold?.waiting,
    sendBlockedReason:
      hostRefusal ?? (outboxIssues.length ? t("An unfinished request needs recovery.") : undefined),
    allowedModelHarnesses:
      hostSession && !descriptor?.capabilities.includes("sessions.harnessSwitch")
        ? [hostSession.harness]
        : providers.length
          ? providers
          : ["codex", "claude"],
    onSubmit: (_, text, attachments, options) => submit(text, attachments, options),
    onStop: stopTurn,
    onStopBackground: stopBackgroundWork,
    onRewindMessage: descriptor?.capabilities.includes(SESSION_REWIND)
      ? (requestedSessionId, blockId) =>
          requestedSessionId === shell.id ? rewind(blockId) : Promise.resolve(false)
      : undefined,
    onApproval: (_, requestId, decision, expected, allowForSession) => {
      const source = () => registeredActions.approvalSource()?.session;
      return submitApprovalIntent(source(), requestId, decision, expected, source, allowForSession);
    },
    onManageSessionApprovalGrants: grantOwner ? () => setGrantDialogOwner(grantOwner) : undefined,
    onQuestionReply: (_, requestId, reply) => answer(requestId, reply),
    onCompactContext: compact,
    onSelectProviderAccount: canSelectProviderAccount
      ? (_, provider, accountId) => {
          selectAccount(provider, accountId);
        }
      : undefined,
    onModelChange: (_, harness, model, accountId) => {
      if (!isRemoteProvider(harness)) return;
      if (
        canSelectProviderAccount &&
        accountId &&
        (!supportsProviderAccounts(harness) || !accountAvailable(harness, accountId))
      )
        return;
      if (waitingForSwitchDefaults && machineDefaults.kind === "failed") retryDefaults();
      else if (saved && harness !== configuration.harness && machineDefaults.kind === "ready")
        retryDefaults();
      // The picker always names an account. On the same provider, the one already shown is no choice.
      const accountChosen =
        canSelectProviderAccount &&
        !!accountId &&
        (harness !== configuration.harness ||
          accountId !== (selectedProviderAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID));
      updateConfiguration((current) => {
        const providerAccountId =
          canSelectProviderAccount && accountId
            ? accountId === DEFAULT_PROVIDER_ACCOUNT_ID
              ? null
              : accountId
            : current.harness === harness
              ? current.providerAccountId
              : undefined;
        const settings = carryModelSettings(
          modelSource.resolve(harness, model).settings ?? [],
          current.settings,
        );
        return {
          ...current,
          harness,
          model,
          providerAccountId,
          settings: withAdvisorOnSwitch(
            settings,
            {
              harness: current.harness,
              providerAccountId: configurationAccountId(current, saved),
            },
            harness,
          ),
        };
      }, accountChosen);
    },
    onModelSettingsChange: (_, settings, repicked) =>
      updateConfiguration((current) => ({ ...current, settings }), false, repicked),
    onRuntimeModeChange: (_, mode) =>
      updateConfiguration((current) => ({ ...current, mode }), false, "runtimeMode"),
    onOpenFile: (path, navigation, options) => {
      if (navigation || options) onOpenFile(hostFilePath(path), navigation, options);
      else onOpenFile(hostFilePath(path));
    },
    onOpenDiff: (path, checkpoint) => onOpenDiff(path ? hostFilePath(path) : undefined, checkpoint),
    // This computer's features do not apply to a host session.
    onCwdChange: noop,
    onBranchChange: () => {
      notifyGitChanged();
    },
    onWorktreeChange: (_, tree) => selectWorktree(tree),
    onWorkspaceModeChange: (_, mode, base) => {
      setDraftWorkspaceMode(mode);
      if (base) setDraftWorktreeBase(base);
      if (mode === "current") setDraftWorktreeBaseRemote(undefined);
      // Entering worktree mode starts from the project's remembered "Start from remote" choice.
      else
        setDraftWorktreeBaseRemote(
          (current) => current ?? (loadProjectBaseRemote(shell.cwd) || undefined),
        );
    },
    onWorktreeBaseChange: (_: string, base: string, fromRemote?: boolean) => {
      setDraftWorktreeBase(base);
      if (fromRemote !== undefined) setDraftWorktreeBaseRemote(fromRemote);
    },
    onWorktreeBaseRemoteChange: (_, remote) => {
      saveProjectBaseRemote(shell.cwd, remote);
      setDraftWorktreeBaseRemote(remote);
    },
    onSaveDraft: (_, text, attachments) => saveDraft(text, attachments),
    onRemoveDraft: (_, draftBlockId) => removeDraft(draftBlockId),
    // These act on this computer's chats. A chat on another machine also gets a new id when it
    // is first sent, so a folder placed before that would keep the old one.
    ...(isLocalSyncMachine(machine)
      ? {}
      : {
          onManageWorktrees: undefined,
          onPlaceSessionInFolder: noop,
          onArchiveSession: undefined,
          onDeleteSession: undefined,
        }),
    onDeleteQueuedMessage: (_, id) => queue.removeUndoable(id),
    onEditQueuedMessage: (_, id, text, attachments) => queue.edit(id, text, attachments),
    onQueuedMessageEditingChange: (_, id) => queue.setEditing(id),
    onReorderQueuedMessages: (_, ids) => queue.reorder(ids),
    onSteerQueuedMessage: async (_, id) => {
      if (!online || !hostSession || !remoteCanSteer || sending || pending || preparingRef.current)
        throw new Error(t("This conversation is still preparing. Wait and try again."));
      const retained = queue.current().messages.find((row) => row.id === id);
      if (retained && !remoteIntentAuthorityMatches(retained, snapshot))
        throw new Error(
          t(
            "This queued request belongs to an earlier session authority. Review it and create a new message to continue.",
          ),
        );
      const generation = followUpGeneration.current;
      const otherModel = (row?: RemoteQueueDraft) =>
        !!row?.modelTarget &&
        !sameQueuedModelTarget(row.modelTarget, {
          harness: hostSession.harness,
          model: hostSession.model,
          modelSettings: hostSession.modelSettings ?? {},
        });
      // A Steer never stops the turn. A row for another model cannot join it, so it stays queued
      // in its place, untouched (no pause, no edit closed, no write), and runs on its own model
      // after the turn through the ordinary queue order.
      if (busy && otherModel(retained))
        return { kind: "waiting", message: queuedRowWaitsForTurn() };
      const cardWait = busy ? cardsWaitForTurn(retained) : undefined;
      if (cardWait) return { kind: "waiting", message: cardWait };
      if (!(await queue.prepareSend(!busy))) {
        // Name why the queue could not be read (a busy Host says so) rather than a bare failure.
        const reason = queue.currentError();
        throw new Error(
          reason
            ? t("The queue could not be synchronized: {p0}", {
                p0: presentRemoteError(reason, { explicit: true }),
              })
            : t("The queue could not be synchronized. Retry before sending."),
        );
      }
      if (generation !== followUpGeneration.current || !alive.current) return false;
      const message = queue.current().messages.find((entry) => entry.id === id);
      if (!message) return false;
      // Nothing runs, so the row is sent now on its own model: the drain switches the host to the
      // row's saved model and sends only this row, as Send does locally.
      if (otherModel(message)) {
        if (busy) return { kind: "waiting", message: queuedRowWaitsForTurn() };
        setSteeredId(id);
        return { kind: "waiting" };
      }
      const accepted = await new Promise<boolean>((resolve) => {
        if (
          !submit(
            message.text,
            message.attachments,
            { intent: message.intent, followUpBehavior: "steer" },
            false,
            undefined,
            id,
            resolve,
          )
        )
          resolve(false);
      });
      if (accepted) queue.sent(id);
      else if (isLeaseHeld(lastRunFailure.current))
        throw new Error(describeRemoteError(lastRunFailure.current).message);
      return accepted;
    },
    onResumeQueue: async () => {
      if (
        !online ||
        !queue.loaded ||
        pending ||
        sending ||
        preparingRef.current ||
        !connection.canSend
      )
        throw new Error(t("Reconnect to the host before resuming the queue."));
      // The host never sends a row whose delivery nobody confirmed: Resume asks for the
      // owner's choice (the inline review) instead of claiming to have resumed.
      if (queue.current().messages.some((row) => row.deliveryUnknown)) {
        if (activeSessionId) requestDeliveryReview(activeSessionId);
        return {
          kind: "waiting",
          message: t("Choose what happened to the unconfirmed message first, then resume."),
        };
      }
      if (queue.current().editingId)
        throw new Error(t("Finish editing the queued message before resuming."));
      if (queue.current().messages[0]?.attachments.some((file) => file.missing))
        throw new Error(t("An attachment is missing. Edit the queued message before resuming."));
      const retained = queue.current().messages[0];
      if (retained && !remoteIntentAuthorityMatches(retained, snapshot))
        throw new Error(
          t(
            "This queued request belongs to an earlier session authority. Review it and create a new message to continue.",
          ),
        );
      const generation = followUpGeneration.current;
      await queue.release(() => alive.current && generation === followUpGeneration.current);
      return {
        kind: "waiting",
        message: busy
          ? "Queue resumed. Messages will send when this turn finishes."
          : "Queue resumed. The next message is being prepared.",
      };
    },
    interruptedTurn,
    onUsageLimitResume: hostSession?.usageLimit
      ? () => {
          if (isResuming(shell.id)) refused(t("This chat is already resuming."));
          else submit(RESUME_PROMPT);
        }
      : undefined,
    onUsageLimitResumeAtReset: (_, enabled) => usageLimit(enabled ? "arm" : "disarm"),
    onUsageLimitDismiss: () => usageLimit("dismiss"),
    onOpenPlan: (_, blockId) => onOpenPlan(shell.id, blockId),
    onBuildPlan: (_, blockId, target) => buildPlan(blockId, target),
    onBtwSubmit: undefined,
    onBtwRetry: undefined,
    onBtwStop: undefined,
    onBtwDelete: undefined,
    onBtwModelChange: undefined,
    ...(hasSideThreads ? sideQuestions : {}),
  };
  const overrides = useRemotePaneOverrides(paneOverrides, actionOwnerKey);

  return (
    <ModelSourceContext.Provider value={modelSource}>
      <RemoteSessionFrame compact={compactPresentation}>
        <RemoteConnectionNotice
          cwdOrEnvironmentId={owner?.environmentId ?? project.key}
          stale={!!hostSession}
        />
        {/* Open tabs stay mounted and share one alert stack, so a hidden one shows nothing in it. */}
        {visible && !remoteDeleted && (
          <RemoteDataStatus
            key={questionDraftScope}
            cwd={owner?.environmentId ?? project.key}
            presentation="notice"
            state={remoteDataState}
            machineLabel={machine.name}
            onRefresh={() => {
              refreshOwnerContent();
              if (queue.error) queue.retry();
            }}
            label={t("conversation")}
            connectionIssueHandled={connectionIssueHandled}
          />
        )}
        <RemoteOutboxNotice
          project={project.key}
          environment={machine.environmentId}
          chat={outboxChat}
        />
        {visible && deletedNotice && closedNotice !== deletedNotice ? (
          <Toast
            tone="info"
            durationMs={null}
            message={deletedNotice}
            onDismiss={() => setClosedNotice(deletedNotice)}
          />
        ) : null}
        {visible && waitingSend && (!online || !!connectionRefusal) ? (
          <WaitingSend hostLabel={hostLabel} name={waitingSend.name} onTakeBack={takeBack} />
        ) : null}
        {visible ? (
          <UnsentMessages
            // The pane already shows what it sends itself, and the outbox has its own notice.
            messages={unsent.list.filter(
              ({ turn: { commandId } }) =>
                commandId !== unconfirmed?.id &&
                commandId !== pendingMessageId &&
                !ownSends.includes(commandId),
            )}
            hostLabel={hostLabel}
            disabled={!online || !!connectionRefusal}
            checking={unsent.checking}
            blockedReason={
              remoteDeleted
                ? t("This conversation was deleted on the machine. Your message is kept.")
                : undefined
            }
            sending={unsent.sending}
            onRetry={(id) => {
              const item = unsent.list.find(({ turn }) => turn.commandId === id);
              // A kept /task has no message id to check or use again. It finds its earlier attempt.
              if (item && !item.returning && retryKeptTask(item.turn)) return;
              void unsent.retry(id);
            }}
            onPutBack={(id) => void unsent.putBack(shell.id, id)}
            onRemove={(id) => void unsent.remove(id)}
          />
        ) : null}
        {visible &&
        !remoteDeleted &&
        notice &&
        !noticeHandledByConnection &&
        closedNotice !== noticeKey ? (
          // The shared alert stack (top center for warnings and errors). Closing it only hides
          // it: sending stays held, and the same problem shows again once it changes.
          <Toast
            tone={"tone" in notice && notice.tone ? notice.tone : error ? "danger" : "warning"}
            durationMs={null}
            message={
              <span className="min-w-0 break-words">
                {notice.text}
                {notice.detail ? (
                  <Text size="inherit" tone="muted">
                    {" "}
                    {notice.detail}
                  </Text>
                ) : null}
              </span>
            }
            historyMessage={"history" in notice ? notice.history : notice.text}
            detail={"details" in notice ? notice.details : undefined}
            action={
              notice.action && notice.action.kind !== "dismiss"
                ? {
                    label: notice.action.label,
                    // Opening a task needs no connection to this chat's machine.
                    disabled: notice.action.kind !== "open" && !online && !queue.error,
                    onClick: notice.action.run,
                  }
                : undefined
            }
            actions={"choices" in notice ? notice.choices : undefined}
            actionsPlacement="footer"
            onDismiss={
              notice.action?.kind === "dismiss"
                ? notice.action.run
                : () => setClosedNotice(noticeKey)
            }
          />
        ) : null}
        {visible &&
        !compactPresentation &&
        !remoteDeleted &&
        hostSession &&
        sessionId &&
        project.projectId &&
        machine.environmentId &&
        descriptor?.capabilities.includes(SESSION_WORK_CAPABILITY) ? (
          <SessionWorkStrip
            key={JSON.stringify([machine.id, machine.environmentId, project.projectId, sessionId])}
            target={{
              machineId: machine.id,
              environmentId: machine.environmentId,
              projectId: project.projectId,
              sessionId,
            }}
            busy={busy}
            createdTask={taskNotice?.createdTask}
            onTaskVisible={dismissTaskNotice}
          />
        ) : null}
        <RemoteSessionContent compact={compactPresentation}>
          {render(overrides)}
        </RemoteSessionContent>
        {grantOwner && grantOwner === grantDialogOwner && hostSession ? (
          <SessionApprovalGrantsDialog
            key={grantOwner}
            onClose={() => setGrantDialogOwner(null)}
            request={(grantId) =>
              ownerRequest<SessionApprovalGrant[]>(
                grantId ? "sessions.approvalGrants.revoke" : "sessions.approvalGrants.list",
                {
                  sessionId: hostSession.id,
                  ...remoteIntentAuthority(snapshot),
                  ...(grantId ? { grantId } : {}),
                },
              )
            }
          />
        ) : null}
      </RemoteSessionFrame>
    </ModelSourceContext.Provider>
  );
}
