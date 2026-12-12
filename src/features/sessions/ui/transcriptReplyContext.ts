import { createContext } from "react";

/**
 * Hands a serialized answer quote to the owning pane's draft, through the same request path as a quoted selection.
 * Returns false when the draft refused it. Absent where the pane has no draft of its own, which leaves Reply out.
 */
export type ReplyToAnswer = (quote: string, mode: "reply") => boolean | void;
export const TranscriptReplyContext = createContext<ReplyToAnswer | null>(null);
