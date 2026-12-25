import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  PreviewFeedback,
  PreviewLink,
  PreviewLinkCreateResult,
  UnreadPreviewFeedback,
} from "../../../src/features/social/model/publishingKit";
import type {
  SocialCampaign,
  SocialMedia,
  SocialPlatform,
} from "../../../src/features/social/model/social";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, finite, str } from "../core/social-helpers";
import { instagramAttachmentMime, instagramLocalMediaAvailable } from "../inbox/instagram-media";
import type { AudienceRecordValue, SocialAudienceStore } from "../store/social-audience-store";

const DEFAULT_HOURS = 168;
const MAX_HOURS = 720;
const MAX_LIVE = 20;
/** Closed links stay for their feedback until a post holds this many links in total. */
const MAX_KEPT = 40;
export const MAX_FEEDBACK = 100;
const FEEDBACK_PAGE = 500;
/** Notices of one poll; the rest follow once these are read. */
const UNREAD_PAGE = 20;
const NOTICE_TEXT = 120;
/** One record can hold 100 replies, so a page of records stays small. */
const RECORD_PAGE = 50;

/** `uploadId` and `mime` are absent when the page cannot show the file. */
export type PreviewMedia = Pick<SocialMedia, "kind" | "alt" | "uploadId"> & { mime?: string };
/** Exactly what the public page shows for one account; adding a field here publishes it. */
export type PreviewPost = {
  platform: SocialPlatform;
  account: string;
  text: string;
  firstComment?: string;
  link?: string;
  media: PreviewMedia[];
  scheduledAt: number;
};
/**
 * The link keeps a copy of the shared revision, so a later edit never changes what was shared.
 * `posts` is dropped when the link closes; until then its `uploadId`s hold media custody claims.
 */
export type StoredPreviewLink = AudienceRecordValue["preview-link"] & { posts?: PreviewPost[] };

const digest = (purpose: string, token: string) =>
  createHash("sha256").update(`${purpose}:${token}`).digest("hex");
/** The record key is derived from the token, so a visit is one keyed read and never a scan. */
const previewLinkId = (token: string) => digest("preview-link-id", token).slice(0, 32);
const tokenHash = (token: string) => digest("preview-link-token", token);

const live = (link: PreviewLink, now: number) => !link.revokedAt && link.expiresAt > now;

function publicLink(stored: StoredPreviewLink): PreviewLink {
  const {
    tokenHash: _hash,
    feedback: _feedback,
    unreadFeedback: _unread,
    posts: _posts,
    ...link
  } = stored;
  return link;
}

function closed(stored: StoredPreviewLink): StoredPreviewLink {
  const { posts: _posts, ...rest } = stored;
  return rest;
}

async function allLinks(store: SocialAudienceStore): Promise<StoredPreviewLink[]> {
  const items: StoredPreviewLink[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.listRecords("preview-link", { cursor, limit: RECORD_PAGE });
    items.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return items;
}

/** The live link of a token. Unknown, expired and revoked tokens all answer undefined. */
export async function findPreview(
  store: SocialAudienceStore,
  token: string,
  now: number,
): Promise<StoredPreviewLink | undefined> {
  const stored: StoredPreviewLink | undefined = await store.getRecord(
    "preview-link",
    previewLinkId(token),
  );
  const same = timingSafeEqual(
    Buffer.from(tokenHash(token), "hex"),
    Buffer.from(stored?.tokenHash ?? "0".repeat(64), "hex"),
  );
  return stored && same && live(stored, now) ? stored : undefined;
}

/** Records feedback only. It never approves, schedules or publishes anything. */
export async function addPreviewFeedback(
  store: SocialAudienceStore,
  token: string,
  now: number,
  entry: Pick<PreviewFeedback, "name" | "decision" | "text">,
): Promise<"saved" | "full" | undefined> {
  return store.transaction(async () => {
    const link = await findPreview(store, token, now);
    if (!link?.allowFeedback) return undefined;
    if (link.feedback.length >= MAX_FEEDBACK) return "full";
    link.feedback.push({
      id: randomUUID(),
      linkId: link.id,
      campaignId: link.campaignId,
      ...entry,
      at: now,
    });
    link.unreadFeedback = (link.unreadFeedback ?? 0) + 1;
    await store.putRecord("preview-link", link.id, link);
    return "saved";
  });
}

function previewMime(kind: SocialMedia["kind"], bytes: Uint8Array): string | undefined {
  if (kind === "document")
    return Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-"
      ? "application/pdf"
      : undefined;
  try {
    return instagramAttachmentMime(kind, bytes.subarray(0, 128));
  } catch {
    return undefined;
  }
}

async function previewPosts(
  ctx: SocialActionContext,
  campaign: SocialCampaign,
): Promise<PreviewPost[]> {
  // The same file is usually attached to every account, so it is read once.
  const mimes = new Map<string, string | undefined>();
  const describe = async ({ kind, alt, uploadId }: SocialMedia): Promise<PreviewMedia> => {
    const shown = { kind, ...(alt ? { alt } : {}) };
    // A file on another server is not shown: the page makes no external request.
    if (!uploadId) return shown;
    const key = `${kind}:${uploadId}`;
    if (!mimes.has(key)) {
      const bytes = await ctx.service
        .readOwnerMedia(ctx.principal, uploadId)
        .catch(() => undefined);
      mimes.set(key, bytes && previewMime(kind, bytes));
    }
    const mime = mimes.get(key);
    return mime ? { ...shown, uploadId, mime } : shown;
  };
  const posts: PreviewPost[] = [];
  for (const variant of campaign.variants) {
    const account = await ctx.service.account(variant.accountId);
    const media: PreviewMedia[] = [];
    for (const item of variant.media) media.push(await describe(item));
    posts.push({
      platform: account.platform,
      account: account.name,
      text: variant.text,
      ...(variant.firstComment ? { firstComment: variant.firstComment } : {}),
      ...(variant.link ? { link: variant.link } : {}),
      media,
      scheduledAt: variant.scheduledAt,
    });
  }
  return posts;
}

async function create(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<PreviewLinkCreateResult> {
  exact(input, ["campaignId", "expiresInHours", "allowFeedback"]);
  // A request ID stores the whole result as a receipt, which would keep the token in the database.
  if (ctx.youtubeRequestId !== undefined)
    throw new Error("Create a preview link without a request ID. Its address is never stored.");
  const campaignId = str(input.campaignId, "campaign", 200);
  const hours =
    input.expiresInHours === undefined
      ? DEFAULT_HOURS
      : finite(input.expiresInHours, "expiry hours", 1, MAX_HOURS);
  if (input.allowFeedback !== undefined && typeof input.allowFeedback !== "boolean")
    throw new Error("Invalid feedback setting.");
  // campaigns.preview applies the same campaign and account access checks as the app.
  const { campaign } = (await ctx.service.call(ctx.principal, "campaigns.preview", {
    id: campaignId,
  })) as { campaign: SocialCampaign };
  if (!instagramLocalMediaAvailable()) return { reason: "no_public_address" };
  const { origin } = new URL(process.env.BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL!);

  const posts = await previewPosts(ctx, campaign);
  const token = randomBytes(32).toString("base64url");
  const now = ctx.now();
  const link: StoredPreviewLink = {
    id: previewLinkId(token),
    campaignId: campaign.id,
    campaignRevision: campaign.revision,
    createdAt: now,
    expiresAt: now + Math.round(hours * 3_600_000),
    allowFeedback: input.allowFeedback === true,
    tokenHash: tokenHash(token),
    feedback: [],
    posts,
  };
  await ctx.store.transaction(async () => {
    const links = await allLinks(ctx.store);
    const own = links.filter((item) => item.campaignId === campaign.id);
    if (own.filter((item) => live(item, now)).length >= MAX_LIVE)
      throw new Error(`This post already has ${MAX_LIVE} open preview links. Revoke one first.`);
    // Expired links of any post release their files here; an expired link is never served again.
    for (const item of links)
      if (item.posts && !live(item, now))
        await ctx.store.putRecord("preview-link", item.id, closed(item));
    const dead = own
      .filter((item) => !live(item, now))
      .sort((left, right) => left.createdAt - right.createdAt);
    for (const item of dead.slice(0, Math.max(0, own.length + 1 - MAX_KEPT)))
      await ctx.store.deleteRecord("preview-link", item.id);
    await ctx.store.putRecord("preview-link", link.id, link);
  });
  return { link: publicLink(link), url: `${origin}/social/preview/${token}` };
}

async function campaignLinks(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<StoredPreviewLink[]> {
  exact(input, ["campaignId"]);
  const campaignId = str(input.campaignId, "campaign", 200);
  return (await allLinks(ctx.store))
    .filter((item) => item.campaignId === campaignId)
    .sort((left, right) => right.createdAt - left.createdAt);
}

async function revoke(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<PreviewLink> {
  exact(input, ["id"]);
  const id = str(input.id, "preview link", 200);
  return ctx.store.transaction(async () => {
    const found: StoredPreviewLink | undefined = await ctx.store.getRecord("preview-link", id);
    if (!found) throw new Error("Preview link not found.");
    if (found.revokedAt) return publicLink(found);
    const revoked = { ...closed(found), revokedAt: ctx.now() };
    await ctx.store.putRecord("preview-link", id, revoked);
    return publicLink(revoked);
  });
}

/** One notice per link with unread answers, carrying its newest answer. */
async function unread(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<UnreadPreviewFeedback[]> {
  exact(input, []);
  const notices: UnreadPreviewFeedback[] = [];
  for (const { link, campaign } of await ctx.store.unreadPreviewLinks(UNREAD_PAGE)) {
    const newest = link.feedback.at(-1);
    const variant = campaign.variants[0];
    if (!newest || !variant) continue;
    // A removed account has no platform to show; its post cannot be opened either.
    const account = await ctx.service.account(variant.accountId).catch(() => undefined);
    if (!account) continue;
    notices.push({
      id: newest.id,
      campaignId: campaign.id,
      projectIds: campaign.projectIds,
      platform: account.platform,
      scheduledAt: Math.min(...campaign.variants.map((item) => item.scheduledAt)),
      ...(newest.decision ? { decision: newest.decision } : {}),
      text: truncateGraphemes(newest.text.replace(/\s+/g, " ").trim(), NOTICE_TEXT),
      at: newest.at,
    });
  }
  return notices;
}

async function markRead(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<{ unread: number }> {
  exact(input, ["campaignId", "until"]);
  const until = finite(input.until, "read time", 0, Number.MAX_SAFE_INTEGER);
  return ctx.store.transaction(async () => {
    let left = 0;
    for (const link of await campaignLinks(ctx, { campaignId: input.campaignId })) {
      if (!link.unreadFeedback) continue;
      // An answer that arrived after the list was read stays unread.
      const count = link.feedback.filter((item) => item.at > until).length;
      left += count;
      await ctx.store.putRecord("preview-link", link.id, { ...link, unreadFeedback: count });
    }
    return { unread: left };
  });
}

/** Read-only post pages for people without an account. Served by `preview-routes.ts`. */
export const previewLinkActions: SocialActionModule = {
  "previewLinks.create": { readOnly: false, ownerOnly: true, run: create },
  "previewLinks.list": {
    readOnly: true,
    ownerOnly: true,
    run: async (ctx, input) => (await campaignLinks(ctx, input)).map(publicLink),
  },
  "previewLinks.revoke": { readOnly: false, ownerOnly: true, run: revoke },
  "previewLinks.unread": { readOnly: true, ownerOnly: true, run: unread },
  "previewLinks.markRead": { readOnly: false, ownerOnly: true, run: markRead },
  "previewLinks.feedback": {
    readOnly: true,
    ownerOnly: true,
    // shortcut: the newest 500 replies of a post, upgrade with a cursor if a post ever needs more.
    run: async (ctx, input) =>
      (await campaignLinks(ctx, input))
        .flatMap((item) => item.feedback)
        .sort((left, right) => right.at - left.at)
        .slice(0, FEEDBACK_PAGE),
  },
};
