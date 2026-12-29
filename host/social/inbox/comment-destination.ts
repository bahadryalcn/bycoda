import type {
  SocialAccount,
  SocialCommentDestination,
  SocialDraft,
} from "../../../src/features/social/model/social";
import type { Interaction } from "../../../src/features/social/model/audience";
import { isXResourceId } from "../../../src/integrations/social/adapters/x-identifiers";
import { xHandoff } from "../../../src/integrations/social/x-handoff";
import { publishedPostLink } from "../core/published-post-actions";
import { exact, str } from "../core/social-helpers";
import type { SocialServiceInternals } from "../core/social-internals";
import type { SocialPrincipal } from "../social";

function permalink(account: SocialAccount, postId: string) {
  if (account.platform === "x" && isXResourceId(postId)) return xHandoff("post", postId).url;
  return publishedPostLink(account, postId)?.url;
}

/** Only an exact post event can describe its author. Replies, likes and shares
 * can reference the post while describing somebody else's interaction. */
async function storedPost(
  s: SocialServiceInternals,
  account: SocialAccount,
  postId: string,
  projectId?: string,
) {
  if (account.platform === "x") {
    const thread = await s.audience.getThread(`${account.id}:comment:${postId}`);
    if (
      thread?.accountId === account.id &&
      thread.kind === "comment" &&
      (!projectId || thread.projectId === projectId)
    ) {
      const event = thread.events.find(
        (item) => item.direction === "inbound" && item.platformId === postId,
      );
      if (event) {
        const contact = thread.reviewReason
          ? undefined
          : await s.audience.getContact(thread.contactId);
        return {
          text: event.text,
          ...(contact?.accountId === account.id ? { author: contact.name } : {}),
        };
      }
    }
  }
  // Only these collectors store the author's post ID and its text. RSS feeds
  // retain seen IDs, not post bodies. Published feed drafts have receipts.
  if (account.platform !== "x" && account.platform !== "reddit") return;
  const row = await s.store.db
    .prepare(`
    SELECT value FROM social_interactions
    WHERE account_id=? AND json_extract(value,'$.ref')=? AND kind IN ('search','mention')
      AND json_extract(value,'$.platform')=? AND json_extract(value,'$.direction')='inbound'
    ORDER BY at DESC,id DESC LIMIT 1
  `)
    .get(account.id, postId, account.platform);
  if (!row) return;
  const item = JSON.parse(String(row.value)) as Interaction;
  const person = await s.audience.getPerson(item.personId);
  if (projectId && !person?.projectIds.includes(projectId)) return;
  return {
    ...(item.text ? { text: item.text } : {}),
    ...(person?.name ? { author: person.name } : {}),
  };
}

export async function commentDestination(
  s: SocialServiceInternals,
  p: SocialPrincipal,
  input: Record<string, unknown>,
): Promise<SocialCommentDestination> {
  s.owner(p);
  exact(input, ["draftId"]);
  const draft = await s.get<SocialDraft>("draft", str(input.draftId, "draft"));
  if (draft.kind !== "comment" || !draft.postId)
    throw new Error("Choose a comment draft with a post.");
  if (p.projectId && p.projectId !== draft.projectId)
    throw new Error("Draft belongs to another project.");
  if (draft.projectId) await s.project(p, draft.projectId);
  const { accountId, postId } = draft;
  const account = await s.access(p, accountId, "read");
  const job = await s.jobArchive.firstJob(
    "account_id=? AND json_extract(value,'$.platformId')=? AND status='succeeded' AND json_extract(value,'$.kind')='publish'",
    [accountId, postId],
  );
  const own = job && (!p.projectId || job.projectIds.includes(p.projectId)) ? job : undefined;
  const url =
    own?.url?.startsWith("https://") && URL.canParse(own.url)
      ? own.url
      : permalink(account, postId);
  const result = { accountId, postId, ...(url ? { url } : {}) };
  if (!own) return { ...result, ...(await storedPost(s, account, postId, p.projectId)) };
  const media = own.payload.media.find(
    (item) => item.kind === "image" || item.kind === "video",
  )?.kind;
  return {
    ...result,
    author: account.name,
    text: own.payload.text,
    ...(media === "image" || media === "video" ? { media } : {}),
  };
}
