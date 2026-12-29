import { t } from "../../../../shared/i18n";
import type {
  CampaignVariant,
  PinterestPublishOptions,
  SnapchatPublishOptions,
  LinkedInPostFormat,
  FacebookPublishOptions,
  SocialCampaign,
  SocialAccount,
  SocialMedia,
  TikTokVideoOptions,
  YouTubeVideoOptions,
} from "../../model/social";
import type { InstagramPublishOptions } from "../../../../integrations/social/adapters/instagram-publish";
import { hasXPostExtras, type XPostExtras } from "../../../../integrations/social/x-publish";

/** Read from the local file before upload (video only). Never sent to the Host. */
export type MediaProbe = {
  durationSeconds?: number;
  width?: number;
  height?: number;
  /**
   * Set on a reopened saved post: the probe is rebuilt from whichever variants kept a size or
   * length, so missing values mean "not stored", not "unreadable", and must not block publishing.
   */
  restored?: true;
};

/** One attached file. `media` is exactly what the Host variant receives. */
export type ContentMedia = {
  localId: string;
  name: string;
  media: SocialMedia;
  /**
   * The owner's description of an image, for every account that publishes one. It stays out of
   * `media.alt`, because some formats refuse media that carries it.
   */
  alt?: string;
  probe?: MediaProbe;
  /** Large attachments require disk streaming through the YouTube API. */
  youtubeApiOnly?: true;
  /** Managed media claim, released when the attachment is removed. */
  mediaId?: string;
};

export type FacebookDraft = {
  target: FacebookPublishOptions["target"];
  frameRate?: number;
  /** Local datetime field. Empty delegates timing to the bycoda queue. */
  scheduledPublishAt?: string;
};
export type RedditDraft = { subreddit: string; flair: string; title?: string };
export type InstagramTagDraft = {
  id: string;
  localMediaId?: string;
  username: string;
  x?: number;
  y?: number;
};
export type InstagramDraft = Omit<InstagramPublishOptions, "userTags"> & {
  userTags?: InstagramTagDraft[];
  altText?: Record<string, string>;
};
export type XPostDraft = {
  quotePostId?: string;
  communityId?: string;
  poll?: { options: string; durationMinutes: string };
  thread?: string[];
};

/** Platform options the owner sets per account. Only fields the Host accepts reach a variant. */
export type PlatformDraft = {
  snapchat?: Omit<SnapchatPublishOptions, "durationSeconds" | "width" | "height"> & {
    sourceText?: string;
  };
  tiktok?: Partial<Omit<TikTokVideoOptions, "durationSeconds">>;
  youtube?: Partial<YouTubeVideoOptions>;
  facebook?: FacebookDraft;
  instagram?: InstagramDraft;
  x?: XPostDraft;
  linkedinFormat?: LinkedInPostFormat;
  reddit?: RedditDraft;
  pinterest?: PinterestPublishOptions;
  /** Alternative text by attachment, for accounts where every image can carry its own. */
  altText?: Record<string, string>;
};

export type UtmDraft = { source: string; medium: string; campaign: string };
export type RepeatDraft = {
  every: "off" | "day" | "week" | "month" | "custom";
  /** Shortest and longest gap, used by `custom` only. */
  minMinutes: number;
  maxMinutes: number;
  totalPosts: number;
};

export type ContentDraft = {
  /** Set when the draft was loaded from a saved campaign; saving then revises it. */
  campaignId?: string;
  revision?: number;
  /**
   * Set when this repeating post is already saved on the Host; saving then revises that one.
   * `sent` counts its posts the Host is done with, so only a higher number leaves one to send.
   */
  program?: { id: string; revision: number; sent?: number };
  /** Every project of the saved campaign. Saving keeps them all; a new post has none yet. */
  projectIds?: string[];
  saved?: {
    variants: CampaignVariant[];
    fields: Pick<
      ContentDraft,
      | "text"
      | "overrides"
      | "firstComment"
      | "link"
      | "media"
      | "when"
      | "scheduledAt"
      | "factIds"
      | "platform"
    >;
  };
  name: string;
  /** The text of every account that has no entry in `overrides`. */
  text: string;
  /** Accounts with their own text. It stays while an account is unchecked, so nothing typed is lost. */
  overrides: Record<string, { text: string }>;
  /** Comment each account that supports it adds under its published post. Empty means none. */
  firstComment: string;
  /** Signature text the editor added by itself, and for which project, so it is added only once. */
  autoSignature?: { projectId: string; text: string };
  link: string;
  accountIds: string[];
  media: ContentMedia[];
  when: "now" | "later";
  /** Local `YYYY-MM-DDTHH:mm`, the native datetime value; empty until chosen. */
  scheduledAt: string;
  factIds: string[];
  utm: UtmDraft;
  repeat: RepeatDraft;
  platform: Record<string, PlatformDraft>;
};

export const DEFAULT_REPEAT: RepeatDraft = {
  every: "off",
  minMinutes: 120,
  maxMinutes: 300,
  totalPosts: 10,
};

export function emptyDraft(): ContentDraft {
  return {
    name: "",
    text: "",
    overrides: {},
    firstComment: "",
    link: "",
    accountIds: [],
    media: [],
    when: "now",
    scheduledAt: "",
    factIds: [],
    utm: { source: "", medium: "", campaign: "" },
    repeat: { ...DEFAULT_REPEAT },
    platform: {},
  };
}

/** The text one account publishes: its own when it has one, else the shared text. */
export function accountText(
  draft: Pick<ContentDraft, "text" | "overrides">,
  accountId: string,
): string {
  return draft.overrides[accountId]?.text ?? draft.text;
}

/** Whether an attached signature is the only text, so the post itself is still unwritten. */
function onlySignature(draft: ContentDraft, text: string): boolean {
  return !!draft.autoSignature && text.trim() === draft.autoSignature.text.trim();
}

/** Whether the owner wrote text for this account; without an id, the shared text. */
export function hasWrittenText(draft: ContentDraft, accountId?: string): boolean {
  const text = accountId === undefined ? draft.text : accountText(draft, accountId);
  return !!text.trim() && !onlySignature(draft, text);
}

/** Gives one account its own text. */
export function setOverride(draft: ContentDraft, accountId: string, text: string): ContentDraft {
  return { ...draft, overrides: { ...draft.overrides, [accountId]: { text } } };
}

/** Returns one account to the shared text. */
export function clearOverride(draft: ContentDraft, accountId: string): ContentDraft {
  const { [accountId]: _removed, ...overrides } = draft.overrides;
  return { ...draft, overrides };
}

export function repeats(draft: Pick<ContentDraft, "repeat">): boolean {
  return draft.repeat.every !== "off";
}

/** The post's own name: the campaign name, else its first line, else a fixed fallback. */
export function draftName(draft: ContentDraft): string {
  const name = draft.name.trim();
  if (name) return name;
  const text = [draft.text, ...draft.accountIds.map((id) => accountText(draft, id))].find((item) =>
    item.trim(),
  );
  const firstLine = text?.trim().split("\n")[0]?.trim() ?? "";
  return firstLine ? Array.from(firstLine).slice(0, 60).join("") : t("Post");
}

/**
 * Adds UTM parameters to a link. An empty or unparseable link is returned unchanged; the
 * blockers reject a link that is not a valid URL before publishing.
 */
export function withUtm(link: string, utm: UtmDraft): string {
  const trimmed = link.trim();
  if (!trimmed) return "";
  const pairs: [string, string][] = [
    ["utm_source", utm.source.trim()],
    ["utm_medium", utm.medium.trim()],
    ["utm_campaign", utm.campaign.trim()],
  ];
  if (!pairs.some(([, value]) => value)) return trimmed;
  try {
    const url = new URL(trimmed);
    for (const [key, value] of pairs) if (value) url.searchParams.set(key, value);
    return url.toString();
  } catch {
    return trimmed;
  }
}

/** Local datetime text to epoch milliseconds. `undefined` means "now"; `NaN` means unusable. */
export function scheduledMs(draft: ContentDraft): number | undefined {
  if (draft.when === "now") return undefined;
  if (!draft.scheduledAt) return Number.NaN;
  return new Date(draft.scheduledAt).getTime();
}

function withoutDuration(
  options: TikTokVideoOptions,
): Partial<Omit<TikTokVideoOptions, "durationSeconds">> {
  const copy: Partial<TikTokVideoOptions> = { ...options };
  delete copy.durationSeconds;
  return copy;
}

/** Convert exact editor strings into validated Host fields only at the variant boundary. */
export function xPostExtras(draft: XPostDraft | undefined): XPostExtras | undefined {
  if (!draft) return undefined;
  const lines = (value: string) =>
    value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const quotePostId = draft.quotePostId?.trim();
  const communityId = draft.communityId?.trim();
  const extras: XPostExtras = {
    ...(quotePostId ? { quotePostId } : {}),
    ...(communityId ? { communityId } : {}),
    ...(draft.poll
      ? {
          poll: {
            options: lines(draft.poll.options),
            durationMinutes: Number(draft.poll.durationMinutes),
          },
        }
      : {}),
    ...(draft.thread?.length ? { thread: [...draft.thread] } : {}),
  };
  return hasXPostExtras(extras) ? extras : undefined;
}

/** The most common value; a tie goes to one with content, then to the first. */
function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = "";
  let bestCount = 0;
  for (const [value, count] of counts)
    if (count > bestCount || (count === bestCount && !best.trim() && value.trim())) {
      best = value;
      bestCount = count;
    }
  return best;
}

/**
 * Splits saved texts into the shared one and the accounts that differ. An Instagram Story next to
 * other targets is stored without a caption; that blank is not the owner's own text for it.
 */
function savedTexts(
  variants: CampaignVariant[],
): Pick<ContentDraft, "text" | "overrides" | "firstComment"> {
  const captions = variants.filter((variant) => variant.instagram?.format !== "story");
  const written = captions.length ? captions : variants;
  const text = mostCommon(written.map((variant) => variant.text));
  return {
    text,
    overrides: Object.fromEntries(
      written.flatMap((variant) =>
        variant.text === text ? [] : [[variant.accountId, { text: variant.text }]],
      ),
    ),
    // Accounts without comment support store none, so only the stored comments are compared.
    firstComment: mostCommon(variants.flatMap(({ firstComment }) => firstComment ?? [])),
  };
}

/** Platforms whose alternative text is written per account in the platform options. */
export const altTextAccount = ({ platform }: Pick<SocialAccount, "platform">): boolean =>
  platform === "threads" || platform === "bluesky" || platform === "pinterest";

/** The chosen accounts that publish a description with an image, a Story aside. */
export function altTextAccounts(draft: ContentDraft, accounts: SocialAccount[]): SocialAccount[] {
  return accounts.filter(
    (account) =>
      altTextAccount(account) ||
      (account.platform === "instagram" &&
        account.connection !== "browser" &&
        draft.platform[account.id]?.instagram?.format !== "story"),
  );
}

/** The description of one image. Saved posts keep it per account, so the first one found shows. */
export function altTextOf(
  draft: ContentDraft,
  accounts: SocialAccount[],
  item: ContentMedia,
): string {
  if (item.alt !== undefined) return item.alt;
  for (const { id } of altTextAccounts(draft, accounts)) {
    const options = draft.platform[id];
    const own = options?.instagram?.altText?.[item.localId] ?? options?.altText?.[item.localId];
    if (own) return own;
  }
  return item.media.alt ?? "";
}

/** Writes one description for every account, in place of any an account had of its own. */
export function setAltText(draft: ContentDraft, localId: string, text: string): ContentDraft {
  const without = (texts: Record<string, string> | undefined) => {
    if (!texts || !(localId in texts)) return texts;
    const { [localId]: _replaced, ...rest } = texts;
    return rest;
  };
  return {
    ...draft,
    media: draft.media.map((item) => (item.localId === localId ? { ...item, alt: text } : item)),
    platform: Object.fromEntries(
      Object.entries(draft.platform).map(([id, options]) => [
        id,
        {
          ...options,
          ...(options.altText ? { altText: without(options.altText) } : {}),
          ...(options.instagram?.altText
            ? { instagram: { ...options.instagram, altText: without(options.instagram.altText) } }
            : {}),
        },
      ]),
    ),
  };
}

/** Maps a saved campaign to an editable draft. Media keeps its upload identity and metadata. */
export function draftFromCampaign(
  campaign: SocialCampaign,
  accounts: SocialAccount[] = [],
): ContentDraft {
  const first = campaign.variants[0];
  const caption =
    campaign.variants.find((variant) => variant.instagram?.format !== "story") ?? first;
  const firstAccount = accounts.find((account) => account.id === first?.accountId);
  const igFirst =
    first?.instagram !== undefined ||
    (firstAccount?.platform === "instagram" && firstAccount.connection !== "browser");
  const media: ContentMedia[] = (first?.media ?? []).map((asset, index, items) => {
    const identity = asset.uploadId ?? asset.url;
    const duplicate =
      identity && items.findIndex((item) => (item.uploadId ?? item.url) === identity) !== index;
    const baseAsset = { ...asset };
    if (igFirst) delete baseAsset.alt;
    return {
      localId: identity && !duplicate ? identity : `saved-${index}`,
      name: asset.title ?? asset.url ?? asset.kind,
      media: baseAsset,
    };
  });
  const platform: Record<string, PlatformDraft> = {};
  for (const variant of campaign.variants) {
    const entry: PlatformDraft = {};
    const account = accounts.find((account) => account.id === variant.accountId);
    if (account && altTextAccount(account) && variant.media.length)
      entry.altText = Object.fromEntries(
        variant.media.flatMap((asset, index) => {
          const shared = media[index];
          return shared && (asset.alt ?? "") !== (shared.media.alt ?? "")
            ? [[shared.localId, asset.alt ?? ""]]
            : [];
        }),
      );
    if (
      variant.instagram ||
      (account?.platform === "instagram" && account.connection !== "browser")
    ) {
      const { userTags, collaborators, ...options } = variant.instagram ?? {};
      const mediaKey = (index: number) => {
        const asset = variant.media[index];
        const shared = media[index];
        if (!asset || !shared) return undefined;
        if (asset.uploadId === shared.media.uploadId && asset.url === shared.media.url)
          return shared.localId;
        return media.find(
          (item) => item.media.uploadId === asset.uploadId && item.media.url === asset.url,
        )?.localId;
      };
      entry.instagram = {
        ...options,
        ...(collaborators ? { collaborators: [...collaborators] } : {}),
        ...(userTags
          ? {
              userTags: userTags.map(({ username, x, y, mediaIndex }, index) => ({
                id: `saved-tag-${index}`,
                localMediaId: mediaKey(mediaIndex ?? 0),
                username,
                x,
                y,
              })),
            }
          : {}),
        altText: Object.fromEntries(
          variant.media.flatMap((asset, index) => {
            const key = mediaKey(index);
            return key && asset.alt ? [[key, asset.alt]] : [];
          }),
        ),
      };
    }
    if (variant.youtube) entry.youtube = { ...variant.youtube };
    if (variant.tiktok) entry.tiktok = withoutDuration(variant.tiktok);
    if (variant.x)
      entry.x = {
        quotePostId: variant.x.quotePostId,
        communityId: variant.x.communityId,
        poll: variant.x.poll && {
          options: variant.x.poll.options.join("\n"),
          durationMinutes: String(variant.x.poll.durationMinutes),
        },
        thread: variant.x.thread && [...variant.x.thread],
      };
    if (variant.snapchat) {
      const {
        durationSeconds: _duration,
        width: _width,
        height: _height,
        ...options
      } = variant.snapchat;
      entry.snapchat = options;
    }
    if (variant.linkedinFormat) entry.linkedinFormat = structuredClone(variant.linkedinFormat);
    if (variant.reddit)
      entry.reddit = {
        subreddit: variant.reddit.subreddits?.[0] ?? "",
        flair: variant.reddit.flairId ?? "",
        title: variant.reddit.title ?? "",
      };
    if (variant.pinterest) entry.pinterest = { ...variant.pinterest };
    if (variant.facebook) {
      const options = variant.facebook;
      entry.facebook =
        options.target === "reel"
          ? { target: "reel", frameRate: options.frameRate }
          : {
              target: options.target,
              ...((options.target === "feed" || options.target === "video") &&
              options.scheduledPublishAt !== undefined
                ? { scheduledPublishAt: toLocalInput(options.scheduledPublishAt) }
                : {}),
            };
    }
    platform[variant.accountId] = entry;
  }
  // The media is one file shared by every variant, so its size and length come from whichever
  // variant carries them, not necessarily the first (a YouTube variant carries none).
  // Each field comes from the first variant that stored it (TikTok keeps only the length).
  const reel = campaign.variants.find((variant) => variant.facebook?.target === "reel")?.facebook;
  const tiktok = campaign.variants.find((variant) => variant.tiktok)?.tiktok;
  const snapchat = campaign.variants.find((variant) => variant.snapchat)?.snapchat;
  const sources: MediaProbe[] = [];
  if (reel?.target === "reel")
    sources.push({ durationSeconds: reel.durationSeconds, width: reel.width, height: reel.height });
  if (snapchat)
    sources.push({
      durationSeconds: snapchat.durationSeconds,
      width: snapchat.width,
      height: snapchat.height,
    });
  if (tiktok) sources.push({ durationSeconds: tiktok.durationSeconds });
  const stored = (pick: "durationSeconds" | "width" | "height") =>
    sources.map((source) => source[pick]).find((value) => typeof value === "number" && value > 0);
  const probe: MediaProbe = {
    durationSeconds: stored("durationSeconds"),
    width: stored("width"),
    height: stored("height"),
    restored: true,
  };
  const scheduled = first?.scheduledAt;
  const draft: ContentDraft = {
    campaignId: campaign.id,
    revision: campaign.revision,
    projectIds: [...campaign.projectIds],
    name: campaign.name,
    ...savedTexts(campaign.variants),
    link: caption?.link ?? "",
    accountIds: campaign.variants.map((variant) => variant.accountId),
    media: media.map((item) => ({
      ...item,
      probe: item.media.kind === "video" ? probe : undefined,
    })),
    // A saved time that has passed reopens as "Now"; the owner picks a new time before scheduling.
    when: scheduled && scheduled > Date.now() ? "later" : "now",
    scheduledAt: scheduled ? toLocalInput(scheduled) : "",
    factIds: [...(first?.factIds ?? [])],
    utm: { source: "", medium: "", campaign: "" },
    repeat: { ...DEFAULT_REPEAT },
    platform,
  };
  const { text, overrides, firstComment, link, when, scheduledAt, factIds } = draft;
  return {
    ...draft,
    saved: {
      variants: campaign.variants,
      fields: {
        text,
        overrides,
        firstComment,
        link,
        media: draft.media,
        when,
        scheduledAt,
        factIds,
        platform,
      },
    },
  };
}

function toLocalInput(at: number): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function toggleAccount(ids: string[], accountId: string): string[] {
  return ids.includes(accountId) ? ids.filter((id) => id !== accountId) : [...ids, accountId];
}

export function setPlatform(
  draft: ContentDraft,
  accountId: string,
  patch: PlatformDraft,
): ContentDraft {
  return {
    ...draft,
    platform: { ...draft.platform, [accountId]: { ...draft.platform[accountId], ...patch } },
  };
}

/** Plain media item for the Host. Used by the variant builder and the blockers. */
export function mediaOf(items: ContentMedia[]): SocialMedia[] {
  return items.map((item) => item.media);
}
