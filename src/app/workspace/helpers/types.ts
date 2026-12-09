import { type NoteComposerCard } from "../../../features/notes";
import { type ControlOutcome } from "../../../features/orchestration/model/orchestration";
import { type OrchestrationProposal } from "../../../features/orchestration/model/orchestrationPlan";
import { type HandoffComposerCard } from "../../../features/sessions/model/handoff";
import {
  type Attachment,
  type ComposerTurnOptions,
  type LinkedWorkItem,
  type PlanBuildTarget,
} from "../../../features/sessions/model/session";
import { type FollowUpBehavior } from "../../../features/settings/model/settings";
import { type SubmissionAcceptance } from "../../model/submissionAcceptance";

export type LinkedWorkItemPanelState = {
  item: LinkedWorkItem;
  sessionId: string;
  cwd: string;
  /** A tab the open request asked for (a finished review guide opens Guide); `request` tells
   * a repeated ask for the same tab apart. */
  tab?: { name: "guide"; request: number };
};

export type SubmitOptions = ComposerTurnOptions & {
  /** Called with the reason when the message is refused at once. */
  onRefused?: (reason: string) => void;
  /** An AI wrote the text. Only the code that receives its request sets this. */
  agentText?: true;
  sharedQueueClaimed?: boolean;
  followUpBehavior?: FollowUpBehavior;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  queuedMessageId?: string;
  planBlockId?: string;
  buildTarget?: PlanBuildTarget;
  managed?: boolean;
  orchestrationRetry?: OrchestrationProposal;
  onSettled?: (outcome: ControlOutcome) => void;
  /** Generate a fresh title even when this is not the session's first turn. */
  refreshTitle?: boolean;
  /** Internal guard for the retry after resolving a renamed project. */
  projectLocationReady?: boolean;
};

export type Submit = (
  sessionId: string,
  text: string,
  attachments?: Attachment[],
  options?: SubmitOptions,
) => SubmissionAcceptance;
