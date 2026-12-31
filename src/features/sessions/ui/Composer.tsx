import { errorText } from "../../../shared/lib/errors";
import { useTurnStopping } from "./useTurnStopping";
import {
  collapseSkillGroupRuns,
  expandSkillGroupTokens,
  isSkillGroupPickerItem,
  skillGroupInsertion,
  skillGroupUnavailableMessage,
  unavailableSkillGroups,
} from "../../skills/public/skillGroups";
import { ComposerAction } from "./ComposerAction";
import { ComposerFormatting } from "./ComposerFormatting";
import { MOD } from "../../../platform/tauri/platform";
import { Text } from "../../../shared/ui/Text";
export { ComposerAction } from "./ComposerAction";
import { MessageQueue } from "./MessageQueue";
import { ComposerDraftPaint } from "./ComposerDraftPaint";
import { createDraftTextStore, useDraftValue } from "./composerDraftText";
import { matchesSuggestion, useMessageSuggestion } from "./useMessageSuggestion";
import { MessageSuggestion } from "./MessageSuggestion";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerDictationPreview } from "./ComposerDictationPreview";
import { useComposerIntake } from "./useComposerIntake";
import { composerInputFocused, typingOutsideComposer } from "./composerInlineInput";
import { createPastePoints, type PastePoint } from "./composerPastePoints";
import { mayHaveComposerMarkdown } from "./ComposerMarkdown";
import { registerVoiceDraftReader } from "../../voice/model/voiceDraftContext";
import { DeliveryProgressIndicator } from "./DeliveryProgressNotice";
import { useClearComposerDraft } from "../hooks/useClearComposerDraft";
import { hasForeignMachineAttachment } from "../../connections/public/sessionMachineTarget";
import { useMountedComposerClosure } from "../hooks/useMountedComposerClosure";
import type { MountedComposerAction } from "../data/composerClosure";
import {
  retainParentInput,
  useParentInputClosure,
  useParentInputsClosed,
  canMutateParentInputs,
  mutateParentInput,
  type ParentInputHandle,
  type ParentAdmission,
} from "../data/parentInputClosure";
import {
  useComposerTranslationSelection,
  type ComposerTranslationSelection,
} from "../hooks/useComposerTranslationSelection";
import {
  canOfferTranslation,
  repromptReference,
  type TextActionTarget,
} from "../model/translation";
import {
  translatedSelection,
  translationHistoryKey,
  type TranslationHistory,
} from "../model/translationHistory";
import { TranscriptSelectionMenu } from "./TranscriptSelectionMenu";
import { ComposerCitations } from "./ComposerCitations";
import {
  CITATION_CLIPBOARD_TYPE,
  chatCitationTokens,
  citationClipboard,
  citationsAfterEdit,
  insertPastedCitations,
  liveCitations,
  pastedCitations,
  removeCitation,
  serializeCitationDraft,
} from "../model/citationTokens";
import {
  extractChatCitations,
  withChatCitations,
  type ComposerCitation,
} from "../model/chatCitation";
import { TranslationResultDialog } from "./TranslationResultDialog";
import { releaseAttachments } from "../model/releaseAttachments";
import { useT } from "../../../shared/i18n";
import { isVoiceSetupError, VoiceRecoveryAction } from "../../voice/ui/MicrophoneRecoveryAction";
import type { QueueAction } from "../model/queueAction";
import { useComposerSpelling } from "../../settings/public/composerSpelling";
import { useWorkspaceCreation } from "../../workspaces/model/workspaceCreation";
import {
  bundledHostWaitsForSessions,
  useBundledHostStatus,
} from "../../connections/public/bundledHostStatus";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { HOST_ADDITIONAL_DIRS_CAPABILITY } from "../../../shared/model/host-contracts/session-additional-dirs";
import { WorkspaceCreationStatus } from "../../workspaces/ui/WorkspaceCreationStatus";
import { SessionWorkspaceActions } from "../../workspaces/ui/SessionWorkspaceActions";
import { WorkspaceRewindPreviewHost } from "../../workspaces/ui/WorkspaceRewindPreview";
import "./chat-controls.css";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { trimMessage } from "../../../shared/lib/text/trimMessage";
import {
  AiIdea,
  Check,
  CircleDashed,
  CursorMagicSelection,
  Maximize2,
  Minimize2,
  Pencil,
  Share,
  Square,
  Undo2,
  X,
} from "../../../shared/ui/icons";
import { applyQueuedEdit, QUEUED_COMMANDS, queuedEditDraft } from "../model/queuedMessageEdit";
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  attachmentsFromFiles,
  filesFromClipboard,
  MAX_ATTACHMENTS,
  mergeAttachments,
  pickAttachments,
  retainAttachmentPickerSelection,
  revokeAttachment,
} from "../model/attachments";
import { collectSkippedAttachments } from "../model/attachmentSkips";
import {
  attachmentDraftTokens,
  isStandaloneDraftReference,
  compactAttachmentDraftTokens,
  expandAttachmentDraftTokens,
  attachmentsDroppedByEdit,
  deleteTokenAtCaret,
  insertAtSelection,
  removeAttachmentFromText,
  tokensForIncoming,
} from "../model/attachmentTokens";
import { COMPOSER_MAX_HEIGHT, composerMaxHeight, resizeComposer } from "../model/composerResize";
import { createComposerResizeFrame } from "./composerResizeFrame";
import {
  clipboardTextWithAttachments,
  copyMessage,
  isFileReferenceText,
  messageFromClipboard,
  nativeClipboardAttachments,
} from "../../../platform/tauri/clipboard";
import { editDraftText } from "../model/queuedMessageEdit";
import { pastedImageText } from "../model/pastedImages";
import { dropLimitNotice, pastedTextFilesInDraft, pasteLimitNotice } from "../model/pasteLimit";
import {
  pasteComposerImages,
  pasteComposerText,
  type ComposerDraftVersion,
  type ComposerPasteTarget,
} from "./composerImagePaste";
import type { ContextUsage } from "../model/contextUsage";
import type { Block } from "../model/session";
import type { SessionUsage } from "../model/sessionUsage";
import { peekProjectFiles } from "../../files/public/fileIndex";
import {
  mentionTokenAt,
  pickedMentionLabel,
  replaceMentionToken,
  type MentionIndex,
  type MentionToken,
} from "../../files/public/fileMentions";
import type { ProjectFile } from "../../../platform/tauri/fs";
import { isImportProvider } from "../../../platform/tauri/sessionImport";
import type { InboxComposerCard } from "../../inbox/model/githubTasks";
import type { HandoffComposerCard } from "../model/handoff";
import {
  isLocalProject,
  isRemoteProjectPath,
  looksLikeProject,
  type RecentProject,
} from "../../projects/public/recents";
import type {
  Attachment,
  HarnessId,
  MessageQueueStatus,
  ModelTarget,
  QueuedMessage,
  UsageLimit,
  RuntimeMode,
  WorkspaceMode,
  ComposerTurnOptions,
} from "../model/session";
import { parseShellCommand } from "../model/shellRun";
import { isProjectlessCwd } from "../model/recentSessions";
import { clearConversationBlocker } from "../model/clearConversation";
import { getSessions } from "../model/sessionsStore";
import { canSteerHarness } from "../../../integrations/harness/core/registry";
import {
  DEFAULT_RUNTIME_MODE,
  HARNESS_TITLE,
  harnessSupportsAttachments,
  planUnavailableReason,
  unavailableRuntimeModes,
} from "../model/session";
import { resolveFollowUpRoute } from "../model/messageQueue";
import type { UserQuestionPrompt, UserQuestionReply } from "../model/userQuestion";
import { historyKey, type HistoryBrowse } from "../model/composerHistory";
import { joinReturnedMessage } from "../model/composerReturn";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { captureDraft, dropPastedText, insertRestoredText } from "../../../shared/lib/draftRestore";
import { capturePastedTextAttachment, MIN_PASTED_TEXT_LENGTH } from "../model/pastedTextAttachment";
import {
  dollarTokenAt,
  rankSkills,
  hasNativeCommands,
  isNativeCommandPrompt,
  replaceSlashToken,
  slashTokenAt,
  skillTextParts,
  skillInvocationTokens,
  type Skill,
  type SlashToken,
} from "../../skills/model/skills";
import { AccessPicker } from "./AccessPicker";
import { ContextMeter } from "./ContextMeter";
import { AttachmentChip } from "./AttachmentChip";
import { BranchPicker } from "../../source-control/public/BranchPicker";
import { WorktreePicker } from "../../source-control/public/WorktreePicker";
import {
  isWorkspaceModeShortcut,
  WorkspaceIdentity,
  WorkspacePicker,
} from "../../workspace/ui/WorkspacePicker";
import type { Worktree } from "../../source-control";
import { CwdPicker } from "../../projects/public/CwdPicker";
import { FileMentionPicker } from "./FileMentionPicker";
import { McpServerPicker } from "./McpServerPicker";
import { InboxMiniCard } from "../../inbox/ui/InboxMiniCard";
import { NoteMiniCard } from "../../notes/ui/NoteMiniCard";
import { HandoffMiniCard } from "./HandoffMiniCard";
import { ModelControlPills, ModelPicker } from "./ModelPicker";
import { usePickerAccountUsage } from "./ModelAccountSwitcher";
import { selectionLimitIssues } from "../model/modelPanelData";
import { accountChoicesSnapshot } from "../model/accountModelChoices";
import { subscribeProviderAccounts } from "../../providers/public/providerAccounts";
import {
  buildContextAssistDraft,
  DecisionAssistTrigger,
} from "../../decision-assist/public/decisionAssist";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { LiveText } from "../../../shared/ui/LiveText";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import {
  composeChoiceMessage,
  inlineAnswerText,
  inlineQuestionPrompt,
} from "../model/inlineChoiceOptions";
import {
  COMPOSER_CHOICE_OTHER,
  ComposerQuestionDock,
  type ComposerInlineChoices,
} from "./ComposerQuestionDock";
import type { QuestionDraftAttachment } from "../model/questionAttachments";
import { QuestionAttachmentList } from "./QuestionAttachmentList";
import { useQuestionFormController } from "./useQuestionFormController";
import { ComposerSuggestions } from "./ComposerSuggestions";
import { SkillPicker } from "../../skills/ui/SkillPicker";
import { pathKey, projectKey } from "../../../shared/lib/paths";
import { consumeQuoteRequest, type QuoteRequest } from "../model/quoteDraft";
import { useTabGroupLogos } from "../../projects/public/useTabGroupLogos";
import { useProjectBranchesState } from "../../source-control/public/useProjectBranches";
import {
  keybindingPressed,
  loadModelControls,
  loadNotesEnabled,
  subscribeModelControls,
  subscribeNotesEnabled,
} from "../../settings/public/settings";
import { isNoteMentionPath, type NoteComposerCard } from "../../notes";
import { useResolvedTabGroupLogo } from "../../workspace/model/tabGroups";
import { ComposerNotices, isClipboardWarning, type ComposerFeedback } from "./ComposerNotices";
import {
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { consumePlanCommand, PLAN_COMMAND } from "../model/plan";
import type { HostWorkModeReasons } from "../model/hostWorkModes";
import { consumeOperatorCommand, OPERATOR_COMMAND } from "../model/operatorCommand";
import { readAppCommand } from "../model/appCommands";
import { consumeOrchestratorCommand, ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import { consumeDraftCommand, DRAFT_COMMAND } from "../model/draftCommand";
import {
  ComposerModePicker,
  leadingModeCommand,
  MODE_COMMAND_INDENT,
  ModeCommandPill,
} from "./modeCommands";
import { observeResize } from "../../../shared/lib/observeResize";
import { BTW_COMMAND, consumeBtwCommand, consumeBtwPrefix } from "../model/btw";
import { isCompactCommand } from "../model/compact";
import {
  isClearSessionCommand,
  isNewSessionCommand,
  type NewSessionOptions,
} from "../model/newSessionCommand";
import { RESUME_COMMAND, isResumeCommand } from "../model/resumeCommand";
import {
  consumeSessionFolderCommand,
  isSessionFolderCommand,
  runsSessionFolderCommandOnSpace,
  SESSION_FOLDER_COMMAND,
} from "../model/sessionFolderCommand";
import {
  loadSessionFolders,
  subscribeSessionFolders,
  type SessionFolderTarget,
  type SessionFolder,
} from "../model/sessionFolders";
import { canOrganizeSessions } from "../model/sessionOrganizationOperations";
import type { SessionOrganizationResult } from "../model/sessionOrganizationStore";
import { SessionFolderPicker } from "./SessionFolderPicker";
import { MCP_COMMAND, isMcpCommand } from "../model/mcpCommand";
import { mcpContextText, newMcpTag, taggedMcpServers, type McpTag } from "../model/mcpPicker";
import { COMPOSER_PICKER_SELECTOR } from "../model/composerPickerSelector";
import { tokenSyncUnchanged, type TokenSyncSnapshot } from "../model/composerTokenSync";
import {
  getComposerAttachments,
  getComposerMcpTags,
  getComposerDraftMode,
  setComposerAttachments,
  setComposerDraftMode,
  setComposerDraftSnapshot,
  setComposerMcpTags,
  takeComposerNotice,
} from "../model/draftCache";
import type { LastTurnRecall } from "../model/editLastTurn";
import {
  isDefaultQueueChord,
  QUEUE_MESSAGE_COMMAND,
  queueChordConsumesKey,
  queueShortcutApplies,
} from "../model/composerQueue";
import {
  composerEscapeAction,
  isDefaultStopChord,
  isInterruptChord,
  STOP_TURN_COMMAND,
} from "../model/sessionKeys";
import { insertTemplateBody, templateTriggerAt } from "../model/promptTemplates";
import { SessionDirsPicker } from "./SessionDirsPicker";
import {
  deferredExternalDraftToApply,
  externalDraftAction,
  type DeferredExternalDraft,
} from "./composerExternalDraft";
import { useComposerMcpCatalog } from "./useComposerMcpCatalog";
import { useComposerMentionSources, usePendingMentionPick } from "./useComposerMentionSources";
import { useMailMentionAvailable, useMailMentionTitlesVersion } from "./useComposerMailMentions";
import { workItemMentionOf } from "../model/workItemMentionRows";
import {
  mailMentionAliasHint,
  mailMentionInsertLabel,
  mailMentionOf,
  parseMailMentionQuery,
  rememberMailMentionTitle,
} from "../model/mailMentions";
import { CREWS_MENTION_SCOPE, crewMentionOf } from "../model/crewMentions";
import { CREW_COMMAND } from "../model/workCommands";
import {
  composerMentionScopeHintOf,
  deleteScopedMentionAtCaret,
  scopedNoteMentionLabel,
} from "../model/composerMentionScopes";
import {
  parseServerMentionQuery,
  serverMentionAliasHint,
  serverMentionOf,
} from "../model/serverMentions";
import { rememberWorkItemMention } from "../../inbox/public/workItemMentions";
import { keepEqualToken } from "./keepEqualToken";
import { afterComposition } from "./afterComposition";
import { pickedModeSinceSend, useComposerWorkMode } from "./useComposerWorkMode";
import { useComposerSlashInventory } from "./useComposerSlashInventory";
import {
  applyTextareaEdit,
  applyUndoableTextareaEdit,
  selectedComposerAttachments,
  applyMentionDeletion,
  insertDictatedText,
  keepDictatedText,
} from "./composerTextareaEdit";
import { installAttachmentSelectionPolicy } from "./attachmentSelectionPolicy";
import { useSendAfterDictation } from "./useSendAfterDictation";
import { DictationButton, type DictationHandle } from "../../voice/ui/DictationButton";
import { useEditingLastTurn } from "./useEditingLastTurn";
import {
  useAttachmentSink,
  useComposerAttachmentLifecycle,
  useComposerAttachmentReads,
  releaseOverLimit,
} from "./useComposerAttachments";
import { useComposerFileDrop } from "./useComposerFileDrop";
import { useComposerRegistrations } from "./useComposerRegistrations";
type Props = {
  enabled?: boolean;
  /** Title of the session, named by the floating dictation indicator. */
  sessionTitle?: string;
  focused: boolean;
  /** Bump to force a refocus even when `focused` was already true (e.g. window regains OS focus). */
  focusToken?: number;
  shell?: boolean;
  compact?: boolean;
  /**
   * Reading mode: the reader is away from the end of the transcript and not
   * using the composer. The same mounted field shrinks to its content and the
   * secondary workspace row is tucked away; nothing is remounted or copied.
   */
  reading?: boolean;
  placeholder?: string;
  inputAriaLabel?: string;
  disabled?: boolean;
  allowedModelHarnesses?: readonly HarnessId[];
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  runtimeMode: RuntimeMode;
  cwd?: string;
  executionCwd: string;
  /** The Host has admitted a provider session in this projectless execution directory. */
  indexScratchFiles?: boolean;
  sessionId?: string;
  /** Nested composers keep their own draft ID; null means no known logical root. */
  parentSessionId?: string | null;
  branch?: string;
  recents?: RecentProject[];
  hideProjectPicker?: boolean;
  hideBranchPicker?: boolean;
  machinePicker?: (locked: boolean) => ReactNode;
  projectCloneRow?: ReactNode;
  machineEnvironmentId?: string;
  hideTopBar?: boolean;
  /** Disables pasted, dropped and menu attachments for text-only surfaces such as side questions. */
  allowAttachments?: boolean;
  /** Only the main chat draft receives files from the surrounding session pane. */
  paneDrop?: boolean;
  /** Embedded conversations show their fixed execution identity in the panel header. */
  hideIdentityControls?: boolean;
  /** Keeps Orchestrator mode and /orchestrator out of conversations that cannot run it. */
  hideOrchestrator?: boolean;
  /** Routes discovery to the host; local-only app modes remain unavailable. */
  remoteSession?: boolean;
  /** The chat runs on this computer, so its notes, saved servers and MCP servers can be used. */
  runsHere?: boolean;
  adoptedSteerSupported?: boolean;
  remoteFeatures?: {
    attachments: boolean;
    questionAttachments?: boolean;
    plan: boolean;
    draft: boolean;
    steer?: boolean;
    /** Why Operator or Orchestrator is off. Both stay hidden without this. */
    modeReasons?: HostWorkModeReasons;
  };
  /** Why Send cannot reach its destination right now; Send stays usable and tries again. */
  sendBlockedReason?: string;
  /** The destination refuses every new message right now (not one that can wait for a
   *  reconnect): Send and Queue are disabled and the reason is shown before the action. */
  sendRefusedReason?: string;
  /** The reason above ends by itself (loading, a retried read): no warning. Send explains it, and
   *  a line says so once the owner tried to send. */
  sendWaiting?: boolean;
  /** The last message is on its way to the Host: Send shows progress under this name. */
  sendingLabel?: string;
  onResumeStoppedTurn?: () => void;
  /** Send is refused while set (another computer is mid-turn on this session). */
  sendHeldReason?: string;
  context?: ContextUsage;
  contextBlocks?: readonly Block[];
  suppressSuggestions?: boolean;
  /** Confirmed empty session; missing usage alone does not establish this. */
  contextEmpty?: boolean;
  sessionUsage?: SessionUsage;
  compactSupported?: boolean;
  quoteRequest?: QuoteRequest;
  initialDraft?: string;
  draftResetToken?: number;
  inboxCard?: InboxComposerCard;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  /** Trailing bracketed choices from the latest completed reply, docked directly on this composer. */
  inlineChoices?: ComposerInlineChoices;
  onInlineChoicesDismiss?: () => void;
  /** Provider question taking precedence over choices parsed from the latest reply. */
  question?: UserQuestionPrompt;
  /** A question is open on this surface, wherever it shows: the composer leaves focus to it. */
  questionOpen?: boolean;
  busy?: boolean;
  /** The agent is done and only background commands keep the turn open. */
  backgroundOnly?: boolean;
  /** The turn has ended and delegated subagents still run; Queue waits for them. */
  subagentsRunning?: boolean;
  backgroundTaskCount?: number;
  worktreePreparing?: boolean;
  /** Allow typed text to be sent alongside Stop while a turn is running. */
  allowBusySubmit?: boolean;
  editLastTurnSupported?: boolean;
  lastTurnRecall?: LastTurnRecall | null;
  /** The session's own messages, newest first, for Up/Down in an empty composer. */
  promptHistory?: () => string[];
  queuedMessages?: QueuedMessage[];
  /** Queued rows the Host steers into the running turn once it can (read-only). */
  queuedSteerIds?: readonly string[];
  queueStatus?: MessageQueueStatus;
  /** Model and settings of the turn in progress; queued rows saved for another one cannot steer it. */
  runningModelTarget?: ModelTarget;
  usageLimit?: UsageLimit;
  /** Recovery lives with the transcript failure when that block is available. */
  usageLimitInTranscript?: boolean;
  modelPickerOpenRequest?: number;
  hotkeys?: boolean;
  onFocus: () => void;
  onCwdChange: (cwd: string) => void;
  onBranchChange?: () => void;
  onWorktreeChange?: (tree: Worktree) => Promise<void>;
  draftWorkspace?: boolean;
  /** UI integration signal only. Set after the remote creator binds managed ownership. */
  managedWorkspaceCreationReady?: boolean;
  workspaceMode?: WorkspaceMode;
  worktreeBase?: string;
  onWorkspaceModeChange?: (mode: WorkspaceMode, base?: string) => void;
  onWorktreeBaseChange?: (base: string) => void;
  /** The draft's new worktree starts from the fetched remote base. */
  worktreeBaseRemote?: boolean;
  onWorktreeBaseRemoteChange?: (remote: boolean) => void;
  /** Progress id of the creation that is running for this draft; null or unset when idle. */
  creationProgressId?: string | null;
  worktreeRemoved?: boolean;
  onManageWorktrees?: () => void;
  onNewTerminal?: () => void;
  onModelChange: (harness: HarnessId, model: string, accountId?: string) => void;
  onModelSettingsChange?: (settings: Record<string, string>, repicked?: string) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onQuoteRequestConsumed?: (id: number) => void;
  onInboxCardDismiss?: () => void;
  onNoteCardDismiss?: () => void;
  onHandoffCardDismiss?: () => void;
  onQuestionReply?: (requestId: number, reply: UserQuestionReply) => void;
  questionDraftScope?: string;
  onQuestionInteraction?: (requestId: number) => void;
  onSubmit: (
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
    parentAdmission?: ParentAdmission,
  ) => boolean | void;
  /** Offers `/btw` in the menu. */
  sideQuestions?: boolean;
  /** `draft` opens the side question with the text unsent, for a typed `/btw `. */
  onBtwCommand?: (
    text: string,
    options?: { draft?: boolean },
    parentAdmission?: ParentAdmission,
  ) => boolean | void;
  canSaveDraft?: boolean;
  onSaveDraft?: (
    text: string,
    attachments: Attachment[],
    parentAdmission?: ParentAdmission,
  ) => boolean | void | Promise<boolean | void>;
  onStop?: () => void;
  onCompactContext?: (parentAdmission?: ParentAdmission) => boolean | Promise<boolean>;
  onNewSession?: (options?: NewSessionOptions, parentAdmission?: ParentAdmission) => void;
  onPlaceInFolder?: (
    target: SessionFolderTarget,
  ) => void | false | Promise<void | SessionOrganizationResult>;
  /** Open the picker of conversations Claude Code stored for this project. */
  onResumeProviderSession?: (parentAdmission?: ParentAdmission) => void;
  onDeleteQueuedMessage?: (messageId: string) => import("../model/queueAction").QueueRemoval;
  onEditQueuedMessage?: (
    messageId: string,
    text: string,
    attachments: Attachment[],
  ) => boolean | void;
  onQueuedMessageEditingChange?: (messageId?: string) => void;
  /** The queue in its new order, as ids; resolved against the live queue by the owner. */
  onReorderQueuedMessages?: (messageIds: string[], parentAdmission?: ParentAdmission) => void;
  onSteerQueuedMessage?: (messageId: string) => QueueAction;
  onResumeQueue?: () => QueueAction;
  onUsageLimitResume?: () => void;
  onUsageLimitResumeAtReset?: (enabled: boolean) => void;
  onUsageLimitDismiss?: () => void;
  onUsageLimitContinueWithModel?: (harness: HarnessId, modelId: string) => void;
  /** The session's resolved claude/codex account, for the account controls. */
  providerAccountId?: string;
  onSelectProviderAccount?: (provider: ProviderAccountProvider, accountId: string) => void;
  onOpenFile?: (path: string) => void;
  onDraftChange?: (text: string) => void;
  onRecallLastTurnReady?: (recall: () => void) => void;
  onRecallLastTurn?: (value: LastTurnRecall) => void;
  onRecallMessageReady?: (recall: (value: LastTurnRecall) => void) => void;
  /** A message that returns to the draft. `quiet` leaves the focus where it is. */
  recalledMessage?: { id: string; value: LastTurnRecall; quiet?: boolean };
  onRecalledMessageApplied?: (id: string) => void;
  /**
   * Owner-supplied edit marker. Without it the Composer holds the flag itself;
   * `onEditingLastTurnChange` then only reports changes.
   */
  editingLastTurn?: boolean;
  onEditingLastTurnChange?: (editing: boolean) => void;
  /** Pane-level notices rendered first in the one notice stack above the card. */
  notices?: ReactNode;
  children?: ReactNode;
};
type SubmissionRun = {
  admitted: ParentAdmission;
  rawAction: MountedComposerAction;
  parentChanged: ParentInputHandle;
  originalIdentity: unknown;
  intent: number;
  generation: number;
  token: symbol;
  value: string;
  queue: boolean;
  pasteFlightRef: { current: Promise<void> | null };
  pasteGenerationRef: { current: number };
  sendIntentRef: { current: number };
  submitLockRef: { current: symbol | null };
  submitInputRef: { current: { text: string; queue: boolean } | null };
  submitContinuationRef: {
    current: ((value: string, queue: boolean, original: ParentAdmission) => void) | null;
  };
  setPasteError: (value: SetStateAction<ComposerFeedback>) => void;
  setSubmission: (value: null) => void;
  t: (key: string) => string;
};

/** Waits out the in-flight paste, then hands the draft to the send continuation and releases the lock. */
async function awaitSubmission(run: SubmissionRun): Promise<void> {
  const { admitted, rawAction, parentChanged, originalIdentity, intent, generation, token } = run;
  try {
    let pending = run.pasteFlightRef.current;
    while (pending) {
      await pending;
      // Check the original owner before reading refs that a reused view may
      // already have assigned to a different logical session.
      if (parentChanged.identity() !== originalIdentity) return;
      if (run.pasteGenerationRef.current !== generation || run.sendIntentRef.current !== intent) {
        // A failed read already explains itself; keep that message.
        run.setPasteError(
          (current) =>
            current ?? run.t("The draft changed while it was being prepared. Send it again."),
        );
        return;
      }
      pending = run.pasteFlightRef.current;
    }
    if (parentChanged.identity() !== originalIdentity) return;
    admitted.apply(() =>
      rawAction.apply(() => run.submitContinuationRef.current?.(run.value, run.queue, admitted)),
    );
  } catch (error) {
    if (parentChanged.identity() === originalIdentity) {
      run.setPasteError({
        title: run.t("Could not prepare the message."),
        detail: errorText(error),
      });
    }
  } finally {
    rawAction.finish();
    if (parentChanged.identity() === originalIdentity && run.submitLockRef.current === token) {
      run.submitLockRef.current = null;
      run.submitInputRef.current = null;
      parentChanged();
      run.setSubmission(null);
    }
  }
}

/**
 * Cards already carried by a send that is still starting. The session keeps them
 * until the turn commits, and a remounted composer must not send them again.
 */
const dispatchedCards = new WeakSet<object>();
const undispatched = <T extends object>(card: T | undefined) =>
  card && !dispatchedCards.has(card) ? card : undefined;

export const Composer = memo(function Composer({
  enabled = true,
  sessionTitle,
  focused,
  focusToken,
  hotkeys = false,
  shell = false,
  compact = false,
  reading: readingMode = false,
  placeholder,
  inputAriaLabel,
  paneDrop,
  disabled = false,
  harness,
  model,
  allowedModelHarnesses,
  modelSettings = NO_MODEL_SETTINGS,
  runtimeMode,
  cwd = "~",
  executionCwd,
  sessionId,
  parentSessionId,
  branch,
  recents = [],
  hideProjectPicker = false,
  hideBranchPicker = false,
  machinePicker,
  projectCloneRow,
  machineEnvironmentId,
  hideTopBar = false,
  allowAttachments = true,
  hideIdentityControls = false,
  hideOrchestrator = false,
  remoteSession = false,
  runsHere = !remoteSession,
  adoptedSteerSupported,
  sendBlockedReason,
  sendRefusedReason,
  sendWaiting = false,
  sendingLabel,
  onResumeStoppedTurn,
  sendHeldReason,
  remoteFeatures,
  context,
  contextEmpty = false,
  contextBlocks,
  suppressSuggestions,
  sessionUsage,
  compactSupported = false,
  quoteRequest,
  initialDraft,
  draftResetToken,
  inboxCard,
  noteCard,
  handoffCard,
  inlineChoices,
  onInlineChoicesDismiss,
  question,
  questionOpen = false,
  busy = false,
  backgroundOnly = false,
  subagentsRunning = false,
  backgroundTaskCount = 0,
  worktreePreparing = false,
  allowBusySubmit = true,
  editLastTurnSupported = false,
  lastTurnRecall = null,
  promptHistory,
  queuedMessages = [],
  queuedSteerIds,
  queueStatus,
  runningModelTarget,
  usageLimit,
  usageLimitInTranscript,
  modelPickerOpenRequest,
  onFocus,
  onCwdChange,
  onBranchChange,
  onWorktreeChange,
  draftWorkspace: allowDraftWorkspace = false,
  indexScratchFiles = false,
  managedWorkspaceCreationReady = false,
  workspaceMode,
  worktreeBase,
  onWorkspaceModeChange,
  onWorktreeBaseChange,
  worktreeBaseRemote = false,
  onWorktreeBaseRemoteChange,
  creationProgressId = null,
  worktreeRemoved = false,
  onManageWorktrees,
  onNewTerminal,
  onModelChange,
  onModelSettingsChange,
  onRuntimeModeChange,
  onQuoteRequestConsumed,
  onInboxCardDismiss,
  onBtwCommand,
  sideQuestions = false,
  onNoteCardDismiss,
  onHandoffCardDismiss,
  onQuestionReply,
  questionDraftScope,
  onQuestionInteraction,
  onSubmit,
  canSaveDraft = false,
  onSaveDraft,
  onStop,
  onCompactContext,
  onNewSession,
  onPlaceInFolder,
  onResumeProviderSession,
  onDeleteQueuedMessage,
  onEditQueuedMessage,
  onQueuedMessageEditingChange,
  onReorderQueuedMessages,
  onSteerQueuedMessage,
  onResumeQueue,
  onUsageLimitResume,
  onUsageLimitResumeAtReset,
  onUsageLimitDismiss,
  onUsageLimitContinueWithModel,
  providerAccountId,
  onSelectProviderAccount,
  onOpenFile,
  onDraftChange,
  onRecallLastTurnReady,
  onRecallLastTurn,
  onRecallMessageReady,
  recalledMessage,
  onRecalledMessageApplied,
  editingLastTurn,
  onEditingLastTurnChange,
  notices,
  children,
}: Props) {
  const t = useT();
  const logicalParentSessionId =
    parentSessionId === null ? undefined : (parentSessionId ?? sessionId);
  const parentClosed = useParentInputsClosed(logicalParentSessionId);
  const parentInputRef = useRef<ParentInputHandle | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [inlineAttachments, setInlineAttachments] = useState<ReadonlySet<string> | null>(null);
  const inlineActive = inlineAttachments !== null;
  const [initial] = useState(() => {
    const value = extractChatCitations(initialDraft ?? "");
    return {
      ...value,
      text: expandAttachmentDraftTokens(
        value.text,
        sessionId ? getComposerAttachments(sessionId) : [],
      ),
    };
  });
  const [citations, setCitationsState] = useState(initial.citations);
  const citationsRef = useRef<ComposerCitation[]>(citations);
  const draftTextRef = useRef(initial.text);
  const mountedClosureRef = useRef<ReturnType<typeof useMountedComposerClosure> | null>(null);
  const attachmentApplyDepth = useRef(0);
  const canMutateDraft = useCallback(
    () =>
      (parentInputRef.current?.canMutate() ?? canMutateParentInputs(logicalParentSessionId)) &&
      (attachmentApplyDepth.current > 0 || (mountedClosureRef.current?.canMutate() ?? true)),
    [logicalParentSessionId],
  );
  const translationContext = useMemo(
    () => ({
      cwd: executionCwd,
      harness,
      model,
      modelSettings,
      providerAccountId,
    }),
    [executionCwd, harness, model, modelSettings, providerAccountId],
  );
  const translationSelection = useComposerTranslationSelection(
    ref,
    !disabled && canOfferTranslation(translationContext),
  );
  const [translationRequest, setTranslationRequest] = useState<{
    selection: ComposerTranslationSelection;
    target: TextActionTarget;
  } | null>(null);
  // A translation belongs to one draft: another session or an accepted external
  // reset drops the open request and invalidates the remembered history. The
  // epoch tags the history instead of clearing a ref during render.
  const [translationScope, setTranslationScope] = useState({
    sessionId,
    draftResetToken,
    epoch: 0,
  });
  if (
    translationScope.sessionId !== sessionId ||
    translationScope.draftResetToken !== draftResetToken
  ) {
    setTranslationScope({ sessionId, draftResetToken, epoch: translationScope.epoch + 1 });
    setTranslationRequest(null);
  }
  const translationHistoryRef = useRef<{
    epoch: number;
    history: TranslationHistory;
  } | null>(null);
  const currentTranslationHistory = () =>
    translationHistoryRef.current?.epoch === translationScope.epoch
      ? translationHistoryRef.current.history
      : null;
  const [inputResize] = useState(createComposerResizeFrame);
  const [modelPickerRequest, setModelPickerRequest] = useState(0);
  const [sendBlockedRequest, setSendBlockedRequest] = useState(0);
  const accountProvider = supportsProviderAccounts(harness) ? harness : undefined;
  const composerAccountsSnapshot = useSyncExternalStore(
    subscribeProviderAccounts,
    accountChoicesSnapshot,
    accountChoicesSnapshot,
  );
  const composerAccountUsage = usePickerAccountUsage(composerAccountsSnapshot, false);
  useEffect(() => () => inputResize.cancel(), [inputResize]);
  const boxRef = useRef<HTMLDivElement>(null);
  const composerRoot = useRef<HTMLDivElement>(null);
  const composerControls = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  // A remount (or a restart) starts from the attachments the draft was saved with.
  const [attachments, setAttachments] = useState<Attachment[]>(() =>
    sessionId ? getComposerAttachments(sessionId) : [],
  );
  const attachmentsRef = useRef(attachments);
  const borrowedAttachmentIdsRef = useRef(new Set<string>());
  const consumedQuoteId = useRef<number | null>(null);
  const draftRevisionRef = useRef(0);
  const userEditBeforeRef = useRef<string | null>(null);
  const attachmentCutHistory = useRef<
    {
      generation: number;
      before: { text: string; attachments: Attachment[]; start: number; end: number };
      after: { text: string; attachments: Attachment[]; start: number; end: number };
      borrowed: ReadonlySet<string>;
      native: boolean;
      inline: boolean;
    }[]
  >([]);
  const applyingAttachmentCut = useRef(false);
  const applyingCitationEdit = useRef(false);
  const draftResetTokenRef = useRef(draftResetToken);
  /** Bumped when the draft is cleared, so a late paste cannot land on the next one. */
  const pasteGenerationRef = useRef(0);
  const pasteFailuresRef = useRef(0);
  /** Raised only when the draft is thrown away, so its pending pastes do not come back. */
  const draftDiscardsRef = useRef(0);
  const sendIntentRef = useRef(0);
  const endedTurnsRef = useRef(0);
  /** Files were still read when Send began to wait for dictation. They belong to the message. */
  const sendAwaitsFilesRef = useRef(false);
  const dictationRef = useRef<DictationHandle>(null);
  /** Pasted and dropped files still reading when Send is pressed. */
  const pasteFlightRef = useRef<Promise<void> | null>(null);
  const [pastePoints] = useState(createPastePoints);
  /** The draft right after a reference and its space went in; the owner's own space is that one. */
  const autoSpaceRef = useRef<{ text: string; caret: number } | null>(null);
  const submitLockRef = useRef<symbol | null>(null);
  const submitInputRef = useRef<{ text: string; queue: boolean } | null>(null);
  const submitContinuationRef = useRef<
    ((value: string, queue: boolean, original: ParentAdmission) => void) | null
  >(null);
  const [submission, setSubmission] = useState<{
    sessionId: string | undefined;
    action: "send" | "queue";
  } | null>(null);
  const previousBusyRef = useRef(busy);
  useEffect(() => {
    if (previousBusyRef.current && !busy) {
      endedTurnsRef.current += 1;
      sendIntentRef.current += 1;
      submitLockRef.current = null;
      setSubmission(null);
    }
    previousBusyRef.current = busy;
  }, [busy]);
  const stopping = useTurnStopping(sessionId);
  const stopPendingSend = () => {
    parentInputRef.current?.();
    // Retire submission intent without discarding a clipboard read or its result.
    sendIntentRef.current += 1;
    submitLockRef.current = null;
    setSubmission(null);
    onStop?.();
  };
  const positionedInitialDraft = useRef(false);
  const slashRef = useRef<SlashToken | null>(null);
  const mentionRef = useRef<MentionToken | null>(null);
  /** Set while the text is an unedited entry recalled with Up/Down. */
  const historyRef = useRef<HistoryBrowse | null>(null);
  /** The text, caret and skill list the slash/dollar/mention parse last ran for. */
  const tokenSyncRef = useRef<TokenSyncSnapshot | null>(null);
  const escapeArmedRef = useRef<number | null>(null);
  const citationCommentDrafts = useRef(new Map<string, string>());
  const replaceCitations = useCallback((next: ComposerCitation[]) => {
    if (JSON.stringify(citationsRef.current) === JSON.stringify(next)) return;
    for (const id of citationCommentDrafts.current.keys()) {
      if (!next.some((citation) => citation.id === id)) citationCommentDrafts.current.delete(id);
    }
    citationsRef.current = next;
    setCitationsState(next);
    mountedClosureRef.current?.changed();
  }, []);
  // Not React state: a keystroke must not re-render the whole composer.
  const [draftText] = useState(() => createDraftTextStore(initial.text));
  // Through a ref, so setDraft stays a stable callback for the React Compiler.
  const writeDraftText = useRef(draftText.set);
  const setDraft = useCallback((update: SetStateAction<string>) => {
    const next = typeof update === "function" ? update(draftTextRef.current) : update;
    const edited = next !== draftTextRef.current;
    if (edited) mountedClosureRef.current?.changed();
    draftTextRef.current = next;
    writeDraftText.current(next);
    // No commit follows a keystroke, so the parent input observer is told here; otherwise a
    // later unrelated commit reports the typed text as a change and voids an open closure.
    if (edited) parentInputRef.current?.();
  }, []);
  const liveQuestionActiveRef = useRef(false);
  const stashedDraftBeforeQuestionRef = useRef({ text: "", active: false });
  const publishedDraft = useRef<string | undefined>(undefined);
  const publishDraft = useCallback(
    (text: string, includeCitations = true) => {
      if (liveQuestionActiveRef.current) return;
      draftTextRef.current = text;
      if (mountedClosureRef.current?.retired) return;
      const persisted = includeCitations
        ? serializeCitationDraft(text, citationsRef.current)
        : text;
      if (publishedDraft.current === persisted) return;
      const publish = () => onDraftChange?.(persisted);
      if (mountedClosureRef.current && !mountedClosureRef.current.publishCache(publish)) return;
      if (!mountedClosureRef.current) publish();
      publishedDraft.current = persisted;
    },
    [onDraftChange],
  );
  const clearVisibleComposer = useClearComposerDraft(ref, setDraft, publishDraft, canMutateDraft);
  const clearComposer = useCallback(() => {
    if (!canMutateDraft()) return;
    replaceCitations([]);
    clearVisibleComposer();
  }, [canMutateDraft, clearVisibleComposer, replaceCitations]);
  // Updating defaultValue rewrites WebKit's text node and commits an active IME.
  // Apply later external drafts through the existing synchronization effect.
  const [mountDraft] = useState(() => (initialDraft === undefined ? undefined : initial.text));
  const hasProject = looksLikeProject(cwd) && !isProjectlessCwd(cwd);
  const draftWorkspace = allowDraftWorkspace && hasProject;
  const indexMentionFiles = (hasProject || indexScratchFiles) && looksLikeProject(executionCwd);
  const { branches: draftBranches } = useProjectBranchesState(
    executionCwd,
    draftWorkspace && enabled && !busy,
  );
  // "HEAD" (for example from an automation) names the checked-out branch; it is
  // resolved here on every read instead of being written back to the owner.
  const effectiveWorktreeBase =
    draftWorkspace && workspaceMode === "worktree" && worktreeBase === "HEAD"
      ? draftBranches?.current || worktreeBase
      : worktreeBase;
  const workspaceCreation = useWorkspaceCreation(
    cwd,
    draftWorkspace && enabled && hasProject,
    workspaceMode,
    effectiveWorktreeBase,
  );
  // Only an explicit worktree choice blocks; a policy default falls back to current.
  const remoteWorkspaceCreationBlocked =
    draftWorkspace &&
    workspaceMode === "worktree" &&
    workspaceCreation.mode === "worktree" &&
    !!parseRemotePath(cwd) &&
    !managedWorkspaceCreationReady;
  const workspaceHostUpdateRequired =
    workspaceCreation.updateRequired || remoteWorkspaceCreationBlocked;
  const bundledHostStatus = useBundledHostStatus(
    draftWorkspace && workspaceHostUpdateRequired && !parseRemotePath(cwd),
  );
  const workspaceCreationError =
    workspaceHostUpdateRequired && bundledHostWaitsForSessions(bundledHostStatus)
      ? t(
          "The Host update on this computer is waiting for active sessions to finish and will install automatically.",
        )
      : (workspaceCreation.error ??
        (remoteWorkspaceCreationBlocked
          ? t("Update bycoda to create managed sessions on this remote Host.")
          : undefined));
  // Policy reads are short-bounded; only an explicit worktree error stops Send.
  const workspaceSendBlocked =
    hasProject &&
    draftWorkspace &&
    (workspaceCreation.pending || (!!workspaceCreationError && workspaceMode === "worktree"));
  const resolvedWorktreeBase =
    workspaceCreation.base || branch || draftBranches?.current || undefined;
  const [hasText, setHasText] = useState(
    () => extractChatCitations(initialDraft ?? "").text.trim().length > 0,
  );
  // Says so when a restored draft lost an attachment whose file is gone.
  const [pasteError, setPasteError] = useState<ComposerFeedback>(
    () => (sessionId ? takeComposerNotice(sessionId) : undefined) ?? null,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- expire only the current clipboard warning after five seconds
  useEffect(() => {
    if (!isClipboardWarning(pasteError)) return;
    const timer = setTimeout(() => {
      setPasteError((current) => (current === pasteError ? null : current));
    }, 5000);
    return () => clearTimeout(timer);
  }, [pasteError]);
  const [narrowSettings, setNarrowSettings] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  // The model panel is portaled, so it needs the width decision from the composer container query.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- follows the container query through a ResizeObserver.
  useLayoutEffect(() => {
    const root = composerRoot.current;
    const controls = composerControls.current;
    if (!root || !controls) return;
    let previous: boolean | undefined;
    let lastWidth: number | undefined;
    let lastRootEnv: string | undefined;
    const sync = (entry?: ResizeObserverEntry) => {
      const rootEnv = `${document.documentElement.getAttribute("data-control-density") ?? ""}|${document.documentElement.getAttribute("style") ?? ""}`;
      if (entry) {
        const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
        // --composer-settings-in-picker depends only on container inline-size and root typography.
        // Composer line wraps change block-size only and do not need a forced style read.
        if (lastWidth !== undefined && width === lastWidth && rootEnv === lastRootEnv) return;
        lastWidth = width;
      }
      lastRootEnv = rootEnv;
      const narrow =
        getComputedStyle(controls).getPropertyValue("--composer-settings-in-picker").trim() === "1";
      if (narrow === previous) return;
      previous = narrow;
      setModeOpen(false);
      setNarrowSettings(narrow);
    };
    sync();
    return observeResize(root, sync);
  }, []);
  const workMode = useComposerWorkMode(sessionId);
  const [planSelected, setPlanSelected] = workMode.plan;
  const [operatorSelected, setOperatorSelected] = workMode.operator;
  const [orchestrationSelected, setOrchestrationSelected] = workMode.orchestration;
  const modeReasons = remoteSession ? remoteFeatures?.modeReasons : NO_MODE_REASONS;
  const operatorShown = !!modeReasons;
  const operatorAvailable = !!modeReasons && !modeReasons.operator;
  const orchestratorShown = !!modeReasons && !hideTopBar && !hideOrchestrator;
  const orchestratorAvailable = orchestratorShown && !modeReasons.orchestrator;
  // A saved pick can outlive its mode. It must not show a pill or be sent then.
  const operatorPicked = operatorSelected && operatorAvailable;
  const orchestratorPicked = orchestrationSelected && orchestratorAvailable;
  const [draftSelected, setDraftSelectedState] = useState(() =>
    sessionId ? getComposerDraftMode(sessionId) === "save" : false,
  );
  const draftModeRef = useRef(draftSelected);
  const setDraftSelected = useCallback(
    (update: SetStateAction<boolean>) => {
      if (!canMutateDraft()) return;
      const next = typeof update === "function" ? update(draftModeRef.current) : update;
      if (next === draftModeRef.current) return;
      draftModeRef.current = next;
      setDraftSelectedState(next);
      mountedClosureRef.current?.changed();
    },
    [canMutateDraft],
  );
  useEffect(() => {
    if (sessionId)
      mountedClosureRef.current?.publishCache(() =>
        setComposerDraftMode(sessionId, draftSelected ? "save" : undefined),
      );
  }, [sessionId, draftSelected]);
  const [slash, setSlash] = useState<SlashToken | null>(null);
  const [skillSelection, setSkillSelection] = useState({
    query: "",
    cwd,
    index: 0,
  });
  if (skillSelection.query !== (slash?.query ?? "") || skillSelection.cwd !== cwd) {
    setSkillSelection({ query: slash?.query ?? "", cwd, index: 0 });
  }
  const setSkillActive = (next: number | ((index: number) => number)) => {
    setSkillSelection((previous) => {
      const index =
        previous.query === (slash?.query ?? "") && previous.cwd === cwd ? previous.index : 0;
      return {
        query: slash?.query ?? "",
        cwd,
        index: typeof next === "function" ? next(index) : next,
      };
    });
  };
  const [sessionFolderOpen, setSessionFolderOpen] = useState(false);
  const [sessionFolders, setSessionFolders] = useState<SessionFolder[]>([]);
  const [sessionFolderError, setSessionFolderError] = useState<ComposerFeedback>(null);
  const [sessionFolderPending, setSessionFolderPending] = useState(false);
  const [sessionFolderSaving, setSessionFolderSaving] = useState(false);
  const sessionFolderLoading = useRef(false);
  const [sessionFolderMutationBlocked, setSessionFolderMutationBlocked] = useState(false);
  const [sessionFolderSelected, setSessionFolderSelected] = useState(false);
  // The folder choice belongs to one working directory.
  const [folderScopeCwd, setFolderScopeCwd] = useState(cwd);
  if (folderScopeCwd !== cwd) {
    setFolderScopeCwd(cwd);
    setSessionFolderOpen(false);
    setSessionFolderSelected(false);
  }
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  // An open MCP picker lists one project's servers for one provider and session.
  const [mcpScope, setMcpScope] = useState({ executionCwd, harness, sessionId, runsHere });
  if (
    mcpScope.executionCwd !== executionCwd ||
    mcpScope.harness !== harness ||
    mcpScope.sessionId !== sessionId ||
    mcpScope.runsHere !== runsHere
  ) {
    setMcpScope({ executionCwd, harness, sessionId, runsHere });
    setMcpPickerOpen(false);
  }
  const mcpCatalog = useComposerMcpCatalog({
    executionCwd,
    projectCwd: cwd,
    harness,
    active: mcpPickerOpen,
  });
  const { status: mcpStatus, loading: mcpLoading, error: mcpError } = mcpCatalog;
  const [selectedMcp, setSelectedMcpState] = useState<McpTag[]>(() =>
    sessionId ? getComposerMcpTags(sessionId) : [],
  );
  const selectedMcpRef = useRef(selectedMcp);
  const setSelectedMcp = useCallback(
    (update: SetStateAction<McpTag[]>) => {
      if (!canMutateDraft()) return;
      const next = typeof update === "function" ? update(selectedMcpRef.current) : update;
      if (next === selectedMcpRef.current) return;
      selectedMcpRef.current = next;
      setSelectedMcpState(next);
      mountedClosureRef.current?.changed();
    },
    [canMutateDraft],
  );
  // Named handle*: runs when the closure gate reopens, never during render.
  const handleReopened = () => {
    const text = ref.current?.value ?? draftTextRef.current;
    publishDraft(text);
    if (sessionId)
      mountedClosureRef.current?.publishCache(() =>
        setComposerDraftSnapshot(sessionId, {
          text: serializeCitationDraft(text, citationsRef.current),
          attachments: attachmentsRef.current,
          mcpTags: selectedMcpRef.current,
          ...(draftModeRef.current ? { mode: "save" as const } : {}),
        }),
      );
  };
  const mountedClosure = useMountedComposerClosure({
    sessionId,
    input: ref,
    snapshot: () => ({
      text: serializeCitationDraft(
        ref.current?.value ?? draftTextRef.current,
        citationsRef.current,
      ),
      attachments: attachmentsRef.current,
      mcpTags: selectedMcpRef.current,
      ...(draftModeRef.current ? { mode: "save" as const } : {}),
    }),
    reopened: handleReopened,
  });
  useLayoutEffect(() => {
    mountedClosureRef.current = mountedClosure;
  }, [mountedClosure]);
  const mcpInsertAt = useRef<number | null>(null);
  const remote = remoteSession;
  const steerSupported = remote
    ? !!remoteFeatures?.steer
    : (adoptedSteerSupported ?? canSteerHarness(runningModelTarget?.harness ?? harness));
  // Workspace APIs route remote:// paths to their owning machine.
  const localCwd = executionCwd;
  const notesEnabled = useSyncExternalStore(subscribeNotesEnabled, loadNotesEnabled, () => true);
  const mailEnabledHere = useMailMentionAvailable(runsHere);
  useMailMentionTitlesVersion();
  const extrasBeside = useSyncExternalStore(subscribeModelControls, loadModelControls) === "beside";
  const spelling = useComposerSpelling();
  const queueShortcut = useKeybindingShortcut(QUEUE_MESSAGE_COMMAND);
  const stopShortcut = useKeybindingShortcut(STOP_TURN_COMMAND);
  const [mention, setMention] = useState<MentionToken | null>(null);
  const [mentionSelection, setMentionSelection] = useState({
    query: "",
    cwd,
    index: 0,
  });
  if (mentionSelection.query !== (mention?.query ?? "") || mentionSelection.cwd !== cwd) {
    setMentionSelection({ query: mention?.query ?? "", cwd, index: 0 });
  }
  const setMentionActive = (next: number | ((index: number) => number)) => {
    setMentionSelection((previous) => {
      const index =
        previous.query === (mention?.query ?? "") && previous.cwd === cwd ? previous.index : 0;
      return {
        query: mention?.query ?? "",
        cwd,
        index: typeof next === "function" ? next(index) : next,
      };
    });
  };
  const [localResendEdited, setLocalResendEdited] = useEditingLastTurn(
    sessionId,
    editLastTurnSupported,
  );
  const resendEdited = editingLastTurn ?? localResendEdited;
  const setResendEdited = useCallback(
    (editing: boolean) => {
      if (editingLastTurn === undefined) setLocalResendEdited(editing);
      onEditingLastTurnChange?.(editing);
    },
    [editingLastTurn, onEditingLastTurnChange, setLocalResendEdited],
  );
  const groupLogos = useTabGroupLogos();
  const projectLogoPath = useResolvedTabGroupLogo(projectKey(cwd), groupLogos);
  useLayoutEffect(() => {
    slashRef.current = slash;
    mentionRef.current = mention;
    attachmentsRef.current = attachments;
  }, [slash, mention, attachments]);
  const mentionOpen =
    mention !== null &&
    (looksLikeProject(executionCwd) ||
      (runsHere &&
        (notesEnabled ||
          (mailEnabledHere &&
            (mailMentionAliasHint(mention.query) !== undefined ||
              parseMailMentionQuery(mention.query) !== null)) ||
          serverMentionAliasHint(mention.query) !== undefined ||
          parseServerMentionQuery(mention.query) !== null)));
  const tokens = useMemo(() => attachmentDraftTokens(attachments), [attachments]);
  const draftEmpty = useDraftValue(draftText, (text) => text.length === 0);
  const navigationEmpty =
    draftEmpty &&
    liveCitations(citations).length === 0 &&
    attachments.length === 0 &&
    !inboxCard &&
    !noteCard &&
    !handoffCard;
  const skillPickerOpen = slash !== null;
  const canUseSessionFolders = hasProject && !!onPlaceInFolder && canOrganizeSessions(cwd);
  const pickerOpen =
    skillPickerOpen ||
    (canUseSessionFolders && (sessionFolderOpen || sessionFolderPending)) ||
    mcpPickerOpen;
  const {
    skillCatalog,
    promptTemplates,
    dollarSkills,
    rankedSkills: slashInventory,
    skillNames,
    skillGroups,
    skillDetails,
  } = useComposerSlashInventory({
    harness,
    executionCwd: localCwd,
    projectCwd: cwd,
    sessionId,
    pickerOpen,
    remote,
    remotePlan: !!remoteFeatures?.plan,
    remoteOperator: operatorAvailable,
    remoteOrchestrator: orchestratorAvailable,
    mcpHere: runsHere || !!parseRemotePath(cwd),
    sideQuestions,
    hideOrchestrator: hideTopBar || hideOrchestrator,
    canStartNewSession: !!onNewSession,
    canSaveDraft: canSaveDraft && !!onSaveDraft,
    canResumeProviderSession: !!onResumeProviderSession,
    slashTrigger: slash?.trigger,
    slashQuery: slash?.query ?? "",
  });
  const [editingQueuedId, setEditingQueuedId] = useState<string | undefined>(undefined);
  const rankedSkills = slashInventory.filter((skill) => {
    if (skill.kind !== "builtin") return true;
    if (editingQueuedId) return QUEUED_COMMANDS.has(skill.name);
    return canUseSessionFolders || skill.name !== SESSION_FOLDER_COMMAND.name;
  });
  const hasGroupToken = useDraftValue(
    draftText,
    (text) => skillGroups.length > 0 && expandSkillGroupTokens(text, skillGroups) !== text,
  );
  const sessionDirsHarness =
    harness === "claude" || harness === "codex" || harness === "antigravity";
  const remoteDirsSupported = useRemoteSupports(
    cwd ?? executionCwd,
    HOST_ADDITIONAL_DIRS_CAPABILITY,
  );
  const showSessionDirs =
    !compact &&
    sessionDirsHarness &&
    (remote && !runsHere
      ? !!parseRemotePath(cwd ?? executionCwd) && !!remoteDirsSupported
      : isLocalProject(cwd ?? executionCwd));
  const attachmentsSupported =
    allowAttachments &&
    (!remote || !!remoteFeatures?.attachments) &&
    harnessSupportsAttachments(harness);
  const leadingModeName = useDraftValue(
    draftText,
    (text) => leadingModeCommand(text, skillNames, { shell: true })?.name,
  );
  const modeIndent = leadingModeName ? MODE_COMMAND_INDENT : undefined;
  const liveQuestionFilesRef = useRef<QuestionDraftAttachment[]>([]);
  const liveQuestionAttachmentFlight = useRef(false);
  const printed = !question && onInlineChoicesDismiss ? inlineChoices?.questions : undefined;
  const choiceBlockId = inlineChoices?.blockId;
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- The uncompiled composer refreshes the draft reservation on prompt identity. Rebuilding it on each render causes a layout effect loop.
  const printedPrompt = useMemo(
    () => (printed && choiceBlockId ? inlineQuestionPrompt(choiceBlockId, printed) : undefined),
    [choiceBlockId, printed],
  );
  const submitPrintedReplyRef = useRef<(reply: UserQuestionReply) => boolean>(() => false);
  const liveQuestionAttachmentsSupported =
    !printed && attachmentsSupported && (!remote || !!remoteFeatures?.questionAttachments);
  const liveQuestion = useQuestionFormController({
    prompt: editingQueuedId || resendEdited ? undefined : (question ?? printedPrompt),
    draftScope: printed
      ? JSON.stringify(["inline", questionDraftScope ?? sessionId, choiceBlockId])
      : (questionDraftScope ?? sessionId),
    parentSessionId: logicalParentSessionId,
    sessionId: printed ? undefined : sessionId,
    attachmentsSupported: liveQuestionAttachmentsSupported,
    remote,
    containerRef: boxRef,
    filesRef: liveQuestionFilesRef,
    attachmentFlight: liveQuestionAttachmentFlight,
    externalDropHost: true,
    onReply: printed ? undefined : onQuestionReply,
    dismissEntirePrompt: !!printed,
    onDraftReply: printed ? (reply) => submitPrintedReplyRef.current(reply) : undefined,
    onInteraction: onQuestionInteraction,
  });
  const liveQuestionActive = liveQuestion.active;
  const [expandedDraft, setExpandedDraft] = useState(false);
  const expandable = !hideTopBar && !hideBranchPicker && !liveQuestionActive;
  const expanded = expandable && expandedDraft;
  const reading = readingMode && !expanded;
  const sendShortcut = expanded ? `${MOD}Enter` : "Enter";
  const toggleLabel = expanded ? t("Collapse") : t("Expand");
  const liveQuestionRef = useRef(liveQuestion);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps live question controller refs aligned for stable mention, draft and dictation callbacks.
  useLayoutEffect(() => {
    liveQuestionRef.current = liveQuestion;
    liveQuestionActiveRef.current = liveQuestionActive;
  });
  const [choicePick, setChoicePick] = useState<{ blockId: string; value: string } | null>(null);
  const activeChoiceValue =
    inlineChoices && choicePick?.blockId === inlineChoices.blockId ? choicePick.value : "";
  const selectedChoice =
    !liveQuestionActive &&
    inlineChoices &&
    activeChoiceValue &&
    activeChoiceValue !== COMPOSER_CHOICE_OTHER
      ? (inlineChoices.options.find((item) => item.index === activeChoiceValue) ?? null)
      : null;
  const composerPlaceholder = liveQuestionActive
    ? liveQuestion.externalTextKind === "note"
      ? t("Additional note (optional)")
      : t("Type your answer")
    : worktreeRemoved && !(hasProject && onWorktreeChange)
      ? t("Select a branch or worktree to continue…")
      : selectedChoice
        ? t("Additional note (optional)")
        : inlineChoices && activeChoiceValue === COMPOSER_CHOICE_OTHER
          ? t("Type your answer")
          : inboxCard
            ? t("Add a note, or send to start…")
            : noteCard
              ? t("Add a message, or send…")
              : handoffCard
                ? t("Add context, or send to continue…")
                : (placeholder ?? t("Message"));
  // No token can be styled without one of these introducers. Plain drafts use
  // the native text once, avoiding a second full wrapping layout in the overlay.
  const plainText = useDraftValue(
    draftText,
    (text) =>
      !mayHaveComposerMarkdown(text) &&
      !/[/@$]/.test(text) &&
      !((attachments.length || citations.length) && text.includes("[")),
  );
  const plainDraft = !leadingModeName && plainText;
  const showClearText =
    (!draftEmpty || attachments.length > 0) && !shell && !disabled && !parentClosed;
  useLayoutEffect(() => {
    // The indent can rewrap the first line after the input already resized.
    if (ref.current) resizeComposer(ref.current);
  }, [modeIndent]);
  useLayoutEffect(() => {
    // Reading mode swaps the field's minimum rows and height ceiling in place;
    // measure the same textarea again, keeping its value, caret and history.
    const el = ref.current;
    if (el) resizeComposer(el);
    if (!reading) return;
    // The compact ceiling follows the window height.
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (ref.current?.isConnected) resizeComposer(ref.current);
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
  }, [reading, expanded]);
  const {
    mentionIndex,
    rankedFiles,
    fileRankingPending,
    scope: mentionScope,
    scopeLoading: mentionScopeLoading,
    filesFailed,
    filesIndexNotice,
    retryFiles,
    workItemsLoading,
    workItemsScoped,
    workItemsAvailable,
    workItemsFailure,
    mailScoped,
    mailAvailable,
    mailLoading,
    mailFailed,
    retryMail,
    serversScoped,
    serversAvailable,
    serversLoading,
    serversFailed,
    retryServers,
  } = useComposerMentionSources({
    executionCwd,
    projectCwd: cwd,
    indexFiles: indexMentionFiles,
    remote,
    runsHere,
    notesEnabled,
    mentionOpen,
    mentionQuery: mention?.query ?? "",
  });
  const mentionIndexRef = useRef<MentionIndex>(mentionIndex);
  useLayoutEffect(() => {
    mentionIndexRef.current = mentionIndex;
  }, [mentionIndex]);
  const skillActive =
    skillSelection.query === (slash?.query ?? "") && skillSelection.cwd === cwd
      ? Math.max(0, Math.min(skillSelection.index, rankedSkills.length - 1))
      : 0;
  const mentionActive =
    mentionSelection.query === (mention?.query ?? "") && mentionSelection.cwd === cwd
      ? Math.max(0, Math.min(mentionSelection.index, rankedFiles.length - 1))
      : 0;
  /** Only the textarea's own text is state; files and cards are read at render. */
  const syncHasText = useCallback((text: string) => setHasText(text.trim().length > 0), []);
  const hasValue =
    hasText ||
    liveCitations(citations).length > 0 ||
    attachments.length > 0 ||
    !!selectedChoice ||
    !!inboxCard ||
    !!noteCard ||
    !!handoffCard;
  // A leading mode command in the text shows the same pill as picking the mode.
  const operatorActive =
    operatorAvailable && (operatorSelected || leadingModeName === OPERATOR_COMMAND.name);
  const orchestrationActive =
    orchestratorAvailable &&
    (orchestrationSelected || leadingModeName === ORCHESTRATOR_COMMAND.name);
  const draftActive = draftSelected || leadingModeName === DRAFT_COMMAND.name;
  // A command can run here without the destination, and saving a draft keeps its own checks.
  const commandDraft = useDraftValue(draftText, (text) => text.trimStart().startsWith("/"));
  const refusedReason =
    sendHeldReason ?? (draftActive || commandDraft ? undefined : sendRefusedReason);
  const waitsQuietly = sendWaiting && !sendHeldReason;
  const [sendTriedWhileWaiting, setSendTriedWhileWaiting] = useState(false);
  if (sendTriedWhileWaiting && !waitsQuietly) setSendTriedWhileWaiting(false);
  // Remote draft saving can also create a Host session, so it needs the same bridge.
  const workspaceActionBlocked =
    remoteWorkspaceCreationBlocked || (!draftActive && workspaceSendBlocked);
  const planActive = planSelected || leadingModeName === PLAN_COMMAND.name;
  /** Turning a mode off also drops its leading command from the text. */
  const clearLeadingMode = (name: string) => {
    if (!canMutateDraft()) return;
    const el = ref.current;
    if (!el || leadingModeCommand(el.value, skillNames)?.name !== name) return;
    const next = el.value.replace(/^\/[a-z]+\s?/, "");
    el.value = next;
    resizeComposer(el);
    el.setSelectionRange(0, 0);
    setDraft(next);
    publishDraft(next);
    syncHasText(next);
  };

  const resetMcpCatalog = mcpCatalog.reset;
  const openMcpPicker = useCallback(() => {
    resetMcpCatalog();
    setMcpPickerOpen(true);
  }, [resetMcpCatalog]);

  useEffect(() => {
    if (sessionId) mountedClosure.publishCache(() => setComposerMcpTags(sessionId, selectedMcp));
  }, [sessionId, selectedMcp]);

  useComposerAttachmentLifecycle({
    sessionId,
    harness,
    attachments,
    attachmentsRef,
    borrowedAttachmentIdsRef,
    pasteGenerationRef,
    mountedClosure,
    setPasteError,
  });

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- insertIntoDraft's useCallback depends on it; as a plain function the compiler can no longer preserve Composer's manual memoization and skips the component
  const recordAttachmentEdit = useCallback(
    (
      field: HTMLTextAreaElement,
      before: ComposerDraftVersion,
      after: ComposerDraftVersion,
      borrowedOverride?: ReadonlySet<string>,
    ) => {
      const borrowed = borrowedOverride ?? borrowedAttachmentIdsRef.current;
      // A failed persistence attempt invalidates active reads, while this draft still owns its edits.
      const generation = pasteGenerationRef.current - pasteFailuresRef.current;
      const entry = { generation, before, after, borrowed, native: false, inline: inlineActive };
      attachmentCutHistory.current = [
        entry,
        ...attachmentCutHistory.current.filter((item) => item.generation === generation),
      ].slice(0, 12);
      userEditBeforeRef.current = null;
      if (before.text !== after.text)
        entry.native = applyUndoableTextareaEdit(
          field,
          after.text,
          after.start,
          applyingAttachmentCut,
        );
    },
    [inlineActive],
  );

  /** Text goes to the place of its paste, else to the focused caret, else to the end. */
  const insertIntoDraft = useCallback(
    (insertion: string, previous?: Attachment[], at?: PastePoint) => {
      if (!canMutateDraft()) return;
      const el = ref.current;
      if (!insertion) return;
      if (!el) {
        if (attachmentApplyDepth.current > 0) {
          const edit = insertAtSelection(draftTextRef.current, null, insertion);
          setDraft(edit.text);
          publishDraft(edit.text);
        }
        return;
      }
      const focused = composerInputFocused(el);
      const landed =
        at &&
        pastePoints.land(
          at,
          el.value,
          { start: el.selectionStart, end: el.selectionEnd },
          (range) => insertAtSelection(el.value, range, insertion, true),
        );
      const start = landed?.range.start ?? (focused ? el.selectionStart : el.value.length);
      const end = landed?.range.end ?? (focused ? el.selectionEnd : start);
      const edit = landed ?? insertAtSelection(el.value, { start, end }, insertion, true);
      const spaceEnd = landed?.insertedEnd ?? edit.caret;
      autoSpaceRef.current =
        edit.text[spaceEnd - 1] === " " ? { text: edit.text, caret: spaceEnd } : null;
      if (previous) {
        recordAttachmentEdit(
          el,
          { text: el.value, attachments: previous, start, end },
          {
            text: edit.text,
            attachments: attachmentsRef.current,
            start: edit.caret,
            end: edit.caret,
          },
        );
      } else applyUndoableTextareaEdit(el, edit.text, edit.caret, applyingAttachmentCut);
    },
    [canMutateDraft, pastePoints, publishDraft, recordAttachmentEdit],
  );

  const addAttachments = useCallback(
    (
      incoming: Attachment[],
      notice?: string | null,
      insertCopiedText?: (attachments: Attachment[]) => boolean,
      /** Set for a paste, which can finish long after the owner has moved on. */
      paste?: { at?: PastePoint },
    ) => {
      if (!canMutateDraft()) return;
      if (!harnessSupportsAttachments(harness)) return;
      if (incoming.length === 0) {
        // Nothing to add, but the files a read left out are still said.
        if (notice) setPasteError(notice);
        return;
      }
      const previous = attachmentsRef.current;
      const next = mergeAttachments(previous, incoming);
      attachmentsRef.current = next;
      setAttachments(next);
      const said = [releaseOverLimit(previous, next, incoming), notice].filter(Boolean).join(" ");
      draftRevisionRef.current += 1;
      // Skipped duplicates are not in `next`, so they get no token either.
      if (!insertCopiedText?.(next))
        insertIntoDraft(
          tokensForIncoming(previous, next.slice(previous.length)),
          previous,
          paste?.at,
        );
      syncHasText(ref.current?.value ?? "");
      // Said after the token insertion: that edit's input event clears the notice line.
      // Files the full draft left out, and blobs a read skipped, are said, not silently dropped.
      setPasteError(said || null);
      const el = ref.current;
      if (el && !(paste && typingOutsideComposer(el))) el.focus();
    },
    [canMutateDraft, harness, insertIntoDraft, syncHasText],
  );

  useComposerRegistrations({
    cwd,
    sessionId,
    disabled,
    attachmentsSupported,
    inputRef: ref,
    attachmentsRef,
    citationsRef,
    draftRevisionRef,
    canMutateDraft,
    addAttachments,
    setAttachments,
    replaceCitations,
    setPasteError,
    syncHasText,
  });

  const insertAttachmentToken = useCallback(
    (id: string) => {
      if (!canMutateDraft()) return;
      const index = attachmentsRef.current.findIndex((file) => file.id === id);
      if (index < 0) return;
      draftRevisionRef.current += 1;
      insertIntoDraft(attachmentDraftTokens(attachmentsRef.current)[index]);
      ref.current?.focus();
    },
    [canMutateDraft, insertIntoDraft],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      if (!canMutateDraft()) return;
      const previous = attachmentsRef.current;
      const removed = previous.find((file) => file.id === id);
      if (removed && !borrowedAttachmentIdsRef.current.delete(removed.id)) {
        revokeAttachment(removed);
      }
      const next = previous.filter((file) => file.id !== id);
      attachmentsRef.current = next;
      draftRevisionRef.current += 1;
      setAttachments(next);
      setPasteError(null);
      // The text loses the removed token and the rest renumber with the chips.
      const el = ref.current;
      if (el) {
        const text = removeAttachmentFromText(
          el.value,
          previous,
          previous.findIndex((file) => file.id === id),
        );
        if (text !== el.value) {
          // Renumbering ahead of the caret shifts it by the same amount.
          const caret = removeAttachmentFromText(
            el.value.slice(0, el.selectionStart ?? el.value.length),
            previous,
            previous.findIndex((file) => file.id === id),
          ).length;
          applyTextareaEdit(el, text, caret);
        }
      }
      syncHasText(ref.current?.value ?? "");
      ref.current?.focus();
    },
    [canMutateDraft, syncHasText],
  );
  // IPC listener registration is asynchronous; changing providers must not
  // detach it or leave it reading obsolete capabilities and callbacks.
  const attachmentSink = useAttachmentSink({ attachmentsSupported, remote, addAttachments });
  const {
    rememberAttachmentRead,
    readDroppedAttachments,
    reading: readingAttachments,
  } = useComposerAttachmentReads({
    attachmentsRef,
    parentInputRef,
    mountedClosure,
    sinkRef: attachmentSink,
    attachmentApplyDepth,
    pasteGenerationRef,
    pasteFailuresRef,
    pasteFlightRef,
    setPasteError,
  });

  // Only native edits remove attachments; programmatic draft replacement does not.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const removeSelectionPolicy = installAttachmentSelectionPolicy(
      el,
      () => attachmentsRef.current,
    );
    const onBeforeInput = (event: InputEvent) => {
      userEditBeforeRef.current = el.value;
      const back = event.inputType === "deleteContentBackward";
      if (
        event.defaultPrevented ||
        event.isComposing ||
        (!back && event.inputType !== "deleteContentForward") ||
        el.selectionStart !== el.selectionEnd
      ) {
        return;
      }
      const direction = back ? "back" : "forward";
      const mentionEdit =
        event.cancelable && canMutateDraft()
          ? deleteScopedMentionAtCaret(
              el.value,
              el.selectionStart,
              direction,
              mentionRef.current !== null,
            )
          : null;
      if (mentionEdit) {
        event.preventDefault();
        applyMentionDeletion(el, mentionEdit);
        return;
      }
      const edit = deleteTokenAtCaret(
        el.value,
        el.selectionStart,
        direction,
        attachmentsRef.current,
        chatCitationTokens(citationsRef.current.length),
        skillInvocationTokens(el.value).filter((token) => skillNames.has(token.name)),
      );
      if (!edit) return;
      event.preventDefault();
      applyTextareaEdit(el, edit.text, edit.caret);
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => {
      removeSelectionPolicy();
      el.removeEventListener("beforeinput", onBeforeInput);
    };
  }, [canMutateDraft, skillNames]);

  // An accepted external draft takes the same projection path as a native edit:
  // the textarea stays the authority and writes first, then the draft text,
  // Send/placeholder state and token menus follow it. Echoes of the current
  // text only refresh the ref, and nothing is written during an IME composition.
  const applyExternalDraft = (el: HTMLTextAreaElement, serialized: string) => {
    const { text: rawText, citations: incomingCitations } = extractChatCitations(serialized);
    const text = expandAttachmentDraftTokens(rawText, attachmentsRef.current);
    replaceCitations(incomingCitations);
    const replaced = el.value !== text;
    if (replaced) {
      mountedClosure.changed();
      draftRevisionRef.current += 1;
      el.value = text;
    }
    draftTextRef.current = text;
    if (!positionedInitialDraft.current) {
      const end = el.value.length;
      el.setSelectionRange(end, end);
      positionedInitialDraft.current = true;
    }
    resizeComposer(el);
    if (!replaced) return;
    setDraft(text);
    syncHasText(text);
    setSlash(null);
    setMention(null);
  };
  const applyExternalDraftRef = useRef(applyExternalDraft);
  useLayoutEffect(() => {
    applyExternalDraftRef.current = applyExternalDraft;
  });
  const composingRef = useRef(false);
  useEffect(
    () =>
      sessionId
        ? registerVoiceDraftReader(sessionId, () => ({
            text: ref.current?.value ?? draftTextRef.current,
            attachments: attachmentsRef.current,
            composing: composingRef.current,
            attachmentsPending: !!pasteFlightRef.current,
          }))
        : undefined,
    [sessionId],
  );
  const deferredExternalDraftRef = useRef<DeferredExternalDraft | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let settle: number | undefined;
    let valueAtStart = "";
    const start = () => {
      composingRef.current = true;
      valueAtStart = el.value;
    };
    const end = () => {
      composingRef.current = false;
      // Text the user just composed wins: a draft that arrived during that
      // composition is refused rather than written over it.
      if (el.value !== valueAtStart) deferredExternalDraftRef.current = null;
      if (!deferredExternalDraftRef.current) return;
      // Some engines dispatch the final input event after compositionend. Let
      // it update the revision first so a deferred draft never overwrites it.
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        if (composingRef.current) return;
        const text = deferredExternalDraftToApply({
          deferred: deferredExternalDraftRef.current,
          revision: draftRevisionRef.current,
          domValue: el.value,
        });
        deferredExternalDraftRef.current = null;
        if (text !== null) {
          if (liveQuestionActiveRef.current) {
            stashedDraftBeforeQuestionRef.current = { text, active: true };
          } else {
            applyExternalDraftRef.current(el, text);
          }
        }
      }, 0);
    };
    el.addEventListener("compositionstart", start);
    el.addEventListener("compositionend", end);
    return () => {
      window.clearTimeout(settle);
      el.removeEventListener("compositionstart", start);
      el.removeEventListener("compositionend", end);
    };
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || !initialDraft) return;
    if (liveQuestionActiveRef.current) {
      stashedDraftBeforeQuestionRef.current = { text: initialDraft, active: true };
      return;
    }
    const action = externalDraftAction({
      external: initialDraft,
      domValue: el.value,
      composing: composingRef.current,
    });
    if (action === "defer") {
      deferredExternalDraftRef.current = {
        text: initialDraft,
        revision: draftRevisionRef.current,
      };
      return;
    }
    deferredExternalDraftRef.current = null;
    applyExternalDraft(el, initialDraft);
  }, [initialDraft]);

  // Drafts changed while hidden could not be measured. Inbox panes are portaled
  // into place by a parent effect that runs after this one, so the first pass
  // can still find no layout box; retry once the move has landed.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    if (resizeComposer(el)) return;
    const frame = requestAnimationFrame(() => {
      if (ref.current === el) resizeComposer(el);
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled]);

  // Typed text is saved by ComposerDraftPaint; this saves the mounted draft and quote changes.
  useEffect(() => {
    publishDraft(draftText.get());
  }, [draftText, citations, publishDraft]);
  useEffect(() => {
    if (draftResetToken == null || draftResetTokenRef.current === draftResetToken) {
      return;
    }
    draftResetTokenRef.current = draftResetToken;
    mountedClosure.changed();
    draftDiscardsRef.current += 1;
    pasteGenerationRef.current += 1;
    draftRevisionRef.current += 1;
    // This reset was accepted externally. Preserve it and invalidate the closed
    // observation instead of silently dropping it through the user edit gate.
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    replaceCitations([]);
    setDraft("");
    publishDraft("");
    draftModeRef.current = false;
    setDraftSelectedState(false);
    setPlanSelected(false);
    setOrchestrationSelected(false);
    setSessionFolderSelected(false);
    setSessionFolderOpen(false);
    setMcpPickerOpen(false);
    selectedMcpRef.current = [];
    setSelectedMcpState([]);
    setModeOpen(false);
    setSlash(null);
    setMention(null);
    syncHasText("");
  }, [draftResetToken, clearComposer, syncHasText]);

  const syncHighlightScroll = useCallback((el: HTMLTextAreaElement) => {
    const highlight = highlightRef.current;
    if (!highlight) return;
    highlight.scrollTop = el.scrollTop;
    highlight.scrollLeft = el.scrollLeft;
  }, []);

  /**
   * `skipUnchanged` is for events that trail an input (select, keyup): the
   * input already parsed this text and caret, so they parse only when the
   * caret or the skill list moved. Input and click always parse.
   */
  const syncTokensFromTextarea = (el: HTMLTextAreaElement, skipUnchanged = false) => {
    // A recalled "/plan" must not pop the menu over the next Up press.
    if (historyRef.current?.text === el.value) return;
    const { selectionStart, selectionEnd } = el;
    const cursor = selectionStart === selectionEnd ? selectionStart : null;
    const snapshot = { value: el.value, cursor, context: [dollarSkills, harness] };
    if (skipUnchanged && tokenSyncUnchanged(tokenSyncRef.current, snapshot)) return;
    tokenSyncRef.current = snapshot;
    if (cursor === null) {
      setSlash(null);
      setMention(null);
      return;
    }
    const token = slashTokenAt(el.value, cursor, hasNativeCommands(harness));
    // `$name` opens only while some Codex skill matches, so `$HOME` stays text.
    const dollar = token ? null : dollarTokenAt(el.value, cursor);
    setSlash(
      keepEqualToken(
        token ?? (dollar && rankSkills(dollarSkills, dollar.query, 1).length > 0 ? dollar : null),
      ),
    );
    setMention(keepEqualToken(token ? null : mentionTokenAt(el.value, cursor)));
  };

  const openSessionFolderPicker = useCallback(() => {
    if (!canUseSessionFolders) return;
    setSessionFolders(loadSessionFolders(cwd));
    setSessionFolderOpen(true);
  }, [canUseSessionFolders, cwd]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reflect changes made from another device while the picker is open.
  useEffect(() => {
    if (!sessionFolderOpen) return;
    return subscribeSessionFolders(cwd, () => setSessionFolders(loadSessionFolders(cwd)));
  }, [cwd, sessionFolderOpen]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !quoteRequest) return;

    // The caret survives blur; a never-placed caret (0 in a non-empty draft) means the end.
    const at = el.selectionStart || el.value.length;
    const result = consumeQuoteRequest(
      withChatCitations(el.value, citationsRef.current),
      consumedQuoteId.current,
      quoteRequest,
      { start: at, end: el.selectionStart ? el.selectionEnd : at },
    );
    consumedQuoteId.current = result.consumedId;
    if (result.changed) {
      draftRevisionRef.current += 1;
      const incoming = extractChatCitations(result.draft);
      // Serialized above with its dropped comments, so every number still holds.
      const dropped = new Map(citationsRef.current.map((item) => [item.id, item.dropped]));
      replaceCitations(
        incoming.citations.map((item) =>
          dropped.get(item.id) ? { ...item, dropped: true as const } : item,
        ),
      );
      el.value = incoming.text;
      resizeComposer(el);
      setDraft(incoming.text);
      syncHasText(incoming.text);
      setSlash(null);
      setMention(null);
      const caret = result.caret ?? incoming.text.length;
      el.setSelectionRange(caret, caret);
      el.focus();
    } else if (result.focus) {
      el.focus();
    }
    onQuoteRequestConsumed?.(quoteRequest.id);
  }, [onQuoteRequestConsumed, quoteRequest, syncHasText]);

  // `/btw ` opens the side conversation as soon as it is typed, carrying any
  // text after it over as the unsent side question.
  const enterBtwFromPrefix = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!canMutateDraft()) return false;
      if (!onBtwCommand || inboxCard || noteCard || handoffCard) return false;
      if (attachmentsRef.current.length > 0 || liveCitations(citationsRef.current).length > 0)
        return false;
      const rest = consumeBtwPrefix(el.value);
      if (rest == null || onBtwCommand(rest, { draft: true }) === false) {
        return false;
      }
      el.value = "";
      resizeComposer(el);
      draftRevisionRef.current += 1;
      setDraft("");
      publishDraft("");
      syncHasText("");
      setSlash(null);
      setMention(null);
      return true;
    },
    [canMutateDraft, handoffCard, inboxCard, noteCard, onBtwCommand, publishDraft, syncHasText],
  );

  const pickSkill = useCallback(
    (skill: Skill) => {
      if (!canMutateDraft()) return;
      const el = ref.current;
      const token = slashRef.current;
      if (!el || !token) {
        setSlash(null);
        return;
      }
      if (skill.kind === "builtin" && skill.name === MCP_COMMAND.name) {
        const next = `${el.value.slice(0, token.start)}${el.value.slice(token.end).replace(/^\s/, "")}`;
        el.value = next;
        resizeComposer(el);
        mcpInsertAt.current = token.start;
        el.setSelectionRange(token.start, token.start);
        setDraft(next);
        publishDraft(next);
        syncHasText(next);
        setSlash(null);
        openMcpPicker();
        return;
      }
      const sessionFolderCommand =
        canUseSessionFolders &&
        skill.kind === "builtin" &&
        skill.name === SESSION_FOLDER_COMMAND.name;
      if (sessionFolderCommand) {
        const next = replaceSlashToken(el.value, token, SESSION_FOLDER_COMMAND.invocation);
        el.value = next;
        resizeComposer(el);
        let cursor = token.start + SESSION_FOLDER_COMMAND.invocation.length + 1;
        if (next[cursor] === " ") cursor += 1;
        el.setSelectionRange(cursor, cursor);
        setDraft(next);
        syncHasText(next);
        setSlash(null);
        openSessionFolderPicker();
        return;
      }
      const resumeCommand =
        skill.kind === "builtin" && skill.name === RESUME_COMMAND.name && !!onResumeProviderSession;
      if (resumeCommand) {
        // Picking a conversation loads a transcript; it is not a prompt, so the
        // command leaves no text behind in the composer.
        const cleared = `${el.value.slice(0, token.start)}${el.value
          .slice(token.end)
          .replace(/^\s/, "")}`;
        el.value = cleared;
        resizeComposer(el);
        el.setSelectionRange(token.start, token.start);
        setDraft(cleared);
        publishDraft(cleared);
        syncHasText(cleared);
        setSlash(null);
        onResumeProviderSession();
        return;
      }
      if (isSkillGroupPickerItem(skill)) {
        const original = el.value;
        void skillGroupInsertion(
          skill.groupId,
          { harness, cwd: executionCwd, sessionId },
          token.trigger ?? "/",
        )
          .then((body) => {
            if (
              !body ||
              !canMutateDraft() ||
              ref.current !== el ||
              el.value !== original ||
              slashRef.current !== token
            )
              return;
            const spacer = el.value.slice(token.end).startsWith(" ") ? "" : " ";
            const edit = insertTemplateBody(el.value, token.start, token.end, body + spacer);
            applyTextareaEdit(el, edit.text, edit.caret + (spacer ? 0 : 1));
            setSlash(null);
            el.focus();
          })
          .catch(() => setPasteError(t("Could not insert skill group")));
        return;
      }
      if (skill.kind === "template") {
        // Goes through the same input path as typing, so the draft, the
        // attachment tokens and the highlight all follow.
        const edit = insertTemplateBody(el.value, token.start, token.end, skill.body);
        applyTextareaEdit(el, edit.text, edit.caret);
        setSlash(null);
        el.focus();
        return;
      }
      if (skill.kind === "builtin" && skill.name === CREW_COMMAND.name) {
        // The command needs a crew: the input event opens the menu again with the saved ones.
        const command = `/${CREW_COMMAND.invocation}:`;
        applyTextareaEdit(
          el,
          `${el.value.slice(0, token.start)}${command}${el.value.slice(token.end)}`,
          token.start + command.length,
        );
        el.focus();
        return;
      }
      const next = replaceSlashToken(el.value, token, skill.invocation);
      el.value = next;
      resizeComposer(el);
      let cursor = token.start + skill.invocation.length + 1;
      if (next[cursor] === " ") cursor += 1;
      el.setSelectionRange(cursor, cursor);
      if (liveQuestionRef.current.active) {
        liveQuestionRef.current.applyExternalText(next);
      }
      setDraft(next);
      syncHasText(next);
      setSlash(null);
      if (skill.kind === "builtin" && skill.name === BTW_COMMAND.name) {
        enterBtwFromPrefix(el);
      }
      el.focus();
    },
    [
      canMutateDraft,
      enterBtwFromPrefix,
      executionCwd,
      harness,
      sessionId,
      t,
      publishDraft,
      canUseSessionFolders,
      openMcpPicker,
      onResumeProviderSession,
      openSessionFolderPicker,
      syncHasText,
    ],
  );

  const pickMention = useCallback(
    (file: ProjectFile) => {
      if (!canMutateDraft()) return;
      const el = ref.current;
      const token = mentionRef.current;
      if (!el || !token) {
        setMention(null);
        return;
      }
      const workItem = workItemMentionOf(file);
      const mail = mailMentionOf(file);
      const server = serverMentionOf(file);
      const scopeHint = composerMentionScopeHintOf(file);
      const crew = crewMentionOf(file);
      const hint = Boolean(
        scopeHint || workItem?.kind === "hint" || mail?.kind === "hint" || server?.hint,
      );
      if (workItem?.kind === "item") rememberWorkItemMention(workItem.item);
      if (mail?.kind === "item") rememberMailMentionTitle(mail.token, mail.title);
      const label =
        workItem?.token ??
        (mail ? mailMentionInsertLabel(mail) : undefined) ??
        server?.token ??
        scopeHint ??
        (crew ? `${CREWS_MENTION_SCOPE}${crew.token}` : undefined) ??
        (isNoteMentionPath(file.path)
          ? scopedNoteMentionLabel(file.relative)
          : pickedMentionLabel(file, mentionIndexRef.current));
      const next = replaceMentionToken(el.value, token, label, !hint);
      el.value = next;
      resizeComposer(el);
      let cursor = token.start + label.length + 1;
      if (!hint && next[cursor] === " ") cursor += 1;
      el.setSelectionRange(cursor, cursor);
      if (liveQuestionRef.current.active) {
        liveQuestionRef.current.applyExternalText(next);
      }
      setDraft(next);
      syncHasText(next);
      setMention(
        hint ? { start: token.start, end: token.start + label.length + 1, query: label } : null,
      );
      el.focus();
    },
    [canMutateDraft, syncHasText],
  );

  const pickPendingMention = usePendingMentionPick(
    executionCwd,
    sessionId,
    mentionOpen ? mention : null,
    fileRankingPending,
    rankedFiles[mentionActive],
    pickMention,
  );
  const lastFocusToken = useRef(focusToken);
  const questionShown = questionOpen || liveQuestionActive;
  // Reason: focus moves once when the composer may take it, and again when the question goes.
  useEffect(() => {
    const requested = lastFocusToken.current !== focusToken;
    lastFocusToken.current = focusToken;
    if (!focused || disabled) return;

    const composer = ref.current?.closest("[data-composer]");
    const activeComposer = document.activeElement?.closest("[data-composer]");
    const activeComposerHidden = activeComposer?.closest('[aria-hidden="true"], [inert]');
    // Inactive workspace tabs stay mounted, so focus can still be sitting in
    // their composer when a new session becomes active. Only preserve focus
    // for another composer that is still visible (for example, a split pane).
    if (!requested && activeComposer && activeComposer !== composer && !activeComposerHidden)
      return;

    // An open question keeps the keys, in the transcript or in this composer.
    if (questionShown) return;
    if (composer?.querySelector(COMPOSER_PICKER_SELECTOR)) return;
    // Model/access/branch/settings/file pickers render through a portal into
    // document.body (see Popover.tsx), so they never appear under this
    // composer's own DOM subtree — check the whole document for those.
    if (
      document.querySelector(
        "[data-model-picker], [data-access-picker], [data-model-settings], [data-file-picker], [data-branch-picker]",
      )
    )
      return;
    ref.current?.focus();
  }, [disabled, focused, questionShown, busy, focusToken]);

  useComposerFileDrop({
    enabled,
    paneDrop,
    disabled: liveQuestionActive ? liveQuestion.held : disabled,
    attachmentsSupported: liveQuestionActive ? liveQuestion.canAttach : attachmentsSupported,
    boxRef,
    sinkRef: attachmentSink,
    attachmentsRef: liveQuestionActive ? liveQuestionFilesRef : attachmentsRef,
    persistBlobs: !liveQuestionActive,
    readDroppedAttachments: liveQuestionActive
      ? liveQuestion.readAttachments
      : readDroppedAttachments,
    setPasteError: liveQuestionActive ? liveQuestion.setAttachmentNotice : setPasteError,
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- preserves the owner's chat draft while a live question uses the composer textarea, and syncs active question text into the DOM field.
  useLayoutEffect(() => {
    const el = ref.current;
    if (liveQuestionActive) {
      if (!stashedDraftBeforeQuestionRef.current.active) {
        stashedDraftBeforeQuestionRef.current = {
          text: el?.value ?? draftTextRef.current,
          active: true,
        };
      }
      const targetText = liveQuestion.externalTextValue;
      if (el && el.value !== targetText) {
        el.value = targetText;
        inputResize.schedule(el);
      }
      draftTextRef.current = targetText;
      setDraft(targetText);
      syncHasText(targetText);
      return;
    }
    if (stashedDraftBeforeQuestionRef.current.active) {
      const restored = stashedDraftBeforeQuestionRef.current.text;
      stashedDraftBeforeQuestionRef.current = { text: "", active: false };
      if (el && el.value !== restored) {
        el.value = restored;
        inputResize.schedule(el);
      }
      draftTextRef.current = restored;
      setDraft(restored);
      syncHasText(restored);
    }
  }, [
    liveQuestionActive,
    liveQuestion.draftKey,
    liveQuestion.index,
    liveQuestion.externalTextKind,
    liveQuestion.externalTextValue,
    inputResize,
    setDraft,
    syncHasText,
  ]);
  useEffect(() => {
    // Reads begun before files became unsupported must not land on this draft.
    if (!attachmentsSupported) pasteGenerationRef.current += 1;
  }, [attachmentsSupported]);
  const restoreDraft = useCallback(
    (
      serialized: string,
      nextAttachments: Attachment[],
      borrowedIds?: ReadonlySet<string>,
      focusField = true,
    ) => {
      const { text, citations: restoredCitations } = extractChatCitations(serialized);
      replaceCitations(restoredCitations);
      const restoredBorrowedIds = borrowedIds ?? borrowedAttachmentIdsRef.current;
      setDraft(text);
      publishDraft(text);
      if (ref.current) {
        ref.current.value = text;
        ref.current.style.height = "auto";
        ref.current.style.height = `${Math.min(ref.current.scrollHeight, composerMaxHeight(ref.current))}px`;
      }

      const nextIds = new Set(nextAttachments.map((file) => file.id));
      releaseAttachments(attachmentsRef.current, borrowedAttachmentIdsRef.current, nextIds);
      borrowedAttachmentIdsRef.current = new Set(
        nextAttachments.filter((file) => restoredBorrowedIds.has(file.id)).map((file) => file.id),
      );
      attachmentsRef.current = nextAttachments;
      setAttachments(nextAttachments);
      syncHasText(text);
      if (focusField) ref.current?.focus();
    },
    [publishDraft, syncHasText],
  );

  const editingQueuedMessage = editingQueuedId
    ? queuedMessages?.find((message) => message.id === editingQueuedId)
    : undefined;
  const stashedDraftBeforeQueuedEditRef = useRef<{
    text: string;
    attachments: Attachment[];
    borrowedIds: ReadonlySet<string>;
    resendEdited: boolean;
  } | null>(null);
  const editingQueuedIdRef = useRef(editingQueuedId);
  const onQueuedMessageEditingChangeRef = useRef(onQueuedMessageEditingChange);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep unmount cleanup refs aligned with latest queued edit state and callback.
  useLayoutEffect(() => {
    editingQueuedIdRef.current = editingQueuedId;
    onQueuedMessageEditingChangeRef.current = onQueuedMessageEditingChange;
  }, [editingQueuedId, onQueuedMessageEditingChange]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release the session-level queued edit lock if the composer unmounts mid-edit.
  useEffect(() => {
    return () => {
      if (editingQueuedIdRef.current) onQueuedMessageEditingChangeRef.current?.();
    };
  }, []);

  useComposerIntake({
    sessionId: parentSessionId === undefined ? sessionId : undefined,
    field: ref,
    occupied: () =>
      !canMutateDraft() ||
      disabled ||
      liveQuestionActive ||
      resendEdited ||
      !!editingQueuedId ||
      composingRef.current ||
      !!deferredExternalDraftRef.current ||
      // A waiting Send reads the field when it goes out, and a paste lands in it.
      !!submitLockRef.current ||
      !!pasteFlightRef.current ||
      attachmentsRef.current.length > 0 ||
      liveCitations(citationsRef.current).length > 0 ||
      !!(inboxCard || noteCard || handoffCard) ||
      selectedMcpRef.current.length > 0 ||
      draftModeRef.current ||
      planSelected ||
      operatorPicked ||
      orchestratorPicked ||
      sessionFolderSelected ||
      sessionFolderOpen ||
      sessionFolderPending ||
      mcpPickerOpen,
    restore: (text) => {
      draftRevisionRef.current += 1;
      restoreDraft(text, [], undefined, false);
    },
  });

  const restoreStashedDraftAfterQueuedEdit = () => {
    const stashed = stashedDraftBeforeQueuedEditRef.current;
    stashedDraftBeforeQueuedEditRef.current = null;
    draftRevisionRef.current += 1;
    pasteGenerationRef.current += 1;
    setModeOpen(false);
    setSlash(null);
    setMention(null);
    setMcpPickerOpen(false);
    if (stashed && (stashed.text || stashed.attachments.length > 0 || stashed.resendEdited)) {
      restoreDraft(stashed.text, stashed.attachments, stashed.borrowedIds, true);
      setResendEdited(stashed.resendEdited);
      return;
    }
    draftDiscardsRef.current += 1;
    clearComposer();
    const previous = attachmentsRef.current;
    releaseAttachments(previous, borrowedAttachmentIdsRef.current);
    borrowedAttachmentIdsRef.current = new Set();
    attachmentsRef.current = [];
    setAttachments([]);
    setResendEdited(false);
    syncHasText("");
    ref.current?.focus();
  };

  const restoreDraftForRemovedQueuedMessage = useEffectEvent(restoreStashedDraftAfterQueuedEdit);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Exit queued-message edit mode and release session lock when the edited row leaves the external queue.
  useEffect(() => {
    if (!editingQueuedId || editingQueuedMessage) return;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- Leave edit mode once the edited row leaves the queue.
    setEditingQueuedId(undefined);
    onQueuedMessageEditingChangeRef.current?.();
    restoreDraftForRemovedQueuedMessage();
  }, [editingQueuedId, editingQueuedMessage]);

  const startQueuedEdit = (message: QueuedMessage) => {
    if (!canMutateDraft()) return;
    if (!editingQueuedId) {
      stashedDraftBeforeQueuedEditRef.current = {
        text: serializeCitationDraft(
          ref.current?.value ?? draftTextRef.current,
          citationsRef.current,
        ),
        attachments: attachmentsRef.current,
        borrowedIds: new Set(borrowedAttachmentIdsRef.current),
        resendEdited,
      };
    }
    const draft = queuedEditDraft(message);
    const stashedAttachments = stashedDraftBeforeQueuedEditRef.current?.attachments ?? [];
    const borrowed = new Set([
      ...draft.attachments.map((file) => file.id),
      ...stashedAttachments.map((file) => file.id),
    ]);
    draftRevisionRef.current += 1;
    pasteGenerationRef.current += 1;
    restoreDraft(draft.text, draft.attachments, borrowed, true);
    ref.current?.setSelectionRange(draft.text.length, draft.text.length);
    if (resendEdited) setResendEdited(false);
    setPasteError(null);
    setEditingQueuedId(message.id);
    onQueuedMessageEditingChange?.(message.id);
  };

  const cancelQueuedEdit = () => {
    if (!editingQueuedId) return;
    setEditingQueuedId(undefined);
    onQueuedMessageEditingChange?.();
    setPasteError(null);
    restoreStashedDraftAfterQueuedEdit();
  };

  const saveQueuedEdit = () => {
    if (!editingQueuedMessage || !onEditQueuedMessage || !canMutateDraft()) return;
    if (pasteFlightRef.current) return;
    const rawText = serializeCitationDraft(
      ref.current?.value ?? draftTextRef.current,
      citationsRef.current,
    );
    const currentAttachments = attachmentsRef.current;
    const updated = applyQueuedEdit(editingQueuedMessage, {
      text: rawText,
      attachments: currentAttachments,
    });
    if (!updated.text.trim() && updated.attachments.length === 0) return;
    const result = onEditQueuedMessage(editingQueuedMessage.id, updated.text, updated.attachments);
    if (result === false) {
      setPasteError(t("Could not save changes."));
      return;
    }
    for (const file of updated.attachments) borrowedAttachmentIdsRef.current.add(file.id);
    setEditingQueuedId(undefined);
    onQueuedMessageEditingChange?.();
    setPasteError(null);
    restoreStashedDraftAfterQueuedEdit();
  };

  const exitEditMode = useCallback(() => {
    if (!canMutateDraft()) return;
    draftRevisionRef.current += 1;
    draftDiscardsRef.current += 1;
    pasteGenerationRef.current += 1;
    clearComposer();
    const previous = attachmentsRef.current;
    releaseAttachments(previous, borrowedAttachmentIdsRef.current);
    attachmentsRef.current = [];
    setAttachments([]);
    setResendEdited(false);
    setModeOpen(false);
    setSlash(null);
    setMention(null);
    setMcpPickerOpen(false);
    setSelectedMcp([]);
    syncHasText("");
    ref.current?.focus();
  }, [canMutateDraft, clearComposer, setResendEdited, setSelectedMcp, syncHasText]);

  const recallLastTurn = useCallback(() => {
    if (!canMutateDraft()) return;
    if (!editLastTurnSupported || !lastTurnRecall) return;
    if (onRecallLastTurn) {
      onRecallLastTurn(lastTurnRecall);
      return;
    }
    if (resendEdited) {
      exitEditMode();
      return;
    }
    restoreDraft(
      lastTurnRecall.text,
      lastTurnRecall.attachments,
      new Set(lastTurnRecall.attachments.map((file) => file.id)),
    );
    setResendEdited(true);
  }, [
    canMutateDraft,
    editLastTurnSupported,
    onRecallLastTurn,
    exitEditMode,
    lastTurnRecall,
    resendEdited,
    restoreDraft,
    setResendEdited,
  ]);

  const applyExternalRecall = useCallback(
    (value: LastTurnRecall, quiet = false) => {
      // A waiting Send was meant for the draft alone. Dictation holds no lock, so always stop it.
      sendIntentRef.current += 1;
      const next = joinReturnedMessage(value, {
        text: serializeCitationDraft(
          ref.current?.value ?? draftTextRef.current,
          citationsRef.current,
        ),
        attachments: attachmentsRef.current,
      });
      draftRevisionRef.current += 1;
      restoreDraft(
        next.text,
        next.attachments,
        new Set([...value.attachments.map((file) => file.id), ...borrowedAttachmentIdsRef.current]),
        !quiet,
      );
      // After the returned text, before the draft that follows it.
      if (!quiet) ref.current?.setSelectionRange(next.caret, next.caret);
      setResendEdited(false);
      if (next.changed)
        setPasteError(
          t(
            "Commands and skills in the returned message are now plain text, so they don't run with your draft.",
          ),
        );
    },
    [restoreDraft, setResendEdited, t],
  );
  const recallMessage = useCallback(
    (value: LastTurnRecall) => {
      if (!canMutateDraft()) return;
      applyExternalRecall(value);
    },
    [canMutateDraft, applyExternalRecall],
  );

  const appliedRecallIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!recalledMessage || appliedRecallIdRef.current === recalledMessage.id) return;
    // A waiting Send was meant for the draft alone, also one that waits for dictation.
    sendIntentRef.current += 1;
    return afterComposition(
      ref.current,
      () => composingRef.current,
      () => {
        appliedRecallIdRef.current = recalledMessage.id;
        applyExternalRecall(recalledMessage.value, recalledMessage.quiet);
        onRecalledMessageApplied?.(recalledMessage.id);
      },
    );
  }, [onRecalledMessageApplied, applyExternalRecall, recalledMessage]);

  useEffect(() => {
    if (onRecallMessageReady) onRecallMessageReady(recallMessage);
  }, [onRecallMessageReady, recallMessage]);

  useEffect(() => {
    // The edit marker resets with the session during render (useEditingLastTurn);
    // the revision and recalled-history refs can only be retired after commit.
    draftRevisionRef.current += 1;
    historyRef.current = null;
  }, [sessionId]);

  useEffect(() => {
    if (!editLastTurnSupported || !onRecallLastTurnReady) return;
    onRecallLastTurnReady(recallLastTurn);
  }, [editLastTurnSupported, onRecallLastTurnReady, recallLastTurn]);

  const parentChanged = useParentInputClosure(
    {
      kind: "composer-parent",
      sessionId: logicalParentSessionId,
      snapshot: () => ({
        composerSessionId: sessionId,
        text: serializeCitationDraft(
          ref.current?.value ?? draftTextRef.current,
          citationsRef.current,
        ),
        draftText: serializeCitationDraft(draftTextRef.current, citationsRef.current),
        initialDraft,
        draftResetToken,
        currentDraftResetToken: draftResetTokenRef.current,
        quoteRequest,
        consumedQuoteId: consumedQuoteId.current,
        recalledMessage,
        appliedRecallId: appliedRecallIdRef.current,
        planSelected,
        operatorSelected,
        orchestrationSelected,
        draftSelected,
        sessionFolderSelected,
        resendEdited,
        selectedMcp: selectedMcpRef.current,
        attachments: attachmentsRef.current,
        borrowedAttachmentIds: [...borrowedAttachmentIdsRef.current],
        draftRevision: draftRevisionRef.current,
        pasteGeneration: pasteGenerationRef.current,
        pasteFailures: pasteFailuresRef.current,
        pastePending: !!pasteFlightRef.current,
        sendIntent: sendIntentRef.current,
        submitPending: !!submitLockRef.current,
        submitInput: submitInputRef.current,
        submission,
        sessionFolderOpen,
        mcpPickerOpen,
        mcpLoading,
        mcpError,
        mcpInsertAt: mcpInsertAt.current,
        mcpStatus: [...mcpStatus],
        inboxCard,
        noteCard,
        handoffCard,
        question,
        questionDraftScope,
        harness,
        model,
        modelSettings,
        runtimeMode,
        providerAccountId,
        cwd,
        executionCwd,
        workspaceMode,
        worktreeBase,
        disabled,
        sendHeldReason,
        sendBlockedReason,
        worktreePreparing,
        worktreeRemoved,
      }),
      missingCoverage:
        parentSessionId !== undefined && sessionId !== logicalParentSessionId
          ? ["nested-btw-input-scope", "decision-conservation", "composer-auxiliary-inputs"]
          : ["decision-conservation", "composer-auxiliary-inputs"],
    },
    ref,
  );
  useLayoutEffect(() => {
    parentInputRef.current = parentChanged;
  }, [parentChanged]);
  const submitNow = (value: string, queue = false) => {
    if (!canMutateDraft()) return;
    if (submitLockRef.current) return;
    if (disabled || worktreeRemoved || workspaceActionBlocked || sendHeldReason) {
      // Enter reaches here without the send button's tooltip; say why nothing was sent.
      setPasteError(
        sendHeldReason ||
          sendBlockedReason ||
          t(
            "The message was not sent. Resolve the conversation or workspace blocker and try again.",
          ),
      );
      return;
    }
    // The reason is on screen above the action row (a wait shows its line now); the draft stays.
    if (refusedReason) {
      if (waitsQuietly) setSendTriedWhileWaiting(true);
      return;
    }
    const admitted = parentChanged.admit();
    if (!admitted) return;
    const rawAction = mountedClosure.admitAction();
    if (!rawAction) {
      admitted.finish();
      setPasteError(
        t("The message is kept. Wait for checkpoint preparation to finish before sending."),
      );
      return;
    }
    const token = Symbol();
    const originalIdentity = parentChanged.identity();
    const intent = sendIntentRef.current;
    const generation = pasteGenerationRef.current;
    submitInputRef.current = { text: value, queue };
    parentChanged();
    submitLockRef.current = token;
    setSubmission({ sessionId, action: queue ? "queue" : "send" });
    void admitted.run(() =>
      awaitSubmission({
        admitted,
        rawAction,
        parentChanged,
        originalIdentity,
        intent,
        generation,
        token,
        value,
        queue,
        pasteFlightRef,
        pasteGenerationRef,
        sendIntentRef,
        submitLockRef,
        submitInputRef,
        submitContinuationRef,
        setPasteError,
        setSubmission,
        t,
      }),
    );
  };
  const { waitForDictation, finishing } = useSendAfterDictation({
    field: ref,
    dictation: dictationRef,
    identity: () => parentChanged.identity(),
    // Stop changes the first number; clearing or replacing the draft changes the second. The
    // rest goes with the message besides its text.
    intent: () =>
      [
        sendIntentRef.current,
        pasteGenerationRef.current,
        machineEnvironmentId,
        cwd,
        planSelected,
        operatorPicked,
        orchestratorPicked,
        draftModeRef.current,
        !!inboxCard,
        !!noteCard,
        !!handoffCard,
        ...citationsRef.current.map((citation) => citation.id),
        ...(sendAwaitsFilesRef.current
          ? []
          : [!!pasteFlightRef.current, ...attachmentsRef.current.map((file) => file.id)]),
      ].join("\n"),
    turn: () => endedTurnsRef.current,
    send: (queue) => submitNow(ref.current?.value ?? "", queue),
  });
  const submittingAction =
    finishing ?? (submission?.sessionId === sessionId ? submission?.action : null);
  const actionDisabled = disabled || workspaceActionBlocked;
  const sendNotice = refusedReason ?? sendBlockedReason;
  const actionBlockedReason =
    sendNotice ??
    (workspaceActionBlocked
      ? workspaceCreationError || t("Checking workspace policy…")
      : undefined);
  const showResume =
    !!onResumeStoppedTurn &&
    !busy &&
    !stopping &&
    !hasValue &&
    !submittingAction &&
    !sendingLabel &&
    !worktreeRemoved &&
    !questionShown &&
    !draftActive &&
    !resendEdited;
  const resumeTurn = () => {
    if (
      !canMutateDraft() ||
      actionDisabled ||
      actionBlockedReason ||
      submitLockRef.current ||
      pasteFlightRef.current ||
      ref.current?.value.trim()
    )
      return;
    onResumeStoppedTurn?.();
  };
  const submit = (value: string, queue = false) => {
    // A send that cannot start must not stop dictation; `submitNow` says why it is blocked.
    const canStart =
      canMutateDraft() &&
      !submitLockRef.current &&
      !disabled &&
      !worktreeRemoved &&
      !workspaceActionBlocked &&
      !refusedReason;
    if (!finishing) sendAwaitsFilesRef.current = !!pasteFlightRef.current;
    // Wait before the submit lock: it can make the draft refuse the final text.
    if (canStart && waitForDictation(queue)) return;
    submitNow(value, queue);
  };
  const completeSubmit = (submittedValue: string, queue = false, original?: ParentAdmission) => {
    const value = ref.current?.value ?? submittedValue;
    if (!canMutateDraft()) return;
    if (
      machinePicker &&
      hasForeignMachineAttachment(attachmentsRef.current, machineEnvironmentId)
    ) {
      setPasteError(
        t("This file belongs to another machine. Remove it or switch back before sending."),
      );
      return;
    }
    // Preserve public callback arguments while open. Only an actually closed
    // logical root needs the explicit private downstream continuation.
    const continuation = canMutateParentInputs(logicalParentSessionId) ? undefined : original;
    const continuationArgs: [] | [ParentAdmission] = continuation ? [continuation] : [];
    if (disabled || worktreeRemoved || workspaceActionBlocked || sendHeldReason) {
      setPasteError(
        sendHeldReason ||
          t(
            "The message was not sent. Resolve the conversation or workspace blocker and try again.",
          ),
      );
      return;
    }
    if (
      liveCitations(citationsRef.current).length &&
      (isClearSessionCommand(value) ||
        isCompactCommand(value) ||
        isResumeCommand(value) ||
        isMcpCommand(value) ||
        parseShellCommand(value) !== undefined ||
        isNativeCommandPrompt(value, harness))
    ) {
      setPasteError(
        t("Remove quoted replies before running this command. Your draft is preserved."),
      );
      return;
    }
    if (isClearSessionCommand(value)) {
      if (
        busy ||
        onSubmit(value.trim(), [], { intent: "default" }, ...continuationArgs) === false
      ) {
        const blocked = sessionId
          ? getSessions().find((entry) => entry.id === sessionId)
          : undefined;
        setPasteError(
          (blocked && clearConversationBlocker(blocked)) ||
            (busy
              ? t("Stop the current turn before clearing the conversation.")
              : t("The conversation cannot be cleared right now. Try again in a moment.")),
        );
        return;
      }
      pasteGenerationRef.current += 1;
      clearComposer();
      historyRef.current = null;
      releaseAttachments(attachmentsRef.current, borrowedAttachmentIdsRef.current);
      borrowedAttachmentIdsRef.current.clear();
      attachmentsRef.current = [];
      setAttachments([]);
      setSelectedMcp([]);
      setPlanSelected(false);
      setOperatorSelected(false);
      setOrchestrationSelected(false);
      setSlash(null);
      setMention(null);
      setResendEdited(false);
      syncHasText("");
      return;
    }
    if (isNewSessionCommand(value) && onNewSession) {
      // Retain attachments and context cards in the old session. Clear only
      // the navigation command before switching tabs so it cannot reappear.
      if (ref.current) ref.current.value = "";
      setDraft("");
      publishDraft("");
      setSlash(null);
      syncHasText("");
      if (continuation) onNewSession(undefined, continuation);
      else onNewSession();
      return;
    }
    if (isResumeCommand(value)) {
      if (remote || !onResumeProviderSession || !isImportProvider(harness)) {
        setPasteError(
          remote && !runsHere
            ? t(
                "Importing terminal conversations from another machine is not available yet. Open {p0} on that machine to import them.",
                { p0: PRODUCT_IDENTITY.displayName },
              )
            : t("Terminal conversation import is not available in this composer."),
        );
        return;
      }
      clearComposer();
      setModeOpen(false);
      setSlash(null);
      setMention(null);
      syncHasText("");
      onResumeProviderSession(...continuationArgs);
      return;
    }
    if (isMcpCommand(value)) {
      // The picker lists this computer's servers.
      if (!runsHere) {
        setPasteError(t("MCP servers can only be added to chats on this computer."));
        return;
      }
      mcpInsertAt.current = 0;
      clearComposer();
      setSlash(null);
      syncHasText("");
      openMcpPicker();
      return;
    }
    // A saved group with no available member here would reach the provider as an unknown
    // command. Keep the draft, say why, and reload the catalog in case it was still loading.
    const unavailableGroups = unavailableSkillGroups(value, skillGroups);
    if (unavailableGroups.length) {
      setPasteError(skillGroupUnavailableMessage(unavailableGroups));
      void skillCatalog
        .refresh({ refresh: true })
        .catch((error) => console.warn("Skill catalog refresh failed", error));
      return;
    }
    // A group stays one chip in the draft; every outgoing path (send, saved draft, side
    // question, session folder) carries its member invocations instead.
    const expanded = expandSkillGroupTokens(value, skillGroups);
    const draftCommand = canSaveDraft
      ? consumeDraftCommand(expanded)
      : { text: expanded, matched: false };
    if (draftSelected && (!canSaveDraft || !onSaveDraft)) {
      setPasteError(
        t(
          "Saving drafts is unavailable here. Choose another mode explicitly to send this message.",
        ),
      );
      return;
    }
    if ((draftSelected || draftCommand.matched) && onSaveDraft) {
      const files = attachmentsRef.current;
      const text = serializeCitationDraft(
        compactAttachmentDraftTokens(draftCommand.text, files),
        citationsRef.current,
      );
      if (!text.trim() && files.length === 0) return;
      const input = {
        source: "composer-save-draft-intent",
        composerSessionId: sessionId,
        rawText: value,
        text,
        attachments: files,
        selectedMcp,
      };
      const retained = retainParentInput({
        kind: "composer-parent",
        sessionId: logicalParentSessionId,
        snapshot: () => input,
      });
      const revision = draftRevisionRef.current;
      const identity = parentChanged.identity();
      const finishDraftSave = (accepted: boolean | void) => {
        const isCurrent =
          parentChanged.identity() === identity && draftRevisionRef.current === revision;
        if (accepted === false) {
          retained.release();
          if (isCurrent)
            setPasteError(t("The draft was not accepted. Your text and files are kept."));
          return;
        }
        retained.update({ ...input, disposition: "accepted-unknown" });
        if (!isCurrent || !ref.current) return;
        pasteGenerationRef.current += 1;
        clearComposer();
        setAttachments([]);
        setDraftSelected(false);
        setSelectedMcp([]);
        setModeOpen(false);
        setSlash(null);
        setMention(null);
        syncHasText("");
      };
      const accepted = onSaveDraft(
        mcpContextText(taggedMcpServers(text, selectedMcp), text),
        files,
        ...continuationArgs,
      );
      if (accepted instanceof Promise)
        void accepted.then(finishDraftSave, () => finishDraftSave(false));
      else finishDraftSave(accepted);
      return;
    }
    const folderCommand = consumeSessionFolderCommand(expanded);
    const btwCommand = consumeBtwCommand(expanded);
    if (btwCommand.matched && onBtwCommand) {
      if (attachmentsRef.current.length > 0 || inboxCard || noteCard || handoffCard) {
        setPasteError(
          t(
            "Side questions take text only. Remove the attachments or card, or send this without /btw.",
          ),
        );
        return;
      }
      const input = {
        source: "composer-btw-intent",
        composerSessionId: sessionId,
        rawText: value,
        text: serializeCitationDraft(btwCommand.text, citationsRef.current),
      };
      const retained = retainParentInput({
        kind: "composer-parent",
        sessionId: logicalParentSessionId,
        snapshot: () => input,
      });
      const accepted = continuation
        ? onBtwCommand(
            serializeCitationDraft(btwCommand.text, citationsRef.current),
            undefined,
            continuation,
          )
        : onBtwCommand(serializeCitationDraft(btwCommand.text, citationsRef.current));
      if (accepted === false) {
        retained.release();
        setPasteError(t("The message was not accepted. Your text and files are kept."));
        return;
      }
      retained.update({ ...input, disposition: "accepted-unknown" });
      pasteGenerationRef.current += 1;
      clearComposer();
      setModeOpen(false);
      setSlash(null);
      setMention(null);
      syncHasText("");
      return;
    }
    if (folderCommand.matched && canUseSessionFolders && !sessionFolderSelected) {
      openSessionFolderPicker();
      return;
    }

    if (isCompactCommand(value)) {
      const revision = draftRevisionRef.current;
      const identity = parentChanged.identity();
      const clearAcceptedCommand = (accepted: boolean) => {
        if (
          !accepted ||
          !ref.current ||
          draftRevisionRef.current !== revision ||
          parentChanged.identity() !== identity
        )
          return;
        pasteGenerationRef.current += 1;
        clearComposer();
        setModeOpen(false);
        setSlash(null);
        setMention(null);
        syncHasText("");
      };
      const accepted = onCompactContext?.(...continuationArgs);
      if (accepted instanceof Promise)
        void accepted.then(clearAcceptedCommand).catch((error) => {
          console.warn("Compaction could not start", error);
        });
      else clearAcceptedCommand(!!accepted);
      return;
    }

    const command = consumePlanCommand(
      compactAttachmentDraftTokens(
        folderCommand.matched && canUseSessionFolders && sessionFolderSelected
          ? folderCommand.text
          : expanded,
        attachmentsRef.current,
      ),
    );
    // A typed /plan must behave like the disabled Plan button: say why, and
    // keep the draft instead of starting a turn the transport would refuse.
    const planBlocked = planUnavailableReason(harness);
    if ((planSelected || command.planning) && planBlocked) {
      setPasteError(t("Plan mode is unavailable: {p0}", { p0: planBlocked }));
      return;
    }
    // Never send a picked mode as a normal message. A hidden mode has no pill to turn it off.
    if (operatorSelected !== operatorPicked || orchestrationSelected !== orchestratorPicked) {
      setOperatorSelected(false);
      setOrchestrationSelected(false);
      setPasteError(
        t(
          "This mode is not available here, so it is now off. Your text is kept. Send it again as a regular message.",
        ),
      );
      return;
    }
    const orchestratorCommand =
      orchestratorAvailable && !command.planning
        ? consumeOrchestratorCommand(command.text)
        : { text: command.text, matched: false };
    const nativePrompt = isNativeCommandPrompt(orchestratorCommand.text, harness);
    const sendingInboxCard = undispatched(inboxCard);
    const sendingNoteCard = undispatched(noteCard);
    const sendingHandoffCard = undispatched(handoffCard);
    const appCommand = readAppCommand(orchestratorCommand.text, {
      plan: false,
      edited: false,
      attachments: false,
    });
    // `/task` and `/automation` start no turn, so like a native command they go out as typed.
    const bareCommand = nativePrompt || (!!appCommand && "name" in appCommand);
    // Only what the owner typed: an inbox item goes out as a card, because the Host runs commands,
    // skills and references in this text.
    // Indented code stays code: without its indentation, a name in it would start a crew.
    const text = bareCommand ? orchestratorCommand.text : trimMessage(orchestratorCommand.text);
    const submittedCitations = [...citationsRef.current];
    const hasSubmittedCitations = liveCitations(submittedCitations).length > 0;
    const files = attachmentsRef.current;
    // `!command` runs in the shell: it goes out exactly as typed, with none of
    // the context a prompt would carry.
    const shellLine =
      !selectedChoice &&
      !hasSubmittedCitations &&
      files.length === 0 &&
      !resendEdited &&
      !inboxCard &&
      !noteCard &&
      !handoffCard &&
      parseShellCommand(value) !== undefined;
    const sendingChoice = !bareCommand && !shellLine ? selectedChoice : null;
    const sendingChoiceBlockId = sendingChoice ? inlineChoices?.blockId : undefined;
    const messageBody = sendingChoice ? composeChoiceMessage(sendingChoice, text) : text;
    const submittedText = serializeCitationDraft(
      operatorSelected && !consumeOperatorCommand(messageBody).matched
        ? `/operator ${messageBody}`
        : messageBody,
      submittedCitations,
    );
    if (
      !text &&
      !sendingChoice &&
      !hasSubmittedCitations &&
      files.length === 0 &&
      !sendingInboxCard &&
      !sendingNoteCard &&
      !sendingHandoffCard
    )
      return;
    // The files stay in the draft; say why they are not going out.
    if (files.length > 0 && !harnessSupportsAttachments(harness)) {
      setPasteError(
        t("This provider cannot take attachments. They are kept; remove them or switch provider."),
      );
      return;
    }
    // Block sending when the selected main model or Advisor is on an exhausted account;
    // keep the draft intact and open the Model Picker to guide the swap.
    if (
      !hideIdentityControls &&
      !bareCommand &&
      !shellLine &&
      selectionLimitIssues({
        harness,
        accountId: providerAccountId,
        values: modelSettings,
        limitReason: composerAccountUsage.limitReason,
      }).blocking
    ) {
      setSendBlockedRequest((count) => count + 1);
      return;
    }
    // Clear the parent draft before onSubmit. The app can synchronously remount
    // the composer when the first message leaves an empty session (EmptySession →
    // docked layout). If draftRef still holds the sent text, the new instance
    // resurrects it as initialDraft. The attachment cache is read on mount too.
    const savedDraftAttachments = sessionId ? getComposerAttachments(sessionId) : [];
    const resendDraftRevision = draftRevisionRef.current;
    const resendBorrowedAttachmentIds = new Set(borrowedAttachmentIdsRef.current);
    const resendSelectedMcp = selectedMcp;
    const originalParentIdentity = parentChanged.identity();
    const dispatchInput = {
      source: "composer-dispatch-intent",
      disposition: "dispatching",
      composerSessionId: sessionId,
      rawText: value,
      text: submittedText,
      attachments: files,
      selectedMcp: resendSelectedMcp,
      plan: planSelected || command.planning,
      operator: operatorSelected,
      orchestration: orchestrationSelected || orchestratorCommand.matched,
      resendEdited,
      queue,
      busy,
      harness,
      model,
      modelSettings,
      runtimeMode,
      providerAccountId,
      draftRevision: resendDraftRevision,
    };
    const retained = retainParentInput({
      kind: "composer-parent",
      sessionId: logicalParentSessionId,
      snapshot: () => dispatchInput,
      missingCoverage: ["decision-conservation"],
    });
    if (sessionId && savedDraftAttachments.length > 0) {
      mountedClosure.publishCache(() => setComposerAttachments(sessionId, []));
    }
    publishDraft("", false);
    // A command or shell line leaves its cards attached for the next message.
    const sentCards: object[] =
      bareCommand || shellLine
        ? []
        : [sendingInboxCard, sendingNoteCard, sendingHandoffCard].flatMap((card) =>
            card ? [card] : [],
          );
    let sendRejected = false;
    const releaseSentCards = () => {
      sendRejected = true;
      sentCards.forEach((card) => dispatchedCards.delete(card));
    };
    const accepted = onSubmit(
      shellLine
        ? value.trim()
        : mcpContextText(taggedMcpServers(submittedText, selectedMcp), submittedText),
      files,
      {
        // The primary action steers; only the explicit queue action defers.
        ...(busy || queue
          ? {
              followUpBehavior: queue || !steerSupported ? ("queue" as const) : ("steer" as const),
            }
          : {}),
        intent: shellLine
          ? "default"
          : planSelected || command.planning
            ? "plan"
            : orchestrationSelected || orchestratorCommand.matched
              ? "orchestrate"
              : "default",
        ...(shellLine ? { shell: true as const } : {}),
        // Named either way: without a card, the message must not take the attached one.
        ...(inboxCard ? { inboxCard: sentCards.includes(inboxCard) ? inboxCard : undefined } : {}),
        ...(noteCard ? { noteCard: sentCards.includes(noteCard) ? noteCard : undefined } : {}),
        ...(handoffCard
          ? { handoffCard: sentCards.includes(handoffCard) ? handoffCard : undefined }
          : {}),
        // Both project preparation and remote reconnect may reject after the
        // composer cleared. A newer draft keeps ownership of the composer.
        onSendRejected: () => {
          releaseSentCards();
          retained.update({
            ...dispatchInput,
            disposition: "late-send-rejection",
          });
          if (parentChanged.identity() !== originalParentIdentity) return false;
          // Only into an empty composer: never over what was typed since.
          if (
            !ref.current ||
            ref.current.value ||
            attachmentsRef.current.length ||
            liveCitations(citationsRef.current).length ||
            selectedMcpRef.current.length ||
            draftModeRef.current ||
            // The state in this closure is from the send; the cache has the current pick.
            pickedModeSinceSend(sessionId, operatorSelected)
          )
            return false;
          restoreDraft(
            serializeCitationDraft(text, submittedCitations),
            files,
            resendBorrowedAttachmentIds,
          );
          selectedMcpRef.current = resendSelectedMcp;
          setSelectedMcpState(resendSelectedMcp);
          setPlanSelected(planSelected || command.planning);
          // Operator stays on after a send, so never turn it back on if it was turned off since.
          setOperatorSelected((selected) => selected && operatorSelected);
          setOrchestrationSelected(orchestrationSelected || orchestratorCommand.matched);
          if (sendingChoice && sendingChoiceBlockId) {
            setChoicePick({ blockId: sendingChoiceBlockId, value: sendingChoice.index });
          }
          return true;
        },
        ...(resendEdited
          ? {
              resendEdited: true,
              onResendRejected: ({ providerRewound }) => {
                retained.update({
                  ...dispatchInput,
                  disposition: "late-resend-rejection",
                  providerRewound,
                });
                if (parentChanged.identity() !== originalParentIdentity) return;
                if (draftRevisionRef.current !== resendDraftRevision) return;
                restoreDraft(
                  serializeCitationDraft(text, submittedCitations),
                  files,
                  resendBorrowedAttachmentIds,
                );
                selectedMcpRef.current = resendSelectedMcp;
                setSelectedMcpState(resendSelectedMcp);
                setResendEdited(!providerRewound);
              },
            }
          : {}),
      },
      ...continuationArgs,
    );
    // The app can reject a turn before it is recorded (for example while an
    // orchestration is paused). Keep the user's text, files and selected mode
    // intact so resolving the blocker never destroys their work.
    if (accepted === false) {
      releaseSentCards();
      retained.release();
      if (sessionId && savedDraftAttachments.length > 0) {
        mountedClosure.publishCache(() => setComposerAttachments(sessionId, savedDraftAttachments));
      }
      // Restore the typed text (its cards are still attached) and bring back
      // the mode the typed /plan or /orchestrate selected, so Enter cannot
      // send a normal turn that may edit files.
      restoreDraft(
        serializeCitationDraft(shellLine ? value : orchestratorCommand.text, submittedCitations),
        files,
      );
      if (command.planning) setPlanSelected(true);
      if (orchestratorCommand.matched) setOrchestrationSelected(true);
      setPasteError(t("The message was not accepted. Your text and files are kept."));
      return;
    }
    if (!sendRejected) {
      sentCards.forEach((card) => dispatchedCards.add(card));
      // The message has them now, and the pane that sends it attaches them again if it comes back.
      if (inboxCard && sentCards.includes(inboxCard)) onInboxCardDismiss?.();
      if (noteCard && sentCards.includes(noteCard)) onNoteCardDismiss?.();
      if (handoffCard && sentCards.includes(handoffCard)) onHandoffCardDismiss?.();
    }
    retained.update({ ...dispatchInput, disposition: "accepted-unknown" });
    pasteGenerationRef.current += 1;
    historyRef.current = null;
    clearComposer();
    borrowedAttachmentIdsRef.current.clear();
    attachmentsRef.current = [];
    setAttachments([]);
    setSelectedMcp([]);
    setResendEdited(false);
    setPlanSelected(false);
    // Operator stays on, and its pill shows it, until the owner turns it off.
    setOrchestrationSelected(false);
    if (sendingChoice) setChoicePick(null);
    setSessionFolderSelected(false);
    setSessionFolderOpen(false);
    setModeOpen(false);
    setSlash(null);
    setMention(null);
    setPasteError(null);
    syncHasText("");
  };
  const onSendWhenReady = useStableCallback(() => submit(ref.current?.value ?? ""));
  const submitPrintedReply = (reply: UserQuestionReply): boolean => {
    if (!printed) return false;
    if (reply.kind === "skipped") {
      onInlineChoicesDismiss?.();
      return true;
    }
    const answerText = inlineAnswerText(printed, reply);
    if (!answerText) return false;
    if (disabled || worktreeRemoved || workspaceActionBlocked || sendHeldReason) {
      liveQuestionRef.current.setAttachmentNotice(
        sendHeldReason ||
          t(
            "The message was not sent. Resolve the conversation or workspace blocker and try again.",
          ),
      );
      return false;
    }
    const originalParentIdentity = parentChanged.identity();
    const dispatchInput = {
      source: "composer-printed-question-intent",
      disposition: "dispatching",
      composerSessionId: sessionId,
      rawText: answerText,
      text: answerText,
      attachments: [],
      busy,
      harness,
      model,
      modelSettings,
      runtimeMode,
      providerAccountId,
    };
    const retained = retainParentInput({
      kind: "composer-parent",
      sessionId: logicalParentSessionId,
      snapshot: () => dispatchInput,
      missingCoverage: ["decision-conservation"],
    });
    const accepted = onSubmit(answerText, [], {
      intent: "default",
      onSendRejected: () => {
        retained.update({
          ...dispatchInput,
          disposition: "late-send-rejection",
        });
        if (parentChanged.identity() !== originalParentIdentity) return false;
        if (
          !ref.current ||
          ref.current.value ||
          attachmentsRef.current.length ||
          liveCitations(citationsRef.current).length ||
          selectedMcpRef.current.length ||
          draftModeRef.current
        )
          return false;
        restoreDraft(answerText, []);
        return true;
      },
    });
    if (accepted === false) {
      retained.release();
      liveQuestionRef.current.setAttachmentNotice(
        t("The message was not accepted. Your text and files are kept."),
      );
      return false;
    }
    retained.update({ ...dispatchInput, disposition: "accepted-unknown" });
    liveQuestionRef.current.setAttachmentNotice(null);
    onInlineChoicesDismiss?.();
    return true;
  };
  useLayoutEffect(() => {
    submitContinuationRef.current = completeSubmit;
    submitPrintedReplyRef.current = submitPrintedReply;
  });
  const suggestionId = useId();
  const { suggestion, dismiss: dismissSuggestion } = useMessageSuggestion(
    sessionId,
    contextBlocks,
    harness,
    busy,
    enabled &&
      !suppressSuggestions &&
      !disabled &&
      !parentClosed &&
      !inlineActive &&
      !worktreeRemoved &&
      !questionShown &&
      !inlineChoices &&
      !editingQueuedId &&
      !resendEdited &&
      !queuedMessages.length &&
      !sendHeldReason &&
      !sendBlockedReason &&
      !sendRefusedReason &&
      !attachments.length &&
      !citations.length &&
      !inboxCard &&
      !noteCard &&
      !handoffCard &&
      !slash &&
      !mentionOpen &&
      !pickerOpen &&
      !leadingModeName &&
      !placeholder,
    draftText,
  );
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    if (isImeComposition(e.nativeEvent)) return;
    if (expanded && isDefaultStopChord(e) && !(slash || mentionOpen || pickerOpen)) {
      e.preventDefault();
      e.stopPropagation();
      setExpandedDraft(false);
      return;
    }
    if (!canMutateDraft()) {
      if (
        busy &&
        onStop &&
        (keybindingPressed(STOP_TURN_COMMAND, e.nativeEvent, isDefaultStopChord(e)) ||
          isInterruptChord(e, e.currentTarget.selectionStart !== e.currentTarget.selectionEnd))
      ) {
        e.preventDefault();
        stopPendingSend();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
      const undo = e.key.toLowerCase() === "z" && !e.shiftKey;
      const el = e.currentTarget;
      const cut = findAttachmentCut(undo, el.value);
      if (cut && (!cut.native || cut.inline !== inlineActive)) {
        e.preventDefault();
        cut.native = false;
        const version = undo ? cut.before : cut.after;
        restoreCutAttachments(version.attachments, cut.borrowed);
        replaceCitations(citationsAfterEdit(el.value, version.text, citationsRef.current));
        applyTextareaEdit(el, version.text, version.start);
        el.setSelectionRange(version.start, version.end);
        return;
      }
    }
    if (
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !(slash || mentionOpen || pickerOpen)
    ) {
      const version = translationHistoryKey(
        currentTranslationHistory(),
        e.currentTarget.value,
        e.key,
      );
      if (version !== undefined) {
        e.preventDefault();
        applyTextareaEdit(e.currentTarget, version, version.length);
        return;
      }
    }
    const escapeArmedAt = escapeArmedRef.current;
    escapeArmedRef.current = null;
    const field = e.currentTarget;
    if (e.key === " " && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const spaced = autoSpaceRef.current;
      autoSpaceRef.current = null;
      if (
        spaced?.text === field.value &&
        spaced.caret === field.selectionStart &&
        spaced.caret === field.selectionEnd
      ) {
        e.preventDefault();
        return;
      }
    }
    if (
      inlineActive &&
      (e.key === "Backspace" || e.key === "Delete") &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      field.selectionStart === field.selectionEnd
    ) {
      const edit = deleteScopedMentionAtCaret(
        field.value,
        field.selectionStart,
        e.key === "Backspace" ? "back" : "forward",
        mentionRef.current !== null,
      );
      if (edit) {
        e.preventDefault();
        userEditBeforeRef.current = field.value;
        applyMentionDeletion(field, edit);
        return;
      }
    }
    if (
      !editingQueuedMessage &&
      e.key === "Enter" &&
      (!expanded || e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      consumeBtwCommand(e.currentTarget.value).matched
    ) {
      e.preventDefault();
      submit(e.currentTarget.value);
      return;
    }

    if (
      e.key === " " &&
      canUseSessionFolders &&
      runsSessionFolderCommandOnSpace({
        text: e.currentTarget.value,
        selectionStart: e.currentTarget.selectionStart,
        selectionEnd: e.currentTarget.selectionEnd,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      })
    ) {
      e.preventDefault();
      openSessionFolderPicker();
      return;
    }

    if (
      e.key === " " &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      promptTemplates.length > 0 &&
      e.currentTarget.selectionStart === e.currentTarget.selectionEnd
    ) {
      const el = e.currentTarget;
      const hit = templateTriggerAt(el.value, el.selectionStart, promptTemplates);
      if (hit) {
        e.preventDefault();
        const edit = insertTemplateBody(el.value, hit.start, hit.end, hit.template.body);
        applyTextareaEdit(el, edit.text, edit.caret);
        return;
      }
    }

    if (mentionOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (rankedFiles.length === 0) return;
        setMentionActive((index) => (index + 1) % rankedFiles.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (rankedFiles.length === 0) return;
        setMentionActive((index) => (index - 1 + rankedFiles.length) % rankedFiles.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const file = rankedFiles[mentionActive];
        if (file) pickMention(file);
        else pickPendingMention(e.currentTarget);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const file = rankedFiles[mentionActive];
        if (file) {
          e.preventDefault();
          pickMention(file);
          return;
        }
        if (fileRankingPending && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          pickPendingMention(e.currentTarget);
          return;
        }
        setMention(null);
      }
    }

    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      (!expanded || e.ctrlKey || e.metaKey) &&
      (isNewSessionCommand(e.currentTarget.value) ||
        isClearSessionCommand(e.currentTarget.value) ||
        isCompactCommand(e.currentTarget.value) ||
        isResumeCommand(e.currentTarget.value) ||
        isMcpCommand(e.currentTarget.value) ||
        (canUseSessionFolders && isSessionFolderCommand(e.currentTarget.value)))
    ) {
      e.preventDefault();
      submit(e.currentTarget.value);
      return;
    }

    if (slash) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (rankedSkills.length === 0) return;
        setSkillActive((index) => (index + 1) % rankedSkills.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (rankedSkills.length === 0) return;
        setSkillActive((index) => (index - 1 + rankedSkills.length) % rankedSkills.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlash(null);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const skill = rankedSkills[skillActive];
        if (skill) pickSkill(skill);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const skill = rankedSkills[skillActive];
        if (skill) {
          e.preventDefault();
          pickSkill(skill);
          return;
        }
        if (!slash.query) {
          e.preventDefault();
          return;
        }
        setSlash(null);
      }
    }

    if (
      suggestion &&
      !e.defaultPrevented &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !composingRef.current
    ) {
      const field = e.currentTarget;
      const prefix = field.value;
      const word = e.ctrlKey && e.key === "ArrowRight";
      const accept = word || (!e.ctrlKey && e.key === "Tab");
      const dismiss = !e.ctrlKey && e.key === "Escape";
      if (
        dismiss ||
        (accept &&
          field.selectionStart === prefix.length &&
          field.selectionEnd === prefix.length &&
          matchesSuggestion(suggestion, prefix))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (dismiss) dismissSuggestion();
        else {
          const suffix = suggestion.slice(prefix.length);
          const next = prefix + (word ? (suffix.match(/^\s*\S+\s*/u)?.[0] ?? suffix) : suffix);
          applyUndoableTextareaEdit(field, next, next.length, applyingAttachmentCut);
        }
        return;
      }
    }
    // Claude Code keys: Esc (rebindable) or Ctrl+C with nothing selected stops
    // the running turn; when idle, Esc leaves edit mode and Esc Esc on an
    // empty composer recalls the last message for editing.
    if (!(slash || mentionOpen || pickerOpen)) {
      if (liveQuestionActive && isDefaultStopChord(e)) {
        return;
      }
      if (editingQueuedMessage && isDefaultStopChord(e)) {
        e.preventDefault();
        cancelQueuedEdit();
        return;
      }
      const el = e.currentTarget;
      if (
        busy &&
        onStop &&
        (keybindingPressed(STOP_TURN_COMMAND, e.nativeEvent, isDefaultStopChord(e)) ||
          isInterruptChord(e, el.selectionStart !== el.selectionEnd))
      ) {
        e.preventDefault();
        stopPendingSend();
        return;
      }
      if (!busy && isDefaultStopChord(e)) {
        const now = performance.now();
        const action = composerEscapeAction({
          editingLastTurn: resendEdited,
          empty: navigationEmpty,
          canRecall: editLastTurnSupported && !!lastTurnRecall,
          armedAt: escapeArmedAt,
          now,
        });
        if (action) e.preventDefault();
        if (action === "exit-edit") exitEditMode();
        else if (action === "recall") recallLastTurn();
        else if (action === "arm") escapeArmedRef.current = now;
        if (action) return;
      }
    }

    // Shift+Tab (rebindable) queues the message behind the running turn. It only
    // takes the key while something can be queued; otherwise Shift+Tab keeps its
    // native job of moving focus backwards so keyboard users are never trapped.
    // Open slash/mention/picker popups own Tab above and are excluded here.
    if (
      !editingQueuedMessage &&
      keybindingPressed(QUEUE_MESSAGE_COMMAND, e.nativeEvent, isDefaultQueueChord(e)) &&
      !(slash || mentionOpen || pickerOpen)
    ) {
      const applies = queueShortcutApplies({
        busy,
        backgroundOnly,
        subagentsRunning,
        allowBusySubmit,
        disabled: disabled || worktreeRemoved,
        popupOpen: false,
        draftMode: draftActive,
        text: serializeCitationDraft(e.currentTarget.value, citationsRef.current),
        attachmentCount: attachmentsRef.current.length,
      });
      if (queueChordConsumesKey(e, applies)) {
        e.preventDefault();
        if (applies) submit(e.currentTarget.value, true);
        return;
      }
    }

    // Plain arrows browse prompt history; Esc Esc owns conversation rewind.
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const el = e.currentTarget;
      const result = historyKey({
        key: e.key,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        text: el.value,
        selectionStart: el.selectionStart,
        selectionEnd: el.selectionEnd,
        composerEmpty: navigationEmpty,
        menuOpen: !!slash || mentionOpen || pickerOpen,
        entries: promptHistory?.() ?? [],
        browse: historyRef.current,
      });
      historyRef.current = result.browse;
      if (result.text !== undefined) {
        e.preventDefault();
        applyTextareaEdit(el, result.text, result.text.length);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      if (expanded && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (liveQuestionActive) {
        if (!e.repeat) liveQuestion.continueCurrent();
      } else if (editingQueuedMessage) {
        if (!e.repeat) saveQueuedEdit();
      } else if (
        showResume &&
        (expanded || (!e.ctrlKey && !e.metaKey)) &&
        !e.altKey &&
        !pasteFlightRef.current
      ) {
        if (!e.repeat) resumeTurn();
      } else {
        submit(e.currentTarget.value);
      }
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (
      !draftWorkspace ||
      !onWorkspaceModeChange ||
      !enabled ||
      busy ||
      isImeComposition(e.nativeEvent) ||
      !isWorkspaceModeShortcut(e)
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const next = workspaceCreation.mode === "current" ? "worktree" : "current";
    if (next === "worktree" && !resolvedWorktreeBase) return;
    if (!canMutateDraft()) return;
    mutateParentInput(parentChanged, () =>
      onWorkspaceModeChange(next, next === "worktree" ? resolvedWorktreeBase : undefined),
    );
    ref.current?.focus();
  };

  const findAttachmentCut = (undo: boolean, previous: string, next?: string) =>
    attachmentCutHistory.current.find((cut) => {
      const current = undo ? cut.after : cut.before;
      const target = undo ? cut.before : cut.after;
      return (
        cut.generation === pasteGenerationRef.current - pasteFailuresRef.current &&
        current.text === previous &&
        (next === undefined || target.text === next) &&
        current.attachments.length === attachmentsRef.current.length &&
        current.attachments.every((file, index) => file.id === attachmentsRef.current[index].id)
      );
    });

  const restoreCutAttachments = (files: Attachment[], borrowed: ReadonlySet<string>) => {
    const current = new Map(attachmentsRef.current.map((file) => [file.id, file]));
    const next = files.map((file) => current.get(file.id) ?? { ...file, previewUrl: undefined });
    releaseAttachments(
      attachmentsRef.current,
      borrowedAttachmentIdsRef.current,
      new Set(files.map((file) => file.id)),
    );
    borrowedAttachmentIdsRef.current = new Set(
      files.filter((file) => borrowed.has(file.id)).map((file) => file.id),
    );
    attachmentsRef.current = next;
    setAttachments(next);
  };

  const selectedAttachments = (value: string, selectionStart: number, selectionEnd: number) => {
    return selectedComposerAttachments(value, selectionStart, selectionEnd, attachmentsRef.current);
  };

  const copyAttachmentSelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const el = event.currentTarget;
    const { value, selectionStart, selectionEnd } = el;
    const selection = selectedAttachments(value, selectionStart, selectionEnd);
    if (!selection) return;
    event.preventDefault();
    if (!canMutateDraft()) return;
    const { attachments, selected, text, start, end } = selection;
    const revision = draftRevisionRef.current;
    const generation = pasteGenerationRef.current;
    const isCurrent = () =>
      ref.current === el && el.isConnected && generation === pasteGenerationRef.current;
    void copyMessage(text, selected)
      .then(() => {
        if (
          !cut ||
          !isCurrent() ||
          revision !== draftRevisionRef.current ||
          el.value !== value ||
          el.selectionStart !== selectionStart ||
          el.selectionEnd !== selectionEnd ||
          !canMutateDraft()
        )
          return;
        const edit = editDraftText(
          { text: value, attachments },
          value.slice(0, start) + value.slice(end),
          start,
        );
        const borrowed = borrowedAttachmentIdsRef.current;
        restoreCutAttachments(edit.draft.attachments, borrowed);
        recordAttachmentEdit(
          el,
          { text: value, attachments, start, end },
          { ...edit.draft, start: edit.caret, end: edit.caret },
          borrowed,
        );
      })
      .catch((error: unknown) => {
        if (isCurrent())
          setPasteError({ title: t("Could not copy the selection."), detail: errorText(error) });
      });
  };

  // Quote tokens travel with their snapshots, so a cut comment pastes back whole.
  const copyCitationSelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const el = event.currentTarget;
    const { value, selectionStart, selectionEnd } = el;
    if (selectionStart === selectionEnd) return;
    const selected = value.slice(selectionStart, selectionEnd);
    const clipboard = citationClipboard(selected, citationsRef.current);
    if (!clipboard) return;
    event.preventDefault();
    // Other apps get readable labels; a bare `[quoteN]` would bind to another comment.
    event.clipboardData.setData("text/plain", clipboard.plain);
    event.clipboardData.setData(CITATION_CLIPBOARD_TYPE, clipboard.payload);
    if (!cut || !canMutateDraft()) return;
    // The input handler sees the cut as a user edit and drops comments left without a token.
    userEditBeforeRef.current = value;
    applyUndoableTextareaEdit(
      el,
      value.slice(0, selectionStart) + value.slice(selectionEnd),
      selectionStart,
      applyingCitationEdit,
    );
  };

  const copySelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    copyAttachmentSelection(event, cut);
    if (!event.defaultPrevented) copyCitationSelection(event, cut);
  };

  const pasteTarget = (): ComposerPasteTarget => {
    return {
      attachmentsSupported,
      field: () => ref.current,
      text: () => draftTextRef.current,
      attachments: () => attachmentsRef.current,
      replace: (field, before, after) => {
        const borrowed = new Set(borrowedAttachmentIdsRef.current);
        parentChanged();
        // Pasting over a token removes its attachment or comment, like any other user edit.
        if (after.attachments !== before.attachments)
          restoreCutAttachments(after.attachments, borrowed);
        replaceCitations(citationsAfterEdit(before.text, after.text, citationsRef.current));
        recordAttachmentEdit(field, before, after, borrowed);
      },
      record: recordAttachmentEdit,
      publish: (text) => {
        setDraft(text);
        publishDraft(text);
      },
      addAttachments: (files, notice, place) => addAttachments(files, notice, place, {}),
      read: rememberAttachmentRead,
      pendingReads: () => pasteFlightRef.current,
      identity: () => parentChanged.identity(),
      discards: () => draftDiscardsRef.current,
      // Only Send stops. Other pastes that are still read belong to the same draft.
      stopWaitingSend: () => {
        // A Send that waits for dictation holds no lock yet.
        sendIntentRef.current += 1;
      },
      notify: setPasteError,
    };
  };

  /** Follows the place of this paste for as long as its files are read. */
  const followPaste = (el: HTMLTextAreaElement, read: (at?: PastePoint) => void) => {
    // Without the focus there is no caret the owner chose.
    if (!composerInputFocused(el)) {
      read();
      return;
    }
    const at = pastePoints.add(el.value, el.selectionStart, el.selectionEnd);
    read(at);
    void Promise.resolve(pasteFlightRef.current).finally(() => pastePoints.drop(at));
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (liveQuestionActive) {
      liveQuestion.handlePaste(e);
      return;
    }
    if (!canMutateDraft()) {
      e.preventDefault();
      return;
    }
    setPasteError(null);
    const target = captureDraft(e.currentTarget);
    const citationPayload = e.clipboardData.getData(CITATION_CLIPBOARD_TYPE);
    const pasted = citationPayload
      ? pastedCitations(citationPayload, citationsRef.current.length)
      : null;
    const message = pasted ? null : messageFromClipboard(e.clipboardData);
    const textFiles = target
      ? pastedTextFilesInDraft(
          e.clipboardData,
          target,
          attachmentsSupported && !shell,
          attachmentsRef.current,
        )
      : "unsupported";
    const tooLong =
      target && pasteLimitNotice(e.clipboardData, target, textFiles, (pasted ?? message)?.text);
    if (tooLong) {
      e.preventDefault();
      setPasteError(tooLong);
      return;
    }
    if (pasted) {
      e.preventDefault();
      const el = e.currentTarget;
      const { value, selectionStart, selectionEnd } = el;
      parentChanged();
      replaceCitations([...citationsRef.current, ...pasted.citations]);
      draftRevisionRef.current += 1;
      userEditBeforeRef.current = value;
      const edit = insertPastedCitations(
        value,
        { start: selectionStart, end: selectionEnd },
        pasted.text,
      );
      applyUndoableTextareaEdit(el, edit.text, edit.caret, applyingCitationEdit);
      return;
    }
    if (message) {
      e.preventDefault();
      const el = e.currentTarget;
      const captured = captureDraft(el);
      if (captured && message.text) insertRestoredText(captured, message.text);
      const revision = draftRevisionRef.current;
      const expected = el.value;
      const pasteEnd = message.text
        ? captured && captured.start + message.text.length
        : captured?.end;
      if (!attachmentsSupported) {
        setPasteError(t("This conversation does not accept attachments."));
        return;
      }
      rememberAttachmentRead((accepted) => {
        const skips = collectSkippedAttachments();
        return attachmentsFromFiles(message.files, {
          onSkipped: skips.onSkipped,
          capacity: accepted.capacity,
        }).then((pasted) =>
          accepted.apply(() => {
            if (!accepted.isCurrent()) {
              pasted.forEach(revokeAttachment);
              return;
            }
            const canReplace = draftRevisionRef.current === revision;
            const beforeFiles = attachmentsRef.current;
            const place = (attachments: Attachment[]) => {
              if (
                !captured ||
                pasteEnd == null ||
                ref.current !== el ||
                !canReplace ||
                el.value !== expected ||
                (message.text && expected.slice(captured.start, pasteEnd) !== message.text)
              )
                return false;
              const text = clipboardTextWithAttachments(message, pasted, attachments);
              if (text === undefined) return false;
              const edit = text.endsWith("]")
                ? insertAtSelection(expected, { start: captured.start, end: pasteEnd }, text, true)
                : {
                    text: expected.slice(0, captured.start) + text + expected.slice(pasteEnd),
                    caret: captured.start + text.length,
                  };
              recordAttachmentEdit(
                el,
                { text: expected, attachments: beforeFiles, start: captured.start, end: pasteEnd },
                { text: edit.text, attachments, start: edit.caret, end: edit.caret },
              );
              return true;
            };
            addAttachments(pasted, skips.notice(accepted.capacity), place, {});
          }),
        );
      });
      return;
    }
    const landing = captureDraft(e.currentTarget);
    const withImages =
      !shell && landing && pastedImageText(e.clipboardData, landing, textFiles === "allowed");
    if (withImages) {
      e.preventDefault();
      pasteComposerImages(e.currentTarget, landing, withImages, pasteTarget());
      return;
    }
    const files = filesFromClipboard(e.clipboardData);
    if (files.length === 0) {
      const text = e.clipboardData.getData("text/plain");
      if (!shell && landing && isStandaloneDraftReference(text, attachmentsRef.current)) {
        const { value, start, end } = landing;
        const attachments = attachmentsRef.current;
        const spaced = insertAtSelection(value, { start, end }, text, true);
        if (spaced.text === value.slice(0, start) + text + value.slice(end)) return;
        e.preventDefault();
        const edit = editDraftText({ text: value, attachments }, spaced.text, spaced.caret);
        pasteTarget().replace(
          e.currentTarget,
          { text: value, attachments, start, end },
          { ...edit.draft, start: edit.caret, end: edit.caret },
        );
        if (edit.draft.text[edit.caret - 1] === " ")
          autoSpaceRef.current = { text: edit.draft.text, caret: edit.caret };
        return;
      }
      // A copied sent message carries each group as its members; the draft keeps one chip.
      const folded = !shell && landing ? collapseSkillGroupRuns(text, skillGroups) : text;
      if (landing && folded !== text && folded.length < MIN_PASTED_TEXT_LENGTH) {
        e.preventDefault();
        const { value, start, end } = landing;
        const attachments = attachmentsRef.current;
        const edit = editDraftText(
          { text: value, attachments },
          value.slice(0, start) + folded + value.slice(end),
          start + folded.length,
        );
        pasteTarget().replace(
          e.currentTarget,
          { text: value, attachments, start, end },
          { ...edit.draft, start: edit.caret, end: edit.caret },
        );
        return;
      }
      // A webview reports a paste as text only, so a screenshot or a file
      // copied in a file manager arrives with nothing to attach; both live on
      // the native clipboard.
      if (!attachmentsSupported) {
        // A screenshot arrives with no text; say it was not taken.
        if (!e.clipboardData.getData("text/plain"))
          setPasteError(t("This conversation does not accept attachments."));
        return;
      }
      const paste =
        !shell && !isFileReferenceText(text)
          ? capturePastedTextAttachment(e.currentTarget, text)
          : undefined;
      if (paste) {
        e.preventDefault();
        followPaste(e.currentTarget, (at) =>
          pasteComposerText(
            {
              ...paste,
              range: (value) => (at && pastePoints.range(at, value)) ?? paste.range(value),
            },
            pasteTarget(),
          ),
        );
        return;
      }
      // Prose and whitespace alike are the webview's to insert.
      if (text && !isFileReferenceText(text)) return;
      // A file URI becomes a chip, so it is kept out of the draft; with no text
      // at all the paste carried an image the webview cannot see.
      e.preventDefault();
      // Captured before the read crosses an IPC hop. Send and draft reset bump
      // the generation, so a finished read cannot attach onto a draft that is gone.
      const captured = isFileReferenceText(text) ? captureDraft(e.currentTarget) : null;
      const readClipboard = (at?: PastePoint) =>
        rememberAttachmentRead((accepted) =>
          nativeClipboardAttachments(text, accepted.capacity)
            .then(({ files: pasted, warning }) =>
              accepted.apply(() => {
                if (!accepted.isCurrent()) {
                  pasted.forEach(revokeAttachment);
                  return;
                }
                if (
                  pasted.length ||
                  warning ||
                  accepted.capacity.notice() ||
                  accepted.capacity.matchedPendingPath
                ) {
                  // WebKit can insert the URI after preventDefault. The chip
                  // replaces it, so the draft must not keep that text.
                  if (captured) dropPastedText(captured, text);
                  addAttachments(pasted, null, undefined, { at });
                } else if (captured) insertRestoredText(captured, text);
                const notice = warning ?? accepted.capacity.notice();
                if (notice) setPasteError(notice);
              }),
            )
            .catch((reason: unknown) => {
              if (!accepted.isCurrent()) return;
              accepted.fail(reason);
              setPasteError({ title: t("Could not read attachments."), detail: errorText(reason) });
            }),
        );
      followPaste(e.currentTarget, readClipboard);
      return;
    }
    e.preventDefault();
    if (!attachmentsSupported) {
      setPasteError(t("This conversation does not accept attachments."));
      return;
    }
    const readFiles = (at?: PastePoint) =>
      rememberAttachmentRead((accepted) => {
        const skips = collectSkippedAttachments();
        return attachmentsFromFiles(files, {
          onSkipped: skips.onSkipped,
          capacity: accepted.capacity,
        }).then((pasted) =>
          accepted.apply(() => {
            if (!accepted.isCurrent()) {
              pasted.forEach(revokeAttachment);
              return;
            }
            addAttachments(pasted, skips.notice(accepted.capacity), undefined, { at });
          }),
        );
      });
    followPaste(e.currentTarget, readFiles);
  };

  const attachFromPicker = () => {
    if (!attachmentsSupported || !canMutateDraft()) return;
    const selection = retainAttachmentPickerSelection();
    setPasteError(null);
    rememberAttachmentRead((accepted) =>
      pickAttachments(selection, accepted.capacity).then((files) =>
        accepted.apply(() => {
          if (!accepted.isCurrent() || !attachmentSink.current.attachmentsSupported) {
            files.forEach(revokeAttachment);
            return;
          }
          attachmentSink.current.addAttachments(files, accepted.capacity.notice());
          ref.current?.focus();
        }),
      ),
    );
  };

  const focusFromComposerSpace = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Blank space below the draft actions or outside CodeMirror's lines has no native caret.
    const blankEditorSpace =
      expanded &&
      (target.matches("[data-composer-editor]") ||
        (target.matches("[data-composer-editor] .cm-scroller") &&
          target.scrollHeight <= target.clientHeight));
    if (
      !blankEditorSpace &&
      target.closest(
        'button, a, input, textarea, select, label, summary, [role="button"], [role="link"], [tabindex], [contenteditable="true"]',
      )
    )
      return;
    event.preventDefault();
    onFocus();
    const field = ref.current;
    if (blankEditorSpace && field) field.setSelectionRange(field.value.length, field.value.length);
    field?.focus({ preventScroll: true });
  };

  const sessionDirectoryPicker =
    showSessionDirs && sessionId ? (
      <SessionDirsPicker
        sessionId={sessionId}
        project={cwd ?? executionCwd}
        workingDirectory={executionCwd}
        recents={recents}
        worktreeMode={draftWorkspace && workspaceCreation.mode === "worktree"}
        enabled={enabled}
        onClose={() => ref.current?.focus()}
      />
    ) : null;

  // Operation modes are separate from adding context to the message.
  const modeChoices = [
    ...(!remote || remoteFeatures?.plan
      ? [
          {
            kind: "item" as const,
            id: "plan",
            label: t("Plan mode"),
            icon: <AiIdea />,
            checked: planActive,
            disabled: !!planUnavailableReason(harness),
            title: planUnavailableReason(harness),
            description: planUnavailableReason(harness)
              ? t("Unavailable: {p0}", { p0: planUnavailableReason(harness) })
              : t("Review a plan before building"),
          },
        ]
      : []),
    ...(operatorShown
      ? [
          {
            kind: "item" as const,
            id: "operator",
            label: t("Operator"),
            icon: <CursorMagicSelection />,
            checked: operatorActive,
            disabled: !operatorAvailable,
            title: modeReasons?.operator,
            description: modeReasons?.operator
              ? t("Unavailable: {p0}", { p0: modeReasons.operator })
              : t("Give this thread access to") + " " + PRODUCT_IDENTITY.displayName,
          },
        ]
      : []),
    ...(orchestratorShown
      ? [
          {
            kind: "item" as const,
            id: "orchestrator",
            label: t("Orchestrator"),
            icon: <Share />,
            badge: "v1",
            checked: orchestrationActive,
            disabled: !orchestratorAvailable,
            title: modeReasons?.orchestrator,
            description: modeReasons?.orchestrator
              ? t("Unavailable: {p0}", { p0: modeReasons.orchestrator })
              : t("Plan and coordinate agent work"),
          },
        ]
      : []),
    ...(canSaveDraft && onSaveDraft
      ? [
          {
            kind: "item" as const,
            id: "draft",
            label: t("Draft"),
            icon: <CircleDashed />,
            checked: draftActive,
            description: t("Save this message without starting the agent"),
          },
        ]
      : []),
  ];

  // Reading mode tucks the workspace row away unless it has something to say.
  const workspaceNeedsAttention =
    hasProject && (!!workspaceCreationError || workspaceCreation.pending || !!worktreeRemoved);

  // The project picker belongs to the execution context under the writing
  // surface, beside workspace and branch, not inside the box.
  const projectContextPicker =
    !hideTopBar && !hideProjectPicker ? (
      <div data-composer-context className="flex min-w-0 items-center">
        <CwdPicker
          cwd={cwd}
          recents={recents}
          projectLogoPath={projectLogoPath}
          enabled={enabled}
          compact
          onCwdChange={(...args) => mutateParentInput(parentChanged, () => onCwdChange(...args))}
          onNewTerminal={worktreeRemoved ? undefined : onNewTerminal}
          onSelectNoProject={
            hasProject && !isRemoteProjectPath(cwd)
              ? () => mutateParentInput(parentChanged, () => onCwdChange("~"))
              : undefined
          }
          onClose={() => ref.current?.focus()}
        />
      </div>
    ) : null;

  // Typing re-renders this component; stable callbacks let the memoized picker skip it.
  const onPickerModelChange = useStableCallback((...args: Parameters<typeof onModelChange>) =>
    mutateParentInput(parentChanged, () => onModelChange(...args)),
  );
  const onPickerSettingsChange = useStableCallback(
    (settings: Record<string, string>, repicked?: string) =>
      mutateParentInput(parentChanged, () => onModelSettingsChange?.(settings, repicked)),
  );
  const onPickerAccessChange = useStableCallback((mode: RuntimeMode) =>
    mutateParentInput(parentChanged, () => onRuntimeModeChange(mode)),
  );
  const onPickerClose = useStableCallback(() => ref.current?.focus());
  const getAssistDraftText = useStableCallback(() => ref.current?.value ?? draftTextRef.current);
  const onAssistNewSession = useStableCallback(() => {
    if (onNewSession) mutateParentInput(parentChanged, () => onNewSession());
  });
  const modelAssistContext = {
    getDraftText: getAssistDraftText,
    contextUsage: context,
    sessionUsage,
  };
  const sessionAssistValue = onNewSession
    ? {
        sessionId,
        cwd: executionCwd,
        sessionTitle,
        harness,
        model,
        getDraftText: getAssistDraftText,
        onNewSession: onAssistNewSession,
        onContinueExisting: onPickerClose,
      }
    : undefined;
  const settingsInModelPicker = narrowSettings && !hideIdentityControls;
  const selectComposerMode = (id: string) => {
    if (!canMutateDraft()) return;
    if (id === "plan" && planActive) clearLeadingMode(PLAN_COMMAND.name);
    if (id === "operator" && operatorActive) clearLeadingMode(OPERATOR_COMMAND.name);
    if (id === "orchestrator" && orchestrationActive) clearLeadingMode(ORCHESTRATOR_COMMAND.name);
    if (id === "draft" && draftActive) clearLeadingMode(DRAFT_COMMAND.name);
    setPlanSelected(id === "plan" && !planActive);
    setOperatorSelected(id === "operator" && !operatorActive);
    setOrchestrationSelected(id === "orchestrator" && !orchestrationActive);
    setDraftSelected(id === "draft" && !draftActive);
    if (!settingsInModelPicker) ref.current?.focus();
  };
  const modeControl =
    !compact && modeChoices.length > 0 ? (
      <ComposerModePicker
        choices={modeChoices}
        onPick={selectComposerMode}
        open={modeOpen}
        onOpenChange={setModeOpen}
        settings={settingsInModelPicker}
      />
    ) : null;
  const changeCitations = (next: ComposerCitation[], removed?: number) => {
    if (!canMutateDraft()) return;
    parentChanged();
    const el = ref.current;
    const current = el?.value ?? draftTextRef.current;
    const result =
      removed === undefined
        ? { text: current, citations: next }
        : removeCitation(current, citations, removed);
    const { text } = result;
    replaceCitations(result.citations);
    draftRevisionRef.current += 1;
    if (el && text !== el.value)
      applyTextareaEdit(el, text, Math.min(el.selectionStart, text.length));
    else publishDraft(el?.value ?? draftTextRef.current);
  };

  const queueable = useDraftValue(draftText, (text) =>
    queueShortcutApplies({
      busy,
      backgroundOnly,
      subagentsRunning,
      allowBusySubmit,
      disabled: disabled || worktreeRemoved || workspaceSendBlocked,
      popupOpen: false,
      draftMode: draftActive,
      text: serializeCitationDraft(text, citations),
      attachmentCount: attachments.length,
    }),
  );

  const draftActions = showClearText ? (
    <div className="ms-1 me-1.5 flex shrink-0 items-center in-data-[composer-draft-actions]:me-0">
      <Button
        variant="ghost"
        size="xs"
        iconOnly
        label={t("Clear")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const field = ref.current;
          if (!field || !canMutateDraft() || composingRef.current) return;
          field.focus();
          // Recorded like a cut, so undo brings back the text and its attachments together.
          const generation = pasteGenerationRef.current - pasteFailuresRef.current;
          const borrowed = borrowedAttachmentIdsRef.current;
          const entry = {
            generation,
            before: {
              text: field.value,
              attachments: attachmentsRef.current,
              start: 0,
              end: field.value.length,
            },
            after: { text: "", attachments: [], start: 0, end: 0 },
            borrowed,
            native: false,
            inline: inlineActive,
          };
          attachmentCutHistory.current = [
            entry,
            ...attachmentCutHistory.current.filter((item) => item.generation === generation),
          ].slice(0, 12);
          draftRevisionRef.current += 1;
          restoreCutAttachments([], borrowed);
          setPasteError(null);
          userEditBeforeRef.current = null;
          if (field.value) {
            entry.native = applyUndoableTextareaEdit(field, "", 0, applyingAttachmentCut);
          }
          syncHasText("");
        }}
      >
        <X className="icon-xs" />
      </Button>
    </div>
  ) : null;

  return (
    <div
      ref={composerRoot}
      data-composer
      data-usage-guide="composer"
      data-usage-guide-active={hotkeys ? "true" : undefined}
      data-composer-reading={reading ? "true" : undefined}
      data-composer-expanded={expanded || undefined}
      style={{ "--composer-draft-max-height": `${COMPOSER_MAX_HEIGHT}px` } as CSSProperties}
      // In the docked pane the chain down to the draft is a shrinking column, so the action row
      // stays in view and only what sits above it gives way.
      className={`relative shrink-0 in-data-[session-composer=docked]:flex in-data-[session-composer=docked]:min-h-0 in-data-[session-composer=docked]:shrink in-data-[session-composer=docked]:flex-col ${shell || compact ? "" : "p-1.5 pt-0"}`}
      onMouseDown={disabled ? undefined : onFocus}
      onKeyDownCapture={disabled ? undefined : onComposerKeyDown}
    >
      {parentClosed ? (
        <p role="status" className="px-3 text-ui-caption text-(--ui-text-secondary)">
          {t("Preparing session checkpoint. Your draft is kept.")}
        </p>
      ) : null}
      {children}
      {hasProject && worktreeRemoved && onWorktreeChange ? (
        <WorktreePicker
          cwd={cwd}
          executionCwd={executionCwd}
          enabled={enabled && !busy && !disabled}
          worktreeRemoved
          onSelect={async (tree) => {
            const result = mutateParentInput(parentChanged, () => onWorktreeChange(tree));
            if (result === false) throw new Error("Session input is temporarily closed.");
            await result;
            requestAnimationFrame(() => {
              const active = document.activeElement;
              if (active === document.body || composerRoot.current?.contains(active))
                ref.current?.focus();
            });
          }}
          onManage={onManageWorktrees}
        />
      ) : null}
      {sessionId ? <WorkspaceRewindPreviewHost sessionId={sessionId} /> : null}
      {hasProject &&
      draftWorkspace &&
      workspaceCreationError &&
      (hideTopBar || hideBranchPicker) ? (
        <div className="px-3 py-2">
          <WorkspaceCreationStatus
            pending={false}
            error={workspaceCreationError}
            onRetry={workspaceCreation.refresh}
            onUseCurrentCheckout={
              workspaceHostUpdateRequired && enabled && !busy && onWorkspaceModeChange
                ? () => onWorkspaceModeChange("current")
                : undefined
            }
          />
        </div>
      ) : null}
      <TranscriptSelectionMenu
        side={expanded ? "bottom" : "top"}
        allowReprompt
        selection={translationSelection.selection}
        onDismiss={translationSelection.dismissSelection}
        onCopy={async () => {
          const selection = translationSelection.selection;
          if (!selection || ref.current?.value !== selection.value || !canMutateDraft())
            throw new Error("The selected draft text is no longer available.");
          const copied = selectedAttachments(selection.value, selection.start, selection.end);
          await copyMessage(copied?.text ?? selection.text, copied?.selected);
        }}
        onTranslate={(target, captured) => {
          if (!canMutateDraft()) return;
          const selection =
            (captured as ComposerTranslationSelection | undefined) ??
            translationSelection.selection;
          if (selection) setTranslationRequest({ selection, target });
        }}
      />
      {translationRequest ? (
        <TranslationResultDialog
          text={translationRequest.selection.text}
          surroundingText={repromptReference(
            translationRequest.selection.value,
            translationRequest.selection.start,
            translationRequest.selection.end,
          )}
          target={translationRequest.target}
          context={translationContext}
          anchor={translationRequest.selection.rect}
          side="top"
          onClose={() => setTranslationRequest(null)}
          onApply={(translation) => {
            if (!canMutateDraft()) throw new Error("Composer input is temporarily closed.");
            const el = ref.current;
            const selected = translationRequest.selection;
            if (!el || el.value !== selected.value) throw new Error("Draft changed");
            const history = translatedSelection(
              selected.value,
              selected.start,
              selected.end,
              translation,
            );
            translationHistoryRef.current = { epoch: translationScope.epoch, history };
            applyTextareaEdit(el, history.translated, selected.start + translation.length);
            el.focus();
          }}
        />
      ) : null}
      <ComposerNotices
        leading={notices}
        usageLimit={usageLimitInTranscript ? undefined : usageLimit}
        harness={harness}
        accountProvider={accountProvider}
        providerAccountId={providerAccountId}
        modelId={model}
        guard={(run) => mutateParentInput(parentChanged, run)}
        onUsageLimitResume={onUsageLimitResume}
        usageLimitResumeDisabled={busy || disabled}
        onUsageLimitResumeAtReset={onUsageLimitResumeAtReset}
        onUsageLimitDismiss={onUsageLimitDismiss}
        onSelectProviderAccount={onSelectProviderAccount}
        onSwitchModel={
          hideIdentityControls ? undefined : () => setModelPickerRequest((count) => count + 1)
        }
        onContinueWithModel={hideIdentityControls ? undefined : onUsageLimitContinueWithModel}
        pasteError={
          typeof pasteError === "string" && isVoiceSetupError(pasteError)
            ? t("Dictation setup is needed")
            : pasteError
        }
        pasteErrorAction={
          typeof pasteError === "string" ? <VoiceRecoveryAction message={pasteError} /> : undefined
        }
        sessionFolderError={sessionFolderError}
        sessionFolderMutationBlocked={sessionFolderMutationBlocked}
        onSessionFolderRecovered={(message) => {
          if (!message) setSessionFolderMutationBlocked(false);
          setSessionFolderError(message);
        }}
      />
      <MessageQueue
        parentSessionId={logicalParentSessionId}
        key={sessionId}
        sessionId={sessionId}
        messages={queuedMessages}
        steeringIds={queuedSteerIds}
        references={{
          names: skillNames,
          skillParts: skillTextParts,
          skillGroups,
          skillDetails,
          mentions: mentionIndex.labels,
          mcpTags: selectedMcp,
          onOpenFile,
          mailLabel: t("Mail"),
          allowMailTitles: mailEnabledHere,
        }}
        suggestions={{
          harness,
          executionCwd,
          projectCwd: cwd,
          sessionId,
          remote,
          runsHere,
          remotePlan: !!remoteFeatures?.plan,
          notesEnabled,
        }}
        status={queueStatus}
        canAttach={attachmentsSupported}
        remote={remote && !remoteFeatures?.steer}
        busy={busy}
        waitingOnSubagents={!busy && subagentsRunning}
        runningTarget={remote ? undefined : { harness, model, modelSettings, runningModelTarget }}
        account={{ harness, providerAccountId }}
        steerSupported={steerSupported}
        onDelete={onDeleteQueuedMessage}
        onEdit={onEditQueuedMessage}
        onStartEdit={onEditQueuedMessage ? startQueuedEdit : undefined}
        editingId={editingQueuedId}
        onEditingChange={onQueuedMessageEditingChange}
        onReorder={onReorderQueuedMessages}
        onSteer={onSteerQueuedMessage}
        onResume={onResumeQueue}
      />
      <div
        data-composer-frame=""
        // The minimum keeps two draft lines and the action row. Reading mode shows one line, where it
        // would leave a gap under the box.
        className={`relative overflow-visible in-data-[session-composer=docked]:flex in-data-[session-composer=docked]:flex-col ${reading ? "" : "in-data-[session-composer=docked]:min-h-[7rem] [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:min-h-[9.5rem]"}`}
      >
        {mcpPickerOpen ? (
          <ComposerSuggestions
            anchor={boxRef}
            below={shell}
            dialog={{
              label: t("Choose an MCP server"),
              onDismiss: (reason) => {
                mcpInsertAt.current = null;
                setMcpPickerOpen(false);
                if (reason === "escape") ref.current?.focus();
              },
            }}
          >
            <McpServerPicker
              connections={mcpCatalog.connections}
              harness={harness}
              claudeStatus={mcpStatus}
              loading={mcpLoading}
              error={mcpError}
              getDraftText={getAssistDraftText}
              cwd={executionCwd}
              onPick={(server) => {
                if (!canMutateDraft()) return;
                const el = ref.current;
                if (!el) return;
                const previous = selectedMcp.find(
                  (item) =>
                    item.server.provider === server.provider &&
                    item.server.name === server.name &&
                    item.server.scope === server.scope &&
                    item.server.configPath === server.configPath,
                );
                const tag = previous ?? newMcpTag(server, selectedMcp);
                if (!previous) setSelectedMcp((current) => [...current, tag]);
                if (!previous || !taggedMcpServers(el.value, [tag]).length) {
                  const at = Math.min(mcpInsertAt.current ?? el.selectionStart, el.value.length);
                  const before = el.value.slice(0, at);
                  const after = el.value.slice(at);
                  const leading = before && !/\s$/.test(before) ? " " : "";
                  const trailing = after && /^\s/.test(after) ? "" : " ";
                  const insertion = `${leading}${tag.token}${trailing}`;
                  const next = before + insertion + after;
                  el.value = next;
                  resizeComposer(el);
                  el.setSelectionRange(at + insertion.length, at + insertion.length);
                  draftRevisionRef.current += 1;
                  setDraft(next);
                  syncHasText(next);
                  setMention(null);
                }
                mcpInsertAt.current = null;
                setMcpPickerOpen(false);
                el.focus();
              }}
              onManage={() => {
                mcpInsertAt.current = null;
                setMcpPickerOpen(false);
                window.dispatchEvent(new Event("bycoda:open-mcp-settings"));
              }}
              onDismiss={(reason) => {
                mcpInsertAt.current = null;
                setMcpPickerOpen(false);
                if (reason === "escape") ref.current?.focus();
              }}
            />
          </ComposerSuggestions>
        ) : canUseSessionFolders && sessionFolderOpen ? (
          <ComposerSuggestions
            anchor={boxRef}
            below={shell}
            dialog={{
              label: t("Choose a session folder"),
              onDismiss: () => {
                setSessionFolderOpen(false);
                ref.current?.focus();
              },
            }}
          >
            <SessionFolderPicker
              folders={sessionFolders}
              saving={sessionFolderSaving}
              onPick={(target) => {
                if (
                  !canMutateDraft() ||
                  sessionFolderLoading.current ||
                  sessionFolderMutationBlocked
                )
                  return;
                sessionFolderLoading.current = true;
                setSessionFolderPending(true);
                setSessionFolderSaving(true);
                setSessionFolderError(null);
                void (async () => {
                  const result = await onPlaceInFolder?.(target);
                  if (result === false) return;
                  if (result && result.state === "unknown") {
                    setSessionFolderMutationBlocked(true);
                    setSessionFolderError(
                      t("Folder change outcome is unknown: {p0}", { p0: result.operationId }),
                    );
                    return;
                  }
                  if (result && result.state === "conflict") {
                    setSessionFolderError(t("Folder change conflicted; refresh before retrying."));
                    return;
                  }
                  if (result && result.state === "applied-unavailable") {
                    setSessionFolderMutationBlocked(true);
                    setSessionFolderError(
                      t("Folder change was applied, but refresh failed: {p0}", {
                        p0: result.operationId,
                      }),
                    );
                  }
                  setSessionFolderOpen(false);
                  setSessionFolderSelected(true);
                  const el = ref.current;
                  if (!el) return;
                  const cursor = el.selectionStart ?? el.value.length;
                  if (/^\s*\/add-to-folder$/i.test(el.value)) {
                    el.value = `${el.value} `;
                    resizeComposer(el);
                    setDraft(el.value);
                    syncHasText(el.value);
                    el.setSelectionRange(el.value.length, el.value.length);
                  } else {
                    el.setSelectionRange(cursor, cursor);
                  }
                  requestAnimationFrame(() => el.focus());
                })()
                  .catch((error: unknown) =>
                    setSessionFolderError({
                      title: t("Could not change the session folder."),
                      detail: errorText(error),
                    }),
                  )
                  .finally(() => {
                    sessionFolderLoading.current = false;
                    setSessionFolderPending(false);
                    setSessionFolderSaving(false);
                  });
              }}
              onDismiss={() => {
                setSessionFolderOpen(false);
                ref.current?.focus();
              }}
            />
          </ComposerSuggestions>
        ) : canUseSessionFolders && sessionFolderPending ? (
          <ComposerSuggestions anchor={boxRef} below={shell} solid>
            <Text as="p" size="caption" tone="secondary" className="px-3 py-2">
              {t("Loading folders…")}
            </Text>
          </ComposerSuggestions>
        ) : skillPickerOpen ? (
          <ComposerSuggestions anchor={boxRef} below={shell} matchComposer>
            <SkillPicker
              skills={rankedSkills}
              prefix={slash?.trigger ?? "/"}
              query={slash?.query ?? ""}
              active={skillActive}
              onActive={setSkillActive}
              onPick={pickSkill}
            />
          </ComposerSuggestions>
        ) : null}
        {mentionOpen && !pickerOpen ? (
          <ComposerSuggestions anchor={boxRef} below={shell} solid matchComposer>
            <FileMentionPicker
              files={rankedFiles}
              query={mention?.query ?? ""}
              active={mentionActive}
              loading={
                serversLoading ||
                mailLoading ||
                workItemsLoading ||
                mentionScopeLoading ||
                fileRankingPending ||
                (!serversScoped &&
                  !mailScoped &&
                  !workItemsScoped &&
                  !mentionScope &&
                  indexMentionFiles &&
                  peekProjectFiles(executionCwd) == null)
              }
              workItemsScoped={workItemsScoped}
              scope={mentionScope}
              mailScoped={mailScoped}
              includeMail={mailAvailable}
              serversScoped={serversScoped}
              includeServers={serversAvailable}
              includeWorkItems={workItemsAvailable}
              workItemsFailure={workItemsFailure}
              failed={serversScoped ? serversFailed : mailScoped ? mailFailed : filesFailed}
              indexNotice={filesIndexNotice}
              onRetry={serversScoped ? retryServers : mailScoped ? retryMail : retryFiles}
              includeNotes={runsHere && notesEnabled}
              onActive={setMentionActive}
              onPick={pickMention}
            />
          </ComposerSuggestions>
        ) : null}
        <div
          ref={boxRef}
          data-composer-box
          data-ui-focus-group=""
          data-ui-focus-quiet=""
          onPointerDown={focusFromComposerSpace}
          onDrop={(event) => {
            if (liveQuestionActive) {
              liveQuestion.handleDropLimit(event);
              return;
            }
            const tooLong = dropLimitNotice(event, ref.current, attachmentsSupported && !shell);
            if (!tooLong) return;
            event.preventDefault();
            setPasteError(tooLong);
          }}
          data-composer-editing={resendEdited || editingQueuedMessage ? "" : undefined}
          data-composer-editing-queued={editingQueuedMessage ? "" : undefined}
          // z-10: in-pane stacking above sibling layers; no in-pane layer scale exists, so the literal stays.
          {...surfaceAttributes(
            { variant: "floating" },
            `relative z-(--layer-pane-sheet) rounded-xl border in-data-[session-composer=docked]:flex in-data-[session-composer=docked]:min-h-0 in-data-[session-composer=docked]:flex-col ${resendEdited || editingQueuedMessage ? "edit-last-turn-composer" : ""}`,
          )}
        >
          {/* Everything above the action row. In a short docked pane this part scrolls, so
              Send and Stop never leave it. */}
          {/* A question scrolls by itself, so the answer field below it stays in view. In a short
              pane the draft gives up its spare line first, then the files scroll. */}
          <div
            data-composer-body=""
            className="in-data-[session-composer=docked]:flex in-data-[session-composer=docked]:min-h-0 in-data-[session-composer=docked]:flex-col in-data-[session-composer=docked]:overflow-y-auto in-data-[session-composer=docked]:overscroll-contain *:shrink-0 [&>[data-composer-question-dock]]:min-h-12 [&>[data-composer-question-dock]]:shrink [&>[data-composer-question-dock]]:overflow-y-auto [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[--composer-draft-max-height:4rem] [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[--composer-field-min:calc(1lh_+_1.5rem)] [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[&_.cm-content]:min-h-0! [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[&>[data-composer-chips]]:min-h-14 [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[&>[data-composer-chips]]:shrink [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:[&>[data-composer-chips]]:overflow-y-auto"
          >
            {liveQuestionActive ? (
              <ComposerQuestionDock
                mode="live"
                controller={liveQuestion}
                inlineQuestions={printed}
                onFocusComposer={() => requestAnimationFrame(() => ref.current?.focus())}
              />
            ) : inlineChoices && !editingQueuedMessage && !resendEdited ? (
              <ComposerQuestionDock
                mode="inline"
                choices={inlineChoices}
                selectedValue={activeChoiceValue}
                disabled={disabled || parentClosed}
                onSelect={(value) => {
                  setChoicePick({ blockId: inlineChoices.blockId, value });
                }}
                onDismiss={
                  onInlineChoicesDismiss
                    ? () => {
                        setChoicePick(null);
                        onInlineChoicesDismiss();
                        requestAnimationFrame(() => ref.current?.focus());
                      }
                    : undefined
                }
                onFocusComposer={() => requestAnimationFrame(() => ref.current?.focus())}
                onSubmitSelected={() => submit(ref.current?.value ?? "")}
              />
            ) : null}
            {editingQueuedMessage ? (
              <Text
                as="div"
                size="caption"
                tone="secondary"
                data-composer-queued-edit-bar=""
                className="flex items-center gap-1.5 px-3 pt-2 font-medium"
              >
                <Pencil className="icon-xs shrink-0" aria-hidden="true" />
                <span className="truncate">{t("Edit queued message")}</span>
              </Text>
            ) : null}
            <ComposerCitations
              citations={citations}
              disabled={parentClosed || !!submission || finishing !== null}
              disabledReason={
                parentClosed
                  ? t("Preparing session checkpoint. Your draft is kept.")
                  : t("Wait for the current action to finish.")
              }
              onChange={changeCitations}
              drafts={citationCommentDrafts}
            />
            {liveQuestionActive &&
            liveQuestion.question &&
            (liveQuestion.selectedChips.length > 0 ||
              (liveQuestion.canAttach && liveQuestion.files.length > 0)) ? (
              <div data-composer-chips="" className="flex items-start px-3 pt-1.5">
                <div className="flex min-w-0 flex-1 flex-wrap gap-1.5 pt-0.5">
                  {liveQuestion.selectedChips.map((chip) => (
                    <Badge
                      key={chip.id}
                      tone="accent"
                      size="xs"
                      truncate
                      className="max-w-full"
                      removeLabel={t("Clear selection")}
                      onRemove={() => {
                        liveQuestion.removeSelectedOption(chip.id);
                        requestAnimationFrame(() => ref.current?.focus());
                      }}
                    >
                      {chip.label}
                    </Badge>
                  ))}
                  {liveQuestion.canAttach && liveQuestion.files.length > 0 ? (
                    <QuestionAttachmentList
                      files={liveQuestion.files}
                      held={liveQuestion.held}
                      questionId={liveQuestion.question.id}
                      update={liveQuestion.updateDraft}
                      busy={liveQuestion.setReadingAttachments}
                      error={liveQuestion.setAttachmentNotice}
                      flight={liveQuestionAttachmentFlight}
                    />
                  ) : null}
                </div>
              </div>
            ) : !liveQuestionActive && (attachments.length > 0 || selectedChoice) ? (
              // Draft actions take the chip row's top-right corner so the text keeps its full width.
              <div
                data-composer-chips=""
                className={`flex items-start ps-3 pt-1.5 ${draftActions ? "" : "pe-3"}`}
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-start gap-(--ui-space-1) pt-0.5">
                  {selectedChoice && inlineChoices ? (
                    <Badge
                      tone="accent"
                      size="xs"
                      truncate
                      className="max-w-full"
                      removeLabel={t("Clear selection")}
                      onRemove={() => {
                        setChoicePick({
                          blockId: inlineChoices.blockId,
                          value: COMPOSER_CHOICE_OTHER,
                        });
                        requestAnimationFrame(() => ref.current?.focus());
                      }}
                    >
                      {selectedChoice.insertText}
                    </Badge>
                  ) : null}
                  {attachments.map((file, index) => (
                    <AttachmentChip
                      key={file.id}
                      attachment={file}
                      token={tokens[index]}
                      draft={{ projectRoot: executionCwd }}
                      onInsertToken={
                        !shell && inlineAttachments?.has(file.id)
                          ? undefined
                          : () => insertAttachmentToken(file.id)
                      }
                      onRemove={() => removeAttachment(file.id)}
                      onReturnToText={() => ref.current?.focus()}
                    />
                  ))}
                </div>
                {draftActions}
              </div>
            ) : null}

            {inboxCard ? (
              <InboxMiniCard
                card={inboxCard}
                onDismiss={
                  onInboxCardDismiss
                    ? () => mutateParentInput(parentChanged, onInboxCardDismiss)
                    : undefined
                }
              />
            ) : null}

            {noteCard ? (
              <NoteMiniCard
                card={noteCard}
                onDismiss={
                  onNoteCardDismiss
                    ? () => mutateParentInput(parentChanged, onNoteCardDismiss)
                    : undefined
                }
              />
            ) : null}

            {handoffCard ? (
              <HandoffMiniCard
                card={handoffCard}
                onDismiss={
                  onHandoffCardDismiss
                    ? () => mutateParentInput(parentChanged, onHandoffCardDismiss)
                    : undefined
                }
              />
            ) : null}

            {readingAttachments && !liveQuestionActive ? (
              <LoadingText inset="row">{t("Adding attachment…")}</LoadingText>
            ) : null}
            {expanded && (
              <ComposerFormatting
                field={ref}
                busy={busy}
                disabled={disabled || parentClosed}
                canEdit={canMutateDraft}
              />
            )}
            <div
              data-composer-editor=""
              className={
                liveQuestionActive && !liveQuestion.acceptsExternalText
                  ? "hidden"
                  : "flex items-start @container [&_:is(.composer-field,.composer-highlight)]:w-[100cqi] [&_:is(.composer-field,.composer-highlight)]:pe-[calc(100cqi-100%+var(--ui-space-3))] [&_.cm-scroller]:w-[100cqi] [&_.cm-scroller]:pe-[calc(100cqi-100%)]"
              }
            >
              <div className="relative min-w-0 flex-1">
                {suggestion && (
                  <MessageSuggestion
                    id={suggestionId}
                    draft={draftText}
                    text={suggestion}
                    shell={!!shell}
                  />
                )}
                <ComposerDraftPaint
                  draftText={draftText}
                  painted={!liveQuestionActive && !plainDraft && !inlineActive}
                  shell={!!shell}
                  cwd={cwd}
                  highlightRef={highlightRef}
                  syncHighlightScroll={syncHighlightScroll}
                  publishDraft={publishDraft}
                  field={ref}
                  attachmentProjectRoot={executionCwd}
                  references={{
                    expanded,
                    names: skillNames,
                    skillParts: skillTextParts,
                    skillGroups,
                    skillDetails,
                    mentions: mentionIndex.labels,
                    mcpTags: selectedMcp,
                    attachments,
                    citations: citations.length,
                    citationSources: citations,
                    onOpenFile,
                    mailLabel: t("Mail"),
                    allowMailTitles: mailEnabledHere,
                  }}
                  label={inputAriaLabel ?? t("Message")}
                  placeholder={composerPlaceholder}
                  readOnly={parentClosed || (liveQuestionActive && liveQuestion.held)}
                  disabled={disabled}
                  disabledReason={
                    parentClosed
                      ? t("Preparing session checkpoint. Your draft is kept.")
                      : liveQuestionActive && liveQuestion.held
                        ? (liveQuestion.submitDisabledReason ??
                          t("Wait for the current action to finish."))
                        : disabled
                          ? (actionBlockedReason ?? t("Wait for the current action to finish."))
                          : undefined
                  }
                  spellCheck={spelling}
                  onInlineAttachments={setInlineAttachments}
                  onRemoveAttachment={removeAttachment}
                  citationCommentDrafts={citationCommentDrafts}
                  onChangeCitations={changeCitations}
                />
                {/* ui-drift-ignore: raw-native-control -- bespoke composer editor: overlay highlight, auto-resize, mention/skill keyboard */}
                <textarea
                  ref={ref}
                  hidden={inlineActive}
                  aria-hidden={inlineActive || undefined}
                  readOnly={parentClosed || (liveQuestionActive && liveQuestion.held)}
                  data-ui-focus="group"
                  data-composer-empty={navigationEmpty ? "true" : undefined}
                  data-composer-plain={liveQuestionActive || plainDraft ? "true" : undefined}
                  style={{ textIndent: liveQuestionActive ? undefined : modeIndent }}
                  rows={reading ? 1 : 2}
                  // A group chip hides its source slug, which the spellchecker would still underline.
                  spellCheck={spelling && !hasGroupToken}
                  autoCorrect={spelling ? "on" : "off"}
                  defaultValue={mountDraft}
                  placeholder={suggestion ? "" : composerPlaceholder}
                  aria-describedby={suggestion ? suggestionId : undefined}
                  aria-label={
                    liveQuestionActive ? composerPlaceholder : (inputAriaLabel ?? t("Message"))
                  }
                  disabled={disabled}
                  className={`composer-field relative max-h-(--composer-draft-max-height) w-full resize-none overflow-x-hidden whitespace-pre-wrap wrap-break-word bg-transparent px-3 text-ui-body leading-5.5 placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap font-sans ${
                    shell ? "py-4" : "py-3"
                  }`}
                  onFocus={onFocus}
                  onKeyDown={onKeyDown}
                  onCopy={(event) => copySelection(event, false)}
                  onCut={(event) => copySelection(event, true)}
                  onPaste={onPaste}
                  onScroll={(e) => syncHighlightScroll(e.currentTarget)}
                  onClick={(e) => syncTokensFromTextarea(e.currentTarget)}
                  onKeyUp={(e) => syncTokensFromTextarea(e.currentTarget, true)}
                  onSelect={(e) => syncTokensFromTextarea(e.currentTarget, true)}
                  onInput={(e) => {
                    const el = e.currentTarget;
                    if (liveQuestionActive) {
                      if (!liveQuestion.applyExternalText(el.value)) {
                        el.value = liveQuestion.externalTextValue;
                        liveQuestion.onRejectedInput();
                        return;
                      }
                      inputResize.schedule(el);
                      setDraft(el.value);
                      syncHasText(el.value);
                      syncTokensFromTextarea(el);
                      return;
                    }
                    if (!parentChanged.canMutate()) {
                      parentChanged();
                      return;
                    }
                    const history = currentTranslationHistory();
                    pastePoints.follow(el.value);
                    if (history && el.value !== history.original && el.value !== history.translated)
                      translationHistoryRef.current = null;
                    // A user edit that took a token out of the text takes its
                    // attachment with it; the rest renumber like a chip removal.
                    const before = userEditBeforeRef.current;
                    userEditBeforeRef.current = null;
                    const { inputType } = e.nativeEvent as InputEvent;
                    const undo = inputType === "historyUndo";
                    const cut =
                      (undo || inputType === "historyRedo") &&
                      findAttachmentCut(undo, before ?? draftTextRef.current, el.value);
                    if (cut) {
                      const version = undo ? cut.before : cut.after;
                      restoreCutAttachments(version.attachments, cut.borrowed);
                      el.setSelectionRange(version.start, version.end);
                    } else if (before !== null && !applyingAttachmentCut.current) {
                      const files = attachmentsRef.current;
                      for (const index of attachmentsDroppedByEdit(before, el.value, files)) {
                        removeAttachment(files[index].id);
                      }
                    }
                    // A file comment goes with its last token and returns when undo restores it.
                    if (before !== null)
                      replaceCitations(citationsAfterEdit(before, el.value, citationsRef.current));
                    if (enterBtwFromPrefix(el)) return;
                    inputResize.schedule(el);
                    draftRevisionRef.current += 1;
                    setDraft(el.value);
                    setSelectedMcp((current) => {
                      const retained = current.filter(
                        (tag) => taggedMcpServers(el.value, [tag]).length > 0,
                      );
                      return retained.length === current.length ? current : retained;
                    });
                    const btwBlockedByAttachments =
                      Boolean(onBtwCommand) &&
                      consumeBtwPrefix(el.value) != null &&
                      (Boolean(inboxCard || noteCard || handoffCard) ||
                        attachmentsRef.current.length > 0 ||
                        liveCitations(citationsRef.current).length > 0);
                    setPasteError(
                      btwBlockedByAttachments
                        ? t(
                            "Side questions take text only. Remove the attachments or card, or send this without /btw.",
                          )
                        : null,
                    );
                    if (sessionFolderSelected && !consumeSessionFolderCommand(el.value).matched) {
                      setSessionFolderSelected(false);
                    }
                    syncHasText(el.value);
                    syncTokensFromTextarea(el);
                  }}
                />
                <ComposerDictationPreview field={ref} chat={sessionId} />
              </div>
              {draftActions &&
              !liveQuestionActive &&
              attachments.length === 0 &&
              !selectedChoice ? (
                <div
                  data-composer-draft-actions
                  className="relative mt-1.5 me-[calc(var(--ui-scrollbar-size)+0.375rem)]"
                >
                  {draftActions}
                </div>
              ) : null}
            </div>
          </div>

          {/* The clone row already says why Send waits and how to release it. */}
          {sendNotice &&
          !projectCloneRow &&
          hasValue &&
          !liveQuestionActive &&
          !editingQueuedMessage &&
          (!waitsQuietly || sendTriedWhileWaiting) ? (
            <LiveText
              text={sendNotice}
              size="caption"
              tone={waitsQuietly ? "muted" : "warning"}
              className="block px-3 pt-1"
            />
          ) : null}

          <div
            ref={composerControls}
            className="composer-controls flex items-center gap-1 px-2 pb-2"
            data-busy={busy || undefined}
          >
            {queuedMessages.length === 0 ? (
              <DeliveryProgressIndicator sessionId={sessionId} />
            ) : null}
            <div
              data-composer-model-controls
              data-usage-guide="model-controls"
              className="composer-toolbar flex min-w-0 flex-1 items-center"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
                {!hideIdentityControls ? (
                  <MemoModelPicker
                    contextWindow={context?.window}
                    harness={harness}
                    model={model}
                    values={modelSettings}
                    allowedHarnesses={allowedModelHarnesses}
                    project={cwd}
                    compactIdentity
                    showEffortSummary
                    hotkeys={hotkeys && enabled}
                    openRequest={(modelPickerOpenRequest ?? 0) + modelPickerRequest}
                    sendBlockedRequest={sendBlockedRequest}
                    onSendWhenReady={onSendWhenReady}
                    closeOnPick={Boolean(usageLimit)}
                    accountId={providerAccountId}
                    accountChoices={Boolean(onSelectProviderAccount)}
                    accessMode={settingsInModelPicker && harness !== "fx" ? runtimeMode : undefined}
                    accessBusy={settingsInModelPicker && busy}
                    onAccessModeChange={onPickerAccessChange}
                    modeControl={settingsInModelPicker ? modeControl : undefined}
                    extrasDisabled={disabled || !onModelSettingsChange}
                    extrasDisabledReason={
                      disabled
                        ? "Settings are locked while this conversation is updating."
                        : onModelSettingsChange
                          ? undefined
                          : "Settings can't be changed here."
                    }
                    onChange={onPickerModelChange}
                    onSettingsChange={onPickerSettingsChange}
                    onClose={onPickerClose}
                    assistContext={modelAssistContext}
                  />
                ) : null}
                {/* Chat settings "Extras summary"; the menu stays complete. */}
                {extrasBeside &&
                !hideIdentityControls &&
                !compact &&
                !disabled &&
                onModelSettingsChange ? (
                  <ModelControlPills
                    harness={harness}
                    model={model}
                    values={modelSettings}
                    omitEffort
                    onSettingsChange={onPickerSettingsChange}
                    onClose={onPickerClose}
                  />
                ) : null}
                {/* A narrow composer keeps access in the model panel; a mode other than the
                    default stays in sight here as well. */}
                {!hideIdentityControls &&
                (!settingsInModelPicker || runtimeMode !== DEFAULT_RUNTIME_MODE) &&
                !compact &&
                harness !== "fx" ? (
                  <AccessPicker
                    value={runtimeMode}
                    busy={busy}
                    toolbar
                    unavailable={unavailableRuntimeModes(harness)}
                    onChange={onPickerAccessChange}
                    onClose={() => ref.current?.focus()}
                  />
                ) : null}
                {settingsInModelPicker ? null : modeControl}
                {hideTopBar || hideBranchPicker ? sessionDirectoryPicker : null}
              </div>
            </div>
            <ComposerAddMenu
              className={compact ? "hidden" : undefined}
              usageGuide="composer-plus"
              uploadUnavailable={
                liveQuestionActive
                  ? !liveQuestion.canAttach
                    ? remote && !remoteFeatures?.questionAttachments
                      ? t("Update this machine’s host to attach files")
                      : !harnessSupportsAttachments(harness)
                        ? t("{p0} does not support attachments", { p0: HARNESS_TITLE[harness] })
                        : (liveQuestion.attachUnavailableReason ??
                          t("This question does not accept file attachments."))
                    : liveQuestion.held
                      ? liveQuestion.readingAttachments
                        ? t("Wait for the current attachments to finish loading")
                        : t("Wait for the current action to finish.")
                      : liveQuestion.files.length >= MAX_ATTACHMENTS
                        ? t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS })
                        : undefined
                  : attachmentsSupported
                    ? undefined
                    : remote && !remoteFeatures?.attachments
                      ? t("Update this machine’s host to attach files")
                      : t("{p0} does not support attachments", { p0: HARNESS_TITLE[harness] })
              }
              onUpload={() => {
                if (liveQuestionActive) {
                  liveQuestion.handlePickFiles();
                  return;
                }
                if (canMutateDraft()) attachFromPicker();
              }}
            />
            {!compact && !liveQuestionActive ? (
              <DecisionAssistTrigger<Record<string, string>>
                kind="context"
                iconOnly
                size="sm"
                label={t("Suggest relevant context")}
                cwd={executionCwd}
                scopeKey={`${sessionId ?? ""}:${draftResetToken}`}
                disabled={disabled}
                disabledReason={t("Settings are locked while this conversation is updating.")}
                buildDraft={() => {
                  const projectFiles = (peekProjectFiles(executionCwd) ?? []).map(
                    (file) => file.relative,
                  );
                  return buildContextAssistDraft({
                    draftText: getAssistDraftText(),
                    attachments: attachmentsRef.current,
                    projectFiles,
                    blocks: contextBlocks ?? [],
                    contextUsage: context,
                    canCompact:
                      compactSupported && !worktreeRemoved && !busy && Boolean(onCompactContext),
                    labels: {
                      keepCurrent: t("Keep current context"),
                      compactContext: t("Compact now"),
                    },
                  }).draft;
                }}
                canApply={(choiceId, snapshot) => {
                  if (choiceId === "keep_current") return true;
                  if (choiceId === "compact_context") {
                    return compactSupported && !worktreeRemoved && !busy && onCompactContext
                      ? true
                      : t("Wait for the current operation to finish");
                  }
                  return Boolean(snapshot?.[choiceId] && canMutateDraft());
                }}
                onApply={(choiceId, snapshot) => {
                  if (choiceId === "keep_current") return;
                  if (choiceId === "compact_context") {
                    if (compactSupported && !worktreeRemoved && !busy && onCompactContext) {
                      mutateParentInput(parentChanged, onCompactContext);
                    }
                    return;
                  }
                  const filePath = snapshot?.[choiceId];
                  if (!filePath || !canMutateDraft()) return;
                  const el = ref.current;
                  if (!el) return;
                  const before = el.value;
                  if (before.includes(`@${filePath}`)) {
                    el.focus();
                    return;
                  }
                  const leading = before && !/\s$/.test(before) ? " " : "";
                  const insertion = `${leading}@${filePath} `;
                  const next = before + insertion;
                  el.value = next;
                  resizeComposer(el);
                  el.setSelectionRange(next.length, next.length);
                  draftRevisionRef.current += 1;
                  setDraft(next);
                  syncHasText(next);
                  el.focus();
                }}
              />
            ) : null}
            {!compact && operatorActive ? (
              <ModeCommandPill
                name={OPERATOR_COMMAND.name}
                onClear={() => {
                  if (!canMutateDraft()) return;
                  setOperatorSelected(false);
                  clearLeadingMode(OPERATOR_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && orchestrationActive ? (
              <ModeCommandPill
                name={ORCHESTRATOR_COMMAND.name}
                onClear={() => {
                  if (!canMutateDraft()) return;
                  setOrchestrationSelected(false);
                  clearLeadingMode(ORCHESTRATOR_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && planActive ? (
              <ModeCommandPill
                name={PLAN_COMMAND.name}
                onClear={() => {
                  if (!canMutateDraft()) return;
                  setPlanSelected(false);
                  clearLeadingMode(PLAN_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && draftActive ? (
              <ModeCommandPill
                name={DRAFT_COMMAND.name}
                onClear={() => {
                  setDraftSelected(false);
                  clearLeadingMode(DRAFT_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}

            {resendEdited ? (
              <Button
                variant="ghost"
                type="button"
                shortcut={expanded ? undefined : "Esc"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={exitEditMode}
                className="shrink-0"
              >
                <X className="icon-sm" strokeWidth={1.5} />
                <span>{t("Cancel edit")}</span>
              </Button>
            ) : null}
            {editLastTurnSupported &&
            lastTurnRecall &&
            !busy &&
            !resendEdited &&
            !editingQueuedMessage &&
            navigationEmpty ? (
              <Button
                variant="ghost"
                motion="none"
                iconOnly
                label={t("Rewind and edit")}
                shortcut={expanded ? undefined : "Esc Esc"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={recallLastTurn}
                disabled={disabled || worktreeRemoved}
                disabledReason={worktreeRemoved ? undefined : t("Action unavailable.")}
              >
                <Undo2 className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
            <div
              className="composer-send-controls flex shrink-0 items-center gap-1"
              data-usage-guide="send-controls"
            >
              {!hideTopBar ? (
                <ContextMeter
                  usage={context}
                  contextBlocks={contextBlocks}
                  empty={contextEmpty}
                  sessionUsage={sessionUsage}
                  onCompact={
                    compactSupported && !worktreeRemoved && onCompactContext
                      ? () => mutateParentInput(parentChanged, onCompactContext)
                      : undefined
                  }
                  compactDisabled={busy}
                  working={busy && enabled}
                  sessionAssist={sessionAssistValue}
                />
              ) : null}
              {/* Dictation announces its status and shows it in the mic's fixed-size control. */}
              <div className="contents [&>[role=status]]:sr-only">
                <DictationButton
                  ref={dictationRef}
                  sessionId={sessionId}
                  title={sessionTitle}
                  projectId={projectKey(cwd)}
                  editorRef={ref}
                  selected={enabled && hotkeys}
                  // Without the focus only an empty draft may go: the owner cannot see it.
                  sendOnReleaseReady={(background) =>
                    canMutateDraft() &&
                    !liveQuestionActive &&
                    (!background ||
                      (!ref.current?.value.trim() &&
                        !attachmentsRef.current.length &&
                        !citationsRef.current.length &&
                        !inboxCard &&
                        !noteCard &&
                        !handoffCard))
                  }
                  onSendOnRelease={() => submit(ref.current?.value ?? "")}
                  disabled={
                    disabled ||
                    (liveQuestionActive && (liveQuestion.held || !liveQuestion.acceptsExternalText))
                  }
                  onText={(text, final, run, raw) => {
                    const el = ref.current;
                    if (!el) return;
                    if (liveQuestionActive) {
                      if (!liveQuestion.held && liveQuestion.acceptsExternalText)
                        insertDictatedText(el, text, final, run, raw);
                      else keepDictatedText(el, text, final, run, raw);
                      return;
                    }
                    if (canMutateDraft()) insertDictatedText(el, text, final, run, raw);
                    // The draft cannot change now. Final text waits for Insert.
                    else keepDictatedText(el, text, final, run, raw);
                  }}
                  onError={liveQuestionActive ? liveQuestion.setAttachmentNotice : setPasteError}
                />
              </div>
              {liveQuestionActive && liveQuestion.presentation ? (
                <>
                  <Button
                    variant="primary"
                    tone="accent"
                    size="sm"
                    type="submit"
                    disabled={!liveQuestion.ready || liveQuestion.held}
                    disabledReason={liveQuestion.submitDisabledReason}
                    loading={
                      liveQuestion.leadingIcon
                        ? liveQuestion.sending && !liveQuestion.presentation.dismissing
                        : undefined
                    }
                    loadingLabel={
                      liveQuestion.leadingIcon &&
                      liveQuestion.sending &&
                      !liveQuestion.presentation.dismissing
                        ? liveQuestion.presentation.pendingLabel
                        : undefined
                    }
                    startIcon={
                      liveQuestion.leadingIcon ? (
                        <liveQuestion.presentation.SubmitIcon
                          className="icon-sm"
                          strokeWidth={1.5}
                        />
                      ) : undefined
                    }
                    endIcon={
                      liveQuestion.leadingIcon ? undefined : (
                        <liveQuestion.presentation.SubmitIcon
                          className="icon-sm"
                          strokeWidth={1.5}
                        />
                      )
                    }
                    stableWidth={false}
                    aria-describedby={
                      liveQuestion.presentation.status ? liveQuestion.statusId : undefined
                    }
                    onClick={(event) => {
                      event.preventDefault();
                      liveQuestion.continueCurrent();
                    }}
                  >
                    {liveQuestion.presentation.submitLabel}
                  </Button>
                  {busy && onStop ? (
                    <Button
                      variant="secondary"
                      tone="danger"
                      size="sm"
                      motion="none"
                      iconOnly
                      label={t("Stop")}
                      shortcut={stopShortcut ? `${stopShortcut} / Ctrl+C` : "Ctrl+C"}
                      data-usage-guide="stop-button"
                      loading={stopping}
                      loadingLabel={t("Stopping…")}
                      onClick={stopPendingSend}
                    >
                      <Square className="icon-sm fill-current" strokeWidth={1.5} />
                    </Button>
                  ) : null}
                </>
              ) : editingQueuedMessage ? (
                <div className="flex items-center gap-1" data-composer-queued-edit-actions="">
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    shortcut={expanded ? undefined : "Esc"}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={cancelQueuedEdit}
                  >
                    {t("Cancel")}
                  </Button>
                  <Button
                    variant="primary"
                    tone="accent"
                    size="sm"
                    type="button"
                    shortcut={sendShortcut}
                    disabled={!hasValue || worktreeRemoved || disabled || parentClosed}
                    disabledReason={actionBlockedReason ?? t("Action unavailable.")}
                    startIcon={<Check className="icon-sm" strokeWidth={1.5} />}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={saveQueuedEdit}
                  >
                    {t("Save")}
                  </Button>
                </div>
              ) : (
                <ComposerAction
                  sendShortcut={sendShortcut}
                  busy={busy}
                  submitting={submittingAction}
                  finishing={finishing !== null}
                  sendingLabel={sendingLabel}
                  disabled={actionDisabled}
                  hasValue={hasValue && !worktreeRemoved}
                  allowBusySubmit={allowBusySubmit}
                  label={draftActive ? t("Save draft") : t("Send")}
                  followUpAction={
                    draftActive
                      ? undefined
                      : !steerSupported ||
                          resolveFollowUpRoute({
                            busy,
                            worktreePreparing,
                            intent: planActive
                              ? "plan"
                              : orchestrationActive
                                ? "orchestrate"
                                : "default",
                            operatorCommand: operatorActive,
                            backgroundTaskCount,
                            backgroundOnly,
                            requested: "steer",
                          }) === "queue"
                        ? "queue"
                        : "steer"
                  }
                  blockedReason={actionBlockedReason}
                  refusedReason={refusedReason}
                  onSend={() => submit(ref.current?.value ?? "")}
                  onResume={showResume ? resumeTurn : undefined}
                  onQueue={queueable ? () => submit(ref.current?.value ?? "", true) : undefined}
                  queueShortcut={queueShortcut}
                  stopShortcut={!expanded && stopShortcut ? `${stopShortcut} / Ctrl+C` : "Ctrl+C"}
                  stopping={stopping}
                  onStop={stopPendingSend}
                />
              )}
            </div>
          </div>
        </div>
        {!hideTopBar && hideBranchPicker && (machinePicker || projectContextPicker) ? (
          <div
            data-composer-secondary=""
            data-composer-attention={workspaceNeedsAttention ? "" : undefined}
            role="group"
            aria-label={t("Chat workspace")}
            className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 px-2 py-0.5 in-data-[session-composer=docked]:min-h-0 in-data-[session-composer=docked]:overflow-y-auto [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:flex-nowrap [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:overflow-x-auto"
          >
            {machinePicker?.(!!submission || finishing !== null || busy)}
            {projectContextPicker}
          </div>
        ) : null}
        {!hideTopBar && !hideBranchPicker ? (
          <Text
            as="div"
            size="inherit"
            tone="secondary"
            data-composer-workspace
            data-composer-secondary=""
            data-composer-attention={workspaceNeedsAttention ? "" : undefined}
            onPointerDown={focusFromComposerSpace}
            role="group"
            aria-label={t("Chat workspace")}
            className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 px-2 py-0.5 in-data-[session-composer=docked]:min-h-0 in-data-[session-composer=docked]:overflow-y-auto [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:flex-nowrap [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:overflow-x-auto"
          >
            <div
              data-composer-workspace-controls
              className="flex min-w-0 flex-1 flex-wrap items-center justify-start gap-x-1 gap-y-1 [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:flex-nowrap [@container_session-pane_(block-size<28rem)]:in-data-[session-composer=docked]:overflow-x-auto"
            >
              {machinePicker?.(!!submission || finishing !== null || busy)}
              {projectContextPicker}
              {hasProject && draftWorkspace && onWorkspaceModeChange && onWorktreeBaseChange ? (
                <>
                  {workspaceCreationError ? (
                    <WorkspaceIdentity worktree={workspaceCreation.mode === "worktree"} />
                  ) : (
                    <WorkspacePicker
                      alignBase="inline"
                      cwd={executionCwd}
                      mode={workspaceCreation.mode}
                      base={resolvedWorktreeBase}
                      enabled={enabled && !busy}
                      pending={workspaceCreation.pending}
                      onModeChange={(...args) =>
                        mutateParentInput(parentChanged, () => onWorkspaceModeChange?.(...args))
                      }
                      onBaseChange={(...args) =>
                        mutateParentInput(parentChanged, () => onWorktreeBaseChange?.(...args))
                      }
                      baseRemote={worktreeBaseRemote}
                      onBaseRemoteChange={
                        onWorktreeBaseRemoteChange
                          ? (remote) =>
                              mutateParentInput(parentChanged, () =>
                                onWorktreeBaseRemoteChange(remote),
                              )
                          : undefined
                      }
                      previousWorktree={
                        onWorktreeChange
                          ? {
                              project: cwd ?? executionCwd,
                              sessionId,
                              getSessions,
                              onSelect: async (...args) => {
                                const result = mutateParentInput(parentChanged, () =>
                                  onWorktreeChange(...args),
                                );
                                if (result === false)
                                  throw new Error("Session input is temporarily closed.");
                                await result;
                              },
                            }
                          : undefined
                      }
                      onClose={() => ref.current?.focus()}
                    />
                  )}
                  {workspaceCreation.mode === "current" ? (
                    <div className="flex min-w-0 justify-end">
                      <BranchPicker
                        cwd={executionCwd}
                        branch={branch}
                        hideWithoutRepository
                        enabled={enabled && !busy}
                        onChange={
                          onBranchChange
                            ? () => {
                                mutateParentInput(parentChanged, onBranchChange);
                              }
                            : undefined
                        }
                        onSelectWorktree={
                          onWorktreeChange
                            ? async (...args) => {
                                const result = mutateParentInput(parentChanged, () =>
                                  onWorktreeChange(...args),
                                );
                                if (result === false)
                                  throw new Error("Session input is temporarily closed.");
                                await result;
                              }
                            : undefined
                        }
                        onClose={() => ref.current?.focus()}
                      />
                    </div>
                  ) : null}
                </>
              ) : hasProject && !worktreeRemoved ? (
                <>
                  {onWorktreeChange ? (
                    <WorkspaceIdentity worktree={pathKey(cwd) !== pathKey(executionCwd)} />
                  ) : null}
                  <div className="flex min-w-0 justify-end">
                    <BranchPicker
                      cwd={executionCwd}
                      branch={branch}
                      hideWithoutRepository
                      enabled={enabled && !busy}
                      onChange={
                        onBranchChange
                          ? () => {
                              mutateParentInput(parentChanged, onBranchChange);
                            }
                          : undefined
                      }
                      worktreeLocked
                      onClose={() => ref.current?.focus()}
                    />
                  </div>
                </>
              ) : null}
              {hasProject && sessionDirectoryPicker ? (
                <div data-composer-directories className="ms-auto flex min-w-0 justify-end">
                  {sessionDirectoryPicker}
                </div>
              ) : null}
            </div>
            {expandable && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                iconOnly
                label={toggleLabel}
                tooltip={toggleLabel}
                shortcut={expanded ? "Esc" : undefined}
                aria-expanded={expanded}
                className="shrink-0 self-end"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setExpandedDraft(!expanded);
                  ref.current?.focus();
                }}
              >
                {expanded ? <Minimize2 className="icon-sm" /> : <Maximize2 className="icon-sm" />}
              </Button>
            )}
            {hasProject && draftWorkspace ? (
              <div className="basis-full pb-1 empty:hidden">
                <WorkspaceCreationStatus
                  progressId={creationProgressId}
                  context={{ cwd: cwd ?? executionCwd }}
                  preview={
                    workspaceCreation.mode === "worktree" ? workspaceCreation.preview : undefined
                  }
                  pending={workspaceCreation.pending && !workspaceCreationError}
                  error={workspaceCreationError}
                  onRetry={workspaceCreation.refresh}
                  onUseCurrentCheckout={
                    workspaceHostUpdateRequired && enabled && !busy && onWorkspaceModeChange
                      ? () => onWorkspaceModeChange("current")
                      : undefined
                  }
                />
              </div>
            ) : null}
          </Text>
        ) : null}
        {projectCloneRow}
        {sessionId && !draftWorkspace && !worktreeRemoved ? (
          <SessionWorkspaceActions
            key={`workspace-actions:${sessionId}`}
            sessionId={sessionId}
            cwd={cwd}
            enabled={enabled}
          />
        ) : null}
      </div>
    </div>
  );
});

const MemoModelPicker = memo(ModelPicker);
// A stable default keeps the memoized picker from re-rendering on every keystroke.
const NO_MODEL_SETTINGS: Record<string, string> = {};
const NO_MODE_REASONS: HostWorkModeReasons = {};
import { surfaceAttributes } from "../../../shared/ui/Surface";
