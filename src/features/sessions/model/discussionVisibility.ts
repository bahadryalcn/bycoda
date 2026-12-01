import { sessionNeedsInput, type Session } from "./session";

/**
 * A discussion belongs to its inbox item, so lists leave it out. They never hide one that works,
 * asks something or waits: the owner could not find it to answer or stop it.
 */
export function isHiddenDiscussionRow(row: {
  inboxAsk?: unknown;
  status?: string;
  needsInput?: boolean;
  waiting?: unknown;
  wakeSources?: readonly unknown[];
}): boolean {
  return (
    !!row.inboxAsk &&
    row.status !== "running" &&
    !row.needsInput &&
    !row.waiting &&
    !row.wakeSources?.length
  );
}

/**
 * The same rule for a loaded chat. It knows nothing about what its Host waits for, so it must not
 * remove a row that the Host's list shows.
 */
export function isHiddenDiscussion(session: Session): boolean {
  return (
    !!session.inboxAsk &&
    !session.busy &&
    !session.continuingElsewhere &&
    !sessionNeedsInput(session)
  );
}
