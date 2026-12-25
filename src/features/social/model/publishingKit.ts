/**
 * Records and RPC shapes of the publishing workflow around a post: posting times, account sets,
 * signatures, the media library, feeds, metric history, follow-up rules, preview links and clips.
 * React-free; the Host and the UI share it.
 */
import type { PostMetric } from "../../../integrations/social/post-metrics";
import type { SocialCampaign, SocialJob, SocialMedia, SocialPlatform } from "./social";

/** One weekly posting time in the account's time zone. */
export type PostingSlot = { days: number[]; time: string };
/** `days` are ISO weekdays (Monday = 1). `time` is HH:mm in `timeZone`. */
export type PostingSlots = {
  accountId: string;
  timeZone: string;
  slots: PostingSlot[];
  /** True while the account still uses the built-in times. */
  isDefault: boolean;
  updatedAt?: number;
};
export const DEFAULT_POSTING_TIMES = ["09:00", "13:00", "18:00"] as const;
export type SlotsSaveInput = { accountId: string; timeZone: string; slots: PostingSlot[] };
export type SlotsNextInput = {
  accountIds: string[];
  /** Search starts here; absent means now. */
  after?: number;
  /** 1 to 20, default 1. */
  count?: number;
};
/** `shared` is false when the accounts have no common time and the first account's time is used. */
export type SlotsNextResult = { slots: { at: number; shared: boolean }[] };

/** A saved choice of accounts and their per-account options. It never stores the post text. */
export type PostSet = {
  id: string;
  name: string;
  projectId?: string;
  accountIds: string[];
  signatureId?: string;
  /** Editor options per account (`PlatformDraft`), stored as plain JSON. */
  platform: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
};
export type PostSetSaveInput = Pick<PostSet, "name" | "accountIds"> &
  Partial<Pick<PostSet, "id" | "projectId" | "signatureId" | "platform">>;

export type PostSignature = {
  id: string;
  name: string;
  text: string;
  projectId?: string;
  /** Added to every new post of the project unless the owner removes it. */
  autoAdd: boolean;
  createdAt: number;
  updatedAt: number;
};
export type PostSignatureSaveInput = Pick<PostSignature, "name" | "text"> &
  Partial<Pick<PostSignature, "id" | "projectId" | "autoAdd">>;

export type LibraryItem = {
  id: string;
  name: string;
  projectId?: string;
  media: SocialMedia;
  source: "upload" | "studio" | "clip" | "post";
  width?: number;
  height?: number;
  durationSeconds?: number;
  tags: string[];
  createdAt: number;
};
export type LibraryListInput = {
  projectId?: string;
  kind?: SocialMedia["kind"];
  query?: string;
  cursor?: string;
  limit?: number;
};
export type LibraryListResult = { items: LibraryItem[]; next?: string };
export type LibraryAddInput = Pick<LibraryItem, "name" | "media"> &
  Partial<
    Pick<LibraryItem, "projectId" | "source" | "width" | "height" | "durationSeconds" | "tags">
  >;

/** An RSS or Atom feed. New items become drafts; a feed never schedules or publishes. */
export type SocialFeed = {
  id: string;
  name: string;
  url: string;
  projectId: string;
  accountIds: string[];
  mode: "template" | "ai";
  /** Placeholders: {title}, {summary}, {link}. */
  template: string;
  /** Extra direction for `mode: "ai"`. */
  instructions?: string;
  signatureId?: string;
  enabled: boolean;
  createdDrafts: number;
  lastCheckedAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
};
export type SocialFeedSaveInput = Pick<
  SocialFeed,
  "name" | "url" | "projectId" | "accountIds" | "mode" | "template"
> &
  Partial<Pick<SocialFeed, "id" | "instructions" | "signatureId" | "enabled">>;
export type FeedItem = { id: string; title: string; summary: string; link?: string; at?: number };
export type FeedPreviewResult = { title: string; items: FeedItem[] };
export type FeedCheckResult = { created: number; feed: SocialFeed };

export { POST_METRICS, type PostMetric } from "../../../integrations/social/post-metrics";
export type MetricSample = {
  jobId: string;
  accountId: string;
  at: number;
} & Partial<Record<PostMetric, number>>;
export type MetricsHistoryInput = {
  projectId?: string;
  accountId?: string;
  jobId?: string;
  from: number;
  to: number;
};
export type MetricsHistoryResult = {
  samples: MetricSample[];
  /** When the Host first stored a sample; absent before the first one. */
  since?: number;
  truncated: boolean;
};
export type BestTime = {
  /** ISO weekday, Monday = 1. */
  day: number;
  /** 0 to 23 in `timeZone`. */
  hour: number;
  posts: number;
  /** Mean engagement compared with the account's average post; 1 is average. */
  score: number;
};
export type BestTimesResult = {
  accountId: string;
  timeZone: string;
  times: BestTime[];
  /** Posts with metrics the answer rests on. */
  posts: number;
  /** False until `minimumPosts` measured posts exist; `times` is then empty. */
  enough: boolean;
  minimumPosts: number;
};

/** When a published post reaches a threshold, comment on it or repost it once. Off by default. */
export type BoostRule = {
  id: string;
  name: string;
  projectId: string;
  accountId: string;
  metric: PostMetric;
  threshold: number;
  action: { kind: "comment"; text: string } | { kind: "repost" };
  /** Only posts published within this many days are considered, 1 to 30. */
  windowDays: number;
  enabled: boolean;
  fired: number;
  lastFiredAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
};
export type BoostRuleSaveInput = Pick<
  BoostRule,
  "name" | "projectId" | "accountId" | "metric" | "threshold" | "action" | "windowDays"
> &
  Partial<Pick<BoostRule, "id">>;
/** Enabling authorizes automatic sends, so it needs the explicit confirmation. */
export type BoostSetEnabledInput = {
  id: string;
  enabled: boolean;
  confirm?: "ENABLE_AUTOMATIC_FOLLOW_UPS";
  /** Required to enable: `updatedAt` of the rule the owner reviewed. */
  expectedUpdatedAt?: number;
};

/** Moves every still-queued target of a post. Approved content stays approved. */
export type CampaignRescheduleInput = {
  campaignId: string;
  expectedRevision: number;
  scheduledAt: number;
  /** Absent means every queued target. */
  accountIds?: string[];
};
export type CampaignRescheduleResult = { campaign: SocialCampaign; jobs: SocialJob[] };

export type CalendarWindowInput = { projectId?: string; from: number; to: number };
export type CalendarOccurrence = {
  programId: string;
  projectId: string;
  programName: string;
  occurrenceId?: string;
  at: number;
  accountIds: string[];
  platforms: SocialPlatform[];
  /** `planned` has no generated content yet. */
  status: "planned" | "generating" | "review" | "ready" | "paused" | "failed";
  text?: string;
};
export type CalendarWindowResult = {
  /** Saved posts with a time in the window and no job yet. */
  drafts: SocialCampaign[];
  /** Program posts in the window that have no job yet. */
  occurrences: CalendarOccurrence[];
};

/** A read-only page for one post, for a client or colleague without an account. */
export type PreviewLink = {
  id: string;
  campaignId: string;
  campaignRevision: number;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
  allowFeedback: boolean;
};
export type PreviewLinkCreateInput = {
  campaignId: string;
  /** 1 to 720, default 168. */
  expiresInHours?: number;
  allowFeedback?: boolean;
};
export type PreviewLinkCreateResult = {
  /** Absent together with `url` when no link was created; `reason` says why. */
  link?: PreviewLink;
  /** Shown once: the Host stores only a hash of the token. */
  url?: string;
  /** Why no address could be built, for example no public address is configured. */
  reason?: "no_public_address";
};
export type PreviewFeedback = {
  id: string;
  linkId: string;
  campaignId: string;
  name: string;
  decision?: "approve" | "changes";
  text: string;
  at: number;
};
/** The newest unread answer to one preview link, reduced to what a notification needs. */
export type UnreadPreviewFeedback = {
  /** The answer's id, so a later answer to the same link is a new notice. */
  id: string;
  campaignId: string;
  projectIds: string[];
  /** The first account's platform. */
  platform: SocialPlatform;
  /** The post's first time, for opening the days it is in. */
  scheduledAt: number;
  decision?: PreviewFeedback["decision"];
  /** Written by a stranger; shortened. */
  text: string;
  at: number;
};
export type PreviewFeedbackReadInput = {
  campaignId: string;
  /** Answers up to this time were shown. */
  until: number;
};

export type ClipJob = {
  id: string;
  projectId?: string;
  name: string;
  /** Without an `uploadId` once the job has ended. */
  source: SocialMedia;
  options: ClipOptions;
  status: "queued" | "transcribing" | "selecting" | "rendering" | "done" | "failed" | "cancelled";
  /** 0 to 100. */
  progress: number;
  clips: { libraryItemId: string; title: string; startSeconds: number; endSeconds: number }[];
  /** Where the speech was recognized; anything but `local` is a cloud provider. */
  engine: ClipSpeech["engine"];
  /** `speech`: no usable model answer, so the parts with the most speech were cut instead. */
  selection?: "ai" | "speech";
  selectionReason?: "ai_stopped" | "no_model" | "model_failed";
  error?: string;
  createdAt: number;
  updatedAt: number;
};
export type ClipOptions = {
  /** 1 to 10. */
  count: number;
  /** 10 to 180. */
  maxSeconds: number;
  aspectRatio: "9:16" | "1:1" | "16:9";
  captions: boolean;
  language?: string;
  instructions?: string;
};
export type ClipCreateInput = {
  name: string;
  projectId?: string;
  source: SocialMedia;
  options: ClipOptions;
  /** The owner's dictation engine, which only their app knows. Absent means local recognition. */
  speech?: ClipSpeech;
};
/** `config` is the local recognizer configuration of the dictation settings. */
export type ClipSpeech =
  | { engine: "local"; config?: Record<string, unknown> }
  | { engine: "openai" | "xai" | "openrouter"; model?: string };
/** The largest image a post, a story or the media library takes. */
export const SOCIAL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const CLIP_SOURCE_LIMITS = {
  bytes: 4 * 1024 ** 3,
  minSeconds: 10,
  maxSeconds: 2 * 60 * 60,
} as const;
