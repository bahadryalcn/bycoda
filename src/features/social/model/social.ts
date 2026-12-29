/** Public host contract. OAuth credentials and tool grants never belong here. */
import type { RemoteProvider } from "../../connections/model/protocol";
import type { YouTubeCapability } from "../../../integrations/social/capabilities/youtube-operations";
// Payload shapes are owned by the adapters; type-only imports keep one source of truth.
import type { InstagramPublishOptions } from "../../../integrations/social/adapters/instagram-publish";
import type { RedditPayload } from "../../../integrations/social/adapters/reddit-rules";
import type { XPostExtras } from "../../../integrations/social/x-publish";
import type { BlueskyBlob } from "../../../integrations/social/adapters/bluesky-media";
import type {
  WhatsAppInteractive,
  WhatsAppTemplateMessage,
} from "../../../integrations/social/adapters/whatsapp";
export type SocialAgent = {
  provider: RemoteProvider;
  model?: string;
  providerAccountId?: string;
  modelSettings?: Record<string, string>;
};
export type SocialPolicy = {
  agent?: SocialAgent;
  maxContentCharacters?: number;
  maxCommentCharacters?: number;
  maxMessageCharacters?: number;
};
export type SocialPolicies = {
  global: SocialPolicy;
  platforms: Partial<Record<SocialPlatform, SocialPolicy>>;
};
export type SocialMonitorChannel = {
  channel: "mentions" | "messages" | "comments";
  /** "partial": some items of this channel were read and others were not (LinkedIn). */
  status: "read" | "partial" | "unavailable";
  reason?: "response_unavailable" | "chat_setup_required" | "encrypted_chat_unsupported";
};
export type SocialMonitorStatus = {
  status: "idle" | "healthy" | "partial" | "blocked";
  checkedAt?: number;
  error?: string;
  pollingEnabled?: boolean;
  accountActive?: boolean;
  coverage?: SocialMonitorChannel[];
};
export const SOCIAL_PLATFORMS = [
  "x",
  "instagram",
  "facebook",
  "linkedin",
  "youtube",
  "tiktok",
  "snapchat",
  "whatsapp",
  "telegram",
  "reddit",
  "threads",
  "bluesky",
  "pinterest",
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export const SOCIAL_PLATFORM_NAMES: Record<SocialPlatform, string> = {
  x: "X",
  instagram: "Instagram",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  tiktok: "TikTok",
  snapchat: "Snapchat",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  reddit: "Reddit",
  threads: "Threads",
  bluesky: "Bluesky",
  pinterest: "Pinterest",
};
export const SOCIAL_API_ACCOUNT_TYPES = {
  x: ["member"],
  instagram: ["professional"],
  facebook: ["page"],
  linkedin: ["member", "organization"],
  youtube: ["channel"],
  tiktok: ["member"],
  snapchat: ["public_profile"],
  whatsapp: ["business"],
  telegram: ["bot", "channel"],
  reddit: ["member"],
  threads: ["member"],
  bluesky: ["member"],
  pinterest: ["member"],
} as const satisfies Record<SocialPlatform, readonly string[]>;
export const SOCIAL_BROWSER_ACCOUNT_TYPES = {
  x: ["member"],
  instagram: ["member", "professional"],
  facebook: ["member", "page"],
  linkedin: ["member", "organization"],
  youtube: ["channel"],
  tiktok: ["member"],
  snapchat: ["member", "public_profile"],
  whatsapp: ["member"],
  telegram: ["member"],
  reddit: ["member"],
  // Published through their official APIs only; no browser recipe exists.
  threads: [],
  bluesky: [],
  pinterest: [],
} as const satisfies Record<SocialPlatform, readonly string[]>;
/** Browser sessions can represent personal accounts independently of bot/business API identities. */
export const SOCIAL_ACCOUNT_TYPES = {
  ...SOCIAL_API_ACCOUNT_TYPES,
  instagram: ["professional", "member"],
  facebook: ["page", "member"],
  snapchat: ["public_profile", "member"],
  whatsapp: ["business", "member"],
  telegram: ["bot", "member", "channel"],
} as const satisfies Record<SocialPlatform, readonly string[]>;
export const PROFILE_ONLY_PLATFORMS: readonly SocialPlatform[] = [];
export const TOKEN_PLATFORMS: readonly SocialPlatform[] = ["whatsapp", "telegram", "bluesky"];
export type SocialPermission = "read" | "draft" | "publish" | "reply" | "message" | "comment";
export type BaseSocialOperation =
  | "publish"
  | "media"
  | "comments.read"
  | "reply"
  | "comment"
  | "inbox.read"
  | "message.reply"
  | "message.start"
  | "search"
  | "webhook"
  | "poll"
  | "delete"
  | "analytics"
  | "audience.collect"
  | "profile.read"
  // X capabilities.
  | "x.engagement"
  | "x.relationships"
  | "x.lists"
  | "x.spaces"
  // Facebook Page operations
  | "profile.update"
  | "post.edit"
  | "post.schedule"
  | "comment.moderate"
  | "comment.privateReply"
  | "mentions.read"
  | "live.read"
  | "live.transmit";
export type SocialOperation = BaseSocialOperation | YouTubeCapability;
export type Capability = {
  operation: SocialOperation;
  status: "available" | "unsupported" | "pending" | "expired";
  reason: string;
  /** Stable machine code (for example "api.ready"); UI copy stays in `reason`. */
  reasonCode: string;
  scopes: string[];
  source: string;
};
export type SocialAccount = {
  id: string;
  platform: SocialPlatform;
  platformId: string;
  /** Telegram channel asset only: immutable credential actor, separate from its channel ID. */
  telegramBotId?: string;
  /** Bluesky only: the public HTTPS origin of the server that holds the account. */
  serviceUrl?: string;
  /** Last verified Instagram Login account type; informational, never a fresh capability grant. */
  instagramAccountType?: "BUSINESS" | "MEDIA_CREATOR" | "CREATOR";
  name: string;
  accountType:
    | "member"
    | "organization"
    | "professional"
    | "page"
    | "channel"
    | "public_profile"
    | "business"
    | "bot";
  scopes: string[];
  accessApproved: boolean;
  expiresAt?: number;
  connected: boolean;
  /** Undefined means OAuth. Browser uses the executor's isolated web profile; token uses host-configured bot/business credentials. */
  connection?: "oauth" | "browser" | "token";
  /** Owner-selected X API billing product. Absent means paid X calls are disabled. */
  xApiProduct?: "pay-per-use" | "enterprise";
  /** Hybrid mode: API first, browser only when the adapter allows the fallback. */
  fallback?: "browser";
  paused: boolean;
  executorId: string;
  grants: Record<string, SocialPermission[]>;
  /** Owner-controlled project-independent Assistant access; absent means denied. */
  assistantGrant?: { permissions: ("read" | "draft")[]; version: string };
  assistantGrantPending?: { permissions: ("read" | "draft")[] };
  createdAt: number;
};
/** Owner review of an existing channel and bot; never contains tokens or invite links. */
export type SocialTelegramChannelReview = {
  reviewId: string;
  expiresAt: number;
  channelId: string;
  channelName: string;
  username?: string;
  botId: string;
  botName: string;
};
export type PublicFact = {
  id: string;
  topic: string;
  text: string;
  source: string;
  verifiedAt: number;
};
export type SocialProjectProfile = {
  projectId: string;
  productName: string;
  brandVoice: string;
  facts: PublicFact[];
};
export type SocialMedia = {
  kind: "image" | "video" | "document" | "audio";
  url?: string;
  uploadId?: string;
  alt?: string;
  title?: string;
};
export type LinkedInPostFormat =
  | {
      kind: "poll";
      question: string;
      options: string[];
      duration: "ONE_DAY" | "THREE_DAYS" | "SEVEN_DAYS" | "FOURTEEN_DAYS";
    }
  | { kind: "article"; source: string; title: string; description?: string };
export type CampaignVariant = {
  accountId: string;
  text: string;
  media: SocialMedia[];
  link?: string;
  /** Comment the account adds under its own post once the post is published. */
  firstComment?: string;
  scheduledAt: number;
  factIds: string[];
  youtube?: YouTubeVideoOptions;
  tiktok?: TikTokVideoOptions;
  snapchat?: SnapchatPublishOptions;
  instagram?: InstagramPublishOptions;
  x?: XPostExtras;
  linkedinFormat?: LinkedInPostFormat;
  reddit?: RedditPayload;
  facebook?: FacebookPublishOptions;
  pinterest?: PinterestPublishOptions;
};
/** Every Pin goes to one board of the account. `boardName` is shown to the owner, never sent. */
export type PinterestPublishOptions = { boardId: string; boardName?: string; title?: string };
export type PinterestBoard = { id: string; name: string; secret: boolean };
/** Explicit Reel destination; omission preserves ordinary Page feed publishing. */
export type FacebookReelOptions = {
  target: "reel";
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number;
};
export type FacebookPublishOptions =
  | FacebookReelOptions
  | { target: "feed"; scheduledPublishAt: number }
  | { target: "video"; scheduledPublishAt?: number }
  | { target: "story" };
export type SnapchatPublishOptions = {
  target: "spotlight" | "story" | "saved_story";
  locale?: string;
  durationSeconds: number;
  width: number;
  height: number;
  storyTtl?: "ONE_DAY" | "TWO_DAYS" | "THREE_DAYS" | "ONE_WEEK";
  linkStickerText?: string;
  linkStickerPlacement?: { centerX: number; centerY: number };
  captionCenterY?: number;
  savedStorySources?: { kind: "spotlight" | "snap"; id: string }[];
};
export type TikTokCreatorInfo = {
  nickname: string;
  privacyOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSeconds: number;
};
export type TikTokVideoOptions = {
  mediaType?: "video" | "photo";
  photoTitle?: string;
  photoCoverIndex?: number;
  autoAddMusic?: boolean;
  privacy: string;
  durationSeconds: number;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  brandContent: boolean;
  brandOrganic: boolean;
  isAigc: boolean;
  consent: boolean;
  /** "inbox" uploads a draft to the creator's TikTok inbox (API only). Absent means a direct post. */
  mode?: "direct" | "inbox";
};
export type YouTubeVideoOptions = {
  format?: "video" | "short";
  title: string;
  privacy: "private" | "unlisted" | "public";
  madeForKids: boolean;
  containsSyntheticMedia: boolean;
  /** YouTube video category ID. Absent means the adapter default. */
  categoryId?: string;
  /** Scheduled publication time (epoch ms). The video stays private until then. */
  publishAt?: number;
};
export type SocialCampaign = {
  id: string;
  name: string;
  projectIds: string[];
  variants: CampaignVariant[];
  revision: number;
  paused: boolean;
  createdAt: number;
};
export type SocialPublishingSchedule = {
  /** IANA timezone, e.g. Europe/Istanbul. The window uses this timezone. */
  timeZone: string;
  /** HH:mm. An equal start/end means all day; end before start spans midnight. */
  startTime: string;
  endTime: string;
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
};
/** A finite pool of exact owner-approved campaign variants, published once each. */
export type SocialPublishingPlan = {
  id: string;
  name: string;
  accountId: string;
  projectId: string;
  campaigns: { campaignId: string; revision: number }[];
  schedule: SocialPublishingSchedule;
  revision: number;
  enabled: boolean;
  nextIndex: number;
  nextRunAt?: number;
  pendingJobId?: string;
  lastJobId?: string;
  lastRunAt?: number;
  activatedAt?: number;
  completedAt?: number;
  pausedReason?: string;
  createdAt: number;
};
export type SocialThread = {
  id: string;
  accountId: string;
  platformThreadId: string;
  kind: "comment" | "message";
  projectId?: string;
  contactId: string;
  /** Review reason; autonomy uses "awaiting_approval" | "needs_human" | "retry_exhausted". */
  reviewReason?: string;
  lastInboundAt: number;
  replyUntil?: number;
  replyAllowed?: boolean;
  instagramSource?: "live_comment";
  platformPostId?: string;
  events: {
    id: string;
    text: string;
    at: number;
    direction: "inbound" | "outbound";
    platformId: string;
    /** Host clock when the event was stored; `at` is the platform's time and can be earlier. */
    ingestedAt?: number;
  }[];
  /** Workspace rows contain a preview; the selected thread uses thread.page. */
  eventsPage?: SocialPage;
  eventsPreview?: boolean;
  hasInbound?: boolean;
};
export type ContactConsent = { allowed: boolean; source: string; at: number };
export type SocialContact = {
  id: string;
  accountId: string;
  platformId: string;
  name: string;
  profileUrl?: string;
  source: "manual" | "import" | "api";
  tags: string[];
  language?: string;
  projectIds: string[];
  consent?: ContactConsent;
  replyEligible: boolean;
  commentEligible: boolean;
  optedOut: boolean;
  history: {
    operationId: string;
    kind: string;
    at: number;
    platformId?: string;
  }[];
  historyPage?: SocialPage;
};
export type SocialSegment = {
  id: string;
  name: string;
  projectIds: string[];
  tags: string[];
  language?: string;
};
export type SocialCommentDestination = {
  postId: string;
  accountId: string;
  author?: string;
  text?: string;
  media?: "image" | "video";
  url?: string;
};
export type SocialDraft = {
  id: string;
  accountId: string;
  /** Absent for a personal draft bound to an unassigned account conversation. */
  projectId?: string;
  kind: "reply" | "message" | "comment";
  /** An eligible Page comment answered privately in Messenger. */
  facebookPrivateReply?: true;
  threadId?: string;
  contactId: string;
  postId?: string;
  text: string;
  media?: SocialMedia[];
  factIds: string[];
  inboundEventId?: string;
  instagramPrivateReply?: true;
  createdAt: number;
  /** Review reason; autonomy uses "awaiting_approval" | "needs_human" | "retry_exhausted". */
  reviewReason?: string;
  /** Who approved this draft: the owner, or an AutonomyPolicy at a given version. */
  approval?: SocialApproval;
  approvedAt?: number;
  generation?: {
    status: "queued" | "running" | "completed" | "review";
    agent: SocialAgent;
    prompt: string;
    ruleId: string;
    policySignature: string;
  };
  /** Attribution survives review even when automatic authority (ruleId) is removed. */
  sourceRuleId?: string;
  ruleVersion?: number;
  ruleId?: string;
};
export type SocialRule = {
  version?: number;
  id: string;
  name: string;
  accountId: string;
  projectId: string;
  mode: "draft" | "approval" | "automatic";
  trigger: "comment" | "message";
  topics: string[];
  dailyLimit: number;
  enabled: boolean;
  stopWords: string[];
  answers: { keyword: string; factId: string }[];
  activatedAt?: number;
  pausedReason?: string;
  /** Last edit. A reply prepared before it no longer goes out by itself. */
  updatedAt?: number;
  agent?: SocialAgent;
  /** AI answers every incoming message of this kind, not only the listed keywords. */
  replyTo?: "all";
  /** Owner guidance for the AI's answers; only with `replyTo`. */
  instructions?: string;
};
/** Approval authority on a job or draft; autonomy carries the policy version it used. */
export type SocialApproval =
  | { kind: "owner" }
  /** `counted` is the policy-timezone day whose daily AI counter this dispatch was charged to. */
  | { kind: "autonomy"; accountId: string; version: number; counted?: string };
export type SocialJob = {
  /** Internal series authority, independent from the channel's approval. */
  outreach?: {
    sequenceId: string;
    version: number;
    enrollmentId: string;
    personId: string;
    stepIndex: number;
  };
  id: string;
  operationId: string;
  dedupeKey: string;
  accountId: string;
  projectIds: string[];
  sessionId?: string;
  roomSource?: {
    threadId: string;
    accountGrantVersion: string;
    projectCwd: string | null;
    policyVersion: string;
    snapshotHash: string;
    operationHash: string;
    requestId: string;
  };
  provider: string;
  campaignId?: string;
  publishingPlanId?: string;
  programId?: string;
  occurrenceId?: string;
  draftId?: string;
  ruleId?: string;
  /**
   * Set on a comment or repost by the account on its own published post. `payload.postId` is that
   * post. The source is the authority and is read again before dispatch.
   */
  followUp?: {
    parentJobId: string;
    action: "comment" | "repost";
    source:
      | { kind: "first-comment"; campaignId: string }
      | { kind: "boost-rule"; ruleId: string; signature: string };
  };
  kind: "publish" | "reply" | "message" | "comment";
  payload: {
    text: string;
    media: SocialMedia[];
    link?: string;
    recipientId?: string;
    instagramRecipientHandle?: string;
    threadId?: string;
    postId?: string;
    objectPostId?: string;
    youtube?: YouTubeVideoOptions;
    tiktok?: TikTokVideoOptions;
    snapchat?: SnapchatPublishOptions;
    instagram?: InstagramPublishOptions;
    linkedinFormat?: LinkedInPostFormat;
    facebook?: FacebookPublishOptions;
    reddit?: RedditPayload;
    x?: XPostExtras;
    pinterest?: PinterestPublishOptions;
    whatsapp?: { template?: WhatsAppTemplateMessage; interactive?: WhatsAppInteractive };
    /** Meta 24-hour messaging window end (epoch ms), set from the thread when the draft is created. */
    replyUntil?: number;
    instagramPrivateReply?: { commentId: string; until: number };
    facebookPrivateReply?: true;
  };
  contactId?: string;
  status: "queued" | "running" | "succeeded" | "failed" | "review" | "cancelled";
  scheduledAt: number;
  attempts: number;
  dispatchedAt?: number;
  /** When the current series of attempts began; the retry window counts from here. */
  firstAttemptAt?: number;
  /** Approval authority for this job; absent when not recorded. */
  approval?: SocialApproval;
  error?: string;
  /** "awaiting_approval" | "retry_exhausted" | "needs_human" | "unexpected_screen" when the job is in review. */
  reviewReason?: string;
  platformId?: string;
  url?: string;
  visibility?: "private" | "unlisted" | "public";
  /** Provider receipt state is separate from dispatch acceptance; failure never schedules another send. */
  delivery?: {
    status: "accepted" | "sent" | "delivered" | "read" | "failed";
    at: number;
    code?: number;
  };
  createdAt: number;
  actorId: string;
  preparation?: {
    xThread?: { postIds: string[]; submitting: boolean };
    containerId?: string;
    mediaIds?: string[];
    /** Meta preparation is bound to the exact actor/content and expires with its containers. */
    metaMedia?: {
      platform: "instagram" | "facebook";
      actorId: string;
      signature: string;
      startedAt: number;
      publishedId?: string;
      instagramSubmitted?: true;
    };
    facebookReel?: {
      actorId: string;
      signature: string;
      videoId: string;
      stage: "created" | "uploading" | "uploaded" | "submitted";
      createdAt: number;
    };
    facebookMedia?: {
      actorId: string;
      signature: string;
      mediaId?: string;
      stage: "created" | "uploading" | "uploaded" | "submitted";
      postId?: string;
    };
    linkedinMedia?: {
      actorId: string;
      signature: string;
      images: { uploadId: string; id: string; status: "registered" | "uploaded" | "ready" }[];
      publishedId?: string;
    };
    snapchatMedia?: {
      actorId: string;
      signature: string;
      mediaId?: string;
      createdAt: number;
      spotlightId?: string;
      storyId?: string;
      storySnapId?: string;
      savedStoryId?: string;
      mediaIds?: string[];
      /** Persisted before submit so a lost response never triggers a second publication. */
      submittedAt?: number;
    };
    tiktokPublishId?: string;
    /** Threads containers are bound to the exact actor/content and expire after a day. */
    threadsMedia?: {
      actorId: string;
      signature: string;
      startedAt: number;
      childIds?: string[];
      containerId?: string;
      /** Persisted before the publish call, so a lost response never starts a second post. */
      submitted?: true;
    };
    blueskyPost?: {
      actorId: string;
      signature: string;
      blobs?: BlueskyBlob[];
      videoJobId?: string;
      /** Record key saved before the post is created; it proves later whether the post exists. */
      rkey?: string;
    };
    pinterestPin?: {
      actorId: string;
      signature: string;
      mediaId?: string;
      submitted?: true;
    };
    /** YouTube session URL is held by the Host credential store. */
    youtubeUploadPending?: true;
    youtubeVideoId?: string;
    youtubeVisibility?: "private" | "unlisted" | "public";
    xVideo?: { id: string; expiresAt: number };
    /** Descriptions confirmed by X for uploaded media, retained across retries. */
    xAltText?: Record<string, string>;
  };
};
export type SocialAudit = {
  operationId: string;
  actorId: string;
  projectId?: string;
  projectIds?: string[];
  sessionId?: string;
  provider: string;
  socialAccountId?: string;
  socialAccountIds?: string[];
  action: string;
  at: number;
  outcome: "success" | "denied";
};
export type SocialDraftJobReview = {
  jobs: SocialJob[];
  currentDraft?: boolean;
  canReplaceCancelled?: boolean;
  otherReplyOperationId?: string;
};
/** Current Host approval on this inbox page. Ordinary approvals have no prior cancellations. */
export type SocialReplyReplacement = { id: string; approvedAt: number; cancellations: string[] };

export type SocialSnapshot = {
  programsSupported?: boolean;
  programProjectId?: string;
  executorId: string;
  hostOnline: boolean;
  sendingEnabled: boolean;
  stopped: boolean;
  pollingEnabled: boolean;
  accounts: SocialAccount[];
  campaigns: SocialCampaign[];
  approvedCampaignIds?: string[];
  publishingPlans?: SocialPublishingPlan[];
  threads: SocialThread[];
  contacts: SocialContact[];
  segments: SocialSegment[];
  rules: SocialRule[];
  jobs: SocialJob[];
  drafts: SocialDraft[];
  profiles: SocialProjectProfile[];
  capabilities: Record<string, Capability[]>;
  /** Global AI stop; absent means not stopped. */
  aiStopped?: boolean;
  /**
   * This Host can give an uploaded file a public address when it sends a post, so uploads also
   * work for platforms that download media themselves (`publicMediaAccount`). Absent means no.
   */
  publicMediaUploads?: boolean;
  policies?: SocialPolicies;
  /** Present for bounded workspace reads; the MCP snapshot remains complete. */
  pages?: Partial<Record<SocialCollection, SocialPage>>;
  jobCounts?: Partial<Record<SocialJob["status"], number>>;
  campaignJobCounts?: Partial<Record<SocialJob["status"], number>>;
  campaignStates?: Record<string, SocialJob["status"] | "draft" | "paused" | "partial">;
  /**
   * Per listed campaign: whether any of its jobs is queued, running, in review or sent, which
   * makes `campaigns.save` refuse it. Absent on older Hosts.
   */
  campaignLocks?: Record<string, boolean>;
  /** Bounded references needed by the current pages, separate from list rows. */
  related?: {
    campaigns?: SocialCampaign[];
    contacts?: SocialContact[];
    jobs?: SocialJob[];
    threads?: SocialThread[];
    /** Includes only the winners among the reply drafts on this page. */
    currentReplyDraftIds?: string[];
    replyReplacements?: SocialReplyReplacement[];
  };
  filters?: SocialWorkspaceFilters;
};

export const SOCIAL_COLLECTIONS = [
  "campaigns",
  "publishingPlans",
  "threads",
  "contacts",
  "rules",
  "jobs",
  "drafts",
] as const;
export type SocialCollection = (typeof SOCIAL_COLLECTIONS)[number];
export type SocialPage = { offset: number; limit: number; total: number };
/** jobs.status with page=true; omitted pagination retains its legacy array response. */
export type SocialJobsPage = { jobs: SocialJob[]; page: SocialPage };
export type SocialCollectionFilter = {
  query?: string;
  accountId?: string;
  kind?: string;
  status?: string;
  segmentId?: string;
  since?: number;
  /** jobs only, with `scheduledTo`: epoch-ms window [from, to) on `scheduledAt`, ordered by it ascending. */
  scheduledFrom?: number;
  scheduledTo?: number;
  /** jobs only: the job of the first comment under the post this publish job sent. */
  firstCommentOf?: string;
};
export type SocialWorkspaceFilters = Partial<Record<SocialCollection, SocialCollectionFilter>>;
export type SocialWorkspaceQuery = {
  cursor?: string;
  projectId?: string;
  offsets?: Partial<Record<SocialCollection, number>>;
  limit?: number;
  filters?: SocialWorkspaceFilters;
  section?:
    | "accounts"
    | "campaigns"
    | "inbox"
    | "audience"
    | "plans"
    | "rules"
    | "history"
    | "sending"
    | "settings";
};
export type SocialWorkspaceResponse = {
  cursor: string;
  unchanged: boolean;
  snapshot?: SocialSnapshot;
};

export { SOCIAL_TOOLS, socialToolName, type SocialTool } from "./socialTools";
