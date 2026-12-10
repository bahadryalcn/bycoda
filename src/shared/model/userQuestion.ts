/** Shared clarifying-question model for every harness that can ask the user. */

export const CUSTOM_OPTION_ID = "__custom__";

/** Durable file metadata; paths are resolved on the executing Host. */
export type UserQuestionAttachment = {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "audio" | "file";
  size: number;
  path?: string;
  hostEnvironmentId?: string;
};

export type UserQuestionOption = {
  id: string;
  label: string;
  description?: string;
  /** Literal schema value; labels such as Other must not become a free-text option. */
  literal?: boolean;
  /** Highlights a recommended choice without altering its submitted value. */
  recommended?: boolean;
};

export type UserQuestion = {
  id: string;
  header?: string;
  prompt: string;
  multiSelect: boolean;
  allowCustom: boolean;
  /** Typed form text is a value, including meaningful leading/trailing spaces. */
  preserveCustomWhitespace?: boolean;
  options: UserQuestionOption[];
};

/** Provider-owned execution semantics; omission means the provider did not report it. */
export type UserQuestionBehavior = "blocking" | "nonBlocking";
export type UserQuestionDelivery = "sending" | "queued" | "failed" | "unknown";
export type UserQuestionDismissAction = "skip" | "cancel" | "decline";

export type UserQuestionPrompt = {
  requestId: number;
  /** Host-generated identity for this exact occurrence; not a permission grant. */
  occurrenceId?: string;
  title?: string;
  questions: UserQuestion[];
  behavior?: UserQuestionBehavior;
  dismissAction?: UserQuestionDismissAction;
  providerTurnId?: string;
  callId?: string;
  /** Transport state, never a claim that the model consumed the answer. */
  delivery?: UserQuestionDelivery;
  error?: string;
  /** An agent gave the answer being delivered, so its message is not the owner's. Set by the Host. */
  answeredByAgent?: true;
  /** Deadline owned by the harness; interaction can disable automatic skipping. */
  autoResolveAt?: number;
};

export type UserQuestionReply =
  | {
      kind: "answered";
      answers: Record<string, string[]>;
      custom?: Record<string, string>;
      /** Optional context accompanying a supported free-text-capable answer. */
      notes?: Record<string, string>;
      attachments?: Record<string, UserQuestionAttachment[]>;
    }
  | { kind: "skipped" };

/**
 * The most text one answer reply may carry, counted by `questionReplyChars`. The card, the saved
 * request (about 1M characters in the outbox), the draft store (1 MiB) and the 16 MiB RPC body
 * all hold this much with room to spare, even when every character is escaped to six bytes.
 */
export const MAX_QUESTION_REPLY_CHARS = 100_000;

/** Characters of every id, key, custom answer and note in a reply; attachments are bounded apart. */
export function questionReplyChars(reply: UserQuestionReply): number {
  if (reply.kind !== "answered") return 0;
  let total = 0;
  for (const [id, values] of Object.entries(reply.answers)) {
    total += id.length;
    for (const value of values) total += value.length;
  }
  for (const record of [reply.custom, reply.notes])
    for (const [id, value] of Object.entries(record ?? {})) total += id.length + value.length;
  for (const id of Object.keys(reply.attachments ?? {})) total += id.length;
  return total;
}
