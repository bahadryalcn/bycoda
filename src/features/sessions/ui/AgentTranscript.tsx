import { MetaLine } from "../../../shared/ui/MetaLine";
import { TranscriptHistoryNotice } from "./TranscriptHistoryNotice";
import { useTurnStopping } from "./useTurnStopping";
import {
  collectSearchSources,
  dropRepeatedSourcesList,
  linkSearchCitations,
  type SearchSource,
} from "../model/searchSources";
import { innerScrollerTakes } from "../../../shared/hooks/useLockOverscroll";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { JumpRelay } from "./transcriptJumpRelay";
import { FrameMemory } from "./transcriptFrameMemory";
import { SeenOutput } from "./transcriptSeenOutput";
import { OwnerApprovalChat } from "../../notifications";
import {
  captureCodeDisclosure,
  stableCodeDisclosureIdentity,
} from "./stableCodeDisclosureIdentity";
import { flushSync } from "react-dom";
import { TranscriptVirtualRows, type TranscriptVirtualRow } from "./TranscriptVirtualRows";
import { TranscriptRowCache } from "./transcriptRowCache";
import {
  TranscriptVirtualization,
  TranscriptVirtualizationContext,
  type RemoteBlockLoadEntry,
  useTranscriptActiveBlocksVersion,
  useTranscriptRevealTarget,
} from "./transcriptVirtualization";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { DelegationNoticeRow, SessionMessageAuthor } from "./SessionMessageAuthor";
import { SubagentMessageRow } from "./SubagentMessageRow";
import { InlineError } from "../../../shared/ui/InlineError";
import { ApprovalDecisionProvider, type ApprovalDispatch } from "./ApprovalDecisionContext";
import { InlineVisual } from "./InlineVisual";
import { InlineVisualHost, type InlineVisualHostRoute } from "../hooks/useInlineVisualSource";
import { McpAppSubmitContext } from "./McpAppCard";
import { Timestamp } from "../../../shared/ui/Timestamp";
import {
  canOfferTranslation,
  repromptReference,
  type TextActionTarget,
} from "../model/translation";
import { selectedTextOffset } from "../model/translationHistory";
import { TranslationResultDialog } from "./TranslationResultDialog";
import { QuestionAnswerCard } from "./QuestionAnswerCard";
import { useTranscriptImageOpen } from "./TranscriptImagePreview";
import { resolveTranscriptSelection, type TranscriptSelection } from "../model/transcriptSelection";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { INTERRUPT_MESSAGE, isTurnInterruptMessage } from "../model/inFlight";
import { isOwnerStopNotice, isTurnInterruptionNotice } from "../model/turnInterruption";
import { AUTO_LOAD_BLOCK_BYTES, queueRemoteBlockLoad } from "../model/remoteBlockQueue";
import { formatRemoteBlockFailure, RemoteBlockLoaderContext } from "./useRemoteBlockLoad";
import { isSessionErrorBlock } from "../model/sessionIssue";
import { filterDisplayedBlocks, type DisplayFilterFrame } from "../model/transcriptDisplayFilter";
import {
  ErrorAssistContext,
  type ErrorAssistContextValue,
  SessionErrorNotice,
  UsageLimitRecoveryContext,
  type UsageLimitRecovery,
} from "./SessionErrorNotice";
import { useFormat, useLocale, useT } from "../../../shared/i18n";
import {
  Check,
  ChatCopy,
  ChatEditMessage,
  ChatRun,
  ChatWork,
  FilePlusCorner,
  MessageMultiple,
  GitBranch,
  Replace,
  MoreHorizontal,
  ChartBreakoutSquare,
  Square,
  X,
  Brain,
} from "../../../shared/ui/icons";
import { PerformanceTraceContext } from "./performanceTraceContext";
import {
  Activity,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ContextType,
  type CSSProperties,
  type ReactNode,
} from "react";
import { TranscriptChoiceContext } from "./TranscriptChoiceContext";
import { TranscriptRetentionContext } from "./TranscriptPool";
import { AttachmentChip, UserAttachmentItems } from "./AttachmentChip";
import { inlineMediaAttachmentPath, LocalMedia } from "./LocalMedia";
import { WorkItemMentionCwd } from "./WorkItemMentionChip";
import { TranscriptSessionId } from "./TranscriptSessionId";
import { TranscriptToolPaths } from "./TranscriptToolPaths";
import { sessionToolFilePaths } from "../model/sessionToolPaths";
import { ChatCitationList } from "./ChatCitationText";
import { extractChatCitations, serializeChatCitation } from "../model/chatCitation";
import { citationPlainText } from "../model/citationTokens";
import { TranscriptSkills } from "./SkillTokenText";
import { RunHarness } from "./SubagentAnatomy";
import { UserMessageMarkdown, UserTextPreview } from "./UserTextPreview";
import { userTextParts } from "../model/userTextPreview";
import { findTokens, stripAttachmentTokens } from "../model/attachmentTokens";
import { isPastedTextAttachment } from "../model/attachmentPresentation";
import { GeneratedImage } from "./GeneratedImage";
import { BycodaSparkles } from "./BycodaSparkles";
import { OrchestratorConstellation } from "./OrchestratorConstellation";
import { PlanStepsBurst } from "./PlanStepsBurst";
import { PlanPreview } from "./PlanPreview";
import { OrchestrationPreview } from "../../orchestration/ui/OrchestrationPreview";
import { TaskListPreview } from "./TaskListPreview";
import { useModelTargetMenu } from "./SecondOpinionButton";
import { TranscriptReplyContext, type ReplyToAnswer } from "./transcriptReplyContext";
import { answerReplyCitation, lastAnswerBlockId } from "../model/answerReply";
import { SecondOpinionCard } from "./SecondOpinionCard";
import { InboxMiniCard } from "../../inbox/public/InboxMiniCard";
import { NoteMiniCard } from "../../notes/ui/NoteMiniCard";
import { inboxCardOf } from "../model/sentInboxCard";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { UserDraftFooter } from "./UserDraftFooter";
import { Disclosure } from "../../../shared/ui/Disclosure";
import {
  isDelegationFollowUp,
  isDelegationNotice,
  legacyPeerNotice,
} from "../model/delegationNotice";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { TurnOutputActions } from "./TranscriptMessageActions";
import { TurnChangedFiles } from "./TurnChangedFiles";
import { TurnSearchSources } from "./WebSearchRow";
import { ResumeTurnRow } from "./ResumeTurnRow";
import { resumePromptKind } from "../model/resumePrompt";
import type { ApprovalDecision } from "../../../integrations/harness";
import { copyMessage } from "../../../platform/tauri/clipboard";
import type { Attachment } from "../model/session";
import type { ShellRun } from "../model/shellRun";
import { visibleUserPrompt } from "../model/userPromptText";
import { playCue } from "../../settings/public/sounds";
import { legacyTaskListFromText } from "../model/taskList";
import { useResolvedModelName, useTurnChangedFiles } from "../model/reactiveReads";
import { BlockScanCache } from "../model/blockScanCache";
import { sameBlocksIgnoringStreamingText } from "../model/stableBlocks";
import { TranscriptTurnCache } from "../model/transcriptTurnCache";
import { ModelSwitchRow } from "./ModelSwitchRow";
import { BranchOriginRow } from "./BranchOriginRow";
import { TranscriptBranchContext, type TranscriptBranch } from "./transcriptBranchContext";
import { TranscriptResumeContext } from "./transcriptResumeContext";
import type { BranchBlockedReason } from "../model/conversationBranch";
import {
  hasPendingApproval,
  HARNESS_TITLE,
  type Block,
  type HarnessId,
  type ModelTarget,
  type PlanBuildTarget,
  type TurnMetrics,
} from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import { useElapsedFrom } from "./useElapsedFrom";
import { isBackgroundOnly } from "../model/activityDock";
import {
  deriveTurnActivity,
  useTurnClockOrigin,
  type TurnActivityPhase,
} from "../model/turnActivity";
import { TurnActivityLine } from "./TurnActivityLine";
import { RunningSubagentsLine } from "./RunningSubagentsLine";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useTranscriptLayout } from "../hooks/useTranscriptLayout";
import { toolVisibility, type ToolVisibility } from "../../settings/public/appearance";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { visibleTurnItems } from "../model/turnVisibility";
import { useTranscriptAnchor } from "../hooks/useTranscriptAnchor";
import { useTranscriptSelection } from "../hooks/useTranscriptSelection";
import { useVerticalScrollFade } from "../hooks/useVerticalScrollFade";
import type { TranscriptLayout } from "../../settings";
import { AgentMarkdown } from "./AgentMarkdown";
import { ReplySectionNav } from "./ReplySectionNav";
import { TranscriptSelectionMenu } from "./TranscriptSelectionMenu";
import { parseUserMessageLink } from "../model/linkPreview";
import { UserLinkPreview } from "./UserLinkPreview";
import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";
import { isPrWatchAuthor, PrWatchMessageRow } from "./PrWatchMessageRow";
import {
  activityStillRunning,
  firstFoldableIndex,
  failedWorkCount,
  foldableWork,
  foldedBlocks,
  initialThinkingIndex,
  lastActivityIndex,
  isQuestionAnswer,
  isAdvisorBlock,
  isActivityBlock,
  isProgressNote,
  isProseBlock,
  hasTurnCopyText,
  needsApproval,
  toolCallState,
  turnCopyText,
  settledWorkSummaryLine,
  type TurnItem,
} from "../model/transcriptActivity";
import { lastUserTurnBlock } from "../model/editLastTurn";
import { isOperatorUserTurn, operatorUserPrompt } from "../model/operatorCommand";
import { useTranscriptFollow, useTranscriptCheckpointRestore } from "./useTranscriptFollow";
import { useTranscriptPaging } from "./useTranscriptPaging";
import { useTranscriptSearch } from "./useTranscriptSearch";
import type { TranscriptNavigate } from "../model/transcriptFind";
import { useClampOverflow } from "./useClampOverflow";
import { CodeExecutionProvider, type CodeExecutionScope } from "./CodeExecutionContext";
import { useRetainedDisclosure } from "./useRetainedDisclosure";
import {
  ActivityPhases,
  formatWorkingDuration,
  InWorkFoldContext,
  ToolCall,
  HandoffDivider,
  InterjectionDivider,
  WorkFoldScrollerContext,
} from "./AgentTranscriptActivity";
import { DelegatedRunOwner, SubagentStack } from "./SubagentCards";
import { AdvisorPanelHost, AdvisorRow } from "./AdvisorRow";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
export { ActivityRow, agentStepBlock } from "./AgentTranscriptActivity";

const { load: loadToolVisibility, subscribe: subscribeToolVisibility } = toolVisibility;

type Props = {
  errorAssist?: ErrorAssistContextValue;
  /** A session pane handles advisor row requests in its subagent sheet. */
  advisorPanelHost?: boolean;
  inlineVisualHost?: InlineVisualHostRoute;
  onMcpAppSubmit?: (text: string) => boolean | void;
  codeExecution?: CodeExecutionScope;
  /** Travels with the element when TranscriptPool renders it in its outlet. */
  approvalContext?: {
    session: import("../model/session").Session;
    getSession?: () => import("../model/session").Session;
    dispatch: ApprovalDispatch;
  };
  sessionId?: string;
  /** The session whose delegated runs show as cards. Travels with the element like
   * `approvalContext`: a pooled transcript renders outside the pane's providers. */
  delegatedRunOwner?: string;
  blocks: Block[];
  busy?: boolean;
  historyLoading?: boolean;
  historyLoadError?: string;
  /** Reads the stored conversation again after `historyLoadError`; without it the failure has no Retry. */
  onRetryHistory?: () => void;
  remoteHistoryHasMore?: boolean;
  remoteHistoryLoading?: boolean;
  remoteHistoryError?: string;
  onLoadRemoteHistory?: () => Promise<number | void> | void;
  onLoadRemoteBlock?: (blockId: string, revision: number) => Promise<void> | void;
  performanceTraceId?: string;
  cwd?: string;
  harness?: HarnessId;
  model?: string;
  modelSettings?: Record<string, string>;
  providerAccountId?: string;
  usageLimitRecovery?: UsageLimitRecovery;
  pendingQuestion?: boolean;
  pendingOwnerApproval?: boolean;
  questionBehavior?: "blocking" | "nonBlocking";
  /** The companion composer dock owns the live clock; keep work disclosure here. */
  liveStatusInDock?: boolean;
  /** Work the agent left running when it yielded; the turn waits on it. */
  backgroundTasks?: string[];
  backgroundAgents?: number;
  /** Delegated subagents still work, so the latest turn does not read as finished. */
  subagentsRunning?: boolean;
  /** The provider's latest retry notice for the running turn. */
  retryMessage?: string;
  /** The app is still starting the send (lease, workspace, usage checks). */
  preparingTurn?: boolean;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onAddToChat?: (text: string) => void;
  /** Quotes a settled answer into this pane's draft; false when the draft refused it. Absent hides Reply. */
  onReplyToAnswer?: ReplyToAnswer;
  onPickChoice?: (text: string) => void;
  onSaveNote?: (text: string) => void | Promise<void>;
  onSendDraft?: (block: Block) => boolean | void;
  onEditDraft?: (block: Block) => boolean | void;
  onRemoveDraft?: (block: Block) => boolean | void;
  onSaveSelectionNote?: (text: string) => void | Promise<void>;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  onOpenPlan?: (blockId: string) => void;
  onBuildPlan?: (blockId: string, target?: PlanBuildTarget) => void;
  planBuildTargets?: boolean;
  onSecondOpinion?: (target: ModelTarget, turn: Block[]) => void;
  onHandoff?: (target: ModelTarget, turn: Block[]) => void;
  /** Branching of this conversation; absent where it does not apply. */
  branch?: TranscriptBranch;
  /** Continues the latest turn after the owner stopped it. */
  onResumeStoppedTurn?: () => void;
  onEditLastTurn?: () => void;
  canRewindMessage?: (blockId: string) => boolean;
  onRewindMessage?: (block: Block, action: "edit" | "return") => void;
  editingLastTurn?: boolean;
  onJumpToBottomChange?: (show: boolean) => void;
  /** The reader scrolled away from the end (latched), as opposed to content growing. */
  onReadingChange?: (reading: boolean) => void;
  onJumpToBottomReady?: (jump: (() => void) | null) => void;
  /** Passes a function that renders the turn that holds a block. The render completes before the function returns. */
  onRevealReady?: (reveal: ((blockId: string) => boolean) | null) => void;
  onNavigateReady?: (navigate: TranscriptNavigate | null) => void;
  /** Session-level output shown after the latest reply and before its action row. */
  latestTurnAccessory?: ReactNode;
  /** The accessory reviews the working tree, so the latest turn omits its own changed-file list. */
  latestTurnReviewsChanges?: boolean;
  /** False while another tab is in front; local transcript state is retained. */
  visible?: boolean;
  /** Kept mounted after its pane closed. Showing it again counts as a new visit. */
  parked?: boolean;
  onScrollerChange?: (el: HTMLDivElement | null) => void;
  /** A worker's transcript: show the orchestrator's turns instead of hiding them. */
  managed?: boolean;
};
function AgentTranscriptComponent({
  sessionId,
  blocks: persistedBlocks,
  busy,
  historyLoading = false,
  historyLoadError,
  onRetryHistory,
  remoteHistoryHasMore = false,
  remoteHistoryLoading = false,
  remoteHistoryError,
  onLoadRemoteHistory,
  onLoadRemoteBlock,
  performanceTraceId,
  cwd,
  harness,
  model,
  modelSettings,
  providerAccountId,
  pendingQuestion = false,
  pendingOwnerApproval = false,
  questionBehavior,
  liveStatusInDock = false,
  backgroundTasks,
  backgroundAgents,
  subagentsRunning = false,
  retryMessage,
  preparingTurn = false,
  onApproval,
  onAddToChat,
  onSaveNote,
  onSendDraft,
  onEditDraft,
  onRemoveDraft,
  onSaveSelectionNote,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  onBuildPlan,
  planBuildTargets = true,
  onSecondOpinion,
  onHandoff,
  onEditLastTurn,
  canRewindMessage,
  onRewindMessage,
  editingLastTurn = false,
  onJumpToBottomChange,
  onReadingChange,
  onJumpToBottomReady,
  onRevealReady,
  onNavigateReady,
  latestTurnAccessory,
  latestTurnReviewsChanges = false,
  visible = true,
  parked = false,
  onScrollerChange,
  managed = false,
}: Props) {
  const t = useT();
  const translationContext =
    cwd && harness ? { cwd, harness, model, modelSettings, providerAccountId } : undefined;
  const [translationRequest, setTranslationRequest] = useState<{
    selection: TranscriptSelection;
    target: TextActionTarget;
    source: string;
    displayed: string;
  } | null>(null);
  const translateSelection = useStableCallback(
    canOfferTranslation(translationContext)
      ? (liveSelection: TranscriptSelection, target: TextActionTarget) => {
          const selection = resolveTranscriptSelection(liveSelection);
          if (!selection) return;
          const sourceBlock = persistedBlocks.find((block) => block.id === selection.responseId);
          if (target === "reprompt" && sourceBlock?.role !== "user") return;
          const source = sourceBlock?.text;
          if (source !== undefined)
            setTranslationRequest({ selection, target, source, displayed: source });
        }
      : undefined,
  );
  const [authFilterPrev] = useState(() => new FrameMemory<DisplayFilterFrame>());
  const blocks = useMemo(
    () => filterDisplayedBlocks(harness, persistedBlocks, authFilterPrev.read()),
    [harness, persistedBlocks, authFilterPrev],
  );
  // Remember what each committed frame filtered, never from inside the memo:
  // a render that React discards must not move the baseline.
  useLayoutEffect(() => {
    authFilterPrev.write({ harness, source: persistedBlocks, result: blocks });
  }, [harness, persistedBlocks, blocks, authFilterPrev]);
  const editableUserBlockId = lastUserTurnBlock(blocks)?.id;
  const retention = useContext(TranscriptRetentionContext);
  const retained = retention?.read();
  const virtualization = useContext(TranscriptVirtualizationContext)!;
  useTranscriptActiveBlocksVersion();
  const [seenOutput] = useState(() => new SeenOutput());
  const [turnCache] = useState(() => new TranscriptTurnCache());
  const turns = turnCache.group(blocks, managed);
  // Turns whose folded work the reader has opened, by turn id.
  const [openWork, setOpenWork] = useState<Record<string, boolean>>(() => retained?.openWork ?? {});
  const toggleWork = useCallback((turnId: string, currentlyOpen: boolean) => {
    setOpenWork((open) => ({ ...open, [turnId]: !currentlyOpen }));
  }, []);
  const transcriptLayout = useTranscriptLayout();
  const [visibility] = useStoredPreferenceState(loadToolVisibility, subscribeToolVisibility);
  const anchorPrompts = useTranscriptAnchor();
  const [releasedPromptId, setReleasedPromptId] = useState(retained?.releasedPromptId);
  const lastUserBlock = turnUserBlock(blocks, managed);
  const runUserId = lastUserBlock?.continuationOf ?? lastUserBlock?.id;
  let latestUserTurn = lastUserBlock ? turns.length - 1 : -1;
  while (latestUserTurn >= 0 && turns[latestUserTurn][0] !== lastUserBlock) latestUserTurn--;
  const latestUserRun = runStartIndex(turns, latestUserTurn);
  const delegationRun = isDelegationNotice(turns[latestUserRun]?.[0]);
  // Delegation starts an execution and can stream new output, but only a prompt moves the viewport.
  const lastUserId = delegationRun ? precedingPromptId(turns, latestUserRun) : runUserId;
  // History can arrive in the same commit that clears loading. Only animate a
  // reply if the reader already saw its prompt running in this session.
  const ready = visible && !historyLoading && !remoteHistoryLoading;
  useLayoutEffect(() => {
    seenOutput.update(blocks, sessionId, ready && busy ? runUserId : undefined);
  }, [seenOutput, blocks, ready, busy, runUserId, sessionId]);
  const currentModelName = useResolvedModelName(harness, model);
  const blockingQuestion = pendingQuestion && questionBehavior === "blocking";
  const [scanCache] = useState(() => new BlockScanCache());
  const scan = scanCache.scan(blocks);
  const waitingForApproval = pendingOwnerApproval || scan.pendingApproval || blockingQuestion;
  const preparingHandoff = scan.preparingHandoff;
  // The prompt whose run is in flight; a mid-turn message continues its clock.
  const runOwner = busy ? blocks[scan.executionUser] : undefined;
  const stopping = useTurnStopping(sessionId);
  const runStart = runStartIndex(turns);
  const pendingAnchor =
    anchorPrompts && !!busy && !delegationRun && !!lastUserId && releasedPromptId !== lastUserId;
  // Reserve space for a newly sent prompt until the provider acknowledges it or adds a row.
  // Remember the release for this run so retries and steers cannot reserve the viewport again.
  const releaseAnchor =
    pendingAnchor &&
    (runOwner?.startedAt != null ||
      runOwner?.durationMs != null ||
      runOwner?.turnOutcome === "stopped" ||
      waitingForApproval ||
      !!pendingQuestion ||
      turns.slice(runStart).some(hasTurnOutput));
  if (releaseAnchor) setReleasedPromptId(lastUserId);
  const anchorTurn = pendingAnchor && !releaseAnchor;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the external transcript retention cache in sync so a pooled remount restores the released prompt
  useLayoutEffect(() => {
    retention?.update({ releasedPromptId });
  }, [releasedPromptId, retention]);
  // In the chat layout a sent prompt rises from the upper screen into its
  // anchored spot at the top. On mount this only plays for a session's first
  // send.
  const introducePrompt = useStableCallback((mounting: boolean, el: HTMLDivElement | null) => {
    if (!lastUserId || transcriptLayout !== "chat" || !anchorTurn || !visible) return;
    if (mounting && !(busy && userTurnCount(blocks, managed) === 1)) return;
    return riseIntoAnchor(el, lastUserId);
  });
  const [jumps] = useState(() => new JumpRelay());
  const jumpToLatest = useStableCallback(() => {
    if (anchorTurn) setReleasedPromptId(lastUserId);
    jumps.jump();
  });
  const registerBottomJump = useCallback(
    (jump: (() => void) | null) => {
      jumps.setFollow(jump);
      onJumpToBottomReady?.(jump ? jumpToLatest : null);
    },
    [onJumpToBottomReady, jumpToLatest, jumps],
  );
  const follow = useTranscriptFollow({
    visible,
    lastUserId,
    anchorTurn,
    steerId: !delegationRun && lastUserBlock?.continuationOf ? lastUserBlock.id : undefined,
    onPromptChange: introducePrompt,
    onJumpToBottomChange,
    onFollowResumed: jumps.resumed,
    onJumpToBottomReady: registerBottomJump,
    onReadingChange,
    onScrollerChange,
    virtualization,
  });
  const { scroller, scrollerEl, setScroller } = follow;
  const {
    visibleTurnCount,
    firstVisibleTurn,
    lastVisibleTurn,
    visibleTurns,
    loadEarlier,
    onHistoryScroll,
    loadNewer,
    jumpLatest,
    resumeTail,
    revealBlock: pagingRevealBlock,
    findTurn,
    pagingLoading,
    pagingError,
  } = useTranscriptPaging({
    sessionId,
    turns,
    blockCount: blocks.length,
    openWork,
    scroller,
    stickToBottom: follow.stickToBottom,
    distanceFromBottom: follow.distanceFromBottom,
    prependHeight: follow.prependHeight,
    remoteHistoryHasMore,
    onLoadRemoteHistory,
  });
  // The paging window is the other half of the jump; hand it to the relay.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the paging jump with the relay that the follow hook's jump also uses
  useLayoutEffect(() => jumps.setPaging(jumpLatest), [jumps, jumpLatest]);
  const anchorAdjusted = useStableCallback((element: HTMLElement) => {
    if (element === scroller.current) follow.rememberScroll(element);
  });
  // At the latest message the follow hook alone positions the transcript.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the anchoring callback with the external virtualization owner and unregisters it on unmount
  useLayoutEffect(() => {
    virtualization.setAdjusted(
      anchorAdjusted,
      (element) => element !== scroller.current || !follow.stickToBottom.current,
    );
    return () => virtualization.setAdjusted(undefined);
  }, [virtualization, anchorAdjusted, scroller, follow.stickToBottom]);
  const prepareReveal = (blockId: string, query = "", occurrence = 0) => {
    if (!pagingRevealBlock(blockId, !!query)) return false;
    virtualization.setSearchTarget(query ? { blockId, query, occurrence } : null);
    virtualization.reveal(blockId);
    // Callers align the block now and once more on the next frame; after
    // that the reveal must not keep forcing its rows mounted or groups open.
    virtualization.settleRevealAfterAlignment(blockId);
    return true;
  };
  const revealBlock = useStableCallback((id: string) => flushSync(() => prepareReveal(id)));
  useEffect(() => {
    onRevealReady?.(revealBlock);
    return () => onRevealReady?.(null);
  }, [onRevealReady, revealBlock]);
  const registerNavigate = useCallback(
    (navigate: TranscriptNavigate | null) => {
      onNavigateReady?.(
        navigate
          ? (blockId, query, occurrence) => {
              if (blockId === null) {
                virtualization.reveal(null);
                virtualization.setSearchTarget(null);
              }
              return navigate(blockId, query, occurrence);
            }
          : null,
      );
    },
    [onNavigateReady, virtualization],
  );
  const renderedTurns = visibleTurns.map((turn, index) => ({
    turn,
    index: firstVisibleTurn + index,
  }));
  // Active execution and unresolved approval controls are never evicted with settled history.
  if (waitingForApproval || virtualization.activeBlocks.size)
    turns.forEach((turn, index) => {
      if (
        (index < firstVisibleTurn || index >= lastVisibleTurn) &&
        (hasPendingApproval(turn) ||
          turn.some((block) => virtualization.activeBlocks.has(block.id)))
      )
        renderedTurns.push({ turn, index });
    });
  const latestIndex = turns.length - 1;
  const reviewedFrom = continuedReplyStart(turns, managed);
  // The running turn and the steers sent into it are one run: none of it settles before it ends.
  const runId = turns[runStart]?.[0].id;
  if (
    latestIndex >= lastVisibleTurn &&
    (busy ||
      pendingQuestion ||
      editingLastTurn ||
      latestTurnAccessory ||
      !!backgroundTasks?.length ||
      !!backgroundAgents)
  ) {
    const rendered = new Set(renderedTurns.map((entry) => entry.index));
    for (let index = busy ? runStart : latestIndex; index <= latestIndex; index++)
      if (!rendered.has(index)) renderedTurns.push({ turn: turns[index], index });
  }
  renderedTurns.sort((a, b) => a.index - b.index);
  const hasHiddenNewerTurns =
    lastVisibleTurn < turns.length &&
    renderedTurns.filter(({ index }) => index >= lastVisibleTurn).length <
      turns.length - lastVisibleTurn;
  const renderTurns = renderedTurns.map((entry) => entry.turn);
  const { searchCurrent, searching } = useTranscriptSearch({
    scroller,
    visible,
    parked,
    busy: !!busy,
    turns,
    visibleTurns,
    visibleTurnCount,
    openWork,
    setOpenWork,
    prepareReveal,
    findTurn,
    onNavigateReady: registerNavigate,
  });
  // Only the end that shows the latest turn is the live end; the end of a history page is not.
  // Search moves the scroller to its matches, so it never counts as returning.
  const atLiveEnd = !searching && renderedTurns[renderedTurns.length - 1]?.index === latestIndex;
  const resumeAtLiveEnd = useStableCallback(() => {
    if (atLiveEnd) resumeTail();
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the window's return to the tail with the relay that the follow hook calls
  useLayoutEffect(() => jumps.setResume(resumeAtLiveEnd), [jumps, resumeAtLiveEnd]);
  const newerOutsideWindow = atLiveEnd && lastVisibleTurn < turns.length;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the scroll-owned follow state after commit, when a live turn appears under a reader already at the end
  useLayoutEffect(() => {
    if (newerOutsideWindow) resumeAtLiveEnd();
  }, [newerOutsideWindow, resumeAtLiveEnd]);
  const turnHarnesses = harness ? scanCache.harnesses(blocks, renderTurns, harness) : undefined;
  const stableLoadRemoteBlock = useStableCallback(onLoadRemoteBlock);
  const stableApproval = useStableCallback(onApproval);
  const stableSaveNote = useStableCallback(onSaveNote);
  const stableSendDraft = useStableCallback(onSendDraft);
  const stableEditDraft = useStableCallback(onEditDraft);
  const stableRemoveDraft = useStableCallback(onRemoveDraft);
  const imageOpen = useTranscriptImageOpen(cwd, onOpenFile, sessionId);
  const stableOpenFile = imageOpen.open;
  const stableOpenDiff = useStableCallback(onOpenDiff);
  const stableOpenPlan = useStableCallback(onOpenPlan);
  const stableBuildPlan = useStableCallback(onBuildPlan);
  const stableSecondOpinion = useStableCallback(onSecondOpinion);
  const stableHandoff = useStableCallback(onHandoff);
  const stableEditLastTurn = useStableCallback(onEditLastTurn);
  const stableRewindMessage = useStableCallback(onRewindMessage);
  const stableAddToChat = useStableCallback(onAddToChat),
    stableSaveSelectionNote = useStableCallback(onSaveSelectionNote);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!visible || !el || !retention) return;
    // Markdown owns its code folds. Checkpoint only that explicit presentation
    // control, without changing markdown, replaying actions or retaining DOM.
    const restoreCodeFolds = () => {
      const disclosures = retention.read().disclosures;
      if (!disclosures) return;
      for (const turn of el.querySelectorAll<HTMLElement>("[data-transcript-turn]")) {
        stableCodeDisclosureIdentity([
          ...turn.querySelectorAll<HTMLElement>(".markdown-code-shell"),
        ]).forEach((identity, shell) => {
          const collapsed = disclosures[`code:${turn.dataset.transcriptTurn}:${identity}`];
          if (typeof collapsed === "boolean" && collapsed !== (shell.dataset.collapsed === "true"))
            shell.querySelector<HTMLButtonElement>(".markdown-code-toggle")?.click();
        });
      }
    };
    restoreCodeFolds();
    let frame: number | undefined;
    const observer = new MutationObserver((records) => {
      if (frame !== undefined || !retention.read().disclosures) return;
      if (
        !records.some((record) =>
          [...record.addedNodes].some(
            (node) =>
              node instanceof Element &&
              (node.matches(".markdown-code-shell") || node.querySelector(".markdown-code-shell")),
          ),
        )
      )
        return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        restoreCodeFolds();
      });
    });
    observer.observe(el, { childList: true, subtree: true });
    const timeout = setTimeout(() => observer.disconnect(), 1000);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timeout);
    };
  }, [retention, scroller, scrollerEl, visible]);
  useTranscriptCheckpointRestore(follow, visible, lastUserId);
  return (
    <RemoteBlockLoaderContext.Provider
      value={onLoadRemoteBlock ? stableLoadRemoteBlock : undefined}
    >
      <PerformanceTraceContext.Provider value={performanceTraceId}>
        <div
          ref={setScroller}
          data-chat-citation-session={sessionId}
          tabIndex={-1}
          onScroll={(event) => {
            onHistoryScroll(
              event.currentTarget.scrollTop,
              false,
              visible && !remoteHistoryError && follow.hasReaderInput(),
            );
          }}
          onWheel={(event) => {
            if (
              visible &&
              !remoteHistoryError &&
              event.deltaY < 0 &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !innerScrollerTakes(event.currentTarget, event.nativeEvent)
            )
              onHistoryScroll(event.currentTarget.scrollTop, true);
          }}
          onClickCapture={(event) => {
            imageOpen.noteClick(event);
            captureCodeDisclosure(event.target, retention);
          }}
          onKeyDown={(event) => {
            if (
              event.target === event.currentTarget &&
              visible &&
              !remoteHistoryError &&
              ["ArrowUp", "PageUp", "Home"].includes(event.key)
            )
              onHistoryScroll(event.currentTarget.scrollTop, true);
          }}
          // relative: absolutely positioned children (sr-only text) stay inside the scroller. Outside
          // it they give the pane's clipping ancestors a scroll range, which lifts the composer.
          className="agent-transcript relative h-full overflow-y-auto overscroll-none [overflow-anchor:none] font-mono text-ui-secondary leading-5"
        >
          {(remoteHistoryLoading || pagingLoading) &&
          !remoteHistoryError &&
          !pagingError &&
          blocks.length > 0 ? (
            <div className="pointer-events-none sticky inset-bs-0 z-(--layer-pane-sheet) flex h-0 justify-center">
              <div
                {...surfaceAttributes(
                  { variant: "floating", frame: "card", radius: "pill", elevation: "floating" },
                  "mt-2 inline-flex h-fit items-center px-2.5 py-1 font-sans",
                )}
              >
                <LoadingText
                  delay={false}
                  size="caption"
                  aria-label={t("Loading earlier messages…")}
                >
                  {t("Loading earlier messages…")}
                </LoadingText>
              </div>
            </div>
          ) : null}
          <div
            data-transcript-content
            // An empty transcript fills the pane so its first-load placeholder rests at the bottom.
            className={`transcript-content mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-2${blocks.length === 0 ? " min-h-full" : ""}`}
          >
            <TranscriptHistoryNotice
              initial={blocks.length === 0}
              loading={
                historyLoading || (blocks.length === 0 && (remoteHistoryLoading || pagingLoading))
              }
              loadFailed={!!historyLoadError}
              pageError={
                remoteHistoryError ||
                (pagingError
                  ? t("Couldn’t load earlier messages: {p0}", { p0: pagingError })
                  : undefined)
              }
              onRetryLoad={onRetryHistory}
              onRetryPage={
                remoteHistoryHasMore && onLoadRemoteHistory ? () => void loadEarlier() : undefined
              }
            />
            {renderedTurns.map(({ turn, index }, turnIndex) => {
              const turnNumber = index + 1;
              const isLastTurn = turnNumber === turns.length;
              const settled = !(busy && index >= runStart);
              const continuedBySteer = isContinuedBySteer(turns, index);
              const continuedByDelegation = isDelegationFollowUp(turns, index + 1, managed);
              const delegationFollowUp = isDelegationFollowUp(turns, index, managed);
              const runReceipt =
                settled && !continuedBySteer ? steeredRunOwner(turns, index) : undefined;
              const live = visible && !settled && !preparingHandoff && !stopping;
              // One turn shows the run's status: the run's first, where its clock already is, or
              // the last while the dock owns the clock.
              const showsStatus = live && index === (liveStatusInDock ? latestIndex : runStart);
              const turnId = turn[0].id;
              const currentMatch =
                searchCurrent && turn.some((block) => block.id === searchCurrent)
                  ? searchCurrent
                  : null;
              // A failed handoff stands alone before the prompt it failed to start. That prompt's
              // error notice (with Retry) already says so, so the divider would only repeat it.
              if (
                turn.length === 1 &&
                turn[0].handoff?.status === "failed" &&
                turns[index + 1]?.some(isSessionErrorBlock)
              )
                return null;
              const runHarness = turnHarnesses?.[turnIndex] ?? harness;
              const activity =
                live && isLastTurn
                  ? deriveTurnActivity({
                      t,
                      turn,
                      responded:
                        !!runOwner?.continuationOf ||
                        (runOwner?.startedAt != null && runOwner.durationMs == null),
                      provider: runHarness ? HARNESS_TITLE[runHarness] : undefined,
                      retryMessage,
                      preparing: preparingTurn,
                      waiting: waitingForApproval || pendingQuestion || !!backgroundTasks?.length,
                    })
                  : null;
              const activityOwnsClock = !!activity && !activity.afterSilence && liveStatusInDock;
              return (
                <Turn
                  key={turnId}
                  turn={turn}
                  seenOutput={seenOutput}
                  allowMountReveal={isLastTurn && ready && seenOutput.watched(sessionId, runUserId)}
                  managed={managed}
                  settled={settled}
                  continuedBySteer={continuedBySteer}
                  continuedByDelegation={continuedByDelegation}
                  delegationFollowUp={delegationFollowUp}
                  beforeEventRow={opensWithEventRow(turns[index + 1])}
                  runReceipt={runReceipt}
                  showStoppedStatus={turnCache.showsStoppedStatus(turn[0].id)}
                  stopping={stopping && !settled}
                  live={live}
                  activeTurnVisible={visible && !settled && !stopping}
                  workMovedOn={!settled && turns.slice(index + 1).some(hasTurnOutput)}
                  isLastTurn={isLastTurn}
                  runId={!settled && index > runStart ? runId : undefined}
                  turnHarness={turnHarnesses?.[turnIndex]}
                  handoffModel={
                    turn[0].handoff
                      ? turns[index + 1]?.find((block) => block.turnModel)?.turnModel
                      : undefined
                  }
                  clockStart={
                    showsStatus
                      ? scanCache.clockStart(blocks, turnUserBlock(turn, managed))
                      : undefined
                  }
                  currentModelName={live ? currentModelName : undefined}
                  waitingForApproval={showsStatus && waitingForApproval}
                  pendingQuestion={showsStatus && blockingQuestion}
                  statusElsewhere={live && (liveStatusInDock || !showsStatus)}
                  backgroundTasks={showsStatus ? backgroundTasks : undefined}
                  backgroundAgents={showsStatus ? backgroundAgents : undefined}
                  activityPhase={activity?.phase}
                  activityLabel={activity?.label}
                  activityAfterSilence={activity?.afterSilence}
                  activityOwner={activityOwnsClock ? runOwner : undefined}
                  activitySessionId={activityOwnsClock ? sessionId : undefined}
                  showRunningSubagents={
                    visible && isLastTurn && !stopping && (settled || !!backgroundAgents)
                  }
                  awaitingSubagents={isLastTurn && settled && subagentsRunning}
                  anchorPrompt={anchorTurn && isLastTurn}
                  latestTurnAccessory={isLastTurn && !parked ? latestTurnAccessory : undefined}
                  hideChangedFiles={index >= reviewedFrom && !parked && latestTurnReviewsChanges}
                  workOpen={
                    (openWork[turnId] ?? false) || (waitingForApproval && hasPendingApproval(turn))
                  }
                  revealSearchText={searching && currentMatch !== null}
                  searchCurrent={currentMatch}
                  transcriptLayout={transcriptLayout}
                  toolMode={searching ? "all" : visibility}
                  editableUserBlockId={editableUserBlockId}
                  editingLastTurn={editingLastTurn}
                  busy={!!busy}
                  planHarness={planBuildTargets ? harness : undefined}
                  planModel={model}
                  planModelSettings={modelSettings}
                  cwd={cwd}
                  toggleWork={toggleWork}
                  onApproval={stableApproval}
                  onSaveNote={stableSaveNote}
                  onSendDraft={stableSendDraft}
                  onEditDraft={stableEditDraft}
                  onRemoveDraft={stableRemoveDraft}
                  onOpenFile={stableOpenFile}
                  onOpenDiff={stableOpenDiff}
                  onOpenPlan={stableOpenPlan}
                  onBuildPlan={stableBuildPlan}
                  onLoadRemoteBlock={stableLoadRemoteBlock}
                  onSecondOpinion={stableSecondOpinion}
                  onHandoff={stableHandoff}
                  onEditLastTurn={stableEditLastTurn}
                  canRewindMessage={canRewindMessage}
                  onRewindMessage={stableRewindMessage}
                />
              );
            })}
            {lastVisibleTurn < turns.length ? (
              <div className="flex justify-center gap-2 px-4 py-3">
                {hasHiddenNewerTurns ? (
                  <Button motion="none" variant="ghost" size="sm" type="button" onClick={loadNewer}>
                    {t("Load newer messages")}
                  </Button>
                ) : null}
                <Button
                  motion="none"
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={jumpToLatest}
                >
                  {t("Jump to latest")}
                </Button>
              </div>
            ) : null}
          </div>
          {onAddToChat || onSaveSelectionNote || canOfferTranslation(translationContext) ? (
            <TranscriptSelectionActions
              root={scrollerEl}
              enabled={visible}
              sessionId={sessionId}
              blocks={persistedBlocks}
              onAddToChat={stableAddToChat}
              onAddToNotes={stableSaveSelectionNote}
              onTranslate={translateSelection}
            />
          ) : null}
          {imageOpen.preview}
          {translationRequest && translationContext ? (
            <TranslationResultDialog
              text={translationRequest.selection.text}
              surroundingText={(() => {
                const { displayed, selection } = translationRequest;
                const start = selectedTextOffset(displayed, selection.text, selection.occurrence);
                return start < 0
                  ? undefined
                  : repromptReference(displayed, start, start + selection.text.length);
              })()}
              target={translationRequest.target}
              context={translationContext}
              anchor={translationRequest.selection.rect}
              onClose={() => setTranslationRequest(null)}
              applyLabel={stableAddToChat ? t("Add to chat") : undefined}
              onApply={
                stableAddToChat
                  ? (translation) => {
                      stableAddToChat(translation);
                    }
                  : undefined
              }
            />
          ) : null}
        </div>
      </PerformanceTraceContext.Provider>
    </RemoteBlockLoaderContext.Provider>
  );
}
function VirtualizedTranscriptComponent(props: Props) {
  const retained = useContext(TranscriptRetentionContext)?.read();
  const [virtualization] = useState(
    () =>
      new TranscriptVirtualization(
        retained?.bottomFollow === false ? (retained.virtualAnchorBlockId ?? null) : null,
      ),
  );
  return (
    <TranscriptVirtualizationContext.Provider value={virtualization}>
      <InlineVisualHost.Provider value={props.inlineVisualHost}>
        <McpAppSubmitContext.Provider
          value={props.visible !== false && !props.parked ? props.onMcpAppSubmit : undefined}
        >
          <UsageLimitRecoveryContext.Provider value={props.usageLimitRecovery}>
            <TranscriptChoiceContext.Provider value={props.onPickChoice ?? props.onAddToChat}>
              <TranscriptBranchContext.Provider value={props.branch ?? null}>
                <TranscriptReplyContext.Provider value={props.onReplyToAnswer ?? null}>
                  <TranscriptResumeContext.Provider value={props.onResumeStoppedTurn ?? null}>
                    <AgentTranscriptComponent {...props} />
                  </TranscriptResumeContext.Provider>
                </TranscriptReplyContext.Provider>
              </TranscriptBranchContext.Provider>
            </TranscriptChoiceContext.Provider>
          </UsageLimitRecoveryContext.Provider>
        </McpAppSubmitContext.Provider>
      </InlineVisualHost.Provider>
    </TranscriptVirtualizationContext.Provider>
  );
}
// Activity preserves local state while suspending hidden work and effects.
export const AgentTranscript = memo(function AgentTranscript(props: Props) {
  const advisorPanelHost = useContext(AdvisorPanelHost);
  // Collected on click only; the transcript can hold thousands of blocks.
  const toolPaths = useStableCallback(() => sessionToolFilePaths(props.blocks, props.cwd));
  const transcript =
    props.cwd && props.harness ? (
      <TranscriptSkills cwd={props.cwd} harness={props.harness} sessionId={props.sessionId}>
        <VirtualizedTranscriptComponent {...props} />
      </TranscriptSkills>
    ) : (
      <VirtualizedTranscriptComponent {...props} />
    );
  return (
    <OwnerApprovalChat
      sessionId={props.sessionId}
      visible={props.visible !== false && !props.parked}
    >
      <CodeExecutionProvider
        scope={props.codeExecution}
        cwd={props.cwd}
        onReport={props.onAddToChat}
      >
        <Activity mode={props.visible === false ? "hidden" : "visible"}>
          <WorkItemMentionCwd value={props.cwd}>
            <TranscriptSessionId.Provider value={props.sessionId}>
              <TranscriptToolPaths.Provider value={toolPaths}>
                <DelegatedRunOwner.Provider value={props.delegatedRunOwner}>
                  <AdvisorPanelHost.Provider value={props.advisorPanelHost ?? advisorPanelHost}>
                    <ErrorAssistContext.Provider value={props.errorAssist}>
                      {props.approvalContext ? (
                        <ApprovalDecisionProvider {...props.approvalContext}>
                          {transcript}
                        </ApprovalDecisionProvider>
                      ) : (
                        transcript
                      )}
                    </ErrorAssistContext.Provider>
                  </AdvisorPanelHost.Provider>
                </DelegatedRunOwner.Provider>
              </TranscriptToolPaths.Provider>
            </TranscriptSessionId.Provider>
          </WorkItemMentionCwd>
        </Activity>
      </CodeExecutionProvider>
    </OwnerApprovalChat>
  );
});
type TurnProps = {
  turn: Block[];
  showStoppedStatus: boolean;
  stopping: boolean;
  seenOutput: SeenOutput;
  allowMountReveal: boolean;
  managed: boolean;
  settled: boolean;
  /** Another steer turn immediately continues this run, so the final receipt moves there. */
  continuedBySteer: boolean;
  continuedByDelegation: boolean;
  delegationFollowUp: boolean;
  /** The next turn opens with a small event row, not a message: it stays close. */
  beforeEventRow: boolean;
  /** Run owner holding duration, metrics and completion time for the last turn of a steered run. */
  runReceipt?: Block;
  live: boolean;
  activeTurnVisible: boolean;
  /** A later turn of the same run already has output, so this turn's last work group is over. */
  workMovedOn: boolean;
  isLastTurn: boolean;
  /** The first turn of the run, when this turn is a steer sent into it while it runs. */
  runId?: string;
  /** One-based position in the whole transcript, not in the visible window. */
  /** The provider that produced the turn, resolved for the whole transcript. */
  turnHarness?: HarnessId;
  /** For a provider switch, the model of the message that followed it. */
  handoffModel?: Block["turnModel"];
  clockStart?: number;
  currentModelName?: string;
  waitingForApproval: boolean;
  pendingQuestion: boolean;
  /** The run's clock shows in the dock or on another turn of the run. */
  statusElsewhere: boolean;
  backgroundTasks?: string[];
  backgroundAgents?: number;
  /** The live turn's activity line, while visible rows do not say what it is doing. */
  activityPhase?: TurnActivityPhase;
  activityLabel?: string;
  activityAfterSilence?: boolean;
  /** The run owner when this line shows the turn clock; its origin is read by the line. */
  activityOwner?: Block;
  activitySessionId?: string;
  /** The main agent yielded: the end of the latest turn says which subagents still work. */
  showRunningSubagents: boolean;
  /** The main agent yielded to delegated subagents: its own duration is not the work's. */
  awaitingSubagents: boolean;
  anchorPrompt: boolean;
  latestTurnAccessory?: ReactNode;
  /** The session review card already lists this turn's changes. */
  hideChangedFiles: boolean;
  workOpen: boolean;
  searchCurrent: string | null;
  revealSearchText: boolean;
  transcriptLayout: TranscriptLayout;
  toolMode: ToolVisibility;
  editableUserBlockId?: string;
  editingLastTurn: boolean;
  busy: boolean;
  planHarness?: HarnessId;
  planModel?: string;
  planModelSettings?: Record<string, string>;
  cwd?: string;
  toggleWork: (turnId: string, currentlyOpen: boolean) => void;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onSaveNote?: (text: string) => void | Promise<void>;
  onSendDraft?: (block: Block) => boolean | void;
  onEditDraft?: (block: Block) => boolean | void;
  onRemoveDraft?: (block: Block) => boolean | void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  onOpenPlan?: (blockId: string) => void;
  onBuildPlan?: (blockId: string, target?: PlanBuildTarget) => void;
  onLoadRemoteBlock?: (blockId: string, revision: number) => Promise<void> | void;
  onSecondOpinion?: (target: ModelTarget, turn: Block[]) => void;
  onHandoff?: (target: ModelTarget, turn: Block[]) => void;
  onEditLastTurn?: () => void;
  canRewindMessage?: (blockId: string) => boolean;
  onRewindMessage?: (block: Block, action: "edit" | "return") => void;
};
/**
 * The activity line with the turn clock's origin. The first-seen time per run
 * lives outside React; `useTurnClockOrigin` exposes that stable read through
 * a render-time hook so the transcript and its turns stay compiled.
 */
function OriginTurnActivityLine({
  owner,
  ...line
}: Omit<ComponentProps<typeof TurnActivityLine>, "origin" | "ownsClock"> & { owner?: Block }) {
  const origin = useTurnClockOrigin(owner);
  return <TurnActivityLine {...line} origin={origin} ownsClock={origin !== undefined} />;
}

/**
 * One turn of the transcript. For a settled turn every prop is a primitive or
 * a stable reference and `turn` is compared block by block, so a streamed
 * token re-renders only the live turn. The parent hands settled turns
 * `undefined` for the props only a live turn reads.
 */
const Turn = memo(function Turn({
  turn,
  showStoppedStatus,
  stopping,
  seenOutput,
  allowMountReveal,
  managed,
  settled,
  continuedBySteer,
  continuedByDelegation,
  delegationFollowUp,
  beforeEventRow,
  runReceipt,
  live,
  activeTurnVisible,
  workMovedOn,
  isLastTurn,
  runId,
  turnHarness,
  handoffModel,
  clockStart,
  currentModelName,
  waitingForApproval,
  pendingQuestion,
  statusElsewhere,
  backgroundTasks,
  backgroundAgents,
  activityPhase,
  activityLabel,
  activityAfterSilence = false,
  activityOwner,
  activitySessionId,
  showRunningSubagents,
  awaitingSubagents,
  anchorPrompt,
  latestTurnAccessory,
  hideChangedFiles,
  workOpen,
  searchCurrent,
  revealSearchText,
  transcriptLayout,
  toolMode,
  editableUserBlockId,
  editingLastTurn,
  busy,
  planHarness,
  planModel,
  planModelSettings,
  cwd,
  toggleWork,
  onApproval,
  onSaveNote,
  onSendDraft,
  onEditDraft,
  onRemoveDraft,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  onBuildPlan,
  onLoadRemoteBlock,
  onSecondOpinion,
  onHandoff,
  onEditLastTurn,
  canRewindMessage,
  onRewindMessage,
}: TurnProps) {
  const t = useT();
  const format = useFormat();
  const userBlock = turnUserBlock(turn, managed);
  const durationMs = userBlock?.durationMs;
  const receiptBlock = continuedBySteer ? undefined : (runReceipt ?? userBlock);
  const receiptDurationMs = receiptBlock?.durationMs;
  const receiptStartedAt = receiptBlock?.startedAt;
  const receiptMetrics = receiptBlock?.turnMetrics;
  const hasOutput = hasTurnCopyText(turn);
  const showTurnActions = settled && (receiptDurationMs != null || hasOutput);
  // Proposals are turn results, like the changes card. Keep them out
  // of the live work and append them after all of the lead's output.
  const proposals = turn.filter((block) => block.orchestration);
  const [itemCache] = useState(() => new TranscriptTurnCache());
  const [rowCache] = useState(() => new TranscriptRowCache());
  const originalItems = itemCache.turnItems(turn, settled);
  const items = visibleTurnItems(originalItems, toolMode, settled);
  // A reply's `[n]` cites the nth page its web searches returned, across the whole turn.
  const turnSearchSources = collectSearchSources(
    originalItems.flatMap((item) => (item.type === "block" ? [item.block] : item.blocks)),
  );
  // The leading user blocks are the turn's prompt; the reply surface starts after them.
  const firstReplyAt = items.findIndex(
    (item) => !(item.type === "block" && item.block.role === "user" && !item.block.interjection),
  );
  const promptCount = firstReplyAt === -1 ? items.length : firstReplyAt;
  // Earlier activity groups have already been followed by prose or
  // more work. Only the last one can still be the live group.
  const foldedAt = lastActivityIndex(items);
  const initialThinkingAt = initialThinkingIndex(items);
  // While the turn is live, the activity line at its end stands in for the
  // private-reasoning placeholder, with the same words plus how long.
  const hideInitialThinking =
    stopping ||
    showStoppedStatus ||
    receiptBlock?.turnOutcome === "stopped" ||
    (live && activityPhase === "thinking" && !activityAfterSilence);
  // The agent starting its answer is the end of the work: fold the
  // groups then, not when the turn finally settles, so the collapse
  // never lands under the text you have already started reading.
  const answering =
    workMovedOn ||
    (foldedAt >= 0 &&
      items.slice(foldedAt + 1).some((item) => item.type === "block" && isProseBlock(item.block)));
  const workStillRunning = activityStillRunning(turn);
  // New turns carry immutable model provenance. Legacy turns do not,
  // so omit their model instead of rewriting history from the picker.
  const turnModel = userBlock?.turnModel ?? runReceipt?.turnModel;
  const turnId = turn[0].id;
  // Work the turn has already answered for folds away behind one line,
  // leaving the prompt and the answer to it.
  const fold = foldableWork(items, { settled });
  const folded = fold ? foldedBlocks(items, fold) : [];
  // Pages the folded web searches returned stay under the answer; the fold runs first, so their
  // order matches the reply's `[n]` citations.
  const foldedSearchSources = toolMode === "all" ? collectSearchSources(folded) : turnSearchSources;
  // The fold line is the turn's status line from the first token to
  // the last: the mark, and the clock beside it. It never moves, so a
  // turn settling does not shuffle the layout around the answer.
  const turnModelName = turnModel?.name ?? (live ? currentModelName : undefined);
  // The fold line speaks for the main agent only. A delegated run has
  // its own row, which says who is working and how it went, so saying
  // it again here would be two lines telling the same story.
  // With the clock in the dock, the line says what the work was; the model
  // that did it trails as a quiet tag rather than standing in for a title.
  const foldInDock = live && statusElsewhere && !waitingForApproval;
  const workSummary =
    folded.length > 0 && (!live || foldInDock) ? settledWorkSummaryLine(folded, t) : undefined;
  const settledDuration =
    !live && !awaitingSubagents && durationMs != null
      ? formatWorkingDuration(t, format, durationMs, undefined, true)
      : undefined;
  const failedCalls = live ? 0 : failedWorkCount(folded);
  const foldTitle: ReactNode = foldInDock ? (
    (workSummary ?? settledWorkSummaryLine(folded, t))
  ) : live ? (
    <LiveFoldTitle
      startedAt={clockStart}
      paused={waitingForApproval}
      waitingFor={
        managed && waitingForApproval ? "orchestrator" : pendingQuestion ? "answers" : undefined
      }
      background={backgroundTasks}
      backgroundAgents={backgroundAgents}
    />
  ) : (
    ((delegationFollowUp ? undefined : settledDuration) ??
    workSummary ??
    settledWorkSummaryLine(folded, t))
  );
  const foldMeta = delegationFollowUp ? settledDuration : settledDuration ? workSummary : undefined;
  const showFoldLine =
    (live && (!statusElsewhere || waitingForApproval)) ||
    (!delegationFollowUp && durationMs != null && !awaitingSubagents) ||
    !!fold;
  // It sits where the work starts, from before there is any: the row
  // is there from the first token, so nothing shoves the answer down
  // when the turn folds.
  const firstWork = firstFoldableIndex(items);
  const foldLineAt = fold ? fold.start : firstWork >= 0 ? firstWork : items.length;
  const isCurrentItem = (item: TurnItem) =>
    item.type === "block"
      ? item.block.id === searchCurrent
      : item.blocks.some((block) => block.id === searchCurrent);
  const activityDone = (item: TurnItem, itemIndex: number) =>
    !activeTurnVisible ||
    (itemIndex < foldedAt && !(item.type === "activity" && activityStillRunning(item.blocks))) ||
    (answering && !workStillRunning);
  const renderItem = (item: TurnItem, itemIndex: number) =>
    item.type === "images" ? (
      <div data-transcript-image-gallery={item.blocks.length > 1 ? "" : undefined}>
        {item.blocks.map((block) => (
          <GeneratedImage
            key={block.id}
            image={block.image}
            generation={block.imageGeneration}
            gallery={item.blocks.length > 1}
          />
        ))}
      </div>
    ) : item.type === "subagents" ? (
      <SubagentStack
        key={item.blocks[0].id}
        blocks={item.blocks}
        cwd={cwd}
        live={live}
        // The reply surface owns the gutter, the same as for the blocks below.
        embedded={itemIndex >= promptCount}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    ) : item.type === "activity" ? (
      itemIndex === initialThinkingAt ? (
        <InitialThinking key={item.blocks[0].id} live={activeTurnVisible && isLastTurn} embedded />
      ) : (
        <ActivityPhases
          key={item.blocks[0].id}
          blocks={item.blocks}
          cwd={cwd}
          done={activityDone(item, itemIndex)}
          onApproval={onApproval}
          onOpenFile={onOpenFile}
          onOpenDiff={onOpenDiff}
        />
      )
    ) : (
      <div key={item.block.id}>
        {item.block.remoteContent && onLoadRemoteBlock && !isExpandableToolBlock(item.block) ? (
          <RemoteBlockLoad
            // A new revision is a different block body: start from idle.
            key={item.block.remoteContent.revision}
            blockId={item.block.id}
            revision={item.block.remoteContent.revision}
            bytes={item.block.remoteContent.bytes}
            onLoad={onLoadRemoteBlock}
          />
        ) : null}
        <TranscriptBlock
          block={item.block}
          handoffModel={item.block.handoff ? handoffModel : undefined}
          revealSearchText={revealSearchText && isCurrentItem(item)}
          revealOnMount={allowMountReveal && !seenOutput.has(item.block.id)}
          layout={transcriptLayout}
          // The reply surface owns the gutter; only the turn's own prompt rows draw their own.
          embedded={itemIndex >= promptCount}
          // Prose reads the same wherever it lands: under the fold
          // line at the top of the turn, or under the work it follows.
          underLine={
            isProseBlock(item.block) &&
            itemIndex > 0 &&
            (items[itemIndex - 1]?.type === "activity" ||
              items[itemIndex - 1]?.type === "subagents" ||
              (itemIndex === foldLineAt && showFoldLine))
          }
          searchSources={isProseBlock(item.block) ? turnSearchSources : undefined}
          onApproval={onApproval}
          onSaveNote={onSaveNote}
          onSendDraft={onSendDraft}
          onEditDraft={onEditDraft}
          onRemoveDraft={onRemoveDraft}
          onOpenFile={onOpenFile}
          onOpenDiff={onOpenDiff}
          onOpenPlan={onOpenPlan}
          onBuildPlan={onBuildPlan}
          planBusy={busy}
          planHarness={planHarness}
          planModel={planModel}
          planModelSettings={planModelSettings}
          cwd={cwd}
          onEditLastTurn={
            onEditLastTurn &&
            settled &&
            item.block.role === "user" &&
            item.block.id === editableUserBlockId &&
            !item.block.draft
              ? onEditLastTurn
              : undefined
          }
          canRewindMessage={canRewindMessage}
          onRewindMessage={onRewindMessage}
          editing={
            editingLastTurn && item.block.role === "user" && item.block.id === editableUserBlockId
          }
        />
      </div>
    );
  // Delegated runs stay visible when the work around them folds. So do the agent's own
  // messages while the turn is live: one of them may answer the user or ask something. Once the
  // turn settles, its short progress notes fold with the work they narrate; a longer or
  // structured message, or one that asks something, stays in place.
  const foldEntries = fold
    ? items.slice(fold.start, fold.end + 1).map((entry, offset) => ({
        entry,
        index: fold.start + offset,
      }))
    : [];
  const staysVisible = ({ entry }: (typeof foldEntries)[number]) =>
    entry.type === "subagents" ||
    (entry.type === "block" &&
      isProseBlock(entry.block) &&
      !(settled && isProgressNote(entry.block)));
  const foldVisible = foldEntries.filter(staysVisible);
  const foldWork = foldEntries.filter((entry) => !staysVisible(entry));
  const foldLineRow = (
    <TurnRow key="work-fold" folded={!showFoldLine}>
      <WorkFoldLine
        title={foldTitle}
        meta={foldMeta}
        failed={failedCalls}
        harness={turnHarness}
        live={live}
        expandable={!!fold}
        open={workOpen && !!fold}
        onToggle={() => toggleWork(turnId, workOpen)}
      />
    </TurnRow>
  );
  const itemBlocks = (item: TurnItem) => (item.type === "block" ? [item.block] : item.blocks);
  const pinnedItem = (item: TurnItem, index: number) =>
    (live && index === items.length - 1) ||
    itemBlocks(item).some(
      (block) =>
        !!block.streaming ||
        !!block.inlineVisual ||
        (!!block.approval && !block.approval.decided) ||
        (block.role === "user" &&
          (anchorPrompt || (editingLastTurn && block.id === editableUserBlockId))),
    );
  // prettier-ignore
  const itemRow = (
    item: TurnItem,
    index: number,
    inWork = false,
  ): TranscriptVirtualRow =>
    rowCache.row(
      turnItemKey(item),
      // List every value the row factory/renderItem reads here, or the row goes stale.
      [
        item, index, inWork, pinnedItem(item, index), isCurrentItem(item) ? searchCurrent : null,
        revealSearchText && isCurrentItem(item),
        cwd, live, activeTurnVisible, isLastTurn, settled,
        index === initialThinkingAt,
        activityDone(item, index),
        allowMountReveal && item.type === "block" && !seenOutput.has(item.block.id),
        transcriptLayout, items[index - 1]?.type, index === foldLineAt && showFoldLine, index >= promptCount,
        busy, planHarness, planModel, planModelSettings, editableUserBlockId, editingLastTurn,
        onApproval, onSaveNote, onSendDraft, onEditDraft, onRemoveDraft, onOpenFile, onOpenDiff,
        onOpenPlan, onBuildPlan, onLoadRemoteBlock, onEditLastTurn, canRewindMessage, onRewindMessage,
      ],
      () => ({
        id: turnItemKey(item),
        blockIds: itemBlocks(item).map((block) => block.id),
        pinned: pinnedItem(item, index),
        render: () => (
          <div
            data-transcript-search-item
            data-transcript-search-current={isCurrentItem(item) || undefined}
            data-transcript-search-block={isCurrentItem(item) ? (searchCurrent ?? undefined) : undefined}
            className={
              inWork && item.type === "block" && isProseBlock(item.block)
                ? "zen-fold-prose flow-root pb-1"
                : "flow-root pb-1"
            }
          >
            {renderItem(item, index)}
          </div>
        ),
      }),
    );
  const lineRow: TranscriptVirtualRow = {
    id: "work-fold",
    blockIds: [],
    estimate: showFoldLine ? undefined : 0,
    render: () => foldLineRow,
  };
  const workRows = foldWork.map(({ entry, index }) => itemRow(entry, index, true));
  const workNeedsAttention = foldWork.some(({ entry }) =>
    itemBlocks(entry).some(
      (block) =>
        needsApproval(block) || (block.role === "tool" && toolCallState(block) === "rejected"),
    ),
  );
  const virtualRows = items.flatMap((item, itemIndex): TranscriptVirtualRow[] => {
    const inFold = !!fold && itemIndex >= fold.start && itemIndex <= fold.end;
    if (inFold) {
      if (itemIndex !== fold.start) return [];
      return [
        lineRow,
        rowCache.row("work-details", [workOpen, workNeedsAttention, ...workRows], () => ({
          id: "work-details",
          blockIds: workRows.flatMap((row) => row.blockIds),
          pinned: workRows.some((row) => row.pinned),
          estimate: workOpen ? undefined : 0,
          render: () => (
            <TurnRow folded={!workOpen}>
              {() => (
                <WorkFoldWindow
                  rows={workRows}
                  listId={`turn:${turnId}:work`}
                  needsAttention={workNeedsAttention}
                />
              )}
            </TurnRow>
          ),
        })),
        ...foldVisible.map(({ entry, index }) => itemRow(entry, index)),
      ];
    }
    const row =
      hideInitialThinking && itemIndex === initialThinkingAt ? [] : [itemRow(item, itemIndex)];
    return itemIndex === foldLineAt ? [lineRow, ...row] : row;
  });
  if (foldLineAt >= items.length) virtualRows.push(lineRow);
  rowCache.retain([...virtualRows, ...workRows]);
  // The turn's own prompt rows stay outside the reply surface; everything after them is the reply.
  const promptIds = new Set(items.slice(0, promptCount).map(turnItemKey));
  const promptRows = virtualRows.filter((row) => promptIds.has(row.id));
  const replyRows = virtualRows.filter((row) => !promptIds.has(row.id));
  const turnChangedFiles = useTurnChangedFiles(turn, cwd, settled);
  const changedFiles = hideChangedFiles ? [] : turnChangedFiles;
  const hasReply =
    showStoppedStatus ||
    changedFiles.length > 0 ||
    replyRows.some((row) => row.id !== lineRow.id || showFoldLine) ||
    !!(activityPhase && activityLabel) ||
    !!latestTurnAccessory ||
    showTurnActions ||
    (settled && proposals.some((block) => block.orchestration?.status !== "planning"));
  const replyContent = (
    <>
      <RunHarness.Provider value={turnHarness}>
        <TranscriptVirtualRows rows={replyRows} listId={`turn:${turnId}:items`} />
      </RunHarness.Provider>
      {activityPhase && activityLabel ? (
        <OriginTurnActivityLine
          phase={activityPhase}
          label={activityLabel}
          afterSilence={activityAfterSilence}
          activityKey={turn}
          owner={activityOwner}
          sessionId={activitySessionId}
        />
      ) : null}
      {settled ? (
        <TranscriptVirtualRows
          listId={`turn:${turnId}:proposals`}
          rows={proposals
            .filter((block) => block.orchestration?.status !== "planning")
            .map((block) => ({
              id: block.id,
              blockIds: [block.id],
              render: () => (
                <div className="pt-1 pb-2" data-orchestration-result>
                  <OrchestrationPreview block={block} busy={busy} />
                </div>
              ),
            }))}
        />
      ) : null}
      {settled && !workOpen && foldedSearchSources.length ? (
        <TurnSearchSources sources={foldedSearchSources} />
      ) : null}
      {showStoppedStatus ? <StoppedTurnStatus embedded resumable={isLastTurn && settled} /> : null}
      {/* The accessory keeps the pane's props, which go stale once parked. */}
      {latestTurnAccessory ? latestTurnAccessory : null}
      {showTurnActions ? (
        <TurnDuration
          elapsedMs={receiptDurationMs ?? null}
          metrics={receiptMetrics}
          completionHidden={continuedByDelegation}
          durationHidden={
            delegationFollowUp ||
            showFoldLine ||
            awaitingSubagents ||
            receiptDurationMs == null ||
            !!runReceipt
          }
          modelName={turnModelName}
          completedAt={
            receiptStartedAt != null && receiptDurationMs != null
              ? receiptStartedAt + receiptDurationMs
              : undefined
          }
          stopped={receiptBlock?.turnOutcome === "stopped"}
          turn={turn}
          onSaveNote={onSaveNote}
          fromHarness={turnHarness}
          fromModel={turnModel?.id}
          onSecondOpinion={onSecondOpinion ? (target) => onSecondOpinion(target, turn) : undefined}
          onHandoff={onHandoff ? (target) => onHandoff(target, turn) : undefined}
        />
      ) : null}
      {changedFiles.length > 0 ? (
        <TurnChangedFiles files={changedFiles} onOpen={onOpenDiff ?? onOpenFile} />
      ) : null}
      {showRunningSubagents ? <RunningSubagentsLine native={backgroundAgents} turn={turn} /> : null}
    </>
  );
  return (
    <div
      key={turn[0].id}
      data-transcript-turn={turnId}
      data-transcript-run={runId}
      // A steer's turn mounts with room to spare, so the browser cannot clamp the offset before
      // `syncTranscriptViewport` writes the exact space. React does not write this value again.
      style={anchorPrompt && runId ? STEER_RESERVE : undefined}
      className={`transcript-turn flex min-w-0 flex-col${
        isLastTurn ? " transcript-turn-live" : ""
      }${continuedByDelegation ? " transcript-turn-continued" : !hasReply || continuedBySteer || beforeEventRow || turn.every((block) => block.modelSwitch) ? " transcript-turn-note" : ""}${anchorPrompt && userBlock ? " transcript-turn-anchor" : ""}`}
    >
      {promptRows.length > 0 ? (
        <TranscriptVirtualRows rows={promptRows} listId={`turn:${turnId}:prompt`} />
      ) : null}
      {hasReply ? <div data-transcript-reply>{replyContent}</div> : null}
    </div>
  );
}, sameTurn);
/** The turn's stop, as a status row: it is not something the agent said. */
function StoppedTurnStatus({
  embedded,
  resumable = false,
}: {
  embedded?: boolean;
  /** The latest turn offers the same Continue as the composer. */
  resumable?: boolean;
}) {
  const t = useT();
  const resume = useContext(TranscriptResumeContext);
  return (
    <div
      data-stopped-turn
      className={`flex min-w-0 flex-wrap items-center gap-2 py-1 font-sans text-(--transcript-ink-chrome) ${embedded ? "" : "px-4"}`}
    >
      <Square aria-hidden className="icon-sm shrink-0" strokeWidth={1.5} />
      <span className="text-ui-body">{t("Stopped by you")}</span>
      {resumable && resume ? (
        <Button motion="none" size="xs" variant="secondary" type="button" onClick={resume}>
          {t("Continue")}
        </Button>
      ) : null}
    </div>
  );
}

function sameTurn(a: TurnProps, b: TurnProps): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof TurnProps)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (key === "turn") {
      // Unchanged turns keep their array (groupTurnsStable): skip the block walk.
      if (
        a.turn !== b.turn &&
        (a.turn.length !== b.turn.length ||
          !a.turn.every((block, index) => block === b.turn[index]))
      ) {
        return false;
      }
    } else if (!Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}
/** Placeholder for private reasoning before the first assistant text arrives. */
function InitialThinking({ live, embedded = false }: { live: boolean; embedded?: boolean }) {
  const t = useT();
  return (
    <div
      className={`flex min-w-0 items-center gap-1.5 py-1 font-sans text-ui-body text-(--transcript-ink-chrome) ${embedded ? "" : "px-4"}`}
    >
      {/* The turn activity line's mark and spacing, so thinking reads the same everywhere. */}
      <Brain className="icon-sm shrink-0" tone="secondary" />
      {live ? (
        <WorkingIndicator className="min-w-0" truncate glyph={false}>
          {t("Thinking…")}
        </WorkingIndicator>
      ) : (
        t("Thinking…")
      )}
    </div>
  );
}
/**
 * The clock on a turn's fold line: how long the agent has been at it, or what
 * it is waiting on. The band that sweeps the text is sized off this element,
 * so it shrinks to the words — stretched across the row, the sweep spends its
 * time on empty space and the line just sits there looking dim.
 */
function LiveFoldTitle({
  startedAt,
  paused,
  waitingFor,
  background,
  backgroundAgents,
}: {
  startedAt?: number;
  paused: boolean;
  waitingFor?: "orchestrator" | "answers";
  background?: string[];
  backgroundAgents?: number;
}) {
  const t = useT();
  const format = useFormat();
  const elapsedMs = useElapsedFrom(startedAt, paused);
  // Only commands are left (a dev server, a watcher): the agent is done, so
  // the line stops shimmering and counting rather than looking busy forever.
  if (!paused && background && isBackgroundOnly(true, background, backgroundAgents)) {
    return (
      <Tooltip label={background.join("\n")} asChild>
        <span className="min-w-0 truncate font-sans text-ui-body text-(--transcript-ink-chrome)">
          <MetaLine
            items={[t("Finished"), t("{p0} running in background", { p0: background.length })]}
          />
        </span>
      </Tooltip>
    );
  }
  // Yielding with a command still going is not the end of the turn. The clock
  // keeps running and the line says what it is waiting on.
  const text = paused
    ? waitingFor === "orchestrator"
      ? t("Waiting for orchestrator")
      : waitingFor === "answers"
        ? t("Waiting for answers")
        : t("Waiting for approval")
    : background?.length
      ? `${formatWorkingDuration(t, format, elapsedMs)}, ${t("{p0} running in background", { p0: background.length })}`
      : formatWorkingDuration(t, format, elapsedMs);
  const workLabel = (
    <WorkingIndicator className="min-w-0" text={{ size: "body" }} truncate glyph={false}>
      {text}
    </WorkingIndicator>
  );
  return background?.length ? (
    <Tooltip label={background.join("\n")} asChild>
      <span className="flex min-w-0">{workLabel}</span>
    </Tooltip>
  ) : (
    workLabel
  );
}
/**
 * What a finished turn leaves under the answer: what you can do with it, and
 * when it landed. The clock lives on the fold line above, from the first token
 * to the last, so it is not repeated here.
 */
/** Tool and approval blocks load their full output when their disclosure opens, not via a separate row button. */
function isExpandableToolBlock(block: Block): boolean {
  return (
    (block.role === "tool" && !block.inlineVisual && !isAdvisorBlock(block)) ||
    block.role === "approval"
  );
}

/** The load itself, outside the component: the compiler cannot lower try/finally. */
async function loadRemoteBlock({
  owner,
  key,
  blockId,
  revision,
  onLoad,
  isCurrent,
  setState,
}: {
  owner: ContextType<typeof TranscriptVirtualizationContext>;
  key: string;
  blockId: string;
  revision: number;
  onLoad: (blockId: string, revision: number) => Promise<void> | void;
  isCurrent: () => boolean;
  setState: (state: RemoteBlockLoadEntry) => void;
}) {
  owner?.remoteLoads.set(key, { status: "pending" });
  const release = owner?.holdBlock(blockId);
  try {
    await onLoad(blockId, revision);
    const idle: RemoteBlockLoadEntry = { status: "idle" };
    owner?.remoteLoads.set(key, idle);
    if (isCurrent()) setState(idle);
  } catch (caught: unknown) {
    const failed: RemoteBlockLoadEntry = {
      status: "failed",
      reason: formatRemoteBlockFailure(caught),
    };
    owner?.remoteLoads.set(key, failed);
    if (isCurrent()) setState(failed);
  } finally {
    release?.();
  }
}

/**
 * Loads a block the Host sent in part as soon as its row mounts: rows mount from the bottom
 * up as the owner scrolls. A failed load waits for Retry; a very large block for a click.
 */
function RemoteBlockLoad({
  blockId,
  revision,
  bytes,
  onLoad,
}: {
  blockId: string;
  revision: number;
  bytes: number;
  onLoad: (blockId: string, revision: number) => Promise<void> | void;
}) {
  const t = useT();
  const owner = useContext(TranscriptVirtualizationContext);
  const key = JSON.stringify([blockId, revision]);
  const [state, setState] = useState<RemoteBlockLoadEntry>(
    () => owner?.remoteLoads.get(key) ?? { status: "idle" },
  );
  const mounted = useRef(true);
  const currentKey = useRef(key);
  useEffect(() => {
    mounted.current = true;
    currentKey.current = key;
    setState(owner?.remoteLoads.get(key) ?? { status: "idle" });
    return () => {
      mounted.current = false;
    };
  }, [owner, key]);
  const automatic = bytes <= AUTO_LOAD_BLOCK_BYTES;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- queues the Host read for this mounted row and cancels it when the row is culled first
  useEffect(() => {
    if (!automatic || (owner?.remoteLoads.get(key)?.status ?? "idle") !== "idle") return;
    return queueRemoteBlockLoad(async () => {
      if (!mounted.current || currentKey.current !== key) return;
      if ((owner?.remoteLoads.get(key)?.status ?? "idle") !== "idle") return;
      setState({ status: "pending" });
      await loadRemoteBlock({
        owner,
        key,
        blockId,
        revision,
        onLoad,
        isCurrent: () => mounted.current && currentKey.current === key,
        setState,
      });
    });
  }, [automatic, owner, key, blockId, revision, onLoad]);
  const load = async () => {
    if (state.status === "pending") return;
    setState({ status: "pending" });
    await loadRemoteBlock({
      owner,
      key,
      blockId,
      revision,
      onLoad,
      isCurrent: () => mounted.current && currentKey.current === key,
      setState,
    });
  };
  return (
    <div className="mx-4 mb-1 flex items-center gap-2">
      <Button
        motion="none"
        variant="ghost"
        size="sm"
        type="button"
        loading={state.status === "pending"}
        loadingLabel={t("Loading full output…")}
        onClick={() => void load()}
      >
        {state.status === "failed"
          ? t("Retry")
          : t("Load full output ({p0} KB)", { p0: Math.max(1, Math.ceil(bytes / 1024)) })}
      </Button>
      {state.status === "failed" ? (
        <InlineError details={state.reason}>{t("Could not load the full output.")}</InlineError>
      ) : null}
    </div>
  );
}
function branchBlockedText(t: ReturnType<typeof useT>, reason: BranchBlockedReason): string {
  switch (reason) {
    case "removed":
      return t("This conversation's workspace was removed, so it cannot be branched.");
    case "approval":
      return t("Answer the open approval before branching from this reply.");
    default:
      return t("This reply cannot be branched.");
  }
}

function TurnDuration({
  elapsedMs,
  metrics,
  completionHidden = false,
  durationHidden = false,
  modelName,
  completedAt,
  stopped = false,
  turn,
  onSaveNote,
  fromHarness,
  fromModel,
  onSecondOpinion,
  onHandoff,
}: {
  elapsedMs: number | null;
  metrics?: TurnMetrics;
  /** A delegation follows this reply. Keep its actions and terminal status. */
  completionHidden?: boolean;
  /** True when the fold line above already keeps the time for this turn. */
  durationHidden?: boolean;
  modelName?: string;
  completedAt?: number;
  stopped?: boolean;
  /** The turn's blocks; its text is only gathered when copy or save is used. */
  turn: Block[];
  onSaveNote?: (text: string) => void | Promise<void>;
  fromHarness?: HarnessId;
  /** The turn's own model, so a same-harness second opinion can hide it. */
  fromModel?: string;
  onSecondOpinion?: (target: ModelTarget) => void;
  onHandoff?: (target: ModelTarget) => void;
}) {
  const t = useT();
  const format = useFormat();
  const label =
    elapsedMs != null && !completionHidden
      ? formatWorkingDuration(t, format, elapsedMs, modelName, true)
      : undefined;
  const duration =
    completionHidden || durationHidden || elapsedMs == null
      ? undefined
      : formatWorkingDuration(t, format, elapsedMs, undefined, true);
  const hasOutput = hasTurnCopyText(turn);
  const getText = useCallback(() => turnCopyText(turn), [turn]);
  const branch = useContext(TranscriptBranchContext);
  const branchBlocked = branch?.blockedReason(turn);
  const replyTo = useContext(TranscriptReplyContext);
  const rowRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const handoff = useModelTargetMenu({
    from: onHandoff ? fromHarness : undefined,
    emptyText: t("Install another provider to hand off"),
    idPrefix: "handoff:",
    open: moreOpen,
    onPick: (target) => onHandoff?.(target),
  });
  const secondOpinion = useModelTargetMenu({
    from: onSecondOpinion ? fromHarness : undefined,
    fromModel,
    includeCurrent: true,
    excludeFromModel: true,
    emptyText: t("No different model available for a second opinion"),
    idPrefix: "second-opinion:",
    open: moreOpen,
    onPick: (target) => onSecondOpinion?.(target),
  });
  const answerId = replyTo ? lastAnswerBlockId(turn) : undefined;
  // The quote is read from the rendered answer in this row's own session, so its source jump resolves.
  const reply =
    replyTo && answerId
      ? () => {
          const session = rowRef.current?.closest("[data-chat-citation-session]");
          const citation = session && answerReplyCitation(session, answerId, crypto.randomUUID());
          return citation ? replyTo(serializeChatCitation(citation), "reply") : false;
        }
      : undefined;
  const showMetrics = !!metrics && hasTurnMetrics(metrics);
  const menuItems = (): DropdownMenuItem[] => [
    ...(branch && hasOutput
      ? [
          {
            kind: "item",
            id: "branch",
            label: t("Branch from here"),
            icon: <GitBranch />,
            disabled: !!branchBlocked,
            disabledReason: branchBlocked ? branchBlockedText(t, branchBlocked) : undefined,
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(fromHarness && onHandoff
      ? [
          {
            kind: "item",
            id: "handoff",
            label: t("Handoff"),
            icon: <Replace />,
            disabled: handoff.unavailable,
            disabledReason: handoff.unavailable
              ? t("Install another provider to hand off")
              : undefined,
            submenuLabel: t("Hand this session to another agent"),
            submenu: handoff.items(),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(fromHarness && onSecondOpinion
      ? [
          {
            kind: "item",
            id: "second-opinion",
            label: t("Second opinion"),
            icon: <MessageMultiple />,
            disabled: secondOpinion.unavailable,
            disabledReason: secondOpinion.unavailable
              ? t("No different model available for a second opinion")
              : undefined,
            submenuLabel: t("Send this turn to another agent"),
            submenu: secondOpinion.items(),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(showMetrics
      ? [
          {
            kind: "item",
            id: "metrics",
            label: t("Turn metrics"),
            icon: <ChartBreakoutSquare />,
            panel: <TurnMetricsDetail metrics={metrics} elapsedMs={elapsedMs} />,
          } satisfies DropdownMenuItem,
        ]
      : []),
  ];
  const hasMenu =
    (!!branch && hasOutput) || (!!fromHarness && (!!onHandoff || !!onSecondOpinion)) || showMetrics;
  const outcome = hasOutput ? null : stopped ||
    turn.some((block) => block.role === "user" && block.turnOutcome === "stopped") ? (
    <X className="icon-sm" strokeWidth={1.5} />
  ) : completionHidden || turn.some(isTurnInterruptionNotice) ? null : (
    <Check className="icon-sm" strokeWidth={1.5} />
  );
  const time = completionHidden ? undefined : completedAt;
  const hasReceipt = !!outcome || !!duration || time != null;
  return (
    <div
      ref={rowRef}
      aria-label={label}
      data-transcript-receipt
      className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-x-2 pt-1 font-sans text-ui-caption text-(--transcript-ink-faint)"
    >
      {hasReceipt ? (
        <span className="flex min-w-0 items-center gap-1.5">
          {outcome}
          <MetaLine items={[duration]} />
          {time != null ? (
            <Timestamp value={time} className="shrink-0 whitespace-nowrap tabular-nums" />
          ) : null}
        </span>
      ) : null}
      <span
        data-transcript-actions-row
        // Without a receipt the first action's glyph, not its box, stands on the prose edge.
        className={`flex min-w-0 max-w-full flex-wrap items-center gap-1 ${hasReceipt ? "" : "-ms-2"}`}
      >
        <TurnOutputActions
          getText={hasOutput ? getText : undefined}
          onSave={onSaveNote}
          onReply={hasOutput ? reply : undefined}
          menu={
            hasMenu
              ? {
                  items: menuItems,
                  onOpenChange: setMoreOpen,
                  onPick: (id) => {
                    if (id === "branch") branch?.branch(turn);
                    else if (!handoff.pick(id)) secondOpinion.pick(id);
                  },
                }
              : undefined
          }
        />
      </span>
    </div>
  );
}
/** The More menu's turn metrics flyout: speed and cache first, token counts below. */
function TurnMetricsDetail({
  metrics,
  elapsedMs,
}: {
  metrics?: TurnMetrics;
  elapsedMs: number | null;
}) {
  const t = useT();
  const format = useFormat();
  if (!metrics || !hasTurnMetrics(metrics)) return null;
  let outputRate: number | undefined;
  if (metrics.outputTokens != null && elapsedMs != null && elapsedMs > 0) {
    outputRate = metrics.outputTokens / (elapsedMs / 1000);
  }
  const cacheHit =
    metrics.cacheHitPercent != null
      ? t("Cache hit {p0}%", { p0: Math.round(metrics.cacheHitPercent) })
      : null;
  const outputSpeed =
    outputRate != null
      ? t("Output {p0} tok/s", { p0: format.formatCompactCount(outputRate) })
      : null;
  const headline = [cacheHit, outputSpeed].filter(Boolean).join(", ") || t("Turn tokens");
  const detail = [
    metrics.inputTokens != null
      ? t("{p0} input", { p0: format.formatCompactCount(metrics.inputTokens) })
      : null,
    metrics.outputTokens != null
      ? t("{p0} output", { p0: format.formatCompactCount(metrics.outputTokens) })
      : null,
    metrics.cacheReadTokens != null
      ? t("{p0} cached", { p0: format.formatCompactCount(metrics.cacheReadTokens) })
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  const label = [headline, detail].filter(Boolean).join(". ");
  return (
    <div
      role="group"
      aria-label={t("Turn metrics: {p0}", { p0: label })}
      className="w-max px-2 py-1.5"
    >
      <div className="text-ui-caption leading-4 text-(--ui-tone-neutral-fg)">{headline}</div>
      {detail ? (
        <div className="text-ui-caption leading-4 text-(--transcript-ink-chrome)">{detail}</div>
      ) : null}
    </div>
  );
}

function hasTurnMetrics(metrics: TurnMetrics): boolean {
  return (
    metrics.cacheHitPercent != null ||
    (metrics.inputTokens ?? 0) > 0 ||
    (metrics.outputTokens ?? 0) > 0 ||
    (metrics.cacheReadTokens ?? 0) > 0 ||
    (metrics.cacheWriteTokens ?? 0) > 0
  );
}

function CopyTurnButton({
  text,
  getText,
  attachments,
  label: labelProp,
  showLabel = false,
}: {
  text?: string;
  /** Gathers the text on click, for text that is costly to build each render. */
  getText?: () => string;
  attachments?: Attachment[];
  label?: string;
  showLabel?: boolean;
}) {
  const t = useT();
  const label = labelProp ?? t("Copy response");
  return (
    <CopyButton
      iconOnly={!showLabel}
      size="sm"
      label={label}
      motion="none"
      variant="ghost"
      type="button"
      icon={<ChatCopy className="icon-sm" strokeWidth={1.5} />}
      resetKeys={[text, getText, attachments]}
      errorDetail
      onClick={(event) => event.stopPropagation()}
      onCopy={async () => {
        await copyMessage(text ?? getText?.() ?? "", attachments);
        // The confirmation sound belongs to a copy that actually landed.
        playCue("copy");
      }}
    />
  );
}

function SaveNoteButton({
  text,
  getText,
  onSave,
  showLabel = false,
}: {
  text?: string;
  getText?: () => string;
  onSave: (text: string) => void | Promise<void>;
  showLabel?: boolean;
}) {
  const t = useT();
  const {
    pending,
    copied: saved,
    error,
    copy: runSave,
  } = useCopyFeedback({ resetKeys: [text, getText], successMs: 2000 });

  return (
    <>
      <Button
        iconOnly={!showLabel}
        size="sm"
        label={saved ? t("Saved to Notes") : t("Save as note")}
        motion="none"
        variant="ghost"
        type="button"
        disabled={pending}
        aria-label={saved ? t("Saved to Notes") : t("Save as note")}
        loading={pending}
        startIcon={
          showLabel ? (
            saved ? (
              <Check className="icon-sm" tone="success" strokeWidth={1.5} />
            ) : (
              <FilePlusCorner className="icon-sm" strokeWidth={1.5} />
            )
          ) : undefined
        }
        onClick={() => {
          runSave(async () => {
            await onSave(text ?? getText?.() ?? "");
            playCue("copy");
          });
        }}
      >
        {!showLabel &&
          (saved ? (
            <Check className="icon-sm" tone="success" strokeWidth={1.5} />
          ) : (
            <FilePlusCorner className="icon-sm" strokeWidth={1.5} />
          ))}
        {showLabel ? <span>{saved ? t("Saved to Notes") : t("Save as note")}</span> : null}
      </Button>
      {error && (
        <InlineError className="max-w-xs" details={error}>
          {t("Could not save note")}
        </InlineError>
      )}
    </>
  );
}

function MessageEditMenu({
  onEdit,
  editing = false,
  dismiss,
}: {
  onEdit?: () => void;
  editing?: boolean;
  dismiss?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = t("Message actions");
  const items: DropdownMenuItem[] = onEdit
    ? [
        {
          kind: "item",
          id: "resend",
          label: editing ? t("Cancel edit") : t("Edit and resend"),
          icon: <ChatEditMessage />,
        } satisfies DropdownMenuItem,
      ]
    : [];
  return (
    <>
      <Button
        ref={trigger}
        motion="none"
        iconOnly
        size="sm"
        label={label}
        variant="ghost"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          label={label}
          items={items}
          returnFocusRef={trigger}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            setOpen(false);
            if (id === "resend") {
              dismiss?.();
              onEdit?.();
            }
          }}
        />
      ) : null}
    </>
  );
}

const TranscriptBlock = memo(function TranscriptBlock({
  block,
  handoffModel,
  revealSearchText,
  revealOnMount,
  layout,
  underLine = false,
  embedded = false,
  searchSources,
  cwd,
  onApproval,
  onSaveNote,
  onSendDraft,
  onEditDraft,
  onRemoveDraft,
  onOpenFile,
  onOpenDiff,
  onOpenPlan,
  onBuildPlan,
  planBusy,
  planHarness,
  planModel,
  planModelSettings,
  onEditLastTurn,
  canRewindMessage,
  onRewindMessage,
  editing = false,
}: {
  block: Block;
  handoffModel?: Block["turnModel"];
  revealSearchText?: boolean;
  layout: TranscriptLayout;
  revealOnMount?: boolean;
  /** True when something already sits directly above this in the turn. */
  underLine?: boolean;
  /** True when the parent surface already provides the horizontal gutter. */
  embedded?: boolean;
  /** Pages the turn's web searches returned; `[n]` in the reply links to the nth. */
  searchSources?: readonly SearchSource[];
  cwd?: string;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onSaveNote?: (text: string) => void | Promise<void>;
  onSendDraft?: (block: Block) => boolean | void;
  onEditDraft?: (block: Block) => boolean | void;
  onRemoveDraft?: (block: Block) => boolean | void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  onOpenPlan?: (blockId: string) => void;
  onBuildPlan?: (blockId: string, target?: PlanBuildTarget) => void;
  planBusy?: boolean;
  planHarness?: HarnessId;
  planModel?: string;
  planModelSettings?: Record<string, string>;
  onEditLastTurn?: () => void;
  canRewindMessage?: (blockId: string) => boolean;
  onRewindMessage?: (block: Block, action: "edit" | "return") => void;
  editing?: boolean;
}) {
  const replyRef = useRef<HTMLDivElement | null>(null);
  if (block.role === "user") {
    if (block.author?.kind === "delegation")
      return <DelegationNoticeRow block={block} embedded={embedded} />;
    const peer = legacyPeerNotice(block);
    if (peer) return <DelegationNoticeRow block={{ ...block, author: peer }} embedded={embedded} />;
    if (block.author?.kind === "subagent")
      return <SubagentMessageRow block={block} embedded={embedded} />;
    if (isPrWatchAuthor(block.author))
      return <PrWatchMessageRow block={block} cwd={cwd} embedded={embedded} />;
    const resumeKind = resumePromptKind(block.text);
    if (resumeKind && !block.attachments?.length)
      return <ResumeTurnRow block={block} kind={resumeKind} embedded={embedded} />;
    if (block.questionAnswers?.length) {
      return (
        <QuestionAnswerCard
          block={block}
          cwd={cwd}
          embedded={embedded}
          onOpenFile={onOpenFile}
          onSaveNote={onSaveNote}
        />
      );
    }
    const folded =
      block.author?.kind === "conversation" && block.author.reason !== "kickoff" && !block.draft;
    const message = (
      <UserMessageBlock
        folded={folded}
        block={block}
        revealSearchText={revealSearchText}
        layout={layout}
        busy={planBusy}
        cwd={cwd}
        onOpenFile={onOpenFile}
        onEdit={onEditLastTurn}
        canRewind={canRewindMessage?.(block.id) ?? false}
        onRewind={onRewindMessage ? (action) => onRewindMessage(block, action) : undefined}
        editing={editing}
        onSaveNote={onSaveNote}
        onSendDraft={onSendDraft}
        onEditDraft={onEditDraft}
        onRemoveDraft={onRemoveDraft}
      />
    );
    if (!folded || block.author?.kind !== "conversation") return message;
    return (
      <div data-prompt-anchor={block.id} className="flex min-w-0 items-start gap-2 px-4 py-1">
        <SessionMessageAuthor author={block.author} />
        <Disclosure
          key={block.id}
          variant="step"
          className="min-w-0 flex-1"
          summary={
            <Text truncate size="caption" tone="secondary">
              {visibleUserPrompt(block.text).slice(0, 120) || block.author.name}
            </Text>
          }
          {...(revealSearchText ? { open: true } : {})}
        >
          {message}
        </Disclosure>
      </div>
    );
  }

  if (block.role === "image")
    return block.image || block.imageGeneration ? (
      <GeneratedImage image={block.image} generation={block.imageGeneration} />
    ) : null;

  if (block.role === "tool") {
    if (block.inlineVisual) return <InlineVisual snapshot={block.inlineVisual} />;
    if (isAdvisorBlock(block))
      return (
        <AdvisorRow
          block={block}
          embedded={embedded}
          sessionBusy={planBusy}
          modelSettings={planModelSettings}
          cwd={cwd}
          onOpenFile={onOpenFile}
        />
      );
    return (
      <ToolCall
        block={block}
        cwd={cwd}
        embedded={embedded}
        onApproval={onApproval}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    );
  }

  if (block.role === "reasoning") {
    return null;
  }

  if (block.role === "tasks") {
    if (!block.taskList?.items.length) return null;
    return (
      <div className={embedded ? "py-1" : "px-4 py-1"}>
        <TaskListPreview items={block.taskList.items} explanation={block.taskList.explanation} />
      </div>
    );
  }

  if (block.role === "plan") {
    if (block.orchestration) return null;
    const legacyTasks = legacyTaskListFromText(block.text);
    if (legacyTasks) {
      return (
        <div className={embedded ? "py-1" : "px-4 py-1"}>
          <TaskListPreview items={legacyTasks} />
        </div>
      );
    }
    return (
      <div className={embedded ? "py-1" : "px-4 py-1"}>
        <PlanPreview
          text={block.text}
          streaming={block.streaming}
          busy={planBusy}
          plan={block.plan}
          harness={planHarness}
          model={planModel}
          modelSettings={planModelSettings}
          onOpen={onOpenPlan ? () => onOpenPlan(block.id) : undefined}
          onBuild={onBuildPlan ? (target) => onBuildPlan(block.id, target) : undefined}
        />
      </div>
    );
  }

  if (block.role === "approval") {
    return (
      <ToolCall
        block={block}
        cwd={cwd}
        embedded={embedded}
        onApproval={onApproval}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    );
  }

  if (block.role === "handoff") {
    return <HandoffDivider block={block} model={handoffModel} embedded={embedded} />;
  }

  if (block.role === "system") {
    if (isOwnerStopNotice(block)) return <StoppedTurnStatus embedded={embedded} />;
    const isUserStop = isTurnInterruptMessage(block.text);
    const text = isUserStop ? INTERRUPT_MESSAGE : block.text;
    if (block.interjection) {
      return <InterjectionDivider block={block} embedded={embedded} />;
    }
    if (block.shell) {
      return <ShellRunCard run={block.shell} embedded={embedded} />;
    }
    if (block.branchOrigin)
      return <BranchOriginRow origin={block.branchOrigin} embedded={embedded} />;
    if (block.modelSwitch) return <ModelSwitchRow meta={block.modelSwitch} embedded={embedded} />;
    if (isSessionErrorBlock(block))
      return (
        <div className={`${embedded ? "" : "px-4"} py-2`}>
          <SessionErrorNotice text={text} errorId={block.id} />
        </div>
      );
    return (
      <div
        className={`${embedded ? "" : "px-4"} py-2 ${
          block.notice === "interrupt"
            ? isUserStop
              ? "font-medium text-(--transcript-ink-chrome)"
              : "font-medium text-(--ui-tone-danger-fg)"
            : "text-(--transcript-ink-body)"
        }`}
      >
        <OutputBlock face="sans" size="inherit" tone="inherit">
          {text}
        </OutputBlock>
      </div>
    );
  }

  if (!block.text && block.streaming) return null;

  const replyText = searchSources?.length
    ? linkSearchCitations(dropRepeatedSourcesList(block.text, searchSources), searchSources)
    : block.text;

  return (
    <div
      ref={replyRef}
      data-selectable-agent-response={block.streaming ? undefined : block.id}
      className={`min-w-0 pb-1 text-(--transcript-ink-body) ${embedded ? "" : "px-4"} ${underLine ? "pt-1" : "pt-3"}`}
    >
      {!block.streaming ? <ReplySectionNav text={replyText} containerRef={replyRef} /> : null}
      {replyText ? (
        <AgentMarkdown
          text={replyText}
          streaming={block.streaming}
          revealOnMount={revealOnMount}
          localMedia
          cwd={cwd}
          onOpenFile={onOpenFile}
        />
      ) : null}
    </div>
  );
});

/** A `!command` the user ran from the composer, and what it printed. */
function ShellRunCard({ run, embedded }: { run: ShellRun; embedded?: boolean }) {
  const t = useT();
  const status = run.running
    ? null
    : run.timedOut
      ? t("timed out")
      : run.exitCode === null
        ? t("did not finish")
        : run.exitCode !== 0
          ? t("exit {p0}", { p0: run.exitCode })
          : null;
  return (
    <div className={`${embedded ? "" : "px-4"} py-2`}>
      <Surface
        data-shell-run
        variant="card"
        padding="none"
        className="overflow-hidden font-mono text-ui-caption leading-5"
      >
        <div className="flex min-w-0 items-start gap-2 px-3 py-1.5">
          <ChatRun
            className="mt-1 icon-xs shrink-0 text-(--transcript-ink-chrome)"
            strokeWidth={1.5}
            aria-hidden
          />
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-(--ui-tone-neutral-fg)">
            {/* While it runs the command itself carries the shared sweep, like other live rows. */}
            {run.running ? (
              <WorkingIndicator glyph={false}>{run.command}</WorkingIndicator>
            ) : (
              run.command
            )}
          </span>
          {status ? (
            <span
              className={`shrink-0 text-ui-caption ${run.timedOut ? "text-(--ui-tone-warning-fg)" : "text-(--ui-tone-danger-fg)"}`}
            >
              {status}
            </span>
          ) : null}
        </div>
        {run.output.trim() ? (
          <OutputBlock
            size="inherit"
            scroll
            className="max-h-80 border-t border-(--ui-tone-neutral-border) px-3 py-2"
          >
            {run.output.trimEnd()}
          </OutputBlock>
        ) : null}
      </Surface>
    </div>
  );
}

function UserMessageBlock({
  block,
  folded,
  revealSearchText = false,
  layout,
  onEdit,
  canRewind = false,
  onRewind,
  editing = false,
  cwd,
  onOpenFile,
  onSaveNote,
  onSendDraft,
  onEditDraft,
  onRemoveDraft,
  busy = false,
  questionAnswer = false,
}: {
  block: Block;
  revealSearchText?: boolean;
  layout: TranscriptLayout;
  onEdit?: () => void;
  canRewind?: boolean;
  onRewind?: (action: "edit" | "return") => void;
  editing?: boolean;
  cwd?: string;
  onOpenFile?: (path: string) => void;
  onSaveNote?: (text: string) => void | Promise<void>;
  onSendDraft?: (block: Block) => boolean | void;
  onEditDraft?: (block: Block) => boolean | void;
  onRemoveDraft?: (block: Block) => boolean | void;
  busy?: boolean;
  questionAnswer?: boolean;
  folded?: boolean;
}) {
  const t = useT();
  const [manuallyExpanded, setExpanded] = useRetainedDisclosure<boolean>(
    `prompt:${block.id}`,
    false,
  );
  const expanded = manuallyExpanded || revealSearchText;
  const [ciOpen, setCiOpen] = useRetainedDisclosure<boolean>(`ci:${block.id}`, false);
  const textRef = useRef<HTMLElement>(null);
  const card = block.secondOpinion;
  const note = block.noteCard;
  const inboxItem = inboxCardOf(block);
  const delivery = block.draft ? block.followUpDelivery : undefined;
  const deliveryActive = delivery === "pending" || Boolean(delivery && busy);
  const deliveryDescription =
    delivery === "pending"
      ? t("This follow-up is still being delivered. Wait before retrying or removing it.")
      : delivery === "uncertain"
        ? t(
            "This follow-up may already have been delivered. Inspect the conversation before retrying.",
          )
        : undefined;
  const deliveryLabel =
    delivery === "pending"
      ? t("Sending…")
      : delivery === "uncertain"
        ? t("May have been delivered")
        : t("Draft");
  const heldActionTitle =
    delivery === "pending"
      ? deliveryDescription
      : t("Wait for the active turn to finish before retrying or removing this follow-up.");
  // A message being sent looks like any other; only its small status says so.
  const unsent = !!block.draft && delivery !== "pending";
  const bycoda = isOperatorUserTurn(block);
  const rawText =
    card && card.kind !== "handoff"
      ? ""
      : visibleUserPrompt(bycoda ? operatorUserPrompt(block) : block.text);
  const { text: messageText, citations } = extractChatCitations(rawText);
  const plainText = citationPlainText(rawText);
  const attachmentFiles = block.attachments ?? [];
  const pastedTextOnly =
    !card &&
    !note &&
    !inboxItem &&
    !citations.length &&
    attachmentFiles.length > 0 &&
    attachmentFiles.every(isPastedTextAttachment) &&
    !stripAttachmentTokens(messageText, attachmentFiles).trim();
  const text = pastedTextOnly ? "" : messageText;
  const openWorkItem = useContext(ChatIntegrationOpenContext);
  const firstLink = text ? parseUserMessageLink(text) : null;
  // Keep the compact URL card for plain prose. Splitting a formatted message
  // at a URL would break its links, code spans, or enclosing Markdown blocks.
  const messageLink =
    firstLink &&
    !(openWorkItem && (firstLink.link.workItem || firstLink.link.integrationPage)) &&
    !/[\n\r[`*_<~#]/.test(firstLink.beforeText + firstLink.afterText)
      ? firstLink
      : null;
  const chat = layout === "chat";
  const previewParts = userTextParts(text);
  const compactText = previewParts.some((part) => part.compact);
  // A chip carries its token's label only when the message mentions it, so
  // messages sent before tokens existed look as they always did.
  const usedTokens = new Map(
    findTokens(text, attachmentFiles).map((match) => [match.index, match.token]),
  );
  const referencedTokens = attachmentFiles.map((_, index) => usedTokens.get(index));
  // Local video and audio play in the bubble; their chip stays below the player for its actions.
  const mediaAttachments = attachmentFiles.flatMap((file, index) => {
    const path = inlineMediaAttachmentPath(file);
    return path ? [{ file, path, index }] : [];
  });
  const chipAttachments = attachmentFiles.length > mediaAttachments.length;
  // Attachments sit above the bubble; the bubble itself exists only when something is written in it.
  const hasBubble = Boolean(
    text || card || note || inboxItem || citations.length || block.ciContext,
  );
  // A row waiting to steer reads as sent but quiet; it has no message actions until it lands.
  const waitingSteer = !!block.steerWaiting;
  // Another session's message reads as a quiet row on the reply edge, never as the owner's bubble.
  // A draft it left is the owner's to send, so that one keeps the bubble.
  const fromSession = block.author?.kind === "conversation" && !block.draft;
  const kickoff = fromSession && !folded;
  const hasActions =
    !waitingSteer &&
    Boolean(
      plainText || block.attachments?.length || block.startedAt != null || onEdit || onRewind,
    );
  const overflows = useClampOverflow(textRef, Boolean(text), expanded, text, compactText ? 1 : 0);

  const toggle = () => {
    if (overflows) setExpanded((value) => !value);
  };

  // Time leads the hover actions (the labelled menu variant keeps it last).
  const renderMessageActions = (dismiss?: () => void, showLabels = false) => (
    <>
      {block.startedAt != null && !showLabels ? (
        <Timestamp
          value={block.startedAt}
          className="me-1.5 self-center whitespace-nowrap font-sans text-ui-caption tabular-nums text-(--transcript-ink-faint)"
        />
      ) : null}
      {plainText || block.attachments?.length ? (
        <CopyTurnButton
          text={plainText}
          attachments={block.attachments}
          label={t("Copy message")}
          showLabel={showLabels}
        />
      ) : null}
      {text && onSaveNote ? (
        <SaveNoteButton
          text={citations.length ? plainText : text}
          onSave={onSaveNote}
          showLabel={showLabels}
        />
      ) : null}
      {onRewind && !block.draft && !block.internal ? (
        <Button
          motion="none"
          iconOnly={!showLabels}
          size="sm"
          label={t("Edit from here")}
          variant="ghost"
          type="button"
          disabled={!canRewind}
          disabledReason={canRewind ? undefined : t("This conversation can no longer be rewound.")}
          startIcon={<ChatEditMessage className="icon-sm" strokeWidth={1.5} />}
          onClick={(event) => {
            event.stopPropagation();
            dismiss?.();
            onRewind("edit");
          }}
        >
          {showLabels ? <span>{t("Edit from here")}</span> : null}
        </Button>
      ) : null}
      {onEdit ? <MessageEditMenu onEdit={onEdit} editing={editing} dismiss={dismiss} /> : null}
      {block.startedAt != null && showLabels ? (
        <Timestamp
          value={block.startedAt}
          className="ms-auto whitespace-nowrap font-sans text-ui-caption tabular-nums text-(--transcript-ink-faint)"
        />
      ) : null}
    </>
  );

  return (
    <div
      data-prompt-anchor={folded ? undefined : block.id}
      data-editing-last-turn={editing ? "true" : undefined}
      className={`user-message-row flex min-w-0 flex-col overflow-visible ${fromSession ? "items-start" : "items-end"} ${questionAnswer ? "" : folded ? "py-1" : fromSession ? "px-4 py-1" : "py-1 pe-4 ps-8"}`}
    >
      <div
        className={kickoff ? "flex w-full min-w-0 items-center justify-between gap-3" : "contents"}
      >
        <SessionMessageAuthor
          author={folded ? undefined : block.author}
          onOpen={
            block.author?.kind === "assistant" ||
            block.author?.kind === "assistant-manual" ||
            block.author?.kind === "assistant-room"
              ? () =>
                  window.dispatchEvent(
                    new CustomEvent("bycoda:open-assistant", {
                      detail: {
                        tab: "history",
                        ...(block.author?.kind === "assistant"
                          ? { jobId: block.author.jobId }
                          : block.author?.kind === "assistant-manual"
                            ? { supervisionId: block.author.supervisionId }
                            : {}),
                      },
                    }),
                  )
              : undefined
          }
        />
        {kickoff && block.startedAt != null ? (
          <Timestamp
            value={block.startedAt}
            className="mbe-1 shrink-0 whitespace-nowrap font-sans text-ui-caption tabular-nums text-(--transcript-ink-faint)"
          />
        ) : null}
      </div>
      {/* Give actions the pane width while the bubble keeps its content width. */}
      <div
        data-steer-waiting={waitingSteer ? "true" : undefined}
        className={`user-message-hover-zone flex w-full min-w-0 max-w-full flex-col gap-1.5 overflow-visible ${fromSession ? "items-start" : "items-end"} ${waitingSteer ? "opacity-60" : ""}`}
      >
        {mediaAttachments.length ? (
          <div className="flex w-[30rem] min-w-0 max-w-full flex-col items-end gap-1.5 font-sans">
            {mediaAttachments.map(({ file, path, index }) => (
              <LocalMedia
                key={file.id}
                path={path}
                label={file.name}
                fallback={<AttachmentChip attachment={file} token={referencedTokens[index]} />}
              />
            ))}
          </div>
        ) : null}
        {chipAttachments ? (
          <div
            role="group"
            aria-label={t("Attachments")}
            className={`user-message-attachments flex min-w-0 max-w-full flex-col gap-2 font-sans ${fromSession ? "items-start ps-2" : "items-end"}`}
          >
            <UserAttachmentItems
              files={attachmentFiles}
              tokens={referencedTokens}
              isInlineMedia={(file) => Boolean(inlineMediaAttachmentPath(file))}
            />
          </div>
        ) : null}
        {hasBubble ? (
          <div
            data-draft={unsent ? "true" : undefined}
            data-chat-message-surface={unsent ? undefined : "user"}
            data-agent-message={fromSession ? "true" : undefined}
            data-follow-up-delivery={delivery}
            data-bycoda={bycoda ? "true" : undefined}
            className={`user-message-bubble relative min-w-0 font-sans transition-[background-color] duration-200 ${pastedTextOnly ? "" : `px-(--message-bubble-inset-x) py-(--message-bubble-inset-y) [--message-bubble-inset-x:--spacing(3.5)] ${fromSession ? "[--message-bubble-inset-y:--spacing(0.5)]" : "[--message-bubble-inset-y:--spacing(2.5)]"}`} ${editing ? "edit-last-turn-bubble" : ""} ${fromSession ? "ms-2 max-w-[calc(100%-var(--space-2))] text-(--transcript-ink-chrome)" : `w-fit text-(--transcript-ink-body) ${chat ? "max-w-[min(100%,36rem)]" : "max-w-full"} rounded-(--ui-radius-popup)`}`}
          >
            <ChatCitationList citations={citations} text={text} />

            {inboxItem ? (
              <div className={text || card || note ? "mb-2" : undefined}>
                <InboxMiniCard card={inboxItem} embedded />
              </div>
            ) : null}
            {note ? (
              <div className={text || card ? "mb-2" : ""}>
                <NoteMiniCard card={note} embedded />
              </div>
            ) : null}
            {card ? (
              <div className={text ? "mb-1.5" : undefined}>
                <SecondOpinionCard card={card} />
              </div>
            ) : null}
            {compactText ? (
              <UserTextPreview
                markdown
                quiet={kickoff}
                revealSearchText={revealSearchText}
                parts={previewParts}
                messageId={block.id}
                cwd={cwd}
                onOpenFile={onOpenFile}
                attachments={block.attachments}
                citations={citations}
                renderActions={renderMessageActions}
              />
            ) : messageLink ? (
              <div
                ref={(element) => {
                  textRef.current = element;
                }}
                className="user-message-with-link min-w-0 whitespace-pre-wrap break-words font-sans text-ui-body"
                data-selectable-agent-response={block.id}
              >
                <UserMessageMarkdown
                  text={messageLink.beforeText}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  attachments={block.attachments}
                  citations={citations}
                />
                <UserLinkPreview link={messageLink.link} cwd={cwd} compact />
                <UserMessageMarkdown
                  text={messageLink.afterText}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  attachments={block.attachments}
                  citations={citations}
                />
              </div>
            ) : text ? (
              <div
                data-selectable-agent-response={block.id}
                ref={(element) => {
                  textRef.current = element;
                }}
                data-prompt-overflow={overflows && !expanded && !questionAnswer ? "" : undefined}
                className={`min-w-0 ${expanded || questionAnswer ? "" : kickoff ? "line-clamp-2" : "line-clamp-6"}`}
              >
                <UserMessageMarkdown
                  text={text}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  attachments={block.attachments}
                  citations={citations}
                />
              </div>
            ) : null}
            {overflows && !compactText && !revealSearchText ? (
              <div className={`mt-1 flex ${fromSession ? "justify-start" : "justify-end"}`}>
                <Button
                  motion="none"
                  variant={fromSession ? "link" : "ghost"}
                  className={fromSession ? "-ms-1" : undefined}
                  size="xs"
                  type="button"
                  aria-expanded={expanded}
                  onClick={toggle}
                >
                  {expanded ? t("Show less") : t("Show more")}
                </Button>
              </div>
            ) : null}
            {block.ciContext ? (
              <Disclosure
                size="sm"
                summary={t("CI context")}
                open={ciOpen}
                onOpenChange={setCiOpen}
                className="mt-2 min-w-0 border-t border-(--ui-tone-neutral-border) pt-2"
                onClick={(event) => event.stopPropagation()}
              >
                <OutputBlock frame="filled" scroll className="mt-2 max-h-72">
                  {block.ciContext}
                </OutputBlock>
              </Disclosure>
            ) : null}

            {bycoda ? (
              <BycodaSparkles blockId={block.id} startedAt={block.startedAt} />
            ) : block.intent === "plan" ? (
              <PlanStepsBurst blockId={block.id} startedAt={block.startedAt} />
            ) : block.intent === "orchestrate" ? (
              <OrchestratorConstellation blockId={block.id} startedAt={block.startedAt} />
            ) : null}
          </div>
        ) : null}
        {waitingSteer ? (
          <Text as="em" size="caption" tone="muted" className="px-3.5 font-sans">
            {t("Steers when ready")}
          </Text>
        ) : null}
        {block.draft ? (
          <UserDraftFooter
            block={block}
            delivery={delivery}
            deliveryLabel={deliveryLabel}
            deliveryDescription={deliveryDescription}
            deliveryActive={deliveryActive}
            heldActionTitle={heldActionTitle}
            onEditDraft={onEditDraft}
            onRemoveDraft={onRemoveDraft}
            onSendDraft={onSendDraft}
          />
        ) : null}
        {hasActions ? (
          <div
            className={`user-message-actions -mt-1 flex max-w-full flex-wrap items-center gap-1 ${fromSession ? "ps-3" : "justify-end"}`}
          >
            {renderMessageActions()}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type FoldAnimation = { target: boolean; settled: boolean };

const settleFold = (current: FoldAnimation): FoldAnimation =>
  current.settled ? current : { ...current, settled: true };

/**
 * Animate one fold, then release its contents. Closed work must not retain
 * a component and DOM tree for every tool; only expansion builds those rows.
 * Visible rows stay out of Grid so they rewrap when their pane changes width.
 */
function TurnRow({
  folded,
  children,
}: {
  folded: boolean;
  children: ReactNode | (() => ReactNode);
}) {
  useLocale();
  // `target` is the fold the animation is heading for; `settled` is false from
  // the moment it changes until the animation ends. Adjusting while rendering
  // starts the animation in the same commit as the new `folded` value.
  const [fold, setFold] = useState<FoldAnimation>({ target: folded, settled: true });
  if (fold.target !== folded) setFold({ target: folded, settled: false });
  const foldState: "open" | "opening" | "closing" | "closed" = fold.settled
    ? folded
      ? "closed"
      : "open"
    : folded
      ? "closing"
      : "opening";

  useEffect(() => {
    if (fold.settled) return;
    // Hidden tabs and reduced-motion styles may never fire animationend.
    const timer = window.setTimeout(() => setFold(settleFold), 350);
    return () => window.clearTimeout(timer);
  }, [fold]);

  if (folded && foldState === "closed") return null;

  return (
    // `inert` keeps folded work out of tab order and off the screen reader.
    <div
      className="zen-fold-item"
      data-fold-state={foldState}
      inert={folded}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        setFold(settleFold);
      }}
    >
      {/* Keep padding off the Grid item itself. Otherwise its 4px bottom
       * padding survives a 0fr track and every folded row leaves a gap. */}
      <div>
        <div className="pb-1">{typeof children === "function" ? children() : children}</div>
      </div>
    </div>
  );
}

/**
 * Bounds an expanded turn work fold to an inner scroll window when it spans
 * many phases or notes, keeping the outer transcript compact without borders.
 */
function WorkFoldWindow({
  rows,
  listId,
  needsAttention,
}: {
  rows: readonly TranscriptVirtualRow[];
  listId: string;
  needsAttention: boolean;
}) {
  const reveal = useTranscriptRevealTarget();
  const revealed = !!reveal && rows.some((row) => row.blockIds.includes(reveal));
  const bounded = !revealed && !needsAttention;
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useVerticalScrollFade(scroller, bounded, rows.length);
  return (
    <div ref={setScroller} className={bounded ? "zen-fold-window" : undefined}>
      <div className={bounded ? "pe-2" : undefined}>
        <InWorkFoldContext.Provider value={true}>
          <WorkFoldScrollerContext.Provider value={bounded ? scroller : null}>
            <TranscriptVirtualRows rows={rows} listId={listId} />
          </WorkFoldScrollerContext.Provider>
        </InWorkFoldContext.Provider>
      </div>
    </div>
  );
}

/** A turn item's identity, stable as the group it names grows. */
function turnItemKey(item: TurnItem): string {
  return item.type === "block" ? item.block.id : item.blocks[0].id;
}

/**
 * The line a turn's work folds behind: the harness mark, and the clock —
 * ticking while the agent works, how long it took once it is done. Everything
 * the fold holds stays one click away, so the settled transcript reads as
 * prompt, answer, and a receipt for the work in between.
 */
function WorkFoldLine({
  title,
  meta,
  failed = 0,
  harness,
  live = false,
  expandable,
  open,
  onToggle,
}: {
  title: ReactNode;
  /** What the work added up to, after how long it took. */
  meta?: string;
  /** Failed calls inside the fold; the only part of the line that takes a colour. */
  failed?: number;
  harness?: HarnessId;
  live?: boolean;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const icon = (
    <span className="flex icon-md shrink-0 items-center justify-center">
      {harness ? (
        <HarnessIcon harness={harness} />
      ) : (
        <ChatWork className="icon-sm shrink-0" strokeWidth={1.5} />
      )}
    </span>
  );
  // While the agent runs, the clock shimmers here rather than at the bottom,
  // which is now bare. Same face as the settled line, so settling never
  // swaps the font under the reader.
  const label = (
    <>
      {icon}
      {live ? (
        <span className="flex min-w-0 font-sans text-ui-body">{title}</span>
      ) : (
        <span className="min-w-0 truncate font-sans text-ui-body">
          <span className="font-medium text-(--transcript-ink-body)">{title}</span>
          {meta ? ` ${meta}` : null}
          {failed ? (
            <>
              {" "}
              <span className="text-(--ui-tone-danger-fg)" data-work-failures>
                {t("{p0} failed", { p0: failed })}
              </span>
            </>
          ) : null}
        </span>
      )}
    </>
  );

  // The same step row as an activity group header: the whole row is the trigger, the chevron
  // is always there while the work can open, and nothing draws a selected box around it.
  return (
    <div className="transcript-fold-line min-w-0">
      {/* The step summary pads its hover wash; pulling the row out by that padding puts its
          icon on the prose edge, like the activity groups under it. */}
      <div className="-mx-(--ui-space-2) min-w-0">
        {expandable ? (
          <Disclosure
            variant="step"
            chevron="inline"
            open={open}
            onOpenChange={(next) => {
              if (next !== open) onToggle();
            }}
            live={live}
            summary={label}
          />
        ) : (
          <Disclosure variant="step" collapsible={false} live={live} summary={label} />
        )}
      </div>
    </div>
  );
}

const STEER_RESERVE = { "--transcript-viewport": "100vh" } as CSSProperties;

/** Index of the turn that started the latest run; the turns after it are steers sent into it. */
function runStartIndex(turns: Block[][], index = turns.length - 1): number {
  while (index > 0 && turns[index][0].continuationOf) index--;
  return index;
}

/** Finds the same viewport prompt that was current before the delegation run arrived. */
function precedingPromptId(turns: Block[][], runStart: number): string | undefined {
  for (let index = runStart - 1; index >= 0; index--) {
    const block = turns[index][0];
    if (block.role !== "user" || isQuestionAnswer(block)) continue;
    const previousRun = runStartIndex(turns, index);
    if (!isDelegationNotice(turns[previousRun][0])) return block.continuationOf ?? block.id;
    index = previousRun;
  }
  return undefined;
}

/** True when the immediately following turn steers the same run, so the run's receipt moves there. */
function isContinuedBySteer(turns: Block[][], index: number): boolean {
  const nextContinuation = turns[index + 1]?.[0]?.continuationOf;
  if (!nextContinuation) return false;
  const current = turns[index][0];
  return (
    nextContinuation === current.id ||
    (!!current.continuationOf && nextContinuation === current.continuationOf)
  );
}

/** The prompt that owns a steered run, resolved along `continuationOf` links. */
function steeredRunOwner(turns: Block[][], index: number): Block | undefined {
  let ownerId = turns[index][0]?.continuationOf;
  if (!ownerId) return undefined;
  for (let i = index - 1; i >= 0; i--) {
    const first = turns[i][0];
    if (first?.id !== ownerId) continue;
    if (!first.continuationOf) return first;
    ownerId = first.continuationOf;
  }
  return undefined;
}

function hasTurnOutput(turn: Block[]): boolean {
  return turn.some((block) => isProseBlock(block) || isActivityBlock(block));
}

/** First turn of the latest reply, which subagent notices may continue: the review covers all of it. */
function continuedReplyStart(turns: Block[][], managed: boolean): number {
  let index = turns.length - 1;
  while (isDelegationFollowUp(turns, index, managed)) index--;
  return index;
}

/** A turn the app opened with a compact row: a resumed run, a pull request event, a relayed message. */
function opensWithEventRow(turn: Block[] | undefined): boolean {
  const block = turn?.[0];
  if (block?.role !== "user") return false;
  return (
    block.author?.kind === "subagent" ||
    isPrWatchAuthor(block.author) ||
    (!!resumePromptKind(block.text) && !block.attachments?.length)
  );
}

function turnUserBlock(blocks: Block[], managed = false): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role === "user" && !isQuestionAnswer(block) && (managed || !block.internal))
      return block;
  }
  return undefined;
}

function userTurnCount(blocks: Block[], managed = false): number {
  return blocks.filter(
    (block) =>
      block.role === "user" &&
      !isQuestionAnswer(block) &&
      !isDelegationNotice(block) &&
      (managed || !block.internal),
  ).length;
}

const PROMPT_RISE_MS = 560;
// Keep in sync with the prompt-turn-reveal animation in index.css.
const PROMPT_REVEAL_MS = 320;
const PROMPT_FADE_MS = 480;
// Where the prompt starts, as a fraction of the viewport height from the top.
const PROMPT_RISE_FROM = 0.3;

/** Fades the prompt in while sliding it from the upper viewport to its row. */
function riseIntoAnchor(scroller: HTMLElement | null, blockId: string) {
  const row = scroller?.querySelector<HTMLElement>(`[data-prompt-anchor="${CSS.escape(blockId)}"]`);
  if (!scroller || !row || typeof row.animate !== "function") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const view = scroller.getBoundingClientRect();
  const dy = view.top + view.height * PROMPT_RISE_FROM - row.getBoundingClientRect().top;
  if (dy <= 1) return;
  const animation = row.animate(
    [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
    { duration: PROMPT_RISE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
  // The fade gets its own gentler curve; on the rise's sharp ease-out it
  // would be over before the eye catches it.
  const fade = row.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: PROMPT_FADE_MS,
    easing: "ease-out",
  });
  // The rest of the turn waits until the prompt lands, then fades in.
  const turn = row.closest<HTMLElement>(".transcript-turn");
  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  turn?.setAttribute("data-prompt-rise", "rising");
  animation.onfinish = () => {
    turn?.setAttribute("data-prompt-rise", "revealing");
    revealTimer = setTimeout(() => turn?.removeAttribute("data-prompt-rise"), PROMPT_REVEAL_MS);
  };
  return () => {
    animation.cancel();
    fade.cancel();
    clearTimeout(revealTimer);
    turn?.removeAttribute("data-prompt-rise");
  };
}

/** Selection gestures update the floating actions, never regroup the transcript. */
const TranscriptSelectionActions = memo(
  function TranscriptSelectionActions({
    root,
    enabled,
    onAddToChat,
    onAddToNotes,
    onTranslate,
    sessionId,
    blocks,
  }: {
    root: HTMLElement | null;
    enabled: boolean;
    sessionId?: string;
    blocks: Block[];
    onAddToChat?: (text: string) => void;
    onAddToNotes?: (text: string) => void | Promise<void>;
    onTranslate?: (selection: TranscriptSelection, target: TextActionTarget) => void;
  }) {
    const { selection, dismissSelection } = useTranscriptSelection(root, enabled);
    const translate = useStableCallback(
      onTranslate
        ? (target: TextActionTarget, captured: TranscriptSelection) => onTranslate(captured, target)
        : undefined,
    );
    return (
      <TranscriptSelectionMenu
        selection={selection}
        sessionId={sessionId}
        allowReprompt={blocks.some(
          (block) => block.id === selection?.responseId && block.role === "user",
        )}
        onDismiss={dismissSelection}
        onAddToChat={onAddToChat}
        onAddToNotes={onAddToNotes}
        onTranslate={translate}
      />
    );
  },
  (previous, next) =>
    previous.root === next.root &&
    previous.enabled === next.enabled &&
    previous.sessionId === next.sessionId &&
    previous.onAddToChat === next.onAddToChat &&
    previous.onAddToNotes === next.onAddToNotes &&
    previous.onTranslate === next.onTranslate &&
    sameBlocksIgnoringStreamingText(previous.blocks, next.blocks),
);
