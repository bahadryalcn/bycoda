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
  intent: "default" | "plan" | "build" | "orchestrate";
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
  /** The app sends it without the owner. Try again is the owner's, so it is saved without this. */
  automatic?: true;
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
  /** It has a saved row, which only the handover before dispatch removes. Never keep a new one. */
  unsent?: true;
  /** Set right before the outbox takes it. From then on, Stop leaves it to the outbox. */
  admitting?: true;
  /** Its message is already kept or given back, so this attempt must do nothing more with it. */
  stopped?: true;
  /** The owner sent it as a `!command`. It never lets the text run: it only goes back to the composer. */
  command?: true;
};
