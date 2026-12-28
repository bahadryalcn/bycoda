import { actionDragAttributes } from "../../../shared/ui/ActionHost";
import { ChatBackgroundMedia } from "../../settings/public/ChatBackgroundMedia";
import { chatBackgroundKind } from "../../../shared/lib/chatBackgroundKind";
import { loadChatBackgroundScope, subscribeThemeStorage } from "../../settings/public/appearance";
import { TranscriptSkeleton } from "./TranscriptSkeleton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import { CrewManagedBar, useCrewManagedSession } from "../../crews/public/managed";
import { AssistantManagedBadge } from "./AssistantManagedBadge";
import { SessionPanelTargetsContext, SessionPanelTargetHost } from "./SessionPanelTargets";
import { sessionAppearanceKey } from "../model/sessionAppearance";
import { AssistantSessionControl } from "./AssistantSessionControl";
import { StartedByChip } from "./StartedByMarks";
import { sessionStartedBy } from "../model/startedBy";
import { sessionActivityAt } from "../model/sessionActivity";
import { useSessionLifecycleActions, type RemoteLifecycleTarget } from "./SessionLifecycleControl";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { useLocale, useT } from "../../../shared/i18n";
import { ChevronDown, GripVertical, Shield, StickyNote, X } from "../../../shared/ui/icons";
import { useSessionPerformanceTrace } from "../../../shared/lib/performanceTrace";
import { useCitedTurnHistory } from "./useCitedTurnHistory";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Portal } from "../../../shared/ui/Portal";
import {
  setTitleBarOverflowMenu,
  useTitleBarActionsSlot,
  useTitleBarControlsSlot,
} from "../../../app/shell/TitleBarActionsSlot";
import { Composer } from "./Composer";
import { DeliveryProgressNotice } from "./DeliveryProgressNotice";
import { RewoundHistoryDisclosure } from "./RewoundHistoryDisclosure";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";
import { consumeOperatorCommand } from "../model/operatorCommand";
import { isClearSessionCommand } from "../model/newSessionCommand";
import { isCompactCommand } from "../model/compact";
import { hostFiles, useSavedDraftProjection } from "./useSavedDraftProjection";
import {
  useParentInputClosure,
  canMutateParentInputs,
  mutateParentInput,
  type ParentInputHandle,
  type ParentAdmission,
} from "../data/parentInputClosure";
import type { NewSessionOptions } from "../model/newSessionCommand";
import "./session-notes-layout.css";
import { ProjectQuickActions } from "../../projects/public/ProjectQuickActions";
import type { ExpandingButtonGroupItem } from "../../../shared/ui/ButtonGroup";
import type { ProjectAction } from "../../projects";
import type { OpenFileFn } from "../../search";
import {
  sessionProviderAccountId,
  subscribeProviderAccounts,
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import type { Worktree } from "../../source-control";
import {
  orchestrationCheckoutCwd,
  orchestrator,
  sameCheckout,
} from "../../orchestration/model/orchestration";
import { DiscussionEmpty } from "./DiscussionEmpty";
import { LinkedWorkItemUpdateNotice } from "../../inbox/ui/LinkedWorkItemUpdateNotice";
import { addLinkedActivity } from "./addLinkedActivity";
import { orchestrationLocksUndo, useSessionReviewEligibility } from "./SessionReview";
import { LatestTurnAccessory } from "./LatestTurnAccessory";
import {
  latestTrailingChoices,
  sameLatestInlineChoices,
  withoutQuestionEcho,
} from "../model/inlineChoiceOptions";
import { isProjectlessCwd } from "../model/recentSessions";
import {
  modelCreditFailureId,
  usageLimitFailureId,
  type UsageLimitRecovery,
} from "./SessionErrorNotice";
import { worktreeRecoveryErrorId } from "../model/sessionIssue";
import { SessionProviderGoal, type SessionProviderGoalCommand } from "./SessionProviderGoal";
import {
  canCompactHarnessContext,
  canStopHarnessBackgroundWork,
  stopHarnessBackgroundWork,
  type ApprovalDecision,
  type UserQuestionReply,
} from "../../../integrations/harness";
import {
  looksLikeProject,
  isRemoteProjectPath,
  type RecentProject,
} from "../../projects/public/recents";
import {
  HARNESS_TITLE,
  hasPendingApproval,
  sessionDisplayTitle,
  sessionDraftBlock,
  sessionWorkCwd,
  type Attachment,
  type Block,
  type HarnessId,
  type LinkedWorkItem,
  type ModelTarget,
  type PlanBuildTarget,
  type RuntimeMode,
  type Session,
  type WorkspaceMode,
  type ComposerTurnOptions,
} from "../model/session";
import { supportsBtwHarness } from "../model/btw";
import { ProviderRetryNotice } from "./ProviderRetryNotice";
import {
  sameSessionIgnoringStreamingText,
  sameBlocksIgnoringStreamingText,
  sameLastTurnRecall,
  shallowArrayEqual,
} from "../model/stableBlocks";
import { waitingSteerRows, withWaitingSteers } from "../model/messageQueue";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useStableValue } from "../../../shared/hooks/useStableValue";
import { BtwSheet, useBtwConversation } from "./BtwSheet";
import { ActivityDock } from "./ActivityDock";
import { ApprovalDecisionProvider } from "./ApprovalDecisionContext";
import { sessionSubagents } from "../model/sessionSubagents";
import { InterruptedNotice, isInterruptedNoticeVisible } from "./InterruptedNotice";
import { claimAutoContinue } from "../model/autoContinue";
import { CONTINUE_PROMPT, RESUME_PROMPT } from "../model/inFlight";
import { isOwnerStoppedLatestTurn, isTurnInterruptionNotice } from "../model/turnInterruption";
import { executionUserIndex } from "../model/executionTurn";
import { useSubagentSheet } from "./SubagentSheet";
import { SessionSubagentSheet, useDockActions } from "./SessionSubagentSheet";
import { SessionSubagentsMenu } from "./SessionSubagentsMenu";
import { SubagentOpenContext } from "./SubagentOpenContext";
import { delegatedAgentBlock } from "../model/delegatedAgents";
import { isAdvisorBlock, subagentName } from "../model/transcriptActivity";
import { subagentRelayBlock, subagentRelayBlockText } from "../model/subagentRelay";
import { confirmSessionDelete } from "../model/confirmSessionDelete";
import { useSubagentRelay } from "./useSubagentRelay";
import { dockTurnOpen, isBackgroundOnly } from "../model/activityDock";
import { requestOpenSubagent } from "./subagentFocus";
import { AgentTranscript } from "./AgentTranscript";
import type { InlineVisualHostRoute } from "../hooks/useInlineVisualSource";
import type { CodeExecutionScope } from "./CodeExecutionContext";
import type { ApprovalDispatch } from "./ApprovalDecisionContext";
import { EditFromHereDialog } from "./EditFromHereDialog";
import { useEditingLastTurn } from "./useEditingLastTurn";
import { useMessageRewind } from "./useMessageRewind";
import { useQuoteRequests } from "./useQuoteRequests";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { Button } from "../../../shared/ui/Button";
import { PooledTranscript, type TranscriptPool } from "./TranscriptPool";
import { branchBlockedReason as branchBlockedReasonOf } from "../model/conversationBranch";
import type { TranscriptBranch } from "./transcriptBranchContext";
import { syncPaneBackground } from "../../../shared/lib/paneBackground";
import { observeResize } from "../../../shared/lib/observeResize";
import {
  clearTranscriptJump,
  peekTranscriptJump,
  subscribeTranscriptJump,
} from "../model/transcriptJump";
import { EmptySession } from "./EmptySession";
import { CrewBackdrop } from "./CrewBackdrop";
import { composerReadingActive } from "./composerReading";
import { useComposerEngagement } from "./useComposerEngagement";
import { useComposerDockMotion, useComposerReadingMotion } from "./useComposerDockMotion";
import { createNote, noteTitle } from "../../notes";
import {
  getNotesPanelOpen,
  NOTES_PANEL_COMMAND,
  subscribeNotesPanel,
  toggleNotesPanel,
} from "../../notes/notesPanel";
import { SessionNotesPanel } from "../../notes/ui/SessionNotesPanel";
import { loadNotesEnabled, subscribeNotesEnabled } from "../../settings/public/settings";
import { setComposerDraft } from "../model/draftCache";
import { useSessionComposerDraft } from "./useSessionComposerDraft";
import { projectKey } from "../../../shared/lib/paths";
import { userPromptHistory } from "../model/composerHistory";
import { currentSessionAccessor } from "../model/paneSessionAccess";
import {
  lastTurnRecall,
  lastUserTurnBlock,
  userBlockRecall,
  type LastTurnRecall,
} from "../model/editLastTurn";
import { canRewindConversation } from "../model/conversationRewind";
import {
  loadProjectChatBackgroundSettings,
  projectChatBackgroundImageRevision,
  projectChatBackgroundRevision,
  subscribeProjectChatBackground,
} from "../../projects/public/projectChatBackground";
import { useProjectBackgroundEffect } from "../../projects/public/useProjectBackgroundEffect";
import { GradientBlurBackground } from "../../settings/public/GradientBlurBackground";
import {
  loadChatBackgroundPath,
  loadNewThreadBackgroundEffect,
  subscribeChatBackgroundPath,
} from "../../settings/public/appearance";
import type { SessionFolderTarget } from "../model/sessionFolders";
import type { SessionOrganizationResult } from "../model/sessionOrganizationStore";
import { markLinkedSessionUpdateSeen } from "../../inbox/model/linkedSessionSeen";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import { useHasSessionTerminal } from "../../terminal/public/useHasSessionTerminal";
import { remoteSessionActions } from "../../connections/public/remoteSessionActions";
import { RemoteSession } from "../../connections/public/RemoteSession";
import { isLocalProjectCwd } from "../../connections/public/localHost";
import { PrWatchingNotice } from "../../pull-requests/public/transcript";
import { PullRequestPanelContext, usePullRequestOpener } from "./PrWatchMessageRow";
import {
  useHostSessionBinding,
  useSessionRunsHere,
} from "../../connections/public/useHostSessionBinding";

import { SessionMachinePicker } from "../../connections/public/SessionMachinePicker";
import { remoteExecutionEnvironment } from "../../connections/public/sessionMachineTarget";
import { isBlankSession } from "../../projects/public/projectReturn";
import { useProjectLinks } from "../../projects/public/projectRepositories";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  getSessions,
  sameOptionalSessionIgnoringStreamingText,
  usePaneSession,
} from "../model/sessionsStore";
import { FLAT_TRANSCRIPT_GLASS } from "../model/transcriptGlass";
import {
  LiveSessionBackground,
  LiveSessionBlocks,
  streamingReplyLength,
} from "./LiveSessionBlocks";
import { LivePromptOutline, LiveTranscriptFind } from "./LiveTranscriptTools";
import type { TranscriptNavigate } from "../model/transcriptFind";
import type { HostSession } from "../../connections";
import { useAdoptedSteerSupport } from "../../connections/public/remoteCapabilities";
import { SharedQueueRecoveryNotice } from "../../connections/public/SharedQueueRecoveryNotice";
export type SessionPaneProps = {
  session: Session;
  workspaceSwitchingSessionId?: string;
  windowMovingSessionIds?: ReadonlySet<string>;
  projectMovingSessionIds?: ReadonlySet<string>;
  ProjectCloneStrip?: ComponentType<{
    sessionId: string;
    onReturnFocus: () => void;
  }>;
  reviewUndoLocked?: boolean;
  visible: boolean;
  focused: boolean;
  addToChatTarget?: boolean;
  receiveTargetedQuotes?: boolean;
  inSplit: boolean;
  composerFocused: boolean;
  composerFocusToken?: number;
  recents: RecentProject[];
  hideProjectPicker?: boolean;
  /** Feature-owned panel: keep the real transcript/composer and hide repository chrome. */
  embedded?: boolean;
  /** The surrounding pane provides the header. */
  hideSessionToolbar?: boolean;
  /** Saved target whose desktop command receipts appear in this transcript. */
  sshActivityServerId?: string;
  /** Crew screen may show the normal composer for its coordinator only. */
  crewCoordinatorChat?: boolean;
  onFocus: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onCwdChange: (sessionId: string, cwd: string) => void;
  onSessionMachineChange?: (sessionId: string, environmentId: string | undefined) => void;
  onBranchChange: (sessionId: string) => void;
  onWorktreeChange?: (sessionId: string, tree: Worktree) => Promise<void>;
  onRemoteSnapshot?: (shellId: string, snapshot?: HostSession) => void;
  /** Live text layered over the pane's filtered Host transcript. */
  remoteTranscript?: {
    subscribe: (listener: () => void) => () => void;
    getSnapshot: () => (blocks: Block[]) => Block[];
  };
  onWorkspaceModeChange: (sessionId: string, mode: WorkspaceMode, base?: string) => void;
  onWorktreeBaseChange: (sessionId: string, base: string) => void;
  /** Start the draft's new worktree from the fetched remote base. */
  onWorktreeBaseRemoteChange?: (sessionId: string, remote: boolean) => void;
  onManageWorktrees?: () => void;
  onModelChange: (sessionId: string, harness: HarnessId, model: string, accountId?: string) => void;
  onModelSettingsChange: (
    sessionId: string,
    settings: Record<string, string>,
    repicked?: string,
  ) => void;
  onRuntimeModeChange: (sessionId: string, mode: RuntimeMode) => void;
  onSubmit: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
  ) => boolean | void;
  onSaveDraft: (sessionId: string, text: string, attachments: Attachment[]) => boolean | void;
  onRemoveDraft: (sessionId: string, draftBlockId: string) => boolean | void;
  onStop: (sessionId: string) => void;
  /** Stop one background item (by tool call id) or all background work (omitted) on the owning Host. */
  onStopBackground?: (callId?: string) => Promise<void>;
  onCompactContext: (sessionId: string) => boolean | Promise<boolean>;
  onNewSession?: (sessionId: string, options?: NewSessionOptions) => void;
  /** Open the picker of conversations Claude Code stored for this project. */
  onResumeProviderSession?: (sessionId: string) => void;
  onPlaceSessionInFolder: (
    sessionId: string,
    target: SessionFolderTarget,
  ) => void | Promise<void | SessionOrganizationResult>;
  onDeleteQueuedMessage: (
    sessionId: string,
    messageId: string,
  ) => import("../model/queueAction").QueueRemoval;
  onEditQueuedMessage: (
    sessionId: string,
    messageId: string,
    text: string,
    attachments: Attachment[],
  ) => void;
  onQueuedMessageEditingChange: (sessionId: string, messageId?: string) => void;
  onReorderQueuedMessages?: (sessionId: string, messageIds: string[]) => void;
  onSteerQueuedMessage: (
    sessionId: string,
    messageId: string,
  ) => import("../model/queueAction").QueueAction;
  onResumeQueue: (sessionId: string) => import("../model/queueAction").QueueAction;
  onUsageLimitResume?: (sessionId: string) => void;
  onUsageLimitResumeAtReset: (sessionId: string, enabled: boolean) => void;
  onUsageLimitDismiss: (sessionId: string) => void;
  onSelectProviderAccount?: (
    sessionId: string,
    provider: ProviderAccountProvider,
    accountId: string,
  ) => void;
  onInboxCardDismiss?: (sessionId: string) => void;
  onLinkedWorkItemUpdateCardDismiss?: (sessionId: string) => void;
  onNoteCardDismiss?: (sessionId: string) => void;
  onHandoffCardDismiss?: (sessionId: string) => void;
  onOpenLinkedWorkItem?: (item: LinkedWorkItem, sessionId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => Promise<boolean>;
  onDeleteSession?: (sessionId: string) => Promise<boolean>;
  onRewindMessage?: (sessionId: string, blockId: string) => Promise<boolean>;
  onApproval: ApprovalDispatch;
  onManageSessionApprovalGrants?: () => void;
  onQuestionReply: (sessionId: string, requestId: number, reply: UserQuestionReply) => void;
  questionDraftScope?: string;
  onQuestionInteraction?: (sessionId: string, requestId: number) => void;
  onOpenFile: OpenFileFn;
  onOpenDiff: (path?: string, session?: { sessionId: string; cwd: string }) => void;
  onOpenPlan: (sessionId: string, blockId: string) => void;
  onBuildPlan: (sessionId: string, blockId: string, target?: PlanBuildTarget) => void;
  onSecondOpinion?: (sessionId: string, target: ModelTarget, turn: Block[]) => void;
  onHandoff?: (sessionId: string, target: ModelTarget, turn: Block[]) => void;
  /** Branches this session at a reply into a new tab. */
  onBranchFromReply?: (sessionId: string, turn: Block[]) => void;
  /** Opens the session a branch was cut from, at that reply. */
  onOpenBranchSource?: (sessionId: string, blockId: string) => void;
  onBtwSubmit?: (
    sessionId: string,
    turn: Block[],
    threadId: string,
    messageId: string,
    text: string,
    model?: string,
    modelSettings?: Record<string, string>,
  ) => boolean | void;
  onBtwRetry?: (sessionId: string, turn: Block[], threadId: string) => void;
  onBtwDelete?: (sessionId: string, turn: Block[], threadId: string) => void;
  onBtwStop?: (sessionId: string, turn: Block[], threadId: string) => void;
  /** The chat's side questions, stored by its Host. Missing when the Host does not offer them. */
  btwThreads?: Parameters<typeof useBtwConversation>[0]["threads"];
  onBtwOpen?: () => void;
  onBtwModelChange?: (
    sessionId: string,
    turn: Block[],
    threadId: string,
    model: string,
    modelSettings: Record<string, string>,
  ) => void;
  onNewTerminal: (sessionId: string) => void;
  onRunProjectAction?: (sessionId: string, action: ProjectAction) => void;
  onRunCode?: CodeExecutionScope["openTerminal"];
  onRunRemoteCode?: CodeExecutionScope["openRemoteTerminal"];
  onPaneDragStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Keeps this transcript mounted after the pane closes. */
  transcriptPool?: TranscriptPool;
  /** Remote history is fetched only when the reader reaches its loaded boundary. */
  remoteHistoryHasMore?: boolean;
  remoteHistoryLoading?: boolean;
  remoteHistoryError?: string;
  onLoadRemoteHistory?: () => Promise<number | void> | void;
  onLoadRemoteBlock?: (blockId: string, revision: number) => Promise<void> | void;
  inlineVisualHost?: InlineVisualHostRoute;
  remoteLifecycleTarget?: RemoteLifecycleTarget;
};

type Props = SessionPaneProps & {
  /** The session runtime is on another machine. */
  remoteSession?: boolean;
  remoteFeatures?: {
    attachments: boolean;
    questionAttachments?: boolean;
    plan: boolean;
    draft: boolean;
    steer?: boolean;
    agentText?: boolean;
  };
  /** An opened host conversation whose transcript has not arrived yet. */
  remoteSessionLoading?: boolean;
  /** Shown in place of the loading spinner when an uncached host session's machine is unavailable. */
  remoteSessionUnavailable?: ReactNode;
  remoteSessionStarted?: boolean;
  remoteSessionRetargetBlocked?: boolean;
  /** A message is on its way to the Host; the Send button shows progress under this name. */
  sendingLabel?: string;
  /** The saved draft shown is not confirmed by the Host yet, so it is not put into the composer. */
  draftUnconfirmed?: boolean;
  /** The Host that has this chat and the files in it. */
  fileEnvironmentId?: string;
  /**
   * Re-points the shell of a blank remote draft at another project of its machine (or "~" for
   * its scratch workspace). `onCwdChange` stays a no-op there: a started remote session keeps its project.
   */
  remoteDraftProjectChange?: SessionPaneProps["onCwdChange"];
  managedWorkspaceCreationReady?: boolean;
  /** A host chat whose last turn the host lost: shows Continue, as a quit turn does locally. */
  interruptedTurn?: boolean;
  /** Why a message to the host cannot be delivered now; Send still tries to reconnect. */
  sendBlockedReason?: string;
  /** Why the host refuses every new message right now; Send and Queue are disabled. */
  sendRefusedReason?: string;
  /** That refusal ends by itself, so the composer does not warn about it. */
  sendWaiting?: boolean;
  allowedModelHarnesses?: readonly HarnessId[];
};

function sameRemoteFeatures(a: Props["remoteFeatures"], b: Props["remoteFeatures"]): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.attachments === b.attachments &&
      a.questionAttachments === b.questionAttachments &&
      a.plan === b.plan &&
      a.draft === b.draft &&
      a.steer === b.steer &&
      a.agentText === b.agentText)
  );
}

export function SessionPane(props: SessionPaneProps) {
  const target = useContext(SessionPanelTargetsContext);
  return target?.sessionIds.includes(props.session.id) ? (
    <SessionPanelTargetHost
      sessionId={props.session.id}
      visible={props.visible}
      focused={props.focused}
      inSplit={props.inSplit}
    />
  ) : (
    <OwnedSessionPane {...props} />
  );
}

const OwnedSessionPane = memo(function OwnedSessionPane(props: SessionPaneProps) {
  useLocale();
  // The shell hands down sessions that lag behind by streamed text. This
  // subscription re-renders the pane for status, approval, tool and other
  // metadata changes, but skips streamed-text frames: the live transcript pieces
  // (`usePaneSessionBlocks`, `LiveSessionBlocks`) subscribe to the text. A hidden
  // pane only follows the shell, so a busy background tab does not re-render on
  // every streamed frame either.
  const live =
    usePaneSession(props.session.id, props.visible, sameOptionalSessionIgnoringStreamingText) ??
    props.session;
  // Keeps identity when a rebuilt session has the same content, so the pane below
  // is not re-rendered for it.
  const paneSession = useStableValue(live, sameSessionIgnoringStreamingText);
  const hostBinding = useHostSessionBinding(props.session);
  // Every session is backed by a Host: another machine's, or this computer's for local projects.
  if (
    hostBinding ||
    isLocalProjectCwd(paneSession.cwd) ||
    paneSession.cwd === "~" ||
    paneSession.remoteExecutionEnvironmentId ||
    isRemoteProjectPath(paneSession.cwd)
  )
    return (
      <RemoteSession
        shell={props.session}
        visible={props.visible}
        onSnapshot={props.onRemoteSnapshot}
        onOpenFile={props.onOpenFile}
        onOpenDiff={props.onOpenDiff}
        onOpenPlan={props.onOpenPlan}
        onSelectMachine={
          !props.embedded &&
          !props.projectMovingSessionIds?.has(paneSession.id) &&
          props.onSessionMachineChange
            ? (environmentId) => props.onSessionMachineChange?.(paneSession.id, environmentId)
            : undefined
        }
        render={(remote) => (
          <LocalSessionPane
            {...props}
            {...remote}
            remoteDraftProjectChange={props.embedded ? undefined : props.onCwdChange}
          />
        )}
      />
    );
  return <LocalSessionPane {...props} session={paneSession} />;
});

function approvalContextFor(getSession: () => Session, dispatch: Props["onApproval"]) {
  return {
    get session() {
      return getSession();
    },
    getSession,
    dispatch,
  };
}

function composerReturnFocus(paneRef: { current: HTMLElement | null }) {
  return {
    get current() {
      return paneRef.current?.querySelector<HTMLElement>("[data-composer-box] textarea") ?? null;
    },
  };
}

const noTranscriptSubscription = () => () => {};
const unchangedTranscript = (blocks: Block[]) => blocks;
const getUnchangedTranscript = () => unchangedTranscript;

function ReadHostTranscript({
  source,
  blocks,
  children,
}: {
  source: SessionPaneProps["remoteTranscript"];
  blocks: Block[];
  children: (blocks: Block[]) => ReactNode;
}) {
  const project = useSyncExternalStore(
    source?.subscribe ?? noTranscriptSubscription,
    source?.getSnapshot ?? getUnchangedTranscript,
    getUnchangedTranscript,
  );
  return <>{children(project(blocks))}</>;
}

function PaneTranscriptBlocks({
  source,
  enabled,
  ...props
}: ComponentProps<typeof LiveSessionBlocks> & { source: SessionPaneProps["remoteTranscript"] }) {
  return (
    <ReadHostTranscript
      source={enabled && props.visible ? source : undefined}
      blocks={props.fallback}
    >
      {(blocks) => <LiveSessionBlocks {...props} enabled={enabled && !source} fallback={blocks} />}
    </ReadHostTranscript>
  );
}

const LocalSessionPane = memo(function LocalSessionPane({
  remoteSession = false,
  remoteTranscript,
  remoteFeatures,
  remoteSessionLoading = false,
  remoteSessionUnavailable,
  remoteSessionStarted = false,
  remoteSessionRetargetBlocked = false,
  remoteDraftProjectChange,
  remoteLifecycleTarget,
  managedWorkspaceCreationReady = false,
  interruptedTurn,
  sendBlockedReason,
  sendRefusedReason,
  sendWaiting,
  sendingLabel,
  draftUnconfirmed = false,
  fileEnvironmentId,
  allowedModelHarnesses,
  session,
  workspaceSwitchingSessionId,
  windowMovingSessionIds,
  projectMovingSessionIds,
  ProjectCloneStrip,
  reviewUndoLocked = false,
  visible,
  focused,
  addToChatTarget = focused,
  receiveTargetedQuotes = false,
  inSplit,
  composerFocused,
  composerFocusToken,
  recents,
  hideProjectPicker,
  embedded = false,
  hideSessionToolbar = false,
  sshActivityServerId,
  crewCoordinatorChat = false,
  onFocus,
  onClose,
  onCwdChange: onCwdChangeProp,
  onSessionMachineChange,
  onBranchChange: onBranchChangeProp,
  onWorktreeChange: onWorktreeChangeProp,
  onWorkspaceModeChange: onWorkspaceModeChangeProp,
  onWorktreeBaseChange: onWorktreeBaseChangeProp,
  onWorktreeBaseRemoteChange: onWorktreeBaseRemoteChangeProp,
  onManageWorktrees,
  onModelChange: onModelChangeProp,
  onModelSettingsChange: onModelSettingsChangeProp,
  onRuntimeModeChange: onRuntimeModeChangeProp,
  onSaveDraft: onSaveDraftProp,
  onRemoveDraft: onRemoveDraftProp,
  onSubmit: onSubmitProp,
  onStop,
  onStopBackground,
  onCompactContext: onCompactContextProp,
  onNewSession: onNewSessionProp,
  onPlaceSessionInFolder: onPlaceSessionInFolderProp,
  onResumeProviderSession: onResumeProviderSessionProp,
  onDeleteQueuedMessage: onDeleteQueuedMessageProp,
  onEditQueuedMessage: onEditQueuedMessageProp,
  onQueuedMessageEditingChange,
  onReorderQueuedMessages: onReorderQueuedMessagesProp,
  onSteerQueuedMessage: onSteerQueuedMessageProp,
  onResumeQueue: onResumeQueueProp,
  onUsageLimitResume: onUsageLimitResumeProp,
  onUsageLimitResumeAtReset: onUsageLimitResumeAtResetProp,
  onUsageLimitDismiss: onUsageLimitDismissProp,
  onSelectProviderAccount: onSelectProviderAccountProp,
  onInboxCardDismiss: onInboxCardDismissProp,
  onLinkedWorkItemUpdateCardDismiss,
  onNoteCardDismiss: onNoteCardDismissProp,
  onHandoffCardDismiss: onHandoffCardDismissProp,
  onOpenLinkedWorkItem,
  onArchiveSession,
  onDeleteSession,
  onApproval,
  onManageSessionApprovalGrants,
  onQuestionReply: onQuestionReplyProp,
  questionDraftScope,
  onQuestionInteraction: onQuestionInteractionProp,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  onBuildPlan,
  onSecondOpinion,
  onHandoff,
  onBranchFromReply,
  onOpenBranchSource,
  onBtwSubmit,
  onBtwRetry,
  onBtwDelete,
  onBtwStop,
  onBtwModelChange,
  btwThreads,
  onBtwOpen,
  onNewTerminal,
  onRunProjectAction,
  onRunCode,
  onRunRemoteCode,
  onPaneDragStart,
  transcriptPool,
  onRewindMessage,
  remoteHistoryHasMore = false,
  remoteHistoryLoading = false,
  remoteHistoryError,
  onLoadRemoteHistory,
  onLoadRemoteBlock,
  inlineVisualHost,
}: Props) {
  const performanceTraceId = useSessionPerformanceTrace(session.id);
  const rootParentRef = useRef<ParentInputHandle | null>(null);
  const rootMutation = <T,>(operation: () => T, original?: ParentAdmission): T | false => {
    const owner = rootParentRef.current;
    if (original) return owner ? owner.continue(original, operation) : false;
    if (owner) return mutateParentInput(owner, operation);
    return canMutateParentInputs(session.id) ? operation() : false;
  };
  const onSubmit = (...args: Parameters<Props["onSubmit"]>) =>
    rootMutation(() => onSubmitProp(...args));
  const onSaveDraft = (...args: Parameters<Props["onSaveDraft"]>) =>
    rootMutation(() => onSaveDraftProp(...args));
  const onRemoveDraft = (...args: Parameters<Props["onRemoveDraft"]>) =>
    rootMutation(() => onRemoveDraftProp(...args));
  const onModelChange = (...args: Parameters<Props["onModelChange"]>) =>
    rootMutation(() => onModelChangeProp(...args));
  const onModelSettingsChange = (...args: Parameters<Props["onModelSettingsChange"]>) =>
    rootMutation(() => onModelSettingsChangeProp(...args));
  const onRuntimeModeChange = (...args: Parameters<Props["onRuntimeModeChange"]>) =>
    rootMutation(() => onRuntimeModeChangeProp(...args));
  const onCwdChange = (...args: Parameters<Props["onCwdChange"]>) =>
    rootMutation(() => onCwdChangeProp(...args));
  const onBranchChange = (...args: Parameters<Props["onBranchChange"]>) =>
    rootMutation(() => onBranchChangeProp(...args));
  const onWorkspaceModeChange = (...args: Parameters<Props["onWorkspaceModeChange"]>) =>
    rootMutation(() => onWorkspaceModeChangeProp(...args));
  const onWorktreeBaseChange = (...args: Parameters<Props["onWorktreeBaseChange"]>) => {
    if (!canMutateParentInputs(session.id)) rootParentRef.current?.();
    return onWorktreeBaseChangeProp(...args);
  };
  const onWorktreeBaseRemoteChange = onWorktreeBaseRemoteChangeProp
    ? (...args: Parameters<NonNullable<Props["onWorktreeBaseRemoteChange"]>>) => {
        if (!canMutateParentInputs(session.id)) rootParentRef.current?.();
        return onWorktreeBaseRemoteChangeProp(...args);
      }
    : undefined;
  const onQuestionReply = (...args: Parameters<Props["onQuestionReply"]>) =>
    rootMutation(() => onQuestionReplyProp(...args));
  const onCompactContext = (...args: Parameters<Props["onCompactContext"]>) =>
    rootMutation(() => onCompactContextProp(...args));
  const onPlaceSessionInFolder = (...args: Parameters<Props["onPlaceSessionInFolder"]>) =>
    rootMutation(() => onPlaceSessionInFolderProp(...args));
  const onDeleteQueuedMessage = (...args: Parameters<Props["onDeleteQueuedMessage"]>) =>
    rootMutation(() => onDeleteQueuedMessageProp(...args));
  const onEditQueuedMessage = (...args: Parameters<Props["onEditQueuedMessage"]>) =>
    rootMutation(() => onEditQueuedMessageProp(...args));
  const onSteerQueuedMessage = (...args: Parameters<Props["onSteerQueuedMessage"]>) =>
    rootMutation(() => onSteerQueuedMessageProp(...args));
  const onResumeQueue = (...args: Parameters<Props["onResumeQueue"]>) =>
    rootMutation(() => onResumeQueueProp(...args));
  const onUsageLimitResumeAtReset = (...args: Parameters<Props["onUsageLimitResumeAtReset"]>) =>
    rootMutation(() => onUsageLimitResumeAtResetProp(...args));
  const onUsageLimitDismiss = (...args: Parameters<Props["onUsageLimitDismiss"]>) =>
    rootMutation(() => onUsageLimitDismissProp(...args));
  const onWorktreeChange = onWorktreeChangeProp
    ? async (...args: Parameters<NonNullable<Props["onWorktreeChange"]>>) => {
        const result = await rootMutation(() => onWorktreeChangeProp(...args));
        if (result === false) throw new Error("Session input is temporarily closed.");
        return result;
      }
    : undefined;
  const onInboxCardDismiss = onInboxCardDismissProp
    ? (...args: Parameters<NonNullable<Props["onInboxCardDismiss"]>>) =>
        rootMutation(() => onInboxCardDismissProp(...args))
    : undefined;
  const onNoteCardDismiss = onNoteCardDismissProp
    ? (...args: Parameters<NonNullable<Props["onNoteCardDismiss"]>>) =>
        rootMutation(() => onNoteCardDismissProp(...args))
    : undefined;
  const onHandoffCardDismiss = onHandoffCardDismissProp
    ? (...args: Parameters<NonNullable<Props["onHandoffCardDismiss"]>>) =>
        rootMutation(() => onHandoffCardDismissProp(...args))
    : undefined;
  const onQuestionInteraction = onQuestionInteractionProp
    ? (...args: Parameters<NonNullable<Props["onQuestionInteraction"]>>) =>
        rootMutation(() => onQuestionInteractionProp(...args))
    : undefined;
  const onResumeProviderSession = onResumeProviderSessionProp
    ? (...args: Parameters<NonNullable<Props["onResumeProviderSession"]>>) =>
        rootMutation(() => onResumeProviderSessionProp(...args))
    : undefined;
  const onReorderQueuedMessages = onReorderQueuedMessagesProp
    ? (...args: Parameters<NonNullable<Props["onReorderQueuedMessages"]>>) =>
        rootMutation(() => onReorderQueuedMessagesProp(...args))
    : undefined;
  const onUsageLimitResume = onUsageLimitResumeProp
    ? (...args: Parameters<NonNullable<Props["onUsageLimitResume"]>>) =>
        rootMutation(() => onUsageLimitResumeProp(...args))
    : undefined;
  const onSelectProviderAccount = onSelectProviderAccountProp
    ? (...args: Parameters<NonNullable<Props["onSelectProviderAccount"]>>) =>
        rootMutation(() => onSelectProviderAccountProp(...args))
    : undefined;
  const onNewSession = onNewSessionProp
    ? (...args: Parameters<NonNullable<Props["onNewSession"]>>) =>
        rootMutation(() => onNewSessionProp(...args))
    : undefined;
  const t = useT();
  const projectLinks = useProjectLinks(recents);
  // Environment ids holding a copy of this project; "" is this computer.
  const projectMachines =
    session.cwd === "~"
      ? undefined
      : projectLinks
          .copiesOf(session.cwd)
          .map((copy) => parseRemotePath(copy)?.environmentId ?? "");
  const orchestrationRuns = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const managed = orchestrationRuns.some(
    (run) =>
      (run.status === "active" || run.status === "paused") &&
      sameCheckout(orchestrationCheckoutCwd(run), sessionWorkCwd(session)),
  );
  const title = sessionDisplayTitle(session.title, session.harness);
  const isEmpty = session.blocks.length === 0;
  const hasMessages = session.blocks.some(
    (block) =>
      (block.role === "user" || block.role === "assistant") && !block.draft && !block.internal,
  );
  const remote = remoteSession;
  const runsHere = useSessionRunsHere(session);
  const adoptedSteerSupported = useAdoptedSteerSupport(
    !remote && !session.busy && session.continuingElsewhere ? session.harness : undefined,
  );
  const activeSessionIdRef = useRef(session.id);
  // The pane's `session` keeps its identity across streamed text, so event-time
  // reads go to the store for the current one (a remote session is not in it).
  const renderedSession = useRef(session);
  const renderedRemote = useRef(remote);
  const renderedTranscript = useRef(remoteTranscript);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publishes the committed session and execution source to rewind and approval handlers without mutating refs during render.
  useLayoutEffect(() => {
    activeSessionIdRef.current = session.id;
    renderedSession.current = session;
    renderedRemote.current = remote;
    renderedTranscript.current = remoteTranscript;
  }, [session, remote, remoteTranscript]);
  const currentSessionRef = useMemo(
    () => currentSessionAccessor(renderedSession, renderedRemote, renderedTranscript),
    [],
  );
  const stableSession = useStableValue(session, sameSessionIgnoringStreamingText);
  const stableBlocks = useStableValue(session.blocks, sameBlocksIgnoringStreamingText);
  const lastUserMessage = useMemo(() => lastUserTurnBlock(stableBlocks), [stableBlocks]);
  // Rows the Host will steer read as sent messages in the transcript, not as queue rows.
  const waitingSteers = useStableValue(waitingSteerRows(session), shallowArrayEqual);
  const editLastTurnSupported = Boolean(
    onRewindMessage &&
    lastUserMessage &&
    canRewindConversation(stableSession, lastUserMessage.id) &&
    !managed &&
    !session.inboxAsk &&
    !session.worktreeRemoved &&
    !sendBlockedReason,
  );
  // `session.blocks` is a new array every streamed frame; these keep one
  // reference while only the streaming text changed, so the memoized Composer
  // and its siblings stay put.
  const turnRecall = useStableValue(
    useMemo(
      () => (editLastTurnSupported ? lastTurnRecall(stableSession) : null),
      [editLastTurnSupported, stableSession],
    ),
    sameLastTurnRecall,
  );
  const stableRemoteFeatures = useStableValue(remoteFeatures, sameRemoteFeatures);
  const stableAllowedHarnesses = useStableValue(allowedModelHarnesses, shallowArrayEqual);
  // Find and the outline read live text only while a search or a card is open.
  const [findSearching, setFindSearching] = useState(false);
  const [findAction, setFindAction] = useState<ExpandingButtonGroupItem | null>(null);
  const [outlineAction, setOutlineAction] = useState<ExpandingButtonGroupItem | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const crewManaged = useCrewManagedSession(session.id);
  const showOwnerComposer =
    !crewManaged || (crewCoordinatorChat && crewManaged.role === "coordinator");
  const draftBlock = useMemo(() => sessionDraftBlock(stableSession), [stableSession]);
  const [draftEditSignal, setDraftEditSignal] = useState<{
    sessionId: string;
    id: string;
    value: LastTurnRecall;
    quiet?: boolean;
  } | null>(null);
  /** The saved message that is sent or put into the composer once its whole text is here. */
  const [wanted, setWanted] = useState<{ id: string; action: "send" | "edit" }>();
  // A saved draft can be sent from the composer. While it cannot, it only stays where it is.
  const draftSendable =
    visible &&
    showOwnerComposer &&
    !managed &&
    !session.busy &&
    !sendingLabel &&
    !session.continuingElsewhere &&
    !session.historyLoading &&
    !session.worktreePreparing &&
    workspaceSwitchingSessionId !== session.id &&
    !windowMovingSessionIds?.has(session.id) &&
    !session.editingQueuedMessageId &&
    !session.queuedMessages?.length &&
    !session.pendingQuestion &&
    !hasPendingApproval(session.blocks) &&
    !session.inboxAsk &&
    !session.worktreeRemoved &&
    !sendBlockedReason;

  // An agent's draft stays a card: in the composer its text would look like the owner's.
  const ownDraft =
    draftBlock && !draftBlock.agentText && !isAppRequestId(draftBlock.id) && !draftUnconfirmed
      ? draftBlock
      : undefined;
  // The Host may send only a part of a long message. Its whole text is loaded before it is edited.
  const wantedBlock = wanted && stableSession.blocks.find((block) => block.id === wanted.id);
  const cutDraft = wantedBlock?.remoteContent
    ? wantedBlock
    : ownDraft?.remoteContent && draftSendable
      ? ownDraft
      : undefined;
  const cutDraftId = cutDraft?.id;
  const cutDraftRevision = cutDraft?.remoteContent?.revision;
  const loadWholeBlock = useStableCallback(onLoadRemoteBlock);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the whole saved message from the Host before it goes into the composer
  useEffect(() => {
    if (!cutDraftId || cutDraftRevision === undefined) return;
    // The pane shows a failure itself, and the message stays in the conversation.
    void Promise.resolve(loadWholeBlock?.(cutDraftId, cutDraftRevision)).catch(() =>
      setWanted((current) => (current?.id === cutDraftId ? undefined : current)),
    );
  }, [cutDraftId, cutDraftRevision, loadWholeBlock]);
  const savedDraftProjection = useSavedDraftProjection(
    session.id,
    ownDraft?.remoteContent ? undefined : ownDraft,
    !draftSendable,
    (block) => {
      const value = userBlockRecall(block);
      // The owner may be typing somewhere else.
      if (value)
        setDraftEditSignal({ sessionId: session.id, id: crypto.randomUUID(), value, quiet: true });
    },
    fileEnvironmentId,
  );
  const projectedDraft = savedDraftProjection.projected;
  useSyncExternalStore(
    subscribeProjectChatBackground,
    projectChatBackgroundRevision,
    projectChatBackgroundRevision,
  );
  const globalBackgroundPath = useSyncExternalStore(
    subscribeChatBackgroundPath,
    loadChatBackgroundPath,
    loadChatBackgroundPath,
  );
  const globalBackgroundEffect = useSyncExternalStore(
    subscribeChatBackgroundPath,
    loadNewThreadBackgroundEffect,
    loadNewThreadBackgroundEffect,
  );
  const globalBackgroundScope = useSyncExternalStore(
    subscribeThemeStorage,
    loadChatBackgroundScope,
    loadChatBackgroundScope,
  );
  // A string snapshot keeps the store read stable while the stored settings are unchanged.
  const projectBackgroundJson = useSyncExternalStore(
    subscribeProjectChatBackground,
    () =>
      JSON.stringify(
        (remoteSession
          ? null
          : loadProjectChatBackgroundSettings(sessionAppearanceKey(session.id))) ??
          loadProjectChatBackgroundSettings(projectKey(session.cwd)),
      ),
    () => "null",
  );
  const projectBackground: {
    path: string;
    emptyOpacity: number;
    sessionOpacity: number;
    scope: string;
    effect: Parameters<typeof useProjectBackgroundEffect>[1];
  } | null = JSON.parse(projectBackgroundJson);
  // RemoteSession supplies the owning Host's selection. An unset remote account
  // leaves the default to that Host.
  const sessionAccountId = useSyncExternalStore(subscribeProviderAccounts, () =>
    remoteSession
      ? session.providerAccountId
      : supportsProviderAccounts(session.harness)
        ? sessionProviderAccountId(session.harness, session)
        : undefined,
  );
  const projectBackgroundImageRevision = useSyncExternalStore(
    subscribeProjectChatBackground,
    projectChatBackgroundImageRevision,
    projectChatBackgroundImageRevision,
  );
  const projectBackgroundUrl = useProjectBackgroundEffect(
    projectBackground?.path ?? null,
    projectBackground?.effect ?? "none",
    projectBackgroundImageRevision,
  );
  const projectBackgroundPresent = !!projectBackground;
  const projectBackgroundEmptyOpacity = projectBackground?.emptyOpacity;
  const projectBackgroundSessionOpacity = projectBackground?.sessionOpacity;
  const projectBackgroundStyle = useMemo(
    () =>
      projectBackgroundPresent
        ? ({
            "--chat-background-image": projectBackgroundUrl
              ? `url(${JSON.stringify(projectBackgroundUrl)})`
              : "none",
            "--chat-background-empty-opacity": String(projectBackgroundEmptyOpacity),
            "--chat-background-session-opacity": String(projectBackgroundSessionOpacity),
          } as CSSProperties)
        : undefined,
    [
      projectBackgroundPresent,
      projectBackgroundUrl,
      projectBackgroundEmptyOpacity,
      projectBackgroundSessionOpacity,
    ],
  );
  const approve = useCallback(
    (requestId: number, decision: ApprovalDecision) => onApproval(session.id, requestId, decision),
    [onApproval, session.id],
  );
  const readCurrentSession = useStableCallback(() => currentSessionRef.current);
  const approvalContext = approvalContextFor(readCurrentSession, onApproval);
  const replyQuestion = useCallback(
    (requestId: number, reply: UserQuestionReply) => onQuestionReply(session.id, requestId, reply),
    [onQuestionReply, session.id],
  );
  const openPlan = useCallback(
    (blockId: string) => onOpenPlan(session.id, blockId),
    [onOpenPlan, session.id],
  );
  const buildPlan = useCallback(
    (blockId: string, target?: PlanBuildTarget) => onBuildPlan(session.id, blockId, target),
    [onBuildPlan, session.id],
  );
  const jumpToBottomRef = useRef<(() => void) | null>(null);
  const transcriptScope = useRef<HTMLDivElement>(null);
  const [transcriptScroller, setTranscriptScroller] = useState<HTMLDivElement | null>(null);
  const focusPane = useCallback(() => onFocus(session.id), [onFocus, session.id]);
  const {
    quoteRequest,
    addSelectionToChat,
    acknowledgeQuote,
    snapshot: quoteSnapshot,
  } = useQuoteRequests(
    rootParentRef,
    addToChatTarget,
    receiveTargetedQuotes ? session.id : undefined,
  );
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  // The reader scrolled away from the end (from the transcript's follow owner).
  const [readingHistory, setReadingHistory] = useState(false);
  // One owner for "the earlier turn is being edited"; the Composer receives it.
  const [editingLastTurn, setEditingLastTurn] = useEditingLastTurn(
    session.id,
    editLastTurnSupported,
  );
  const {
    pendingRewind,
    rewindingMessage,
    rewindError,
    filePlan,
    filePlanLoading,
    rewindMode,
    fileRevertNotice,
    dismissFileRevertNotice,
    rewindDraftSignal,
    requestMessageRewind,
    rewindLastTurnToDraft,
    confirmMessageRewind,
    cancelRewind,
    acknowledgeDraftSignal,
    snapshot: rewindSnapshot,
  } = useMessageRewind({
    session,
    managed,
    sendBlockedReason,
    lastUserMessage,
    onRewindMessage,
    rootParentRef,
    activeSessionIdRef,
    currentSessionRef,
  });
  // Restore a saved run for this lead; its agents render on the sidebar card.
  useEffect(() => {
    if (runsHere && !session.inboxAsk && !session.worktreeRemoved)
      void orchestrator.show(session.id).catch(console.error);
  }, [runsHere, session.id, session.inboxAsk, session.worktreeRemoved]);
  const btwAvailable =
    !!btwThreads &&
    !isEmpty &&
    !managed &&
    !session.inboxAsk &&
    !session.worktreeRemoved &&
    !!onBtwSubmit &&
    !!onBtwRetry &&
    (supportsBtwHarness(session.harness) || btwThreads.length > 0);
  const btw = useBtwConversation({
    parentSessionId: session.id,
    available: btwAvailable,
    threads: btwThreads,
    onOpen: onBtwOpen,
    blocks: stableBlocks,
    harness: session.harness,
    managed,
    model: session.model,
    modelSettings: session.modelSettings,
    onSubmit: (turn, threadId, messageId, text, model, modelSettings) =>
      onBtwSubmit?.(session.id, turn, threadId, messageId, text, model, modelSettings),
    onRetry: (turn, threadId) => onBtwRetry?.(session.id, turn, threadId),
    onDelete: (turn, threadId) => onBtwDelete?.(session.id, turn, threadId),
    onStop: (turn, threadId) => onBtwStop?.(session.id, turn, threadId),
    onModelChange: (turn, threadId, model, modelSettings) =>
      onBtwModelChange?.(session.id, turn, threadId, model, modelSettings),
  });
  const onJumpToBottomReady = useCallback((jump: (() => void) | null) => {
    jumpToBottomRef.current = jump;
  }, []);
  const revealBlockRef = useRef<((blockId: string) => boolean) | null>(null);
  const onRevealReady = useCallback((reveal: ((blockId: string) => boolean) | null) => {
    revealBlockRef.current = reveal;
  }, []);
  const revealBlock = useCallback(
    (blockId: string) => revealBlockRef.current?.(blockId) ?? false,
    [],
  );
  const navigateBlockRef = useRef<TranscriptNavigate | null>(null);
  const [navigatorReady, setNavigatorReady] = useState(false);
  const onNavigateReady = useCallback((navigate: TranscriptNavigate | null) => {
    navigateBlockRef.current = navigate;
    setNavigatorReady(navigate !== null);
  }, []);
  const navigateBlock = useCallback<TranscriptNavigate>(
    (blockId, query, occurrence) => navigateBlockRef.current?.(blockId, query, occurrence) ?? false,
    [],
  );
  // The dock's rows: bring the run into view, and open it once it is there.
  const showAgentInTranscript = useCallback(
    (blockId: string) => {
      requestOpenSubagent(blockId);
      return navigateBlock(blockId);
    },
    [navigateBlock],
  );
  const submitToChild = (
    sessionId: string,
    text: string,
    options: ComposerTurnOptions,
    attachments: Attachment[] = [],
    admission?: ParentAdmission,
  ) => rootMutation(() => onSubmitProp(sessionId, text, attachments, options), admission);
  const subagentOpen = useContext(SubagentOpenContext);
  const openNativeSubagentTab = subagentOpen
    ? (block: Block, placement?: "pane" | "workspace") => {
        subagentOpen.openTab({
          parentSessionId: session.id,
          blockId: block.id,
          title: isAdvisorBlock(block) ? t("Advisor") : subagentName(block),
          cwd: sessionWorkCwd(session),
          projectCwd: session.cwd,
          harness: session.harness,
          placement,
        });
      }
    : undefined;
  const openDelegatedSubagentTab = subagentOpen
    ? (childId: string, placement?: "pane" | "workspace") => {
        const child = getSessions().find((entry) => entry.id === childId);
        subagentOpen.openTab({
          parentSessionId: session.id,
          childSessionId: childId,
          title: child ? delegatedAgentBlock(child).text : t("Subagent"),
          cwd: child ? sessionWorkCwd(child) : sessionWorkCwd(session),
          projectCwd: session.cwd,
          harness: child?.runningModelTarget?.harness ?? child?.harness,
          placement,
        });
      }
    : undefined;
  const subagentSheet = useSubagentSheet(
    stableBlocks,
    visible,
    openNativeSubagentTab ? (block) => openNativeSubagentTab(block) : undefined,
  );
  const closeSubagentSheet = subagentSheet.close;
  // Claude can end one task on its own; the others only end the whole turn.
  const perItemStop = canStopHarnessBackgroundWork(session.harness);
  const stopBackground = useStableCallback((callId?: string) =>
    onStopBackground
      ? onStopBackground(callId)
      : stopHarnessBackgroundWork(session.harness, session.id, callId),
  );
  // Only one sheet over the pane at a time: a side question takes over.
  // Cross-provider children are sessions of their own: dock rows, a panel and Stop.
  const { delegated, delegatedAgents, openDockAgent, stopDockAgent, stopDockAll } = useDockActions({
    sessionId: session.id,
    blocks: stableBlocks,
    busy: !!session.busy,
    perItemStop,
    stopBackground,
    onStop,
    onSubmitToSession: submitToChild,
    native: subagentSheet,
    btwOpen: btw.open,
    onOpenDelegatedTab: openDelegatedSubagentTab
      ? (childId) => openDelegatedSubagentTab(childId)
      : undefined,
  });
  const sessionSubagentRows = useMemo(
    () => sessionSubagents(stableBlocks, !!session.busy, delegatedAgents),
    [stableBlocks, session.busy, delegatedAgents],
  );
  const jumpRequest = useSyncExternalStore(
    subscribeTranscriptJump,
    () => peekTranscriptJump(session.id),
    () => null,
  );
  const hasEarlierHistory = remoteHistoryHasMore;
  const readEarlierHistory = onLoadRemoteHistory;
  const loadEarlierHistory = useStableCallback(onLoadRemoteHistory);
  useCitedTurnHistory({
    visible,
    jump: jumpRequest,
    blocks: stableBlocks,
    hasMore: hasEarlierHistory,
    loading: remoteHistoryLoading,
    error: remoteHistoryError,
    load: readEarlierHistory,
  });
  useEffect(() => {
    if (!visible || !navigatorReady || !jumpRequest) return;
    const frame = requestAnimationFrame(() => {
      if (navigateBlock(jumpRequest.blockId, jumpRequest.query)) {
        clearTranscriptJump(session.id, jumpRequest.token);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, navigatorReady, jumpRequest, navigateBlock, session.id, stableBlocks]);
  const notesEnabled = useSyncExternalStore(subscribeNotesEnabled, loadNotesEnabled, () => true);
  const notesPanelOpen = useSyncExternalStore(subscribeNotesPanel, getNotesPanelOpen, () => false);
  // One panel, docked beside the focused pane, so a split never shows two.
  const showNotesPanel = notesEnabled && notesPanelOpen && visible && focused;
  const paneRef = useRef<HTMLDivElement>(null);
  const setPane = useCallback((node: HTMLDivElement | null) => {
    paneRef.current = node;
    // The layer can mount after its layout leaf was last rendered.
    syncPaneBackground(node?.closest<HTMLElement>("[data-pane-leaf]"), node);
  }, []);
  const notesPanelWasShown = useRef(false);
  useEffect(() => {
    // Closing the panel from the keyboard hands focus back to the composer.
    if (notesPanelWasShown.current && !showNotesPanel && visible && focused) {
      paneRef.current?.querySelector<HTMLTextAreaElement>("[data-composer-box] textarea")?.focus();
    }
    notesPanelWasShown.current = showNotesPanel;
  }, [showNotesPanel, visible, focused]);
  const saveNote = useCallback(
    async (text: string) => {
      const sessionTitle = sessionDisplayTitle(session.title, session.harness);
      await createNote({
        title: sessionTitle && sessionTitle !== "New session" ? sessionTitle : noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.harness, session.id, session.title],
  );
  const saveSelectionNote = useCallback(
    async (text: string) => {
      await createNote({
        title: noteTitle(text),
        body: text,
        sourceSessionId: session.id,
        sourceCwd: session.cwd,
      });
    },
    [session.cwd, session.id],
  );

  const workCwd = sessionWorkCwd(session);
  const reviewApplicable = !session.inboxAsk && !session.worktreeRemoved && !draftBlock;
  const showReview = useSessionReviewEligibility(session.cwd, reviewApplicable ? workCwd : "");
  // Only a blank chat has another place for the composer (the hero). It never depends on a block:
  // a message being sent or a saved draft must not take the message box away. Split panes keep
  // the centered hero too, so an empty split never shows a dead void above a docked composer.
  const dockComposer =
    remoteSessionLoading ||
    Boolean(remoteSessionUnavailable) ||
    !isEmpty ||
    embedded ||
    !!session.inboxAsk;
  // A blank local draft chooses its project from the hero heading instead of the chip row.
  // A remote draft picks among its machine's projects while nothing has started on the host.
  const remoteDraftRetargetable =
    !!remoteDraftProjectChange &&
    !remoteSessionStarted &&
    !remoteSessionRetargetBlocked &&
    !session.hostBinding?.created &&
    !session.providerSessionId &&
    !session.queuedMessages?.length &&
    isBlankSession(session);
  // A blank docked chat has no hero heading, so it changes project from the chip.
  const showDeckProjectPicker = isEmpty && !managed && remoteDraftRetargetable;
  const projectInHero =
    isEmpty &&
    !dockComposer &&
    !embedded &&
    !session.inboxAsk &&
    !managed &&
    (!remoteSession || remoteDraftRetargetable);
  const {
    centeredRef: composerCenteredRef,
    dockedRef: composerDockedRef,
    captureLaunch: captureComposerLaunch,
  } = useComposerDockMotion(dockComposer);
  const composerEngagement = useComposerEngagement(composerDockedRef);
  // Reading history with focus elsewhere: the one mounted composer shows its
  // compact geometry. Anything needing the full layout keeps it.
  const composerReading = composerReadingActive({
    readingHistory: readingHistory && dockComposer && !isEmpty,
    engaged: composerEngagement.engaged,
    blocked: !!session.pendingQuestion || editingLastTurn || btw.open,
  });
  useComposerReadingMotion(composerDockedRef, dockComposer, composerReading);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep --transcript-dock-clearance synced with the floating composer dock's ResizeObserver before transcript scroll layout runs.
  useLayoutEffect(() => {
    const scope = transcriptScope.current;
    if (!scope) return;
    const dock = dockComposer ? composerDockedRef.current : null;
    if (!dock) {
      scope.style.removeProperty("--transcript-dock-clearance");
      return;
    }
    if (!visible) return;
    const measure = () => Math.max(dock.getBoundingClientRect().height, dock.offsetHeight);
    const sync = (height: number) => {
      // Hidden or parked tabs measure 0; never clobber a valid clearance with 0px.
      if (!Number.isFinite(height) || height <= 0) return;
      scope.style.setProperty("--transcript-dock-clearance", `${Math.ceil(height)}px`);
    };
    const initial = measure();
    sync(initial);
    // When a hidden tab becomes visible, layout can settle on the next animation frame.
    let frame = 0;
    if (visible && initial <= 0) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync(measure());
      });
    }
    const stop = observeResize(dock, (entry) => {
      const height = entry.borderBoxSize?.[0]?.blockSize || measure() || entry.contentRect.height;
      sync(height);
    });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      stop();
    };
  }, [dockComposer, composerDockedRef, visible]);
  // Typing never re-renders this pane: the hook commits only presence and the consumed
  // seed, and hands the latest text to the closure snapshot on demand.
  const {
    present: composerDraftPresent,
    initialDraft: composerDraftSeed,
    text: composerDraftText,
    change: setComposerDraftState,
  } = useSessionComposerDraft(
    session.id,
    // A blank chat can move its composer between the hero and the dock (for example while
    // loading a remote session); that remount must keep the typed draft. Sending leaves the
    // blank state, so the sent text is never offered again.
    isEmpty ? (dockComposer ? "dock" : "hero") : undefined,
  );
  const parentChanged = useParentInputClosure({
    kind: "session-parent",
    sessionId: session.id,
    // Replaced, never mutated, by the session store: streamed-token renders skip their deep compare.
    stableKeys: [
      "composerSeed",
      "inboxCard",
      "noteCard",
      "handoffCard",
      "pendingQuestion",
      "submittedQuestions",
      "modelSettings",
    ],
    snapshot: () => ({
      draft: composerDraftText(),
      committedDraftPresent: composerDraftPresent,
      composerSeed: session.composerSeed,
      inboxCard: session.inboxCard,
      noteCard: session.noteCard,
      handoffCard: session.handoffCard,
      pendingQuestion: session.pendingQuestion,
      submittedQuestions: session.submittedQuestions,
      questionDraftScope,
      ...quoteSnapshot(),
      editingLastTurn,
      ...rewindSnapshot(),
      harness: session.harness,
      model: session.model,
      modelSettings: session.modelSettings,
      runtimeMode: session.runtimeMode,
    }),
  });
  useLayoutEffect(() => {
    rootParentRef.current = parentChanged;
  }, [parentChanged]);
  // Composer is memoized: every handler keeps one identity and calls the
  // latest closure, so it re-renders only when something it shows changed.
  const composerDraftChange = useStableCallback((text: string) => {
    setComposerDraftState(text);
    setComposerDraft(session.id, text);
    parentChanged();
  });
  const composerInboxCardDismiss = useStableCallback(() => onInboxCardDismiss?.(session.id));
  const composerNoteCardDismiss = useStableCallback(() => onNoteCardDismiss?.(session.id));
  const composerHandoffCardDismiss = useStableCallback(() => onHandoffCardDismiss?.(session.id));
  const composerQuestionInteraction = useStableCallback((id: number) =>
    onQuestionInteraction?.(session.id, id),
  );
  const composerFocus = useStableCallback(() => onFocus(session.id));
  const composerNewSession = useStableCallback(
    (options?: NewSessionOptions, original?: ParentAdmission) =>
      original
        ? rootMutation(() => onNewSessionProp?.(session.id, options), original)
        : onNewSession?.(session.id, options),
  );
  const heroProjectChange = useStableCallback((cwd: string) =>
    remoteSession ? remoteDraftProjectChange?.(session.id, cwd) : onCwdChange(session.id, cwd),
  );
  const composerBranchChange = useStableCallback(() => onBranchChange(session.id));
  const composerWorktreeChange = useStableCallback(
    onWorktreeChangeProp ? (tree: Worktree) => onWorktreeChange!(session.id, tree) : undefined,
  );
  const recoveryErrorId =
    session.worktreeRemoved && onWorktreeChangeProp && looksLikeProject(session.cwd)
      ? worktreeRecoveryErrorId(session.blocks)
      : undefined;
  const composerWorkspaceModeChange = useStableCallback((mode: WorkspaceMode, base?: string) =>
    onWorkspaceModeChange(session.id, mode, base),
  );
  const composerWorktreeBaseChange = useStableCallback((base: string) =>
    onWorktreeBaseChange(session.id, base),
  );
  const composerWorktreeBaseRemoteChange = useStableCallback(
    onWorktreeBaseRemoteChangeProp
      ? (remote: boolean) => onWorktreeBaseRemoteChange!(session.id, remote)
      : undefined,
  );
  const hasTerminal = useHasSessionTerminal(session);
  const composerNewTerminal = useStableCallback(() => onNewTerminal(session.id));
  const composerModelChange = useStableCallback(
    (harness: HarnessId, model: string, accountId?: string) =>
      onModelChange(session.id, harness, model, accountId),
  );
  const composerModelSettingsChange = useStableCallback(
    (settings: Record<string, string>, repicked?: string) =>
      onModelSettingsChange(session.id, settings, repicked),
  );
  const composerRuntimeModeChange = useStableCallback((mode: RuntimeMode) =>
    onRuntimeModeChange(session.id, mode),
  );
  const composerSaveDraft = useStableCallback(
    (text: string, attachments: Attachment[], original?: ParentAdmission) =>
      original
        ? rootMutation(() => onSaveDraftProp(session.id, text, attachments), original)
        : onSaveDraft(session.id, text, attachments),
  );
  const submitTurn = useStableCallback(
    (
      text: string,
      attachments: Attachment[],
      options?: ComposerTurnOptions,
      original?: ParentAdmission,
    ) => {
      const accepted = original
        ? rootMutation(() => onSubmitProp(session.id, text, attachments, options), original)
        : onSubmit(session.id, text, attachments, options);
      // The owner's own message is the newest one: a page of older messages must not hide it.
      // After this event: the composer still has to let go of the text.
      if (accepted !== false) queueMicrotask(() => jumpToBottomRef.current?.());
      return accepted;
    },
  );
  const submitMcpApp = useStableCallback((text: string) => {
    // MCP Apps can offer chat messages, not commands that act on the session.
    if (
      !visible ||
      !showOwnerComposer ||
      managed ||
      isClearSessionCommand(text) ||
      isCompactCommand(text) ||
      consumeOperatorCommand(text).matched
    )
      return false;
    return submitTurn(text, [], { intent: "default" });
  });
  // Only what the message box sends can be its saved draft.
  const composerSubmit = useStableCallback(
    (
      text: string,
      attachments: Attachment[],
      options?: ComposerTurnOptions,
      original?: ParentAdmission,
    ) => {
      if (!dockComposer) captureComposerLaunch();
      if (
        draftBlock &&
        projectedDraft &&
        !session.busy &&
        !sendingLabel &&
        // A command is another message and leaves the draft alone. So does one with a card
        // (RemoteSession).
        !options?.shell &&
        !isClearSessionCommand(text) &&
        !consumeOperatorCommand(text).matched &&
        !options?.draftBlockId
      ) {
        const { onSendRejected } = options ?? {};
        options = {
          ...options,
          draftBlockId: draftBlock.id,
          ...(onSendRejected
            ? {
                onSendRejected: () => {
                  const restored = onSendRejected();
                  if (restored) savedDraftProjection.tie();
                  return restored;
                },
              }
            : {}),
        };
      }
      const accepted = submitTurn(text, attachments, options, original);
      if (accepted === false && options?.draftBlockId) queueMicrotask(savedDraftProjection.tie);
      return accepted;
    },
  );
  const composerBtwCommand = useStableCallback(btw.openWith);
  const relayBlock = subagentSheet.block && subagentRelayBlock(session, subagentSheet.block);
  const subagentRelayBlockedReason =
    sendBlockedReason ||
    (managed || session.inboxAsk || session.worktreeRemoved || editingLastTurn
      ? t("Messaging is unavailable in this conversation.")
      : relayBlock && subagentRelayBlockText(relayBlock, t));
  const subagentRelay = useSubagentRelay({
    sessionId: session.id,
    block: subagentSheet.block,
    blocked: !!subagentRelayBlockedReason,
    deliver: async (message) =>
      (await remoteSessionActions(session.id)?.subagentMessage?.(message)) ?? {
        state: "refused" as const,
        reason: t("Wait for this conversation to load, then try again."),
      },
  });
  const composerStop = useStableCallback(() => onStop(session.id));
  const composerCompactContext = useStableCallback((original?: ParentAdmission) =>
    original
      ? rootMutation(() => onCompactContextProp(session.id), original)
      : onCompactContext(session.id),
  );
  const composerPlaceInFolder = useStableCallback((target: SessionFolderTarget) =>
    onPlaceSessionInFolder(session.id, target),
  );
  const composerResumeProviderSession = useStableCallback(
    onResumeProviderSessionProp
      ? (original?: ParentAdmission) =>
          original
            ? rootMutation(() => onResumeProviderSessionProp?.(session.id), original)
            : onResumeProviderSession!(session.id)
      : undefined,
  );
  const composerDeleteQueuedMessage = useStableCallback((messageId: string) =>
    onDeleteQueuedMessage(session.id, messageId),
  );
  const composerEditQueuedMessage = useStableCallback(
    (messageId: string, text: string, attachments: Attachment[]) =>
      onEditQueuedMessage(session.id, messageId, text, attachments),
  );
  const composerQueuedMessageEditingChange = useStableCallback((messageId?: string) =>
    onQueuedMessageEditingChange(session.id, messageId),
  );
  const composerReorderQueuedMessages = useStableCallback(
    onReorderQueuedMessagesProp
      ? (messageIds: string[], original?: ParentAdmission) =>
          original
            ? rootMutation(() => onReorderQueuedMessagesProp!(session.id, messageIds), original)
            : onReorderQueuedMessages!(session.id, messageIds)
      : undefined,
  );
  const composerSteerQueuedMessage = useStableCallback((messageId: string) =>
    onSteerQueuedMessage(session.id, messageId),
  );
  const composerResumeQueue = useStableCallback(() => onResumeQueue(session.id));
  const composerUsageLimitResume = useStableCallback(() => onUsageLimitResume?.(session.id));
  const composerUsageLimitResumeAtReset = useStableCallback((enabled: boolean) =>
    onUsageLimitResumeAtReset(session.id, enabled),
  );
  const composerUsageLimitDismiss = useStableCallback(() => onUsageLimitDismiss(session.id));
  const [modelPickerOpenRequest, setModelPickerOpenRequest] = useState(0);
  const composerSelectProviderAccount = useStableCallback(
    (provider: ProviderAccountProvider, accountId: string) =>
      onSelectProviderAccount?.(session.id, provider, accountId),
  );
  const composerPromptHistory = useStableCallback(() =>
    userPromptHistory(currentSessionRef.current),
  );
  const continueInterruptedTurn = useStableCallback(() =>
    onSubmit(session.id, CONTINUE_PROMPT, []),
  );
  const ownerStopped = isOwnerStoppedLatestTurn(stableSession);
  const resumeStoppedTurn = useStableCallback(() => {
    claimAutoContinue(session.id);
    continueInterruptedTurn();
  });
  const resumeLegacyCreditTurn = useStableCallback(() => onSubmit(session.id, RESUME_PROMPT, []));
  const [pendingModelContinue, setPendingModelContinue] = useState<{
    sessionId: string;
    harness: HarnessId;
    model: string;
    legacyCredit: boolean;
  } | null>(null);
  const composerContinueWithModel = useStableCallback((harness: HarnessId, model: string) => {
    setPendingModelContinue({
      sessionId: session.id,
      harness,
      model,
      legacyCredit: !session.usageLimit,
    });
    onModelChange(session.id, harness, model);
  });
  const sessionBusy = !!session.busy;
  const turnOpen = dockTurnOpen(session);
  // Pull requests the transcript and composer line name open in this session's linked panel.
  const openPullRequestPanel = onOpenLinkedWorkItem
    ? (item: LinkedWorkItem) => onOpenLinkedWorkItem(item, session.id)
    : null;
  const openPullRequest = usePullRequestOpener(session.cwd, openPullRequestPanel);
  const hasPendingQuestion = !!session.pendingQuestion;
  const dockAtEnd = !showJumpToBottom;
  const rewindableMessageIds = useStableValue(
    useMemo(() => {
      if (
        !onRewindMessage ||
        managed ||
        stableSession.inboxAsk ||
        stableSession.worktreeRemoved ||
        sendBlockedReason
      )
        return [];
      const messages = stableSession.blocks.filter(
        (block) => block.role === "user" && !block.draft && !block.internal,
      );
      // The conversation guards are shared by every accepted user message.
      if (!messages.length || !canRewindConversation(stableSession, messages[0].id)) return [];
      return messages.flatMap((block) => (block.questionAnswers?.length ? [] : [block.id]));
    }, [stableSession, onRewindMessage, managed, sendBlockedReason]),
    shallowArrayEqual,
  );
  // Render predicates must change identity when their result changes so memoized
  // historical turns update after an async permission/preparation gate clears.
  const canRewindMessage = useCallback(
    (blockId: string) => rewindableMessageIds.includes(blockId),
    [rewindableMessageIds],
  );
  const rewindMessage = useStableCallback((block: Block, action: "return" | "edit") =>
    requestMessageRewind(block, action),
  );
  const sendDraft = useStableCallback((block: Block) => {
    if (block.remoteContent) {
      setWanted({ id: block.id, action: "send" });
      return true;
    }
    return onSubmit(session.id, block.text, block.attachments ?? [], { draftBlockId: block.id });
  });
  const removeDraft = useStableCallback((block: Block) => onRemoveDraft(session.id, block.id));
  // Puts the owner's saved draft into the composer, or takes a message in doubt out of the
  // conversation: its text and files return as unsent input.
  const editDraft = useStableCallback((block: Block) => {
    if (block.remoteContent) {
      setWanted({ id: block.id, action: "edit" });
      return true;
    }
    if (block.id === ownDraft?.id) {
      savedDraftProjection.putBack(block);
      return true;
    }
    const value = userBlockRecall(hostFiles(block, fileEnvironmentId));
    if (!value) return false;
    if (onRemoveDraft(session.id, block.id) === false) return false;
    setDraftEditSignal({ sessionId: session.id, id: crypto.randomUUID(), value });
    return true;
  });
  const wantedWhole = wantedBlock?.remoteContent ? undefined : wantedBlock;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- finishes Send draft or Put in message box once the Host's whole message is here
  useEffect(() => {
    if (!wanted || !wantedWhole) return;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- The request is over, whether or not it can be done now.
    setWanted(undefined);
    if (wanted.action === "send") sendDraft(wantedWhole);
    else editDraft(wantedWhole);
  }, [wanted, wantedWhole, sendDraft, editDraft]);
  const recalledMessageApplied = useStableCallback((id: string) => {
    acknowledgeDraftSignal(id);
    setDraftEditSignal((current) => (current?.id === id ? null : current));
  });
  const secondOpinion = useStableCallback((target: ModelTarget, turn: Block[]) =>
    onSecondOpinion?.(session.id, target, turn),
  );
  const handoff = useStableCallback((target: ModelTarget, turn: Block[]) =>
    onHandoff?.(session.id, target, turn),
  );
  const branchSession = useStableCallback((turn: Block[]) => onBranchFromReply?.(session.id, turn));
  const openBranchSource = useStableCallback((sourceId: string, blockId: string) =>
    onOpenBranchSource?.(sourceId, blockId),
  );
  const branchBlockedReason = useStableCallback((turn: readonly Block[]) =>
    branchBlockedReasonOf(stableSession, turn),
  );
  const branch: TranscriptBranch | undefined =
    onBranchFromReply && !session.inboxAsk
      ? {
          blockedReason: branchBlockedReason,
          branch: branchSession,
          openSource: openBranchSource,
        }
      : undefined;
  const subagentsRunning = delegatedAgents.some((agent) => agent.status === "running");
  const latestTurnAccessory = useMemo(
    () => (
      <LatestTurnAccessory
        session={stableSession}
        blocked={managed || editingLastTurn || !!sendBlockedReason}
        agentTextSupported={stableRemoteFeatures?.agentText}
        onSubmit={submitTurn}
        showReview={showReview}
        sessionId={session.id}
        cwd={workCwd}
        enabled={visible}
        // Subagents still write to the checkout: review and Undo wait for the last one.
        busy={!!session.busy || subagentsRunning}
        undoLockReason={
          reviewUndoLocked
            ? "session"
            : orchestrationLocksUndo(orchestrationRuns, session.id)
              ? "orchestration"
              : undefined
        }
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    ),
    [
      stableSession,
      managed,
      editingLastTurn,
      sendBlockedReason,
      stableRemoteFeatures?.agentText,
      submitTurn,
      showReview,
      session.id,
      session.busy,
      subagentsRunning,
      workCwd,
      visible,
      reviewUndoLocked,
      orchestrationRuns,
      onOpenFile,
      onOpenDiff,
    ],
  );
  const providerGoalCommand = useStableCallback((command: SessionProviderGoalCommand) =>
    onSubmit(session.id, command, [], { intent: "default" }),
  );
  const goalControl = stableSession.providerGoal ? (
    <SessionProviderGoal
      key={`${session.id}:${session.providerSessionId}`}
      session={stableSession}
      blockedReason={
        sendBlockedReason ||
        (managed ||
        editingLastTurn ||
        stableSession.worktreeRemoved ||
        stableSession.inboxAsk ||
        rewindingMessage ||
        workspaceSwitchingSessionId === session.id ||
        windowMovingSessionIds?.has(session.id)
          ? t("Messaging is unavailable in this conversation.")
          : undefined)
      }
      onCommand={providerGoalCommand}
    />
  ) : undefined;
  const [dismissedChoice, setDismissedChoice] = useState<{
    sessionId: string;
    blockId: string;
  } | null>(null);
  const canShowChoices =
    !session.pendingQuestion &&
    dockComposer &&
    showOwnerComposer &&
    !managed &&
    !session.worktreeRemoved &&
    !session.inboxAsk &&
    !sendBlockedReason &&
    !editingLastTurn &&
    !rewindingMessage;
  const canReplyInlineChoice = canShowChoices && !session.busy;
  const projectChoiceBlocks = useSyncExternalStore(
    canReplyInlineChoice && remoteTranscript
      ? remoteTranscript.subscribe
      : noTranscriptSubscription,
    canReplyInlineChoice && remoteTranscript
      ? remoteTranscript.getSnapshot
      : getUnchangedTranscript,
    getUnchangedTranscript,
  );
  const choiceCandidate = canReplyInlineChoice
    ? latestTrailingChoices(remoteTranscript ? projectChoiceBlocks(session.blocks) : stableBlocks)
    : null;
  const activeInlineChoices = useStableValue(
    choiceCandidate &&
      !(
        dismissedChoice?.sessionId === session.id &&
        dismissedChoice.blockId === choiceCandidate.blockId
      )
      ? choiceCandidate
      : null,
    sameLatestInlineChoices,
  );
  const dismissInlineChoices = useStableCallback(() => {
    if (activeInlineChoices) {
      setDismissedChoice({ sessionId: session.id, blockId: activeInlineChoices.blockId });
    }
  });
  const queueVisible =
    showOwnerComposer &&
    (dockComposer || (isEmpty && !embedded && !session.inboxAsk && !remoteSessionLoading));
  const reviewRow = session.queuedMessages?.find((row) => row.deliveryUnknown);
  const reviewInQueue = queueVisible && !!reviewRow && reviewRow.author?.kind !== "delegation";
  const sharedQueueRecovery = <SharedQueueRecoveryNotice key={session.id} sessionId={session.id} />;
  const composerDisabled =
    rewindingMessage ||
    workspaceSwitchingSessionId === session.id ||
    windowMovingSessionIds?.has(session.id);
  const composerBusy = !!session.busy || !!session.continuingElsewhere;
  const errorAssistValue =
    showOwnerComposer && !managed
      ? {
          sessionId: session.id,
          cwd: workCwd,
          harness: session.harness,
          model: session.model,
          onOpenModelPicker:
            !composerDisabled && !composerBusy
              ? () => setModelPickerOpenRequest((count) => count + 1)
              : undefined,
          onCompactContext:
            !composerDisabled &&
            !composerBusy &&
            canCompactHarnessContext(session.harness) &&
            !session.worktreeRemoved
              ? () => void onCompactContext(session.id)
              : undefined,
          onNewSession: onNewSessionProp ? () => onNewSession?.(session.id) : undefined,
        }
      : undefined;
  const composerNotices = (
    <>
      <ApprovalDecisionProvider {...approvalContext}>
        <ActivityDock
          sessionId={session.id}
          cwd={workCwd}
          harness={session.harness}
          model={session.model}
          blocks={stableBlocks}
          busy={turnOpen}
          pendingQuestion={hasPendingQuestion}
          pendingOwnerApproval={session.pendingOwnerApproval}
          questionPresented={hasPendingQuestion}
          deliveryUnconfirmed={stableSession.queuedMessages?.some(
            (message) => message.deliveryUnknown,
          )}
          backgroundTasks={session.backgroundTasks}
          backgroundAgents={session.backgroundAgents}
          visible={visible}
          atEnd={dockAtEnd}
          onOpenAgent={openDockAgent}
          onSwitchModel={
            showOwnerComposer && !composerDisabled
              ? () => setModelPickerOpenRequest((count) => count + 1)
              : undefined
          }
          perItemStop={perItemStop}
          onStopAgent={stopDockAgent}
          onStopAll={stopDockAll}
          delegatedAgents={delegatedAgents}
          sessionSubagents={sessionSubagentRows}
          goalControl={goalControl}
        />
      </ApprovalDecisionProvider>
      {ownerStopped ? null : (
        <InterruptedNotice
          session={stableSession}
          interruptedTurn={interruptedTurn}
          blockedReason={sendBlockedReason}
          message={remote ? "The host stopped this turn before it finished." : undefined}
          onContinue={continueInterruptedTurn}
        />
      )}
      {sharedQueueRecovery}
      {session.retryMessage && (session.busy || session.continuingElsewhere) ? (
        <ProviderRetryNotice
          key={session.id}
          provider={HARNESS_TITLE[session.harness]}
          message={session.retryMessage}
          retryAt={session.retryAt}
          onStop={() => onStop(session.id)}
        />
      ) : null}
      {turnOpen ? null : (
        <PrWatchingNotice
          key={session.id}
          // A chat without a project has no repository to watch.
          cwd={session.cwd === "~" ? undefined : session.cwd}
          sessionId={session.id}
          onOpen={openPullRequest}
        />
      )}
    </>
  );
  const providerRetryNoticeVisible =
    (showOwnerComposer || !crewManaged) &&
    Boolean(session.retryMessage && (session.busy || session.continuingElsewhere));
  const interruptedNoticeVisible =
    !ownerStopped && isInterruptedNoticeVisible(stableSession, interruptedTurn);
  // When the Interrupted warning card above the composer is already visible, omit the trailing
  // duplicate red interruption line from the transcript (just like recoveryErrorId).
  const interruptedBlockId = (() => {
    if (!interruptedNoticeVisible) return undefined;
    for (let index = stableSession.blocks.length - 1; index >= 0; index -= 1) {
      const block = stableSession.blocks[index];
      if (block.draft) continue;
      if (block.role === "user" && !block.continuationOf) break;
      if (isTurnInterruptionNotice(block)) return block.id;
    }
    return undefined;
  })();
  const accountProvider = supportsProviderAccounts(session.harness) ? session.harness : undefined;
  const providerAccountId = accountProvider
    ? (session.nextProviderAccountId ?? sessionAccountId)
    : undefined;
  const legacyCreditFailure =
    session.usageLimit || composerBusy ? undefined : modelCreditFailureId(stableSession.blocks);
  const quotaFailureId = session.usageLimit
    ? usageLimitFailureId(stableSession.blocks)
    : legacyCreditFailure;
  const submittedBlocks = legacyCreditFailure
    ? stableSession.blocks.filter((block) => !block.draft)
    : [];
  const limitedModel = submittedBlocks[executionUserIndex(submittedBlocks)]?.turnModel;
  const legacyModelChanged =
    limitedModel && (limitedModel.harness !== session.harness || limitedModel.id !== session.model);
  const quotaLimit =
    session.usageLimit ??
    (legacyCreditFailure
      ? {
          reason: "model-credits" as const,
          ...(legacyModelChanged
            ? { recoveryFrom: { harness: limitedModel.harness, model: limitedModel.id } }
            : {}),
        }
      : undefined);
  const canContinueWithModel =
    showOwnerComposer &&
    !composerDisabled &&
    !composerBusy &&
    !sendBlockedReason &&
    Boolean(onUsageLimitResumeProp || legacyCreditFailure);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- waits for the chosen model to apply before sending the continue turn on local and remote sessions
  useEffect(() => {
    if (!pendingModelContinue) return;
    if (
      pendingModelContinue.sessionId !== session.id ||
      composerBusy ||
      (!session.usageLimit && !pendingModelContinue.legacyCredit)
    ) {
      setPendingModelContinue(null);
      return;
    }
    const targetApplied =
      session.harness === pendingModelContinue.harness &&
      (session.model === pendingModelContinue.model ||
        session.usageLimit?.recoveryFrom !== undefined);
    if (!targetApplied) return;
    const legacy = pendingModelContinue.legacyCredit;
    setPendingModelContinue(null);
    if (composerDisabled || sendBlockedReason) return;
    if (legacy) resumeLegacyCreditTurn();
    else if (onUsageLimitResumeProp) composerUsageLimitResume();
  }, [
    pendingModelContinue,
    session.id,
    session.harness,
    session.model,
    session.usageLimit,
    composerBusy,
    composerDisabled,
    sendBlockedReason,
    onUsageLimitResumeProp,
    composerUsageLimitResume,
    resumeLegacyCreditTurn,
  ]);
  const usageLimitRecovery: UsageLimitRecovery | undefined =
    quotaLimit && quotaFailureId
      ? {
          errorId: quotaFailureId,
          notice: {
            limit: quotaLimit,
            harness: session.harness,
            provider: accountProvider,
            accountId: providerAccountId,
            modelId: session.model,
            onResume:
              showOwnerComposer && session.usageLimit && onUsageLimitResumeProp
                ? composerUsageLimitResume
                : showOwnerComposer && legacyModelChanged
                  ? resumeLegacyCreditTurn
                  : undefined,
            resumeDisabled: composerBusy || composerDisabled || !!sendBlockedReason,
            onResumeAtReset: showOwnerComposer ? composerUsageLimitResumeAtReset : undefined,
            onSwitchAccount:
              showOwnerComposer && accountProvider && onSelectProviderAccountProp
                ? (accountId: string) => composerSelectProviderAccount(accountProvider, accountId)
                : undefined,
            onSwitchModel:
              showOwnerComposer && !composerDisabled && !composerBusy
                ? () => setModelPickerOpenRequest((count) => count + 1)
                : undefined,
            onContinueWithModel: canContinueWithModel ? composerContinueWithModel : undefined,
            onDismiss:
              showOwnerComposer && session.usageLimit ? composerUsageLimitDismiss : undefined,
          },
        }
      : undefined;
  const movingProject = projectMovingSessionIds?.has(session.id);
  const ownerComposer = (
    <Composer
      paneDrop
      notices={composerNotices}
      key={session.id}
      disabled={composerDisabled}
      remoteSession={remoteSession}
      runsHere={runsHere}
      adoptedSteerSupported={
        adoptedSteerSupported === undefined
          ? undefined
          : adoptedSteerSupported && !!session.adoptedRunId && session.adoptedRunId !== "desktop"
      }
      managedWorkspaceCreationReady={managedWorkspaceCreationReady}
      sendBlockedReason={sendBlockedReason}
      sendRefusedReason={sendRefusedReason}
      sendWaiting={sendWaiting}
      sendingLabel={sendingLabel}
      onResumeStoppedTurn={
        ownerStopped && session.providerSessionId && !session.editingQueuedMessageId
          ? resumeStoppedTurn
          : undefined
      }
      sendHeldReason={
        movingProject
          ? t("Wait for the project to open on the selected computer or cancel the move.")
          : windowMovingSessionIds?.has(session.id)
            ? t("Opening new window… Your draft will move with the conversation.")
            : undefined
      }
      projectCloneRow={
        visible && movingProject && ProjectCloneStrip ? (
          <ProjectCloneStrip
            sessionId={session.id}
            onReturnFocus={() =>
              composerReturnFocus(paneRef).current?.focus({ preventScroll: true })
            }
          />
        ) : null
      }
      remoteFeatures={stableRemoteFeatures}
      allowedModelHarnesses={stableAllowedHarnesses}
      enabled={visible}
      sessionTitle={title}
      focused={focused && composerFocused && !btw.open}
      focusToken={composerFocusToken}
      hotkeys={focused && !btw.open}
      shell={!dockComposer}
      reading={composerReading}
      harness={session.harness}
      model={session.model}
      modelSettings={session.modelSettings}
      runtimeMode={session.runtimeMode}
      cwd={session.cwd}
      executionCwd={workCwd}
      indexScratchFiles={isProjectlessCwd(session.cwd) && Boolean(session.providerSessionId)}
      sessionId={session.id}
      compactSupported={canCompactHarnessContext(session.harness)}
      recents={recents}
      hideProjectPicker={
        embedded ||
        !!session.inboxAsk ||
        projectInHero ||
        (hideProjectPicker ? !showDeckProjectPicker : false)
      }
      hideBranchPicker={embedded || managed}
      machineEnvironmentId={
        remoteExecutionEnvironment(session) ?? session.hostBinding?.environmentId
      }
      machinePicker={
        !embedded && !managed && !session.inboxAsk && onSessionMachineChange
          ? (locked) => {
              const selectMachine =
                !locked &&
                !movingProject &&
                !remoteSessionStarted &&
                !remoteSessionRetargetBlocked &&
                !session.hostBinding?.created &&
                !session.providerSessionId &&
                !session.queuedMessages?.length &&
                isBlankSession(session)
                  ? (environmentId: string | undefined) =>
                      onSessionMachineChange(session.id, environmentId)
                  : undefined;
              return (
                <SessionMachinePicker
                  environmentId={remoteExecutionEnvironment(session)}
                  returnFocusRef={composerReturnFocus(paneRef)}
                  projectMachines={projectMachines}
                  onSelect={selectMachine}
                />
              );
            }
          : undefined
      }
      // An inbox Ask keeps the standard composer layout; its folder comes from the
      // inbox working-folder picker and the host refuses app control for it.
      hideOrchestrator={embedded || !!session.inboxAsk}
      context={session.context}
      contextBlocks={composerBusy ? stableBlocks : session.blocks}
      suppressSuggestions={!!session.inboxAsk}
      contextEmpty={
        isEmpty &&
        !session.providerSessionId &&
        !session.busy &&
        !session.continuingElsewhere &&
        !session.historyPartial &&
        !session.historyLoading &&
        !session.historyLoadError &&
        !remoteSessionLoading &&
        !remoteSessionUnavailable &&
        !remoteSessionStarted &&
        !remoteHistoryHasMore &&
        !remoteHistoryLoading &&
        !remoteHistoryError
      }
      sessionUsage={session.usage}
      quoteRequest={quoteRequest}
      initialDraft={
        !composerDraftPresent
          ? session.inboxCard || session.noteCard || session.handoffCard
            ? undefined
            : session.composerSeed
          : composerDraftSeed
      }
      onDraftChange={composerDraftChange}
      inboxCard={session.inboxCard}
      noteCard={session.noteCard}
      handoffCard={session.handoffCard}
      inlineChoices={activeInlineChoices ?? undefined}
      onInlineChoicesDismiss={dismissInlineChoices}
      question={session.pendingQuestion}
      questionOpen={!!session.pendingQuestion}
      questionDraftScope={questionDraftScope ?? session.id}
      onQuoteRequestConsumed={acknowledgeQuote}
      onInboxCardDismiss={composerInboxCardDismiss}
      onNoteCardDismiss={composerNoteCardDismiss}
      onHandoffCardDismiss={composerHandoffCardDismiss}
      onQuestionReply={replyQuestion}
      onQuestionInteraction={composerQuestionInteraction}
      onFocus={composerFocus}
      onCwdChange={heroProjectChange}
      onBranchChange={composerBranchChange}
      onWorktreeChange={composerWorktreeChange}
      draftWorkspace={
        !embedded &&
        !isProjectlessCwd(session.cwd) &&
        !session.remoteExecutionEnvironmentId &&
        !session.inboxAsk &&
        !session.worktreeRemoved &&
        !managed &&
        (remote
          ? !remoteSessionStarted
          : (isEmpty || !!session.workspaceMode) && !session.worktreeCwd)
      }
      workspaceMode={session.workspaceMode}
      worktreeBase={session.worktreeBase}
      onWorkspaceModeChange={composerWorkspaceModeChange}
      onWorktreeBaseChange={composerWorktreeBaseChange}
      worktreeBaseRemote={session.worktreeBaseRemote}
      creationProgressId={session.worktreeProgressId}
      onWorktreeBaseRemoteChange={
        onWorktreeBaseRemoteChangeProp ? composerWorktreeBaseRemoteChange : undefined
      }
      worktreeRemoved={session.worktreeRemoved}
      onManageWorktrees={onManageWorktrees}
      onNewTerminal={hasTerminal ? composerNewTerminal : undefined}
      onModelChange={composerModelChange}
      onModelSettingsChange={composerModelSettingsChange}
      onRuntimeModeChange={composerRuntimeModeChange}
      canSaveDraft={
        (!remote || !!remoteFeatures?.draft) &&
        !session.busy &&
        !draftBlock &&
        !session.inboxAsk &&
        !session.inboxCard &&
        !session.noteCard &&
        !session.handoffCard
      }
      onSaveDraft={composerSaveDraft}
      onSubmit={composerSubmit}
      onBtwCommand={composerBtwCommand}
      sideQuestions={btwAvailable && supportsBtwHarness(session.harness)}
      onStop={composerStop}
      onCompactContext={composerCompactContext}
      onNewSession={onNewSessionProp ? composerNewSession : undefined}
      onPlaceInFolder={runsHere ? composerPlaceInFolder : undefined}
      onResumeProviderSession={composerResumeProviderSession}
      queuedMessages={session.queuedMessages}
      queuedSteerIds={session.queuedSteerIds}
      queueStatus={session.queueStatus}
      runningModelTarget={session.runningModelTarget}
      onDeleteQueuedMessage={composerDeleteQueuedMessage}
      onEditQueuedMessage={composerEditQueuedMessage}
      onQueuedMessageEditingChange={composerQueuedMessageEditingChange}
      onReorderQueuedMessages={composerReorderQueuedMessages}
      onSteerQueuedMessage={composerSteerQueuedMessage}
      onResumeQueue={composerResumeQueue}
      usageLimit={session.usageLimit}
      usageLimitInTranscript={Boolean(usageLimitRecovery) && !remoteSessionLoading}
      modelPickerOpenRequest={modelPickerOpenRequest}
      onUsageLimitResume={onUsageLimitResumeProp ? composerUsageLimitResume : undefined}
      onUsageLimitResumeAtReset={composerUsageLimitResumeAtReset}
      onUsageLimitDismiss={composerUsageLimitDismiss}
      onUsageLimitContinueWithModel={canContinueWithModel ? composerContinueWithModel : undefined}
      providerAccountId={providerAccountId}
      onSelectProviderAccount={
        onSelectProviderAccountProp ? composerSelectProviderAccount : undefined
      }
      onOpenFile={onOpenFile}
      busy={composerBusy}
      backgroundOnly={isBackgroundOnly(turnOpen, session.backgroundTasks, session.backgroundAgents)}
      backgroundTaskCount={session.backgroundTasks?.length ?? 0}
      subagentsRunning={subagentsRunning}
      worktreePreparing={session.worktreePreparing}
      editLastTurnSupported={editLastTurnSupported}
      lastTurnRecall={turnRecall}
      promptHistory={composerPromptHistory}
      onRecallLastTurn={rewindLastTurnToDraft}
      recalledMessage={
        draftEditSignal?.sessionId === session.id
          ? draftEditSignal
          : rewindDraftSignal?.sessionId === session.id
            ? { id: rewindDraftSignal.id, value: rewindDraftSignal.value }
            : undefined
      }
      onRecalledMessageApplied={recalledMessageApplied}
      editingLastTurn={editingLastTurn}
      onEditingLastTurnChange={setEditingLastTurn}
    />
  );
  // A live crew runs this conversation: it is read here and managed from Crews.
  const composer =
    !showOwnerComposer && crewManaged ? <CrewManagedBar managed={crewManaged} /> : ownerComposer;
  const showSubagents = dockComposer && showOwnerComposer && sessionSubagentRows.length > 0;

  // A lone chat is named by its title-bar tab, so its pane carries no header of
  // its own; only a real split needs per-pane identity, focus and a drag handle.
  // (`onPaneDragStart` is always supplied by the pane tree, so it can't decide this.)
  const hasPaneHeader = inSplit;
  const paneHeaderSurface = surfaceAttributes(
    { frame: "pane", edge: "bottom" },
    "session-pane-header shrink-0 touch-none items-center gap-x-(--ui-space-2) gap-y-(--ui-space-1) px-2 select-none",
  );
  const paneHeaderDrag = actionDragAttributes(
    { grab: !!onPaneDragStart },
    paneHeaderSurface.className,
  );
  const titleBarSlot = useTitleBarActionsSlot();
  const titleBarControlsSlot = useTitleBarControlsSlot();
  const mergeOverflowIntoTitleBar = Boolean(
    !hasPaneHeader &&
    !embedded &&
    !hideSessionToolbar &&
    visible &&
    titleBarSlot &&
    titleBarControlsSlot,
  );
  const notesShortcut = useKeybindingShortcut(NOTES_PANEL_COMMAND);
  const closeShortcut = useKeybindingShortcut("Pane: Close");
  const localLastActivityAt = remote ? undefined : sessionActivityAt(session) || undefined;
  const lifecycle = useSessionLifecycleActions({
    sessionId: session.id,
    running: !!session.busy || !!session.continuingElsewhere,
    cwd: session.cwd,
    local: !remote,
    hasMessages,
    lastActivityAt: localLastActivityAt,
    remoteTarget: remoteLifecycleTarget,
  });
  const notesAction: ExpandingButtonGroupItem | null =
    notesEnabled &&
    visible &&
    focused &&
    (hasMessages || looksLikeProject(session.cwd) || showNotesPanel)
      ? {
          id: "notes",
          label: t("Notes"),
          ariaLabel: showNotesPanel ? t("Close notes") : t("Open notes panel"),
          shortcut: notesShortcut,
          active: showNotesPanel,
          icon: <StickyNote className="icon-sm" strokeWidth={1.5} />,
          onSelect: () => toggleNotesPanel(),
        }
      : null;
  // The header keeps the frequent actions as buttons; the rest wait in its "More actions" menu.
  // Open notes stay a pressed button so one click closes them.
  const paneActions: ExpandingButtonGroupItem[] = [
    ...(lifecycle.settle ? [lifecycle.settle] : []),
    ...(notesAction?.active ? [notesAction] : []),
    ...(outlineAction ? [outlineAction] : []),
  ];
  const overflowActions: ExpandingButtonGroupItem[] = [
    ...(!session.inboxAsk && findAction ? [findAction] : []),
    ...(notesAction && !notesAction.active ? [notesAction] : []),
    ...(lifecycle.link ? [lifecycle.link] : []),
    ...(onManageSessionApprovalGrants
      ? [
          {
            id: "session-approval-grants",
            label: t("Session approvals"),
            icon: <Shield className="icon-sm" strokeWidth={1.5} />,
            onSelect: onManageSessionApprovalGrants,
          },
        ]
      : []),
  ];
  const projectActions = visible ? (
    <ProjectQuickActions
      cwd={workCwd}
      actionsCwd={session.cwd}
      shortcutsEnabled={focused}
      additionalItems={paneActions}
      overflowItems={overflowActions}
      onOverflowMenu={
        mergeOverflowIntoTitleBar ? (read) => setTitleBarOverflowMenu(session.id, read) : undefined
      }
      trailing={
        hasPaneHeader ? (
          <Button
            iconOnly
            label={t("Close pane")}
            variant="ghost"
            size="sm"
            type="button"
            shortcut={closeShortcut}
            onClick={() => onClose(session.id)}
          >
            <X className="icon-sm" strokeWidth={1.5} />
          </Button>
        ) : null
      }
      onRun={
        onRunProjectAction && !session.worktreeRemoved
          ? (action) => onRunProjectAction(session.id, action)
          : undefined
      }
    />
  ) : null;

  const headerActions = (
    <>
      <StartedByChip
        startedBy={sessionStartedBy(session)}
        cwd={session.cwd}
        sessionId={session.id}
      />
      <AssistantManagedBadge management={session.managedBy} local={runsHere} />
      <AssistantSessionControl
        sessionId={session.id}
        cwd={session.cwd}
        management={session.managedBy}
        local={runsHere}
      />
      {projectActions}
    </>
  );
  const pane = (
    <div
      ref={setPane}
      data-session-drop={session.id}
      data-session-visible={visible}
      data-session-empty={isEmpty}
      data-session-streaming={streamingReplyLength(session) >= 0 ? "true" : undefined}
      data-transcript-glass={FLAT_TRANSCRIPT_GLASS ? "flat" : undefined}
      data-project-chat-background={!!projectBackground}
      data-project-background-effect={projectBackground?.effect}
      data-project-background-scope={projectBackground?.scope}
      style={projectBackgroundStyle}
      className="chat-pane-background relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col"
      onMouseDown={() => onFocus(session.id)}
    >
      {chatBackgroundKind(projectBackground?.path ?? globalBackgroundPath) !== "image" ? (
        <ChatBackgroundMedia
          path={projectBackground?.path ?? globalBackgroundPath}
          live={focused}
          active={
            visible && (isEmpty || (projectBackground?.scope ?? globalBackgroundScope) === "all")
          }
        />
      ) : null}
      <ReadHostTranscript source={visible ? remoteTranscript : undefined} blocks={session.blocks}>
        {(blocks) => (
          <LiveSessionBackground
            sessionId={session.id}
            fallback={blocks === session.blocks ? session : { ...session, blocks }}
            follow={!remote}
            active={focused}
            visible={visible}
          />
        )}
      </ReadHostTranscript>
      {!isEmpty ? <CrewBackdrop visible={visible} session={stableSession} /> : null}
      {projectBackground?.effect === "gradient-blur" ||
      (!projectBackground && globalBackgroundPath && globalBackgroundEffect === "gradient-blur") ? (
        <GradientBlurBackground />
      ) : null}
      {hasPaneHeader ? (
        <div
          data-session-header
          {...paneHeaderSurface}
          {...paneHeaderDrag}
          onDragStart={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            if (event.button !== 0 || !onPaneDragStart) return;
            if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
              return;
            }
            onPaneDragStart(event);
          }}
        >
          <div className="session-header-title flex min-w-0 flex-1 items-center gap-(--ui-space-1)">
            {onPaneDragStart ? (
              <GripVertical className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
            ) : null}
            <OverflowTooltip label={title}>
              <Text
                size="caption"
                tone={focused ? "primary" : "secondary"}
                truncate
                className="min-w-0 flex-1"
              >
                {title}
              </Text>
            </OverflowTooltip>
          </div>
          <div className="session-pane-header-actions">{headerActions}</div>
        </div>
      ) : null}
      {!hasPaneHeader && !embedded && !hideSessionToolbar ? (
        titleBarSlot ? (
          // A lone chat's actions live in the title bar's chrome row beside its tab (pane-hosted portal,
          // not a popover: the target is the title bar slot).
          visible ? (
            <Portal target={titleBarSlot}>{headerActions}</Portal>
          ) : null
        ) : (
          <div
            data-session-toolbar
            className="flex min-h-(--ui-control-height-compact) shrink-0 flex-wrap items-center justify-end gap-1 px-2 py-0.5"
          >
            {headerActions}
          </div>
        )
      ) : null}
      {lifecycle.dialog}
      <div data-session-body className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {!queueVisible && sharedQueueRecovery}
        {!reviewInQueue && (
          <DeliveryProgressNotice
            key={`delivery:${session.id}`}
            sessionId={session.id}
            messages={session.queuedMessages ?? []}
            suppressPausedBanner={interruptedNoticeVisible}
          />
        )}
        <div ref={transcriptScope} className="@container relative flex min-h-0 flex-1 flex-col">
          {visible && focused && !session.inboxAsk ? (
            <LinkedWorkItemUpdateNotice
              sessionId={session.id}
              card={session.linkedWorkItemUpdateCard}
              onAcknowledge={() => {
                const updatedAt = session.linkedWorkItemUpdateCard?.updatedAt;
                if (updatedAt != null) {
                  markLinkedSessionUpdateSeen(session.id, updatedAt);
                }
              }}
              onDismiss={() => onLinkedWorkItemUpdateCardDismiss?.(session.id)}
              onOpenDiscussion={() => {
                if (session.linkedWorkItem) {
                  onOpenLinkedWorkItem?.(session.linkedWorkItem, session.id);
                }
              }}
              onAddToChat={(activity) =>
                addLinkedActivity(session.id, activity, (text) => addSelectionToChat(text, "plain"))
              }
              onArchiveSession={
                onArchiveSession && !crewManaged
                  ? () => onArchiveSession(session.id, true)
                  : undefined
              }
              onDeleteSession={
                onDeleteSession && !crewManaged
                  ? async () =>
                      (await confirmSessionDelete({ count: 1, title: session.title })) &&
                      (await onDeleteSession(session.id))
                  : undefined
              }
            />
          ) : null}
          {savedDraftProjection.failed ? (
            <TranscriptNotice
              className="mx-3 mt-2 shrink-0"
              kind="warning"
              title={t("Could not load session ownership. Your saved draft is still available.")}
              actions={
                <NoticeActionButton
                  action={{ label: t("Retry"), onClick: savedDraftProjection.retry }}
                />
              }
            />
          ) : null}
          {fileRevertNotice ? (
            <TranscriptNotice
              className="mx-3 mt-2 shrink-0"
              kind={fileRevertNotice.skipped.length ? "warning" : "success"}
              onDismiss={dismissFileRevertNotice}
              data-session-files-revert-result
              title={t("Reverted files: {p0}", {
                p0: fileRevertNotice.reverted.length,
              })}
            >
              <Text
                as="div"
                size="caption"
                tone="secondary"
                className="flex max-h-48 min-w-0 flex-col gap-2 overflow-auto"
              >
                {fileRevertNotice.reverted.length ? (
                  <ul>
                    {fileRevertNotice.reverted.map((path) => (
                      <li key={path} className="[overflow-wrap:anywhere]">
                        {path}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t("No session files were reverted.")}</p>
                )}
                {fileRevertNotice.skipped.length ? (
                  <>
                    <p>
                      {t("Skipped files: {p0}", {
                        p0: fileRevertNotice.skipped.length,
                      })}
                    </p>
                    <ul>
                      {fileRevertNotice.skipped.map(({ path, reason }) => (
                        <li key={path} className="[overflow-wrap:anywhere]">
                          {path}: {reason}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </Text>
            </TranscriptNotice>
          ) : null}
          {session.rewindHistory?.length ? (
            <RewoundHistoryDisclosure
              history={session.rewindHistory}
              truncated={session.rewindHistoryTruncated}
            />
          ) : null}
          {remoteSessionLoading ? (
            // The docked composer floats over this area; end above it, as the transcript does.
            <div className="flex h-full min-h-0 flex-col pb-[calc(var(--ui-space-8)+var(--transcript-dock-clearance,0px))]">
              <TranscriptSkeleton />
            </div>
          ) : null}
          {!remoteSessionLoading && remoteSessionUnavailable ? remoteSessionUnavailable : null}
          {!remoteSessionLoading && !remoteSessionUnavailable && isEmpty ? (
            embedded || session.inboxAsk ? (
              <ScrollArea scrollbar="hidden" className="h-full min-h-0">
                <DiscussionEmpty
                  message={
                    embedded
                      ? t("Plan and manage your social accounts here.")
                      : t("Explore this item with your agent.")
                  }
                />
              </ScrollArea>
            ) : (
              <EmptySession
                cwd={session.cwd}
                onProjectChange={projectInHero ? heroProjectChange : undefined}
                environmentId={remoteSession ? remoteExecutionEnvironment(session) : undefined}
                hasChatBackground={Boolean(projectBackground || globalBackgroundPath)}
                composer={
                  dockComposer ? undefined : (
                    <div ref={composerCenteredRef} data-session-composer>
                      {composer}
                    </div>
                  )
                }
              />
            )
          ) : null}
          {!remoteSessionLoading && !remoteSessionUnavailable && !isEmpty ? (
            <>
              <PaneTranscriptBlocks
                source={remoteTranscript}
                sessionId={session.id}
                visible={visible}
                enabled={!remote || !!remoteTranscript}
                fallback={session.blocks}
                delegatedCards
                sshActivityServerId={sshActivityServerId}
              >
                {(liveBlocks) => (
                  <PooledTranscript
                    pool={transcriptPool}
                    sessionId={session.id}
                    onMouseDown={focusPane}
                  >
                    <AgentTranscript
                      errorAssist={errorAssistValue}
                      advisorPanelHost
                      codeExecution={
                        !session.worktreeRemoved &&
                        !session.inboxAsk &&
                        !session.orchestrationLeadId &&
                        !managed
                          ? {
                              sessionId: session.id,
                              projectCwd: session.cwd,
                              native: runsHere,
                              cwd: runsHere ? session.scratchCwd : undefined,
                              openTerminal: onRunCode,
                              openRemoteTerminal: onRunRemoteCode,
                            }
                          : undefined
                      }
                      approvalContext={approvalContext}
                      sessionId={session.id}
                      delegatedRunOwner={session.id}
                      blocks={withoutQuestionEcho(
                        withWaitingSteers(
                          projectedDraft || recoveryErrorId || interruptedBlockId
                            ? liveBlocks.filter(
                                (block) =>
                                  block.id !== recoveryErrorId &&
                                  block.id !== interruptedBlockId &&
                                  (!projectedDraft || block.id !== draftBlock?.id),
                              )
                            : liveBlocks,
                          waitingSteers,
                        ),
                        session.pendingQuestion,
                        canShowChoices && session.busy ? "streaming" : activeInlineChoices,
                      )}
                      performanceTraceId={performanceTraceId}
                      historyLoading={session.historyLoading}
                      historyLoadError={session.historyLoadError}
                      remoteHistoryHasMore={hasEarlierHistory}
                      remoteHistoryLoading={remoteHistoryLoading}
                      remoteHistoryError={remoteHistoryError}
                      onLoadRemoteHistory={readEarlierHistory}
                      onLoadRemoteBlock={onLoadRemoteBlock}
                      inlineVisualHost={inlineVisualHost}
                      onMcpAppSubmit={showOwnerComposer && !managed ? submitMcpApp : undefined}
                      canRewindMessage={canRewindMessage}
                      onRewindMessage={rewindMessage}
                      busy={!!session.busy}
                      visible={visible}
                      cwd={workCwd}
                      harness={session.harness}
                      model={session.model}
                      modelSettings={session.modelSettings}
                      providerAccountId={session.providerAccountId}
                      usageLimitRecovery={usageLimitRecovery}
                      pendingQuestion={!!session.pendingQuestion}
                      pendingOwnerApproval={session.pendingOwnerApproval}
                      questionBehavior={session.pendingQuestion?.behavior}
                      liveStatusInDock
                      backgroundTasks={session.backgroundTasks}
                      backgroundAgents={session.backgroundAgents}
                      subagentsRunning={subagentsRunning}
                      retryMessage={providerRetryNoticeVisible ? undefined : session.retryMessage}
                      preparingTurn={!!session.worktreePreparing}
                      onApproval={session.worktreeRemoved ? undefined : approve}
                      onAddToChat={addSelectionToChat}
                      onReplyToAnswer={showOwnerComposer ? addSelectionToChat : undefined}
                      onPickChoice={
                        showOwnerComposer && !managed
                          ? (text) => addSelectionToChat(text, "plain")
                          : undefined
                      }
                      onSaveNote={notesEnabled ? saveNote : undefined}
                      onSendDraft={draftBlock ? sendDraft : undefined}
                      onEditDraft={showOwnerComposer && !draftUnconfirmed ? editDraft : undefined}
                      onRemoveDraft={draftBlock && !draftUnconfirmed ? removeDraft : undefined}
                      onSaveSelectionNote={notesEnabled ? saveSelectionNote : undefined}
                      onOpenFile={onOpenFile}
                      onOpenDiff={onOpenDiff}
                      onOpenPlan={openPlan}
                      onBuildPlan={session.worktreeRemoved ? undefined : buildPlan}
                      planBuildTargets={!remote}
                      onSecondOpinion={
                        !session.inboxAsk && !session.worktreeRemoved && onSecondOpinion
                          ? secondOpinion
                          : undefined
                      }
                      onHandoff={
                        !session.inboxAsk && !session.worktreeRemoved && onHandoff
                          ? handoff
                          : undefined
                      }
                      branch={branch}
                      onResumeStoppedTurn={
                        showOwnerComposer &&
                        !composerDisabled &&
                        !sendBlockedReason &&
                        !sendRefusedReason &&
                        !session.busy &&
                        ownerStopped &&
                        session.providerSessionId &&
                        !session.editingQueuedMessageId
                          ? resumeStoppedTurn
                          : undefined
                      }
                      onJumpToBottomChange={setShowJumpToBottom}
                      onReadingChange={setReadingHistory}
                      onJumpToBottomReady={onJumpToBottomReady}
                      onRevealReady={onRevealReady}
                      onNavigateReady={onNavigateReady}
                      onScrollerChange={setTranscriptScroller}
                      editingLastTurn={editingLastTurn}
                      onEditLastTurn={undefined}
                      latestTurnAccessory={latestTurnAccessory}
                      latestTurnReviewsChanges={showReview}
                    />
                  </PooledTranscript>
                )}
              </PaneTranscriptBlocks>
              {!session.inboxAsk ? (
                <ReadHostTranscript
                  source={visible && findSearching ? remoteTranscript : undefined}
                  blocks={findSearching && remote ? session.blocks : stableBlocks}
                >
                  {(blocks) => (
                    <LiveTranscriptFind
                      key={session.id}
                      sessionId={session.id}
                      onTriggerChange={setFindAction}
                      visible={visible}
                      follow={findSearching && !remote}
                      blocks={blocks}
                      remoteHistory={remoteHistoryHasMore}
                      historyLoading={
                        remoteHistoryLoading || (!!session.historyLoading && !remoteHistoryHasMore)
                      }
                      historyLoadError={session.historyLoadError}
                      loadHistory={loadEarlierHistory}
                      loadBlock={loadWholeBlock}
                      focused={focused}
                      onNavigate={navigateBlock}
                      onSearchingChange={setFindSearching}
                      side={
                        session.linkedWorkItemUpdateCard &&
                        session.linkedWorkItemUpdateCard.status !== "loading"
                          ? "left"
                          : "right"
                      }
                    />
                  )}
                </ReadHostTranscript>
              ) : null}
              <ReadHostTranscript
                source={visible && outlineOpen ? remoteTranscript : undefined}
                blocks={outlineOpen && remote ? session.blocks : stableBlocks}
              >
                {(blocks) => (
                  <LivePromptOutline
                    sessionId={session.id}
                    visible={visible}
                    follow={outlineOpen && !remote}
                    blocks={blocks}
                    onOpenChange={setOutlineOpen}
                    onTriggerChange={setOutlineAction}
                    scope={transcriptScope}
                    scroller={transcriptScroller}
                    revealBlock={revealBlock}
                  />
                )}
              </ReadHostTranscript>
              {showJumpToBottom || showSubagents ? (
                <div
                  data-chat-column
                  className="session-jump-to-bottom mx-auto grid w-full max-w-3xl shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-x-1 px-1.5 py-1"
                >
                  <div className="col-start-2">
                    {showJumpToBottom ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        shape="pill"
                        type="button"
                        startIcon={<ChevronDown className="icon-sm" strokeWidth={1.5} />}
                        {...surfaceAttributes({
                          radius: "pill",
                          variant: "floating",
                          material: "glass",
                        })}
                        data-jump-to-bottom
                        onClick={() => jumpToBottomRef.current?.()}
                      >
                        {t("Jump to latest")}
                      </Button>
                    ) : null}
                  </div>
                  {showSubagents ? (
                    <div className="justify-self-end">
                      <SessionSubagentsMenu
                        compact
                        sessionId={session.id}
                        harness={session.harness}
                        agents={sessionSubagentRows}
                        onOpen={openDockAgent}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
        {dockComposer ? (
          <div
            ref={composerDockedRef}
            data-session-composer="docked"
            data-chat-column
            inert={btw.open}
            // Flex: the composer shrinks into its share instead of scrolling as one piece. A question
            // or a short pane gets a larger share; the last message keeps the rest.
            className="mx-auto flex max-h-full min-h-0 w-full max-w-3xl shrink-0 flex-col overflow-y-auto has-[[data-composer-question-dock]]:[--composer-dock-share:70%] [@container_session-pane_(block-size<28rem)]:[--composer-dock-share:72%]"
            {...composerEngagement.handlers}
          >
            {composer}
          </div>
        ) : null}
        <BtwSheet
          btw={btw}
          cwd={workCwd}
          providerAccountId={session.providerAccountId}
          visible={visible}
          origin={() =>
            composerDockedRef.current?.querySelector<HTMLElement>("[data-composer-box]") ?? null
          }
          onSaveNote={notesEnabled ? saveNote : undefined}
          onOpenFile={onOpenFile}
          onOpenDiff={onOpenDiff}
        />
        <SessionSubagentSheet
          visible={visible}
          busy={sessionBusy}
          cwd={workCwd}
          modelSettings={session.modelSettings}
          native={{
            harness: session.harness,
            block: subagentSheet.block,
            liveSessionId: remote ? undefined : session.id,
            relay: subagentRelay,
            blockedReason: subagentRelayBlockedReason,
            close: closeSubagentSheet,
            open: subagentSheet.open,
            showInTranscript: showAgentInTranscript,
            stopRun: perItemStop ? stopBackground : undefined,
          }}
          delegated={delegated}
          onSubmitToSession={submitToChild}
          localQueueActions={(id) => ({
            onDeleteQueuedMessage: (messageId) => onDeleteQueuedMessage(id, messageId),
            onEditQueuedMessage: (messageId, text, attachments) =>
              onEditQueuedMessage(id, messageId, text, attachments),
            onQueuedMessageEditingChange: (messageId) =>
              onQueuedMessageEditingChange(id, messageId),
            onReorderQueuedMessages: onReorderQueuedMessagesProp
              ? (messageIds, admission) =>
                  rootMutation(() => onReorderQueuedMessagesProp(id, messageIds), admission)
              : undefined,
            onSteerQueuedMessage: (messageId) => onSteerQueuedMessage(id, messageId),
            onResumeQueue: () => onResumeQueue(id),
          })}
          onStopSession={onStop}
          onLoadRemoteBlock={onLoadRemoteBlock}
          onOpenFile={onOpenFile}
          onOpenDiff={onOpenDiff}
          onOpenAsTab={
            subagentOpen
              ? ({ block, childSessionId }) => {
                  if (childSessionId) openDelegatedSubagentTab?.(childSessionId, "pane");
                  else if (block) openNativeSubagentTab?.(block, "pane");
                }
              : undefined
          }
        />
      </div>
    </div>
  );
  return (
    <>
      <div className="session-notes-layout relative flex h-full min-h-0 min-w-0 flex-1">
        <PullRequestPanelContext.Provider value={openPullRequestPanel}>
          {pane}
        </PullRequestPanelContext.Provider>
        {showNotesPanel ? <SessionNotesPanel sessionId={session.id} cwd={session.cwd} /> : null}
      </div>
      {pendingRewind ? (
        <EditFromHereDialog
          block={pendingRewind.block}
          plan={filePlan}
          planLoading={filePlanLoading}
          pending={rewindMode}
          error={rewindError}
          returnsPrompt={!!pendingRewind.recall}
          onCancel={() => {
            parentChanged();
            cancelRewind();
          }}
          onConfirm={(mode) => void confirmMessageRewind(mode)}
        />
      ) : null}
    </>
  );
});
