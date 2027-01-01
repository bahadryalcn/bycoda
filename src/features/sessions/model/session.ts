import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { stripAttachmentTokens } from "./attachmentTokens";
import { citationPlainText } from "./citationTokens";
import type { BtwErrorCode } from "./btwError";
import type { InlineVisual } from "./inlineVisual";
import type { ToolInspection } from "./toolInspection";
import type { SearchSource } from "./searchSources";
import { dropContextWindow, type ContextUsage } from "./contextUsage";
import type { SessionUsage } from "./sessionUsage";
import type { SessionGoal } from "./providerGoal";
import type { ShellRun } from "./shellRun";
import type { UserQuestionPrompt } from "./userQuestion";
import type { HandoffComposerCard } from "./handoff";
import type { InboxComposerCard } from "../../inbox/model/githubTasks";
import type { SessionInboxAsk } from "../../inbox/model/inboxAsk";
import type { NoteCardMeta, NoteComposerCard } from "../../notes";
import type { OrchestrationProposal } from "../../orchestration/model/orchestrationPlan";
import type { LinkedWorkItemUpdateCard } from "../../inbox/model/linkedWorkItemActivity";
import {
  defaultSessionChoice,
  firstEnabledHarness,
  preferredModelId,
  preferredModelSettings,
  resolveModel,
} from "./models";
import { loadProjectProviderSettings, projectDefaultAccountId } from "./projectProviders";
import { applySessionDefaults, providerSessionDefaults } from "./providerSessionDefaults";
import { HARNESSES, HARNESS_LABEL, HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import type { HarnessId } from "../../../shared/model/harnessIdentity";
import type { InterjectionMeta } from "../../../shared/model/interjection";
import type { PullRequestWakeNotification } from "../../../shared/model/host-contracts/pull-requests";

export { HARNESSES, HARNESS_LABEL, HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
export type { HarnessId } from "../../../shared/model/harnessIdentity";

export type BlockRole =
  | "user"
  | "assistant"
  | "image"
  | "reasoning"
  | "tool"
  | "approval"
  | "tasks"
  | "plan"
  | "system"
  | "handoff";

export type TaskListItemStatus = "pending" | "in_progress" | "completed" | "cancelled";

export type TaskListItem = {
  /** Stable provider identity, when available, for merging status-only updates. */
  id?: string;
  text: string;
  status: TaskListItemStatus;
};

export type TaskListMeta = {
  /** Provider identity for replacing later snapshots of the same list. */
  key?: string;
  /** Provider conversation that produced this list, when the provider scopes task ids to one. */
  providerSessionId?: string;
  explanation?: string;
  items: TaskListItem[];
};

/** One-shot behavior selected in the composer for the next harness turn. */
export type TurnIntent = "default" | "plan" | "build" | "orchestrate";
export type EditedResendRejection = {
  /** The provider removed the old turn, so retry as a normal unsent prompt. */
  providerRewound: boolean;
};
export type TurnOutcome = "completed" | "failed" | "cancelled";

export type ComposerTurnOptions = {
  intent?: TurnIntent;
  resendEdited?: boolean;
  /** Restore an edited prompt when the resend rejects asynchronously. */
  onResendRejected?: (recovery: EditedResendRejection) => void;
  /** Put the message back in the composer when the host could not take it after
   * the composer let it go. Returns whether it was restored. */
  onSendRejected?: () => boolean;
  /** Promote an existing unsent transcript block instead of appending a turn. */
  draftBlockId?: string;
  /** Queue this message behind a running turn instead of following the follow-up setting. */
  followUpBehavior?: "queue" | "steer";
  /** Overrides the session's card; undefined when an earlier send already carries it. */
  noteCard?: NoteComposerCard;
  inboxCard?: InboxComposerCard;
  handoffCard?: HandoffComposerCard;
  /** Marks the text as a second-opinion request, which the Host wrote from another reply. */
  secondOpinion?: SentSecondOpinion;
  /** CI repair instructions and evidence: the model reads them instead of the visible text. */
  ciContext?: string;
  /** The app sends it without the owner, so it never ends their pause or Stop. */
  automatic?: true;
  /** Called once when the turn this message starts has ended, while its pane is open. */
  onTurnEnded?: (outcome: TurnOutcome) => void;
  /**
   * The composer sends this text as a `!command`. Only the composer sets this, for that one send:
   * never keep it with a draft, queued message or retry. Without it, no text runs in the shell.
   */
  shell?: true;
};

export type PlanStatus = "streaming" | "ready" | "building" | "built";

export type PlanBlockMeta = {
  /** Provider or turn identity used to merge streamed snapshots. */
  key?: string;
  status: PlanStatus;
  /** Provider-authored plan before any user edits. */
  originalText?: string;
  /** Exact markdown the user approved with Build. */
  approvedText?: string;
  edited?: boolean;
};

export type ModelTarget = {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  /** Account captured for the running turn, independent of the composer choice. */
  providerAccountId?: string;
};

export type PlanBuildTarget = ModelTarget;

export type HandoffStatus = "preparing" | "ready" | "failed" | "cancelled";

export type HandoffMeta = {
  from: HarnessId;
  to: HarnessId;
  status: HandoffStatus;
  /** Inject this brief into prompts to `to` until that harness accepts a turn. */
  pending?: boolean;
  /**
   * The run that took this brief, until it is clear whether the provider got it. `held`: nothing
   * was sent. `sending`: it may have been sent, so it must never be sent again.
   */
  delivery?: { runId: string; state: "held" | "sending" };
  /** Original context while outgoing cleanup is unresolved; never execution authority. */
  source?: PendingHarnessSwitch;
  /** Failure detail for an interrupted preparation, without claiming a successful switch. */
  error?: string;
};

/** One persisted question/answer in a completed turn's side conversation. */
export type BtwMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  /** Rich harness activity for assistant replies, when available. */
  blocks?: Block[];
};

export type BtwThreadStatus = "running" | "ready" | "error";

/** Independent, read-only "by the way" conversation anchored to a turn. */
export type BtwThread = {
  id: string;
  sourceEndBlockId: string;
  createdAt: number;
  updatedAt: number;
  status: BtwThreadStatus;
  messages: BtwMessage[];
  /** Provider that answered this side thread. */
  harness?: HarnessId;
  /** Selected harness model for this side thread; absent means session default. */
  model?: string;
  /** Provider settings selected for this side thread's model. */
  modelSettings?: Record<string, string>;
  /** Provider-specific side-thread id when the text runner supports resume. */
  providerThreadId?: string;
  /** Account that owns this side conversation's provider thread. */
  providerAccountId?: string;
  /** Raw failure text for logs and recovery; the sheet shows `errorCode` or a redacted form of it. */
  error?: string;
  /** Set when the app itself refused the request; translated where the sheet renders it. */
  errorCode?: BtwErrorCode;
  /** Live harness blocks for the in-flight reply; not persisted. */
  pendingBlocks?: Block[];
};

/** Compact transcript card for a second-opinion or split-pane handoff turn. */
export type SecondOpinionMeta = {
  from: HarnessId;
  to: HarnessId;
  request?: string;
  files?: number;
  /** Split-pane continue. Default is a second-opinion review. */
  kind?: "handoff";
};

/** A second opinion as its message sends it. `source` is the Host conversation and reply it
 * reviews: the new conversation links back to it, and the message itself does not show it. */
export type SentSecondOpinion = SecondOpinionMeta & {
  source?: { sessionId: string; blockId: string; title: string };
  /** The model it asks, never shown. The Host refuses the message in a chat with another one. */
  model?: string;
};

/** A mid-turn interjection the harness asked to surface, e.g. OMP advisor notes. */
export type { InterjectionMeta, InterjectionSeverity } from "../../../shared/model/interjection";

export type ToolPreviewKind = "read" | "write" | "shell" | "search" | "other";

export type ToolPreviewLineKind = "add" | "del" | "context";

export type ToolPreviewLine = {
  number?: number;
  kind: ToolPreviewLineKind;
  text: string;
};

export type ToolFileChange = {
  path: string;
  counts?: { additions: number; deletions: number };
  /** What the provider reported for the file; absent when unknown. */
  status?: "added" | "deleted" | "modified";
};

export type ToolPreview = {
  kind: ToolPreviewKind;
  title?: string;
  /** Resolved action title for an MCP Hub dispatcher call. */
  actionTitle?: string;
  path?: string;
  fileName?: string;
  startLine?: number;
  additions?: number;
  deletions?: number;
  /** Write supplied new contents without the previous file to compare. */
  contentOnly?: boolean;
  query?: string;
  /** Pages a web search returned, when the provider reports them. */
  sources?: SearchSource[];
  lines?: ToolPreviewLine[];
  output?: string;
  /** Bounded original edit or command for explicit inspection in saved history. */
  inspection?: ToolInspection;
};

/** One thing a subagent did, mirrored into the parent transcript. */
export type AgentStepKind = "tool" | "message" | "reasoning";

export type AgentInput = {
  sender?: string;
  mode?: "auto" | "queue" | "steer";
  effectiveMode?: "queue" | "steer";
  delivery?: "queued" | "sending" | "submitted" | "accepted" | "failed" | "cancelled" | "unknown";
  detail?: string;
};

export type AgentStep = {
  /** A provider-native subagent run inside this step, retained for nested inspection. */
  agentRun?: AgentRunMeta;
  /** Provider step identity, so repeats merge instead of stacking up. */
  id: string;
  kind: AgentStepKind;
  /** Tool label, or the prose the subagent wrote. */
  text: string;
  /** Input and execution round on the fuller Host child timeline. */
  input?: AgentInput;
  round?: number;
  toolKind?: string;
  status?: string;
  /** Failure text only; a failed step is shown open and in red. */
  detail?: string;
  preview?: ToolPreview;
  /** What a successful call returned, bounded; absent on older sessions. */
  output?: string;
  /** Part of the output was cut or dropped to stay within the size limits. */
  outputTruncated?: boolean;
};

export type WorkflowAgentParent = { callId: string; phase?: string };

/**
 * The inside of a delegated run: what the subagent is called, and the trail it
 * left. Held on the parent Agent tool block so the transcript can open it
 * without a second session.
 */
export type AgentRunMeta = {
  /** What the subagent is called, e.g. "Correctness review". */
  name: string;
  /** Provider agent type, e.g. "code-reviewer". */
  agentType?: string;
  /** The provider Workflow call that launched this native subagent. */
  workflow?: WorkflowAgentParent;
  /** Model reported for the child, which may differ from its parent. */
  model?: string;
  /** What the subagent was asked to do, bounded. Absent when the provider does not expose it. */
  prompt?: string;
  steps: AgentStep[];
  /** Epoch ms the run's tool block was created. Absent on older sessions. */
  startedAt?: number;
  /** Epoch ms the run reached a terminal state. Absent while running, and on runs that never recorded one. */
  endedAt?: number;
  /** Delegated child only: the child answers as the conversation's advisor, not as a subagent. */
  role?: "advisor";
  /** Delegated child only: which round of the conversation this run shows; set from round 2. */
  round?: number;
  /** A delegated ask that failed before any child session existed: no run, only its reason. */
  unstarted?: boolean;
  /** How the provider session that started this subagent names it; set only for one subagent. */
  address?: import("./subagentRelay").SubagentAddress;
};

export type AttachmentKind = "image" | "audio" | "file";

export type ImageGenerationMeta = {
  itemId: string;
  status: "running" | "completed" | "failed" | "stopped";
  aspectRatio?: number;
};

export type GeneratedImageMeta = {
  /** Desktop preview only; persistence retains metadata, not image bytes. */
  data?: string;
  loadPreview?: () => Promise<string>;
  path: string;
  name: string;
  mimeType: string;
  size: number;
  alt?: string;
};

export type Attachment = {
  /** Uploaded queue attachment; its path belongs to this host, not the viewer. */
  hostEnvironmentId?: string;
  browserAnnotation?: import("../../../shared/lib/browserAnnotation").BrowserAnnotationAttachment;
  /** Live transcript only; deliberately excluded from persisted attachments. */
  copyFromPath?: boolean;
  id: string;
  name: string;
  mimeType: string;
  kind: AttachmentKind;
  size: number;
  /** Absolute path when the file lives on disk. */
  path?: string;
  /** Base64 payload for vision images (and pasted blobs) sent to the harness. */
  data?: string;
  /** Saved queue record only: the pasted payload lives outside it and is loaded back on restore. */
  externalPayload?: true;
  /** Object URL for in-session thumbnails. Not persisted. */
  previewUrl?: string;
  /** Remote history preview loaded on explicit user action. Never persisted. */
  loadPreview?: () => Promise<string>;
  /** The Host could not find this legacy image. Only try again on explicit open. */
  deferPreview?: true;
  /** Restored from a saved queue, and the file (or pasted data) is gone. */
  missing?: boolean;
};

export type QueuedMessage = {
  clientMessageId?: string;
  /** Authority captured when this intent was created; never upgraded during retry/drain. */
  authorityGeneration?: number;
  /** A written Steer has no definite delivery acknowledgement. Never replay automatically. */
  deliveryUnknown?: true;
  /** Enqueue-time selection; absent only on queues saved by older versions. */
  modelTarget?: ModelTarget;
  id: string;
  text: string;
  attachments: Attachment[];
  noteCard?: NoteComposerCard;
  inboxCard?: InboxComposerCard;
  handoffCard?: HandoffComposerCard;
  intent?: TurnIntent;
  /** Set by the Host for system-authored rows (delegation notices); the owner cannot edit them. */
  author?: SessionMessageAuthor;
};

/**
 * "restored": the queue came back from disk after a restart. It waits for the
 * user (Send next / Steer) instead of draining into a session nobody is watching.
 */
export type MessageQueueStatus = "active" | "paused" | "resuming" | "restored";

/** The provider stopped the last turn at a usage limit. */
export type UsageLimit = {
  /** The selected model needs usage credits. The account can still run other models. */
  reason?: "model-credits";
  /** Epoch ms when the provider's window resets, once known. */
  resetsAt?: number;
  /** Send a continue turn once the window resets. */
  resumeAtReset?: boolean;
  /** The limited target, retained while the user can continue on a different target. */
  recoveryFrom?: Pick<Session, "harness" | "model" | "providerAccountId">;
};

/** Provider/model provenance captured when a user turn is submitted. */
export type TurnModel = {
  harness: HarnessId;
  id: string;
  name: string;
};

/** Provider-reported token accounting for one user turn. */
export type TurnMetrics = {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Provider-normalized share of input served from cache, as a percentage. */
  cacheHitPercent?: number;
};

/** Stamped by the Host at the accepted effect boundary, never supplied by a
 * client send/create/steer command. Missing author retains legacy owner input. */
export type SessionMessageAuthor =
  | {
      kind: "assistant-room";
      name: string;
      threadId: string;
      reason: "kickoff" | "message";
      operationId: string;
    }
  | {
      kind: "assistant-manual";
      name: string;
      supervisionId: string;
      reason: "nudge" | "answer" | "steer" | "kickoff";
      operationId: string;
      activityId?: string;
    }
  | {
      kind: "assistant";
      name: string;
      jobId: string;
      reason: "nudge" | "answer" | "steer" | "kickoff";
      operationId: string;
      activityId?: string;
    }
  | {
      /** A subagent completion or peer message the Host delivers to its parent; never owner input. */
      kind: "delegation";
      runId: string;
      title: string;
      reason: "completion" | "message";
      /** Never set; lets code read `author.operationId` across every author kind. */
      operationId?: undefined;
    }
  | import("./subagentRelay").SubagentMessageAuthor
  | {
      kind: "task" | "automation" | "steward" | "conversation";
      id: string;
      name: string;
      reason: string;
      operationId?: string;
      /**
       * A pull request watch wake (`reason: "pr-watch"`): what each watched pull request did.
       * Transcript blocks only; a queue row never carries it. Read it with `readPrWatchWake`.
       */
      pullRequests?: PullRequestWakeNotification[];
    };
export type AssistantSessionManagement = {
  assistant: true;
  managedAt: number;
  detachedAt?: number;
} & ({ jobId: string; supervisionId?: never } | { supervisionId: string; jobId?: never });

export type Block = {
  author?: SessionMessageAuthor;
  /** The owner's message id (a queued row's) if it differs from `id`. Work it started uses it. */
  ownerMessageId?: string;
  /** The Host's mark on a user message the owner did not write, also when its author is unknown. */
  agentText?: true;
  /** Immutable self-contained visual published by a completed Conversation Tool. */
  inlineVisual?: InlineVisual;
  /** Bounded remote preview; full content is requested explicitly, never persisted. */
  remoteContent?: {
    revision: number;
    bytes: number;
    /** Digest of the full block this preview was made from, when requested (`sessions.digests`). */
    digest?: string;
  };
  id: string;
  role: BlockRole;
  text: string;
  /** Accepted question replies retain authorship independently of transcript text. */
  questionAnswers?: { prompt: string; answers: string[] }[];
  image?: GeneratedImageMeta;
  imageGeneration?: ImageGenerationMeta;
  attachments?: Attachment[];
  streaming?: boolean;
  /** Epoch ms when this user turn started. */
  startedAt?: number;
  /** Mid-turn user messages retain the original execution turn's timing owner. */
  continuationOf?: string;
  /** Host submission time of a mid-turn owner message, separate from provider runtime. */
  ownerSubmittedAt?: number;
  /** How long the agent worked on this user turn, in ms. */
  durationMs?: number;
  /** Stable model label for this turn. Present on newly created user blocks. */
  turnModel?: TurnModel;
  /** Provider turn boundary used to replace this user message, when known. */
  providerTurnId?: string;
  /** User turn saved to the session but not submitted to the harness yet. */
  draft?: boolean;
  /** Workspace policy has not resolved for this submitted turn; retry must resolve it first. */
  workspacePreparationPending?: boolean;
  /** Host follow-up retained until delivery is confirmed; uncertain work is never replayed automatically. */
  followUpDelivery?: "pending" | "uncertain";
  /** View only: a queued row the Host will steer into the running turn (`withWaitingSteers`). Never stored. */
  steerWaiting?: true;
  /** This user turn activated Bycoda app access for its thread. */
  bycoda?: boolean;
  /** The Plan or Orchestrator mode this user turn was sent in. */
  intent?: Extract<TurnIntent, "plan" | "orchestrate">;
  /** Provider-reported token metrics for this user turn, when available. */
  turnMetrics?: TurnMetrics;
  tool?: {
    callId?: string;
    title?: string;
    kind?: string;
    status?: string;
    detail?: string;
    /** Completed per-file edits, without the provider's raw file contents. */
    fileChanges?: ToolFileChange[];
    preview?: ToolPreview;
    /**
     * A subagent step's result, for the panel to expand. Set only on the blocks
     * `agentStepBlock` builds from an `AgentStep`; a transcript block's own
     * result is `detail`.
     */
    output?: string;
    outputTruncated?: boolean;
    /** Left running by the agent when it yielded; the turn waits on it. */
    background?: boolean;
    /**
     * The subagent's own context-window fill, on Agent/Task tool blocks. A
     * level, not a running total: each reading replaces the previous one.
     */
    agentContext?: ContextUsage;
  };
  approval?: {
    requestId: number;
    /** Issued by the original request owner; missing only on legacy snapshots. */
    occurrenceId?: string;
    sessionApprovalScope?: import("../../../shared/model/sessionApprovalGrant").SessionApprovalScope;
    decided?: "allow" | "deny" | "cancelled";
  };
  /** Inner activity of a delegated run. Present on Agent/Task tool blocks. */
  agentRun?: AgentRunMeta;
  taskList?: TaskListMeta;
  plan?: PlanBlockMeta;
  orchestration?: OrchestrationProposal;
  /** Parent conversation for an internal orchestration worker. */
  orchestrationLeadId?: string;
  /**
   * A turn the app wrote on the user's behalf to keep an orchestration moving.
   * The harness needs it; the transcript hides it, so a run reads as one
   * conversation rather than the user narrating their own agents.
   */
  internal?: boolean;
  handoff?: HandoffMeta;
  secondOpinion?: SecondOpinionMeta;
  /** Independent read-only side conversations anchored to this user turn. */
  btwThreads?: BtwThread[];
  noteCard?: NoteCardMeta;
  /** Whole, because a handoff, a replay and Retry need its text. The owner did not type it. */
  inboxCard?: InboxComposerCard;
  /** Provider, account and model switches folded into one row; system blocks only. */
  modelSwitch?: import("./modelSwitchHistory").ModelSwitchMeta;
  /** First row of a session made from another one's reply: that session and reply; system blocks
   * only. A handoff or second opinion names the Host session. */
  branchOrigin?: {
    sessionId: string;
    blockId: string;
    title: string;
    kind?: "handoff" | "secondOpinion";
    /** Set when its files can differ from the source's. */
    place?: import("./originPlace").OriginPlace;
  };
  /** Exact CI repair instructions and evidence supplied with this user turn. */
  ciContext?: string;
  /** Mid-turn interjection chrome; system blocks only. Body lives in text. */
  interjection?: InterjectionMeta;
  /** A `!command` the user ran from the composer; system blocks only. */
  shell?: ShellRun;
  /** An error or interruption row the reader must not miss; never folds into the trail. */
  notice?: "error" | "interrupt" | "info";
  /** Interruption notes only: the next launch may still continue this turn on its own. */
  autoContinueArmed?: boolean;
  statusKey?: string;
  /** Status rows only: when the work behind this row started, while it still runs. */
  statusRunningSince?: number;
  /** Durable reason the turn ended before a normal assistant completion. */
  turnOutcome?: "stopped";
  turnStoppedAt?: number;
};

export type ConversationRewindEntry = {
  id: string;
  createdAt: number;
  fromBlockId: string;
  blocks: Block[];
};

export type RuntimeMode = "supervised" | "auto-accept-edits" | "auto" | "full-access";

/** One GitHub issue or pull request associated with a coding session. */
export type LinkedWorkItem = {
  kind: "issue" | "pr";
  repo: string;
  number: number;
  url: string;
};

export const RUNTIME_MODES: RuntimeMode[] = [
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export const DEFAULT_RUNTIME_MODE: RuntimeMode = "supervised";

export const RUNTIME_MODE_LABEL: Record<RuntimeMode, string> = {
  supervised: "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

export const RUNTIME_MODE_HINT: Record<RuntimeMode, string> = {
  supervised: "Ask before commands and file changes.",
  "auto-accept-edits": "Auto-approve edits, ask before other actions.",
  auto: "An AI reviewer can approve or deny actions.",
  "full-access":
    "Allow commands, edits, and supported MCP confirmations in non-plan turns without prompts.",
};

export type WorkspaceMode = "current" | "worktree";

export type Session = {
  /** Host-owned relationship to a durable assistant job; never inferred from a title. */
  managedBy?: AssistantSessionManagement;
  /** Explicit execution owner, independent of cwd, worktree and legacy mirrors. */
  hostBinding?: import("../../connections").HostSessionBinding;
  /** Incomplete remote view. Sending may proceed; authoritative persistence may not. */
  historyPartial?: boolean;
  /** Only a tail page is available; sending/editing/persistence must wait. */
  historyLoading?: boolean;
  /** Cursor for a stored transcript opened without reading all of its history. */
  storedHistory?: { before?: number; revision: number };
  historyLoadError?: string;
  /** Receipt for an acknowledged floating-composer handoff. */
  quickLaunchAccepted?: boolean;
  /** Internal worker: displayed in its lead's panel rather than a workspace tab. */
  orchestrationLeadId?: string;
  /** Temporary Inbox conversation: shares the runtime, never saved as a session. */
  inboxAsk?: SessionInboxAsk;
  id: string;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  title: string;
  /** Project / working directory for this session. */
  cwd: string;
  /** New projectless chats have a machine-managed working directory of their own. */
  scratchWorkspace?: true;
  /** Owning Host for a No project draft or conversation on another machine. */
  remoteExecutionEnvironmentId?: string;
  blocks: Block[];
  /** True while a harness turn is in flight. */
  busy?: boolean;
  /** Temporary provider retry, cleared on progress or turn end. */
  retryMessage?: string;
  /** Epoch ms of the next provider attempt, when the provider reported it. Read only with `retryMessage`. */
  retryAt?: number;
  /** Selection of the running turn, separate from the composer's next choice. In-memory only. */
  runningModelTarget?: ModelTarget;
  /** What the live turn waits on after the agent yielded with background work. In-memory only. */
  backgroundTasks?: string[];
  /** When `backgroundTasks` first became non-empty in this turn. In-memory only. */
  backgroundSince?: number;
  /**
   * How many of `backgroundTasks` are subagents rather than commands.
   * Undefined when the provider cannot tell them apart. In-memory only.
   */
  backgroundAgents?: number;
  /** Follow-ups waiting for current turn. Written through to the session store. */
  queuedMessages?: QueuedMessage[];
  /** Paused after user stops current turn; resuming waits for continued turn. */
  queueStatus?: MessageQueueStatus;
  /** Prevent auto-dispatch while this queued row is being edited. In-memory only. */
  editingQueuedMessageId?: string;
  /** Queued rows the Host steers into the running turn as soon as it can take them. Read-only. */
  queuedSteerIds?: string[];
  /** Last turn hit a provider usage limit; cleared by the next send. In-memory only. */
  usageLimit?: UsageLimit;
  /** Provider-side conversation id (Cursor ACP session id). */
  providerSessionId?: string;
  /** Last goal snapshot received from the provider's native protocol. */
  providerGoal?: SessionGoal;
  /** Named local credential profile used by Claude or Codex. */
  providerAccountId?: string;
  /**
   * Account picked while a turn runs: the running turn keeps its own, and the
   * next idle send switches to this one. In-memory only.
   */
  nextProviderAccountId?: string;
  /** Context-window level reported by the harness. Absent until it reports. */
  context?: ContextUsage;
  /** Running totals from Claude turn results. In-memory only. */
  usage?: SessionUsage;
  /**
   * Composer switched providers, but the previous child is still live.
   * Handoff runs on the next send, not on picker change.
   */
  pendingSwitch?: PendingHarnessSwitch;
  /** Last known branch in the session's working copy. */
  branch?: string;
  /** Authoritative managed workspace identity. Absent on legacy sessions, whose checkout is retained. */
  workspaceId?: string;
  /** Last observed registry revision; refreshed before managed mutations. */
  workspaceRevision?: number;
  /** Selected working copy; cwd remains the project identity. */
  worktreeCwd?: string;
  /** The Host's folder for a conversation without a project. Only shown panes carry it. */
  scratchCwd?: string;
  /** Workspace choice; current also persists established legacy execution identity across clear. */
  workspaceMode?: WorkspaceMode;
  /** Base ref for a worktree that will be created on first send. */
  worktreeBase?: string;
  /** Start the new worktree from the base's fetched upstream (`workspaces.creation.v2`). */
  worktreeBaseRemote?: boolean;
  /**
   * Repositories and branch slug frozen at the first send's prepare, so a retry after a timeout
   * repeats the same Host request (its idempotency signature) even if the project's choice or
   * the title changed meanwhile. Cleared once the workspace exists.
   */
  worktreeRepositories?: string[];
  worktreeSlug?: string;
  /** Internal guard while the first turn creates its selected worktree. */
  worktreePreparing?: boolean;
  /** Client-chosen id of the running `workspaces.prepare`; the progress card polls it. In-memory only. */
  worktreeProgressId?: string;
  /** Select a working copy before continuing after the previous one was deleted. */
  worktreeRemoved?: boolean;
  /** One-shot composer text when opening a session from Inbox. */
  composerSeed?: string;
  /** Inbox issue/PR chip shown above the composer. In-memory, one-shot. */
  inboxCard?: InboxComposerCard;
  /** GitHub issue or pull request shown on the persisted session card. */
  linkedWorkItem?: LinkedWorkItem;
  /** Automation that created or last launched this session. */
  automationId?: string;
  /** New linked-item activity shown above the composer. In-memory, one-shot. */
  linkedWorkItemUpdateCard?: LinkedWorkItemUpdateCard;
  /** Note chip shown above the composer. In-memory, one-shot. */
  noteCard?: NoteComposerCard;
  /** Handoff chip shown above the composer. In-memory, one-shot. */
  handoffCard?: HandoffComposerCard;
  /**
   * Live clarifying questions from AskUserQuestion / ask_question / etc.
   * In-memory; request ids do not survive restarts.
   */
  pendingQuestion?: UserQuestionPrompt;
  /** Transient application-owned consent; projected locally, never a provider question. */
  pendingOwnerApproval?: boolean;
  /** Answers collected for a provider continuation, awaiting transport acceptance. In-memory. */
  submittedQuestions?: UserQuestionPrompt[];
  /** The local host is running this session; follow-ups route to that host. In-memory. */
  continuingElsewhere?: boolean;
  /** Last mirrored host run, used to fence Stop to the turn the user saw. In-memory. */
  adoptedRunId?: string;
  /** Ownership generation projected from the validated Host snapshot this mirror applied. */
  adoptedAuthorityGeneration?: number;
  /** The transcript this computer and its host last agreed on, so the next
   * comparison knows which side changed since. Persisted. */
  adoptedBase?: import("../../sync/model/conversationHead").ConversationHead;
  /** Archived transcript tails removed by explicit conversation rewind. */
  rewindHistory?: ConversationRewindEntry[];
  /** Remote archive metadata was shortened for transport; host archive is intact. */
  rewindHistoryTruncated?: boolean;
  /** One-shot replay context, derived only from the retained transcript prefix. */
  pendingContextReplay?: string;
};

export type PendingHarnessSwitch = {
  from: HarnessId;
  fromModel: string;
  fromSettings: Record<string, string>;
  fromProviderSessionId?: string;
  fromProviderAccountId?: string;
  /** The harness being left had hit its usage limit; never ask it for a recap. */
  fromUsageLimited?: boolean;
};

/** fx ACP rejects attachment prompt blocks. */
const attachmentless = new Set<HarnessId>(["fx"]);

/** Antigravity learns this from its binary: agy stream-json takes text only. */
export function setHarnessAttachmentsSupported(id: HarnessId, supported: boolean): void {
  if (supported) attachmentless.delete(id);
  else attachmentless.add(id);
}

export function harnessSupportsAttachments(id: HarnessId): boolean {
  return !attachmentless.has(id);
}

/**
 * What a harness's active transport cannot do, with the short reason the
 * pickers show. Learned from the binary (Antigravity's Windows stream-json
 * transport), not from the platform, so it follows whichever transport Rust
 * reports.
 */
export type HarnessModeLimits = {
  /** Access modes the transport cannot honour. */
  runtimeModes?: Partial<Record<RuntimeMode, string>>;
  /** Why plan turns cannot run, when they cannot. */
  plan?: string;
  /** Where a new session starts when it asked for a mode listed above. */
  newSessionMode?: RuntimeMode;
};

const modeLimits = new Map<HarnessId, HarnessModeLimits>();

export function setHarnessModeLimits(id: HarnessId, limits: HarnessModeLimits | undefined): void {
  if (limits) modeLimits.set(id, limits);
  else modeLimits.delete(id);
}

/** Why this harness cannot run in `mode`, or undefined when it can. */
export function runtimeModeUnavailableReason(id: HarnessId, mode: RuntimeMode): string | undefined {
  return modeLimits.get(id)?.runtimeModes?.[mode];
}

/** The harness's unavailable modes as one map for a picker, or undefined. */
export function unavailableRuntimeModes(
  id: HarnessId,
): Partial<Record<RuntimeMode, string>> | undefined {
  return modeLimits.get(id)?.runtimeModes;
}

export function planUnavailableReason(id: HarnessId): string | undefined {
  return modeLimits.get(id)?.plan;
}

/**
 * The access mode a brand-new session on this harness starts in: the one asked
 * for (usually inherited from the session it was opened from), unless the
 * transport cannot honour it. Then it is the transport's declared
 * `newSessionMode`, and only that: no other mode is guessed at, so nothing is
 * silently made more permissive than the transport itself says. Existing
 * sessions are never routed through here, so a saved mode is never rewritten.
 */
export function runtimeModeForNewSession(
  id: HarnessId,
  requested: RuntimeMode = DEFAULT_RUNTIME_MODE,
): RuntimeMode {
  if (!runtimeModeUnavailableReason(id, requested)) return requested;
  const fallback = modeLimits.get(id)?.newSessionMode;
  return fallback && !runtimeModeUnavailableReason(id, fallback) ? fallback : requested;
}

export function newSession(
  harness: HarnessId = "claude",
  cwd = "~",
  model?: string,
  runtimeMode?: RuntimeMode,
  modelSettings?: Record<string, string>,
): Session {
  const accountId = projectDefaultAccountId(cwd, harness);
  const resolved = resolveModel(harness, model ?? preferredModelId(harness, accountId));
  const defaults = providerSessionDefaults(harness, cwd);
  const preferred = preferredModelSettings(resolved, modelSettings);
  const settings = modelSettings ? preferred : applySessionDefaults(resolved, preferred, defaults);
  return {
    id: crypto.randomUUID(),
    harness,
    model: resolved.id,
    modelSettings: settings,
    // An explicit mode is kept (restored or forked session); a modeless one takes the default.
    runtimeMode: runtimeMode ?? runtimeModeForNewSession(harness, defaults.runtimeMode),
    title: HARNESS_LABEL[harness],
    cwd,
    ...(cwd === "~" ? { scratchWorkspace: true as const } : {}),
    providerAccountId: accountId,
    blocks: [],
  };
}

/** New conversation using the Providers defaults. */
export function newDefaultSession(cwd = "~", runtimeMode?: RuntimeMode): Session {
  const choice = defaultSessionChoice(cwd);
  return newSession(
    choice.harness,
    cwd,
    choice.model,
    runtimeModeForNewSession(
      choice.harness,
      providerSessionDefaults(choice.harness, cwd).runtimeMode ?? runtimeMode,
    ),
  );
}

/**
 * Provider and model a seeded session should use in `cwd`. The project's own
 * default provider and model win over the seed; when the project has neither,
 * the seed's provider and model are carried. A provider the project hides is
 * swapped for its first enabled one.
 */
function projectSessionChoice(
  seed: Pick<Session, "harness" | "model"> | undefined,
  cwd: string,
): { harness: HarnessId; model?: string } {
  const project = loadProjectProviderSettings(cwd);
  const seedHarness = seed?.harness ?? "claude";
  const harness = firstEnabledHarness(cwd, project.defaultHarness ?? seedHarness);
  const model =
    project.models?.[harness] ??
    (project.defaultHarness === harness ? project.defaultModel : undefined) ??
    (project.defaultHarness == null && harness === seedHarness ? seed?.model : undefined);
  return { harness, model };
}

/**
 * New conversation for a project. The project's default provider and model win
 * over the seed's; a provider the project has hidden is swapped for its first
 * enabled one.
 */
export function newSessionForProject(seed: Session | undefined, cwd: string): Session {
  const { harness, model } = projectSessionChoice(seed, cwd);
  const carriesSeed = model != null && model === seed?.model && harness === seed?.harness;
  const defaults = providerSessionDefaults(harness, cwd);
  const session = newSession(
    harness,
    cwd,
    model,
    runtimeModeForNewSession(harness, defaults.runtimeMode ?? seed?.runtimeMode),
    carriesSeed ? seed?.modelSettings : undefined,
  );
  session.modelSettings = applySessionDefaults(
    resolveModel(harness, session.model),
    session.modelSettings,
    defaults,
  );
  return session;
}

/**
 * Retarget an existing session (typically a blank one) to a project, adopting
 * that project's provider defaults while keeping its id, blocks and composer
 * seed.
 */
export function retargetSessionToProject(session: Session, cwd: string): Session {
  const { harness, model } = projectSessionChoice(session, cwd);
  const blank = session.blocks.length === 0 && !session.providerSessionId;
  // The account the session ends on; its model and defaults apply, as in a new session.
  const keepsAccount = harness === session.harness && !(blank && cwd !== session.cwd);
  const providerAccountId = keepsAccount
    ? session.providerAccountId
    : blank
      ? projectDefaultAccountId(cwd, harness)
      : undefined;
  const resolved = resolveModel(harness, model ?? preferredModelId(harness, providerAccountId));
  const carriesSeed = model != null && model === session.model && harness === session.harness;
  const preferred = preferredModelSettings(
    resolved,
    carriesSeed ? session.modelSettings : undefined,
  );
  const defaults = providerSessionDefaults(harness, cwd, providerAccountId);
  const settings = blank ? applySessionDefaults(resolved, preferred, defaults) : preferred;
  return {
    ...session,
    cwd,
    ...(cwd !== session.cwd
      ? {
          scratchWorkspace: cwd === "~" ? true : undefined,
          remoteExecutionEnvironmentId: undefined,
        }
      : {}),
    harness,
    model: resolved.id,
    modelSettings: settings,
    runtimeMode:
      blank && defaults.runtimeMode
        ? runtimeModeForNewSession(harness, defaults.runtimeMode)
        : session.runtimeMode,
    title: HARNESS_LABEL[harness],
    ...(harness === session.harness ? {} : { providerSessionId: undefined }),
    ...(keepsAccount ? {} : { providerAccountId }),
    ...(resolved.id === session.model ? {} : { context: dropContextWindow(session.context) }),
  };
}

/** New conversation carrying another session's harness, model and settings. */
export function newSessionLike(seed: Session | undefined, cwd: string): Session {
  const harness = seed?.harness ?? "claude";
  return newSession(
    harness,
    cwd,
    seed?.model,
    runtimeModeForNewSession(harness, seed?.runtimeMode),
    seed?.modelSettings,
  );
}

/** First line of a prompt, truncated for the tab strip. */
export function titleFromPrompt(
  prompt: string,
  harness: HarnessId,
  attachments: Attachment[] = [],
): string {
  const cleaned = stripAttachmentTokens(citationPlainText(prompt), attachments);
  const line =
    cleaned
      .trim()
      .split(/\r?\n/)
      .map((entry) => entry.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  // A message that only points at its attachments is titled by their names.
  const fromFiles =
    !line && attachments.length > 0
      ? attachments
          .map((file) => file.name)
          .filter(Boolean)
          .slice(0, 3)
          .join(", ")
      : "";
  const seed = line || fromFiles;
  if (!seed) return HARNESS_LABEL[harness];
  const max = 72;
  const short = truncateGraphemes(seed, max);
  return formatSessionTitle(harness, short);
}

const SESSION_TITLE_SEPARATOR = " · ";

export function formatSessionTitle(harness: HarnessId, title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return HARNESS_LABEL[harness];
  return `${HARNESS_LABEL[harness]}${SESSION_TITLE_SEPARATOR}${trimmed}`;
}

/** True when the stored title is still a placeholder the LLM may replace. */
export function canReplaceSessionTitle(current: string, harness: HarnessId, seed: string): boolean {
  return (
    current === seed || current === HARNESS_LABEL[harness] || current === HARNESS_TITLE[harness]
  );
}

// Block arrays are immutable snapshots (a changed session gets a new array), so
// the scan result can ride on the array's identity instead of rescanning every
// block of every session on each store change.
const pendingApprovalByBlocks = new WeakMap<Block[], boolean>();

export function hasPendingApproval(blocks: Block[]): boolean {
  let pending = pendingApprovalByBlocks.get(blocks);
  if (pending === undefined) {
    pending = blocks.some((block) => block.approval && !block.approval.decided);
    pendingApprovalByBlocks.set(blocks, pending);
  }
  return pending;
}

/**
 * True unless the question's answer is on its way. An unconfirmed answer (unknown) still holds
 * the chat for the owner: the Host reads this rule before a message may start a turn there.
 */
export function questionAwaitsAnswer(question: UserQuestionPrompt | undefined): boolean {
  return question != null && !["sending", "queued"].includes(question.delivery ?? "");
}

export function sessionNeedsInput(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    (!!session.pendingOwnerApproval ||
      hasPendingApproval(session.blocks) ||
      questionAwaitsAnswer(session.pendingQuestion))
  );
}

/** Whether a block is a message nobody sent. A steer in delivery is also a `draft`, but was sent. */
export const isSavedDraft = (block: Pick<Block, "role" | "draft" | "followUpDelivery">): boolean =>
  block.role === "user" && !!block.draft && !block.followUpDelivery;

/**
 * The single unsent user turn held by a session, when present. A steer the Host is writing, or is
 * not sure about, also has `draft` set, but it was sent: it is no saved draft.
 */
export function sessionDraftBlock(session: Pick<Session, "blocks">): Block | undefined {
  return session.blocks.find(isSavedDraft);
}

/** Remove one saved draft without disturbing the conversation before it. */
export function removeSessionDraft(session: Session, draftBlockId: string): Session | undefined {
  const draft = session.blocks.find(
    (block) => block.id === draftBlockId && block.role === "user" && block.draft,
  );
  if (!draft) return undefined;
  const blocks = session.blocks.filter((block) => block.id !== draftBlockId);
  const draftTitle = titleFromPrompt(draft.text, session.harness, draft.attachments);
  return {
    ...session,
    blocks,
    title:
      blocks.length === 0 && session.title === draftTitle
        ? HARNESS_LABEL[session.harness]
        : session.title,
  };
}

/** Title without its stored harness prefix, which may predate a provider switch. */
export function sessionDisplayTitle(title: string, harness?: HarnessId): string {
  const separator = title.indexOf(SESSION_TITLE_SEPARATOR);
  if (separator > 0) {
    const label = title.slice(0, separator);
    if (HARNESSES.some((id) => HARNESS_LABEL[id] === label)) {
      return title.slice(separator + SESSION_TITLE_SEPARATOR.length);
    }
  }
  if (harness && (title === HARNESS_LABEL[harness] || title === HARNESS_TITLE[harness])) {
    return "New session";
  }
  return title;
}

/** Working directory for the session, distinct from its project association. */
export function sessionWorkCwd(
  session: Pick<Session, "cwd" | "worktreeCwd"> & Partial<Pick<Session, "id" | "scratchWorkspace">>,
): string {
  if (session.cwd === "~" && session.scratchWorkspace && session.id)
    return `~/.bycoda-host/scratch/session-${session.id}`;
  return session.worktreeCwd || session.cwd;
}
