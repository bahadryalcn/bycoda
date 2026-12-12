import { z } from "zod";
import {
  InboxAskContextSchema,
  InboxComposerCardSchema,
  LinkedWorkItemSchema,
} from "./inbox-cards";
import {
  IdentifierSchema,
  SafeCounterSchema,
  WIRE_UUID_V4_PATTERN,
  WIRE_CLIENT_MESSAGE_ID_PATTERN,
} from "./schemas";

import { BranchCommandSchema } from "./session-branch";

/** Provider identifiers on the existing Host wire, independent of UI harness state. */
export const SessionProviderSchema = z.enum([
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "acp",
]);
export const SessionRuntimeModeSchema = z.enum([
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
]);
// Text bounds, account/model validation and cross-field rules remain domain admission
// checks. The transport's byte budget bounds frames; no UTF-16 length refinement is
// silently exported as JSON Schema's different Unicode maxLength semantics.
const text = z.string();
export const ModelSettingsSchema = z.record(z.string(), text);
const BrowserInspectionRectSchema = z.strictObject({
  x: z.number().min(-10_000_000).max(10_000_000),
  y: z.number().min(-10_000_000).max(10_000_000),
  width: z.number().min(0).max(10_000_000),
  height: z.number().min(0).max(10_000_000),
});
export const BrowserAnnotationAttachmentSchema = z.strictObject({
  id: text,
  projectId: text,
  sessionId: text,
  navigationId: text,
  capturedAt: text,
  pageUrl: text,
  viewport: z.strictObject({
    width: z.number(),
    height: z.number(),
    scrollX: z.number(),
    scrollY: z.number(),
  }),
  devicePixelRatio: z.number(),
  element: z.strictObject({
    tag: text,
    inspectionVersion: z.literal(1).optional(),
    role: z.string().max(100).optional(),
    interaction: z.strictObject({ disabled: z.boolean(), focusable: z.boolean() }).optional(),
    layout: z
      .strictObject({
        display: z.string().max(100),
        childBounds: z.array(BrowserInspectionRectSchema).max(32).optional(),
        limitation: z.string().max(500).optional(),
      })
      .optional(),
    boxModel: z
      .strictObject({
        content: BrowserInspectionRectSchema,
        padding: BrowserInspectionRectSchema,
        border: BrowserInspectionRectSchema,
        margin: BrowserInspectionRectSchema,
      })
      .optional(),
    boxModelLimitation: z.string().max(500).optional(),
    text,
    selector: text,
    path: text,
    bounds: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    center: z.strictObject({ x: z.number(), y: z.number() }),
    ancestry: z.array(z.strictObject({ tag: text, selectorPart: text })),
    computedStyle: z.record(text, text),
  }),
  trust: z.literal("untrusted-page-data"),
  limitations: z.array(text),
  comment: text,
});
export const RemoteAttachmentSchema = z.strictObject({
  browserAnnotation: BrowserAnnotationAttachmentSchema.optional(),
  id: IdentifierSchema,
  name: text,
  mimeType: text,
  kind: z.enum(["image", "audio", "file"]),
  size: SafeCounterSchema,
});
export const WorkAttachmentsSchema = z.array(RemoteAttachmentSchema).max(20);
export const NoteComposerCardSchema = z.strictObject({
  id: text,
  slug: text,
  title: text,
  sourceCwd: text.optional(),
  body: text,
});
/** The summary of another conversation that the first message of a new one takes along. */
export const HandoffCardSchema = z.strictObject({
  from: SessionProviderSchema,
  to: SessionProviderSchema,
  brief: text,
  request: text.optional(),
  files: SafeCounterSchema.optional(),
  /** The Host conversation and reply it was made from; the new conversation links back to it. */
  source: z
    .strictObject({ sessionId: IdentifierSchema, blockId: IdentifierSchema, title: text })
    .optional(),
});
export const SecondOpinionSchema = z.strictObject({
  from: SessionProviderSchema,
  to: SessionProviderSchema,
  /** The model it asks. If named, the Host refuses it in a conversation with another one. */
  model: z.string().min(1).max(200).optional(),
  request: text.optional(),
  files: SafeCounterSchema.max(40).optional(),
  kind: z.literal("handoff").optional(),
  /** The Host conversation and reply it reviews; the new conversation links back to it. */
  source: z
    .strictObject({ sessionId: IdentifierSchema, blockId: IdentifierSchema, title: text })
    .optional(),
});
export const UserQuestionReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("skipped") }),
  z.strictObject({
    kind: z.literal("answered"),
    answers: z.record(text, z.array(text).max(50)),
    custom: z.record(text, text).optional(),
    notes: z.record(text, text).optional(),
    attachments: z.record(text, z.array(RemoteAttachmentSchema).max(20)).optional(),
  }),
]);
const authority = { authorityGeneration: SafeCounterSchema.min(1).optional() };
const commandBase = {
  commandId: IdentifierSchema,
  sessionId: IdentifierSchema,
  clientMessageId: z.string().regex(WIRE_CLIENT_MESSAGE_ID_PATTERN).optional(),
  ...authority,
};
export const QueuedCommandReferenceSchema = z.strictObject({
  id: IdentifierSchema,
  clientId: IdentifierSchema,
  revision: SafeCounterSchema,
  selected: z.boolean().optional(),
  leaseAware: z.boolean().optional(),
  epoch: SafeCounterSchema.optional(),
  claimToken: IdentifierSchema.optional(),
});
const queued = { queued: QueuedCommandReferenceSchema.optional() };
const prompt = { text, attachments: z.array(RemoteAttachmentSchema).max(20).optional() };
/**
 * The sender says that the owner did not write this text (capability `sessions.agentText.v1`).
 * It can only take the owner's rights away: the Host combines it with its own decision.
 */
const agentText = { agentText: z.literal(true).optional() };
/**
 * A Room or a `bycoda app` call asked for this message (capability `sessions.agentText.v1`). It
 * only adds a refusal: the Host does not take it in a conversation that other work owns. Without
 * it, the Host still refuses every sender that it knows is neither the owner's device nor a Crew.
 */
const appRequest = { appRequest: z.literal(true).optional() };
export const SendCommandSchema = z.strictObject({
  ...commandBase,
  ...queued,
  type: z.literal("send"),
  ...prompt,
  ...agentText,
  ...appRequest,
  /**
   * The app sent it without the owner (capability `sessions.automaticSend.v1`). It never ends the
   * owner's pause, and says nothing about who wrote the text.
   */
  automatic: z.literal(true).optional(),
  /** Owner-supplied context for this turn, kept outside the visible user message. */
  contextReplay: text.optional(),
  resumeAtReset: z.boolean().optional(),
  intent: z.enum(["default", "plan", "build", "orchestrate"]).optional(),
  draftBlockId: IdentifierSchema.optional(),
  planBlockId: IdentifierSchema.optional(),
  secondOpinion: SecondOpinionSchema.optional(),
  noteCard: NoteComposerCardSchema.optional(),
  handoffCard: HandoffCardSchema.optional(),
  /** Inbox item the model reads after the message; nothing named in it runs. */
  inboxCard: InboxComposerCardSchema.optional(),
  /** CI repair instructions and evidence: the model reads them instead of the visible text. */
  ciContext: text.optional(),
  expectedPlanText: text.optional(),
  /** Extra Host folders the session may also use; replaces the session's list. Host validates paths. */
  additionalDirs: z.array(text).max(16).optional(),
});
export const DraftCommandSchema = z.strictObject({
  ...commandBase,
  ...queued,
  type: z.literal("draft"),
  expectedRevision: SafeCounterSchema.optional(),
  ...prompt,
  ...agentText,
  ...appRequest,
});
/** A nested first turn inherits the outer reserved session ID or Host allocation.
 * Its deprecated sessionId field is a legacy placeholder and never selects the
 * target. Standalone send/draft commands require their own explicit identity. */
export const CreateFirstTurnSchema = z.discriminatedUnion("type", [
  SendCommandSchema.extend({ sessionId: z.union([IdentifierSchema, z.literal("")]).optional() }),
  DraftCommandSchema.extend({ sessionId: z.union([IdentifierSchema, z.literal("")]).optional() }),
]);
export const ContextualSessionInputSchema = z.strictObject({
  sessionId: IdentifierSchema,
  sourceBlockId: IdentifierSchema,
  expectedRevision: SafeCounterSchema,
  mode: z.enum(["handoff", "secondOpinion"]),
  harness: SessionProviderSchema,
  model: text,
  modelSettings: ModelSettingsSchema,
});
export const CommandDispatchParamsSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...commandBase,
    type: z.literal("regenerateTitle"),
    expectedTitle: text,
    harness: SessionProviderSchema,
    model: text,
    modelSettings: ModelSettingsSchema.optional(),
    providerAccountId: text.optional(),
  }),
  SendCommandSchema,
  DraftCommandSchema,
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("steer"),
    runId: IdentifierSchema,
    ...prompt,
  }),
  z.strictObject({
    commandId: IdentifierSchema,
    ...authority,
    ...queued,
    type: z.literal("create"),
    projectId: IdentifierSchema,
    sessionId: IdentifierSchema.optional(),
    workspaceId: IdentifierSchema.optional(),
    workspaceMode: z.enum(["current", "worktree"]).optional(),
    worktreeCwd: text.optional(),
    autoWorktreeBranch: text.optional(),
    harness: SessionProviderSchema,
    providerAccountId: text.optional(),
    model: text,
    modelSettings: ModelSettingsSchema.optional(),
    runtimeMode: SessionRuntimeModeSchema,
    /** The item this discussion is about; it belongs to the whole conversation. */
    inboxAsk: InboxAskContextSchema.optional(),
    linkedWorkItem: LinkedWorkItemSchema.optional(),
    firstTurn: CreateFirstTurnSchema.optional(),
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("configure"),
    expectedRevision: SafeCounterSchema.optional(),
    harness: SessionProviderSchema.optional(),
    providerAccountId: text.nullable().optional(),
    model: text,
    modelSettings: ModelSettingsSchema,
    runtimeMode: SessionRuntimeModeSchema,
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    ...ContextualSessionInputSchema.shape,
    type: z.literal("contextual"),
    previewDigest: text,
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("compact"),
    resumeAtReset: z.boolean().optional(),
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("removeDraft"),
    draftBlockId: IdentifierSchema,
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("rewind"),
    blockId: IdentifierSchema,
    expectedRevision: SafeCounterSchema.optional(),
  }),
  BranchCommandSchema,
  z.strictObject({ ...commandBase, ...queued, type: z.literal("shell"), line: text }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("usageLimit"),
    action: z.enum(["arm", "disarm", "dismiss"]),
  }),
  z.strictObject({ ...commandBase, ...queued, type: z.literal("cancel"), runId: IdentifierSchema }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("stopItem"),
    runId: IdentifierSchema,
    blockId: IdentifierSchema.optional(),
    callId: IdentifierSchema.optional(),
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("approve"),
    runId: IdentifierSchema,
    requestId: SafeCounterSchema,
    approvalOccurrenceId: z.string().regex(WIRE_UUID_V4_PATTERN).optional(),
    decision: z.enum(["allow", "deny"]),
    allowForSession: z.literal(true).optional(),
  }),
  z.strictObject({
    ...commandBase,
    ...queued,
    type: z.literal("answer"),
    runId: IdentifierSchema,
    requestId: SafeCounterSchema,
    reply: UserQuestionReplySchema,
  }),
]);
/** Structural wire validation; engine admission still enforces semantic policy. */
export const CommandSchema = CommandDispatchParamsSchema;
export type SessionCommand = z.infer<typeof CommandDispatchParamsSchema>;
export type CommandDispatchParams = SessionCommand;
export const CommandReceiptSchema = z.strictObject({
  commandId: IdentifierSchema,
  sessionId: IdentifierSchema,
  revision: SafeCounterSchema,
  ...authority,
  runId: IdentifierSchema.optional(),
  /** The Host did everything the command asked, without a turn. Never inferred from a missing `runId`. */
  turn: z.literal("none").optional(),
});
export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;
export const CommandsStatusParamsSchema = z.strictObject({ commandId: IdentifierSchema });
export const CommandsStatusResultSchema = CommandReceiptSchema.nullable();
