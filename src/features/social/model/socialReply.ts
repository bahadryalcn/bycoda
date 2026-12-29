import type { SocialDraft } from "./social";

/** The Host locks each channel of an inbound event independently. */
export function draftDestination(draft: SocialDraft): string {
  if (!draft.threadId) return `draft:${draft.id}`;
  const channel = draft.instagramPrivateReply
    ? "instagram-private"
    : draft.facebookPrivateReply
      ? "facebook-private-reply"
      : "reply";
  return `${channel}:${draft.threadId}:${draft.inboundEventId}`;
}

/** Only Instagram records both public and private sends on the comment thread. */
export function otherCommentDestination(draft: SocialDraft): string {
  return draftDestination({
    ...draft,
    instagramPrivateReply:
      draft.instagramPrivateReply || draft.facebookPrivateReply ? undefined : true,
    facebookPrivateReply: undefined,
  });
}

/** The Host resolves ties against all rows, including drafts outside this page.
 * Keep legacy drafts without an inbound event available to the composer. */
export function currentReplyDrafts(drafts: readonly SocialDraft[], ids?: readonly string[]) {
  if (!ids) return drafts;
  const current = new Set(ids);
  return drafts.filter((draft) => !draft.inboundEventId || current.has(draft.id));
}
