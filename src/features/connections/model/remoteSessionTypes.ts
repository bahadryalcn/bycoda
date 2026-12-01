import type { InboxComposerCard } from "../../inbox/public/inboxCard";
import type {
  Attachment,
  Block,
  ComposerTurnOptions,
  QueuedMessage,
  RuntimeMode,
  TurnOutcome,
} from "../../sessions";
import type { HostCommand, RemoteProvider } from "./protocol";

export type Configuration = {
  providerAccountId?: string | null;
  authorityGeneration?: number;
  harness: RemoteProvider;
  model: string;
  settings: Record<string, string>;
  mode: RuntimeMode;
};

export type OptimisticTurn = {
  authorityGeneration?: number;
  queued?: HostCommand["queued"];
  commandId: string;
  text: string;
  attachments: Attachment[];
  intent: "default" | "plan" | "build";
  draft?: boolean;
  draftBlockId?: string;
  planBlockId?: string;
  /** The note this message takes along; the conversation no longer holds it. */
  noteCard?: QueuedMessage["noteCard"];
  /** The handoff summary this message takes along, on the same terms. */
  handoffCard?: QueuedMessage["handoffCard"];
  /** The inbox item this message takes along, on the same terms. */
  inboxCard?: InboxComposerCard;
  /** Marks the text as a second-opinion request. It stays with the message, also when refused. */
  secondOpinion?: ComposerTurnOptions["secondOpinion"];
  /** CI evidence the model reads instead of the text. */
  ciContext?: string;
  /** An AI wrote the text. It stays with the message, also when it is sent again. */
  agentText?: true;
  onTurnEnded?: (outcome: TurnOutcome) => void;
  startedAt: number;
  turnModel: NonNullable<Block["turnModel"]>;
  acceptedRun?: { sessionId: string; runId: string; authorityGeneration?: number };
  onSendRejected?: () => boolean;
  restoredDraft?: boolean;
  /** Its command is in the outbox, so a failed dispatch is retried, not shown as failed. */
  saved?: boolean;
  /** The Host refused it for good. Its id is settled, so sending it again takes a new one. */
  refused?: boolean;
};
