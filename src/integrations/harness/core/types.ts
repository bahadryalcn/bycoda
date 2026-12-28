import type {
  AgentStepKind,
  Attachment,
  InterjectionMeta,
  RuntimeMode,
  TaskListItem,
  ToolPreview,
  TurnIntent,
  TurnMetrics,
  WorkflowAgentParent,
} from "../../../features/sessions/model/session";
import type { TurnUsage } from "../../../features/sessions/model/sessionUsage";
import type { SessionGoal } from "../../../shared/model/providerGoal";
import type {
  UserQuestion,
  UserQuestionBehavior,
  UserQuestionDelivery,
  UserQuestionDismissAction,
  UserQuestionReply,
} from "../../../features/sessions/model/userQuestion";

/** Provider-supplied post-write evidence, independent of display previews. */
export type HarnessFileChange = {
  path: string;
  kind: "add" | "delete" | "update";
  /** Full file text for add/delete; the provider's unified patch for update. */
  contents: string;
};

export type HarnessEvent =
  | { type: "session.started" }
  | { type: "session.ended"; code?: number | null }
  | { type: "session.error"; message: string }
  | { type: "session.providerBound"; providerSessionId: string }
  | { type: "session.goalChanged"; providerSessionId: string; goal: SessionGoal | null }
  /** The provider accepted the turn; `providerTurnId` only where it names turns. */
  | { type: "turn.started"; providerTurnId?: string }
  /** Native id of the model that is answering, which a chosen alias (`opus`) does not tell. */
  | { type: "turn.model"; model: string }
  | {
      type: "session.configChanged";
      model?: string;
      modelSettings?: Record<string, string>;
    }
  /**
   * `running` marks a status row that is still in progress (compaction). Its
   * later event with the same `key` and `running: false` settles that same
   * row; an empty `text` then closes it without leaving a row behind.
   * `notice` marks a row without a `key` that the reader must not miss: it stays out of the
   * folded activity.
   */
  | {
      type: "status";
      text: string;
      key?: string;
      running?: boolean;
      retryAt?: number;
      notice?: "info";
    }
  /** The provider refused the turn until its usage window resets (epoch ms). */
  | { type: "usage.limited"; resetsAt?: number; reason?: "model-credits" }
  /**
   * The agent has yielded but the turn is not over: work it started is still
   * running and will wake it again. Empty once it is back at work.
   *
   * `agents` is how many of `tasks` are subagents; the rest are commands,
   * which may never end (a dev server). Omitted when the provider cannot tell.
   */
  | { type: "background.updated"; tasks: string[]; agents?: number }
  | ({ type: "interjection"; text: string } & InterjectionMeta)
  /** Exact text increments; providers must normalize snapshots before emission. */
  | { type: "message.delta"; text: string }
  | { type: "message.completed" }
  | { type: "image.generationStarted"; itemId: string; aspectRatio?: number }
  | { type: "image.generationEnded"; itemId: string; status: "failed" | "stopped" }
  | {
      type: "image.generated";
      itemId: string;
      data: string;
      name: string;
      alt?: string;
    }
  | {
      type: "image.generated";
      itemId: string;
      path: string;
      name: string;
      mimeType: string;
      size: number;
      alt?: string;
    }
  /** Exact text increments, including repeated tokens and whitespace. */
  | { type: "reasoning.delta"; text: string }
  | { type: "reasoning.completed" }
  | {
      type: "tool.started";
      agentModel?: string;
      /** The brief a subagent was given, on the Agent call that spawns it. */
      agentPrompt?: string;
      workflow?: WorkflowAgentParent;
      callId: string;
      title: string;
      kind?: string;
      status?: string;
      /** Work the agent left running when it yielded. */
      background?: boolean;
      preview?: ToolPreview;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
      /** Presence, even empty, identifies post-write file notifications. */
      fileChanges?: HarnessFileChange[];
    }
  | {
      type: "tool.updated";
      agentModel?: string;
      agentPrompt?: string;
      workflow?: WorkflowAgentParent;
      callId: string;
      title?: string;
      kind?: string;
      status?: string;
      /** Work the agent left running when it yielded. */
      background?: boolean;
      detail?: string;
      /**
       * The provider already dropped part of `detail` (for example the head of
       * a long running output). Applied as `tool.outputTruncated`.
       */
      detailTruncated?: boolean;
      preview?: ToolPreview;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
      /** Presence, even empty, identifies post-write file notifications. */
      fileChanges?: HarnessFileChange[];
    }
  /** Something a subagent did, mirrored onto its parent Agent tool call. */
  | {
      type: "agent.step";
      /** Tool call id of the parent Agent/Task call. */
      callId: string;
      /** Provider step identity; repeats merge onto the same row. */
      stepId: string;
      kind: AgentStepKind;
      text: string;
      /** Tool kind for a "tool" step, so it gets the right icon. */
      toolKind?: string;
      status?: string;
      /** Failure text; a failed step opens in red. */
      detail?: string;
      /** What a successful call returned. Capped and budgeted when applied. */
      output?: string;
      preview?: ToolPreview;
      /** The subagent's own name, when the provider only reveals it here. */
      agentName?: string;
      agentType?: string;
    }
  | {
      /** The id the provider's main agent uses to message this subagent. Null when the row
       * stands for more than one, so a message can never go to the wrong one. */
      type: "agent.address";
      callId: string;
      agentId: string | null;
    }
  /** A subagent's own context-window usage (tokens in its prompt), as a level. */
  | {
      type: "agent.context";
      /** Tool call id of the parent Agent/Task call. */
      callId: string;
      used: number;
      window?: number;
    }
  | {
      type: "approval.requested";
      requestId: number;
      occurrenceId?: string;
      sessionApprovalScope?: import("../../../shared/model/sessionApprovalGrant").SessionApprovalScope;
      title: string;
      kind?: string;
      callId?: string;
      preview?: ToolPreview;
    }
  | {
      type: "approval.resolved";
      requestId: number;
      occurrenceId?: string;
      /** "cancelled" = a PermissionRequest hook decided before the user could. */
      decision: "allow" | "deny" | "cancelled";
    }
  | {
      type: "question.asked";
      requestId: number;
      occurrenceId?: string;
      title?: string;
      questions: UserQuestion[];
      callId?: string;
      behavior?: UserQuestionBehavior;
      dismissAction?: UserQuestionDismissAction;
      providerTurnId?: string;
      autoResolveAt?: number;
    }
  | {
      type: "question.updated";
      requestId: number;
      autoResolveAt?: number;
      delivery?: UserQuestionDelivery;
      error?: string;
    }
  | {
      type: "question.resolved";
      requestId: number;
      decision: "answered" | "skipped" | "cancelled";
      /** Accepted user answers, retained in the shared session transcript. */
      reply?: Extract<UserQuestionReply, { kind: "answered" }>;
    }
  | {
      type: "tasks.updated";
      key?: string;
      explanation?: string;
      /** Merge changed items into the existing list instead of replacing it. */
      merge?: boolean;
      /** This snapshot owns its labels, so a changed item text is a rename. */
      authoritative?: boolean;
      /** Provider conversation that owns these items. */
      providerSessionId?: string;
      items: TaskListItem[];
    }
  | {
      type: "plan";
      text: string;
      /** Merge identity for deltas and the authoritative completed item. */
      key?: string;
      /** Append a stream delta instead of replacing the current snapshot. */
      append?: boolean;
      /** False marks the plan ready for review. */
      streaming?: boolean;
    }
  /** Context-window level after the harness's latest request. */
  | { type: "context"; used?: number; window?: number }
  /** Authoritative post-compaction reading, or unknown when omitted. */
  | { type: "context.compacted"; used?: number; window?: number }
  | ({ type: "usage" } & TurnUsage)
  /** Provider token accounting for the active user turn. */
  | ({ type: "turn.metrics" } & TurnMetrics);

export type ApprovalDecision = "allow" | "deny";

/** The provider cannot accept a follow-up until the active turn is ready. */
export class TurnNotReadyError extends Error {}

/** Internal source observation; identity comes from the original registry call. */
export type HarnessOperationContext = Readonly<{
  operation?: object;
  nativeSessionCapability?: import("./controlTurn").NativeSessionCapability;
  nativeControlTurn?: import("./controlTurn").ControlTurnHandle;
  /** Original actual Host authority capability, never a run-id DTO. */
  hostRun?: import("./hostRun").HostRunHandle;
  /** Separately issued original cleanup view; never substitutes a normal run. */
  hostControlRun?: import("./hostRun").HostRunHandle;
  /** Internal receipt for a successfully completed, globally owned utility operation. */
  onUtilityStarted?: (utility: object) => void;
  onUtilityCompleted?: (utility: object) => void;
  onUtilityFailed?: (utility: object) => void;
  originalProcess?: import("./child").ChildProcessHandle;
  originalProcesses?: readonly import("./child").ChildProcessHandle[];
}>;

export type HarnessSessionInput = {
  /**
   * For adapters that can enforce a resumed session, the only provider session that may get this message. Without it nothing
   * is written and no new session starts; the adapter throws `ProviderSessionChangedError`.
   */
  requiredProviderSessionId?: string;
  /** Original local Native authority turn; never serialized into provider input. */
  nativeControlTurn?: import("./controlTurn").ControlTurnHandle;
  /** Private operation observation; never a provider protocol field. */
  operationContext?: HarnessOperationContext;
  /** Report every actual source selected before startup/binding effects. */
  onOriginalProcess?: (process: import("./child").ChildProcessHandle) => void;
  /** Current machine restrictions; never grants provider enablement. */
  skillPolicy?: import("./skillPolicy").SkillPolicy;
  /** Every skill file on this machine for the working folder, whatever its switch says. */
  installedSkills?: readonly { name: string; path: string; source?: string; scope?: string }[];
  sessionId: string;
  /** Original logical locator after a real local persistence ACK. Native still
   * validates actual construction/ownership; omission preserves unbound callers. */
  nativeOutputSessionId?: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  providerAccountId?: string;
  /** Host delegates whose durable transcript belongs to Bycoda. */
  privateDelegateHistory?: boolean;
  /** Private native session storage for providers that support a separate directory. */
  delegateHistoryDirectory?: string;
  /** Keep the provider session in its archive without losing native continuation. */
  archiveDelegateHistory?: boolean;
  runtimeMode: RuntimeMode;
  intent?: TurnIntent;
  /**
   * This session drives Bycoda's control CLI, which reaches the app over
   * loopback. Sandboxes deny network by default, so a lead that cannot open
   * that socket cannot supervise its agents at all.
   */
  controlsAgents?: boolean;
  /** Grants this normal turn access to Bycoda's scoped app CLI. */
  appAccess?: boolean;
  /** bycoda guidance for adapters with a process or thread instruction channel. */
  launchInstructions?: string;
  /** Guidance that Claude follows best as a `CLAUDE.md`, where Claude Code itself keeps it. */
  launchMemory?: string;
  onEvent: (event: HarnessEvent) => void;
};

/** Which messages other conversations' agents sent. The Host writes every word of it. */
export type AgentMessageSources = {
  /** `prefix` is what `text` starts with; `note` says the same outside the message. */
  current?: { prefix: string; note: string };
  /** For the first turn after a compaction, which can drop the notes of earlier turns. */
  earlier?: string;
};

export type SendTurnInput = HarnessSessionInput & {
  text: string;
  /** Codex only: it takes the note about the sender as application context. */
  messageSources?: AgentMessageSources;
  /** Bounded prior replies captured by the Host for a tool-free delegated turn. */
  chatOnlyHistory?: string;
  /** Saved Bycoda context for a private provider process that cannot resume on disk. */
  privateDelegateReplay?: string;
  /** Trusted runtime guidance kept separate from native command text until a model turn starts. */
  runtimeInstructions?: string;
  /** Quoted, untrusted owner preferences (never placed in developer instructions on Codex). */
  ownerInstructions?: string;
  /** Whether a retained runtime needs the latest guidance via turn-level fallback. */
  launchInstructionsPending?: boolean;
  attachments?: Attachment[];
  /**
   * The owner's words in this message, as typed. Only they may name a skill, file, plugin or
   * command that the provider acts on (`core/ownerText.ts`). Empty when the owner typed none. When
   * it is not set, all of `text` counts as theirs.
   */
  skillText?: string;
  /**
   * Awaited when the provider is ready, before anything of this turn is written to it. Rejects
   * when the turn was cancelled meanwhile. The turn's file checkpoint completes here.
   */
  beforePrompt?: () => Promise<void>;
  /** Called once the provider has accepted the user turn. */
  onAccepted?: () => void;
};

export type CompactContextInput = HarnessSessionInput;

export type SteerTurnInput = {
  /** See `HarnessSessionInput.requiredProviderSessionId`. */
  requiredProviderSessionId?: string;
  /** Captured from the original submitted operation, never the latest turn. */
  nativeControlTurn?: import("./controlTurn").ControlTurnHandle;
  operationContext?: HarnessOperationContext;
  /** Local progress only; never serialized into a provider request. */
  onReady?: () => void;
  skillPolicy?: import("./skillPolicy").SkillPolicy;
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  text: string;
  /** Quoted, untrusted owner preferences for steer when not yet sent on the thread. */
  ownerInstructions?: string;
  attachments?: Attachment[];
  /** See `SendTurnInput.skillText`. */
  skillText?: string;
};

export type RewindLastTurnInput = CompactContextInput & {
  /** Provider turn boundary for the visible user message, when known. */
  providerTurnId?: string;
  /** When set, Cursor may resend via session/edit_prompt in one RPC. */
  text?: string;
  attachments?: Attachment[];
};

export type RewindLastTurnResult = {
  /** True when the harness already ran the replacement turn. */
  submitted: boolean;
};
