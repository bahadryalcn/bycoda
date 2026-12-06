import { createContext } from "react";
import type { Attachment, ComposerTurnOptions } from "../model/session";
import type { QueueRemoval } from "../model/queueAction";

export type SubagentTabActions = {
  onSubmit: (
    sessionId: string,
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
  ) => boolean | void;
  onStop: (sessionId: string) => void;
  onOpenDiff?: (path?: string, session?: { sessionId: string; cwd: string }) => void;
  onDeleteQueuedMessage: (sessionId: string, messageId: string) => QueueRemoval;
  onEditQueuedMessage: (
    sessionId: string,
    messageId: string,
    text: string,
    attachments: Attachment[],
  ) => void;
  onQueuedMessageEditingChange: (sessionId: string, messageId?: string) => void;
  onReorderQueuedMessages?: (sessionId: string, messageIds: string[]) => void;
  onSteerQueuedMessage: (sessionId: string, messageId: string) => void;
  onResumeQueue: (sessionId: string) => void;
};

/** Session submission, stop, diff and queue callbacks for subagent tabs rendered inside FilePane. */
export const SubagentTabActionsContext = createContext<SubagentTabActions | null>(null);
