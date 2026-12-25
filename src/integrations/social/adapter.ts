import type {
  SocialAccount,
  SocialJob,
  SocialPlatform,
  SocialMonitorChannel,
  Capability,
  SocialMedia,
  BaseSocialOperation as SocialOperation,
  SocialPermission,
  PinterestBoard,
  PinterestPublishOptions,
} from "../../features/social/model/social";
import type { CaptureSource, CollectedPerson } from "./audience-types";
// LinkedIn operations.
import type {
  LinkedInAnalyticsQuery,
  LinkedInAnalyticsResult,
} from "./adapters/linkedin-analytics";
import type { LinkedInManagementAction } from "./adapters/linkedin-manage";
import type { LinkedInLiveCommentsPage } from "./live-linkedin";
// End LinkedIn operations.
import { META_RATE_LIMIT_CODES } from "./meta-codes";
import type { InstagramInsightInput, InstagramInsightResult } from "./adapters/instagram-insights";
import type { CommentAction } from "./adapters/meta-extended";
import type { YouTubeUploadAccess } from "./youtube-upload";
import { BLUESKY_ERRORS, BLUESKY_VIDEO_SERVICE, blueskyServiceOrigin } from "./bluesky-service";

export type {
  Capability,
  PinterestBoard,
  PinterestPublishOptions,
  SocialAccount,
  SocialJob,
  SocialMedia,
  SocialOperation,
  SocialPermission,
};

/** WhatsApp Cloud API throughput codes on graph.facebook.com. Unverified: from general knowledge, not re-checked live. */
const WHATSAPP_RATE_LIMIT_CODES: readonly number[] = [80007, 130429, 131056];
/** Outside the 24-hour customer window; only an approved template may start the conversation. Unverified code. */
const WHATSAPP_WINDOW_CLOSED_CODE = 131047;
export const PINTEREST_TRIAL_ACCESS =
  "This Pinterest app has Trial access, which cannot create public Pins. Request Standard access for the app in the Pinterest developer portal.";

/**
 * Standard error codes. Contract names: NOT_SUPPORTED=unsupported, AUTH_EXPIRED=expired,
 * RATE_LIMITED=rate_limit, NEEDS_HUMAN=needs_human, PLATFORM_ERROR=rejected or unknown.
 */
export type SocialErrorCode =
  | "expired"
  | "denied"
  | "rate_limit"
  | "processing"
  | "unsupported"
  | "comments_disabled"
  | "needs_human"
  | "unknown"
  | "rejected";

/** Non-secret context for a human step. Never put tokens, cookies or raw provider payloads here. */
export type SocialErrorDetail = {
  url?: string;
  screenshotId?: string;
  reasonCode?: string;
  /** Fixed adapter text shown instead of the general message. Never text from the platform. */
  reason?: string;
};

export class SocialPlatformError extends Error {
  constructor(
    public readonly code: SocialErrorCode,
    public readonly retryAt?: number,
    public readonly detail?: SocialErrorDetail,
  ) {
    super(
      detail?.reason ??
        {
          expired: "OAuth token expired or revoked. Reconnect the account.",
          denied: "Platform permissions or account role do not allow this operation.",
          rate_limit: "Platform rate limit reached.",
          processing:
            "Platform accepted the media and is processing it. Awaiting publication confirmation.",
          unsupported: "This content or operation is unsupported by the platform adapter.",
          comments_disabled: "Comments are disabled on the target YouTube video.",
          needs_human: "Human verification is required in the browser. The job is waiting for you.",
          unknown: "Platform outcome is uncertain. Review before another send.",
          rejected: "Platform rejected the request. Check content and account access.",
        }[code],
    );
  }
}

/**
 * Hybrid mode: the browser is tried only when the API could not start the job. An outcome
 * after `dispatchedAt` is never retried, because the platform may already hold the content.
 */
export function fallbackAllowed(job: SocialJob, error: unknown, browserSupports: boolean): boolean {
  if (!browserSupports || job.dispatchedAt !== undefined) return false;
  return (
    error instanceof SocialPlatformError &&
    (error.code === "rate_limit" || error.code === "unsupported")
  );
}
export type SocialSendResult = {
  platformId: string;
  url?: string;
  visibility?: "private" | "unlisted" | "public";
};
export type SocialInbound = {
  eventId: string;
  threadId: string;
  contactId: string;
  contactName: string;
  kind: "message" | "comment";
  text: string;
  at: number;
  replyUntil?: number;
  postId?: string;
  optedOut?: boolean;
  replyAllowed?: boolean;
  instagramSource?: "live_comment";
};
export type SocialOwnedPostPage = (after?: string) => Promise<{
  posts: string[];
  next?: string;
}>;
export interface SocialAdapter {
  // LinkedIn operations.
  linkedinAnalytics?(
    account: SocialAccount,
    token: string,
    query: LinkedInAnalyticsQuery,
  ): Promise<LinkedInAnalyticsResult>;
  linkedinLiveComments?(
    account: SocialAccount,
    token: string,
    eventId: string,
    offset: number,
  ): Promise<LinkedInLiveCommentsPage>;
  linkedinManage?(
    account: SocialAccount,
    token: string,
    action: LinkedInManagementAction,
    beforeSubmit: () => Promise<void>,
  ): Promise<SocialSendResult>;
  // End LinkedIn operations.
  /** Fetch bounded owned-publication pages only when the pending scan drains. */
  ownedPostPages?: true;
  /**
   * `poll` never reads its `posts` argument, so the host skips loading the published-ID history.
   * Set only where the adapter provably ignores the list; an adapter that reads it (the browser
   * adapters do) leaves this unset and keeps receiving the complete pending list.
   */
  ignoresPublishedPosts?: true;
  creatorInfo?(
    account: SocialAccount,
    token: string,
  ): Promise<import("../../features/social/model/social").TikTokCreatorInfo>;
  /** One page of the account's Pinterest boards, for the board picker. */
  pinterestBoards?(
    account: SocialAccount,
    token: string,
    cursor?: string,
  ): Promise<{ boards: PinterestBoard[]; next?: string }>;
  /**
   * True while an owner browser window (sign-in or workflow) holds the account. The service then
   * leaves a due job queued without claiming it, so the wait spends no retry attempt.
   */
  ownerHeld?(accountId: string): boolean;
  send(
    account: SocialAccount,
    job: SocialJob,
    token: string,
    media: (id: string) => Promise<Uint8Array>,
    checkpoint?: (state: NonNullable<SocialJob["preparation"]>) => void | Promise<void>,
    /** Long browser flows must revalidate Stop, policy and grants immediately before submitting. */
    beforeSubmit?: () => Promise<void>,
    // YouTube uses a disk reader and Host-only resumable session custody.
    youtubeUpload?: YouTubeUploadAccess,
  ): Promise<SocialSendResult>;
  /** Reposts the account's own post. Absent where the platform has no repost operation. */
  repostOwnPost?(
    account: SocialAccount,
    token: string,
    postId: string,
    beforeSubmit: () => Promise<void>,
  ): Promise<SocialSendResult>;
  poll(
    account: SocialAccount,
    token: string,
    posts: string[],
    cursor?: string,
    ownedPosts?: SocialOwnedPostPage,
  ): Promise<{
    events: SocialInbound[];
    cursor?: string;
    coverage?: SocialMonitorChannel[];
  }>;
  reconcile?(
    account: SocialAccount,
    job: SocialJob,
    token: string,
  ): Promise<SocialSendResult | undefined>;
  /** Optional operations below are opened per platform by capabilities/<platform>.ts (4E). */
  /** Managed Facebook Page operations use the same Graph version and transport as publishing. */
  facebook?: ReturnType<
    typeof import("./adapters/facebook-page-operations").createFacebookPageOperations
  >;
  deletePost?(
    account: SocialAccount,
    token: string,
    platformId: string,
    beforeSubmit?: () => Promise<void>,
  ): Promise<void>;
  listPosts?(
    account: SocialAccount,
    token: string,
    cursor?: string,
  ): Promise<{
    posts: { id: string; url?: string; at: number; text?: string }[];
    next?: string;
  }>;
  getComments?(
    account: SocialAccount,
    token: string,
    postId: string,
    cursor?: string,
  ): Promise<{ events: SocialInbound[]; next?: string }>;
  getAnalytics?(
    account: SocialAccount,
    token: string,
    postIds: string[],
  ): Promise<
    Record<
      string,
      {
        views?: number;
        impressions?: number;
        likes?: number;
        comments?: number;
        shares?: number;
      }
    >
  >;
  // Instagram Login account, media and moderation operations.
  instagramInsights?(
    account: SocialAccount,
    token: string,
    input?: InstagramInsightInput,
  ): Promise<InstagramInsightResult>;
  instagramCommentAction?(
    account: SocialAccount,
    token: string,
    commentId: string,
    action: CommentAction,
  ): Promise<void>;
  getProfile?(
    account: SocialAccount,
    token: string,
  ): Promise<{ name: string; username?: string; followers?: number }>;
  collectAudience?(
    account: SocialAccount,
    token: string,
    source: CaptureSource,
    cursor?: string,
  ): Promise<{ people: CollectedPerson[]; next?: string }>;
  healthCheck?(
    account: SocialAccount,
    token: string,
  ): Promise<{ ok: boolean; code?: SocialErrorCode }>;
}
export type SocialAdapters = Record<SocialPlatform, SocialAdapter>;
/**
 * Delay for a rate-limited response. Retry-After wins. Reddit's `X-Ratelimit-Reset` is seconds until the
 * window resets (relative). X's `x-rate-limit-reset` is an epoch time in seconds (absolute). The headers
 * are not interchangeable, so each is read with its own meaning.
 */
export function retryAfter(headers: Headers, now: number): number {
  const value = headers.get("retry-after");
  const seconds =
    value && /^\d+$/.test(value) ? Number(value) * 1000 : value ? Date.parse(value) - now : NaN;
  const redditSeconds = Number(headers.get("x-ratelimit-reset"));
  const xEpoch = Number(headers.get("x-rate-limit-reset")) * 1000;
  return Math.max(
    now + 1000,
    Number.isFinite(seconds)
      ? now + seconds
      : Number.isFinite(redditSeconds) && redditSeconds > 0
        ? now + redditSeconds * 1000
        : xEpoch > now
          ? xEpoch
          : now + 60_000,
  );
}

/** Allow upload transfer time at 128 KiB/s, plus latency; every request stays bounded. */
function requestTimeout(
  body: BodyInit | ArrayBufferView | null | undefined,
  minimum = 30_000,
): number {
  const size = (value: FormDataEntryValue): number =>
    typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.size;
  let bytes = 0;
  if (typeof body === "string") bytes = new TextEncoder().encode(body).byteLength;
  else if (body instanceof Blob) bytes = body.size;
  else if (body instanceof ArrayBuffer) bytes = body.byteLength;
  else if (ArrayBuffer.isView(body)) bytes = body.byteLength;
  else if (body instanceof FormData) {
    for (const [key, value] of body) bytes += size(key) + size(value);
  } else if (body instanceof URLSearchParams)
    bytes = new TextEncoder().encode(body.toString()).byteLength;
  return Math.min(15 * 60_000, minimum + Math.ceil(bytes / (128 * 1024)) * 1000);
}

export function isSnapchatPermissionError(code: unknown): boolean {
  return (
    typeof code === "string" &&
    /^(?:AUTHORIZATION_PERMISSION_DENIED|AUTHORIZATION_ERROR|PERMISSION_(?:DENIED|ERROR)|INSUFFICIENT_(?:PERMISSIONS|SCOPE)|ACCESS_DENIED|FORBIDDEN|UNAUTHORIZED)$/.test(
      code,
    )
  );
}

// Snapchat Public Profile API reports some actionable errors in JSON even on HTTP 200.
function snapchatResponseError(value: { error_code?: unknown } | null | undefined) {
  if (isSnapchatPermissionError(value?.error_code)) throw new SocialPlatformError("denied");
  switch (value?.error_code) {
    case "VALIDATION_ERROR_CAPTIONS_NOT_ALLOWED":
    case "VALIDATION_ERROR_LINK_STICKER_REQUIRES_OVERLAY":
      throw new SocialPlatformError("denied");
    case "MEDIA_POSTING_ALREADY_IN_PROGRESS":
      throw new SocialPlatformError("unknown");
  }
}

/** Requests never follow redirects or return platform error bodies containing secrets. */
export class SocialHttp {
  constructor(
    private readonly fetcher: typeof fetch = fetch,
    private readonly now = Date.now,
    /** For servers the owner names (a Bluesky account host). The Host passes a public-only fetch. */
    private readonly publicFetcher: typeof fetch = fetcher,
  ) {}
  // TikTok: the upload URL is validated by transferTikTokVideo and carries its own credential.
  async tiktokUploadChunk(
    signedUrl: string,
    mime: string,
    bytes: Uint8Array,
    range: { start: number; end: number; total: number },
  ): Promise<number> {
    try {
      const response = await this.fetcher(signedUrl, {
        method: "PUT",
        headers: {
          "Content-Type": mime,
          "Content-Length": String(bytes.byteLength),
          "Content-Range": `bytes ${range.start}-${range.end - 1}/${range.total}`,
        },
        body: bytes as BodyInit,
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout(bytes)),
      });
      await response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      throw new SocialPlatformError("unknown");
    }
  }

  /** Bot tokens occur in Telegram paths. Never expose fetch errors or response bodies. */
  async telegram(
    method:
      | "getMe"
      | "getChat"
      | "getChatMember"
      | "getWebhookInfo"
      | "getUpdates"
      | "sendMessage"
      | "sendPhoto"
      | "sendVideo"
      | "sendPoll"
      | "editMessageText"
      | "deleteMessage"
      | "pinChatMessage"
      | "unpinChatMessage"
      | "setWebhook"
      | "deleteWebhook",
    token: string,
    body: Record<string, unknown> | FormData = {},
  ): Promise<Record<string, any>> {
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new SocialPlatformError("denied");
    let response: Response;
    try {
      const requestBody = body instanceof FormData ? body : JSON.stringify(body);
      response = await this.fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        ...(body instanceof FormData ? {} : { headers: { "Content-Type": "application/json" } }),
        body: requestBody,
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout(requestBody)),
      });
    } catch {
      throw new SocialPlatformError("unknown");
    }
    const value = await response.json().catch(() => {
      throw new SocialPlatformError(response.ok ? "unknown" : "rejected");
    });
    if (response.status === 429 || value.error_code === 429)
      throw new SocialPlatformError(
        "rate_limit",
        this.now() + Math.max(1, Number(value.parameters?.retry_after) || 60) * 1000,
      );
    if (response.status === 401 || value.error_code === 401)
      throw new SocialPlatformError("expired");
    if (response.status === 403 || value.error_code === 403)
      throw new SocialPlatformError("denied");
    if (response.status >= 500) throw new SocialPlatformError("unknown");
    if (!response.ok || value.ok !== true) throw new SocialPlatformError("rejected");
    return value.result;
  }
  async request(
    url: string,
    token: string,
    options: RequestInit = {},
  ): Promise<{ value: Record<string, any>; headers: Headers; youtubeIncomplete?: true }> {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      ![
        "api.x.com",
        "graph.instagram.com",
        "graph.facebook.com",
        "graph-video.facebook.com",
        "api.linkedin.com",
        "www.googleapis.com",
        "open.tiktokapis.com",
        "businessapi.snapchat.com",
        "oauth.reddit.com",
        "graph.threads.com",
        "api.pinterest.com",
        // YouTube channel reports.
        "youtubeanalytics.googleapis.com",
      ].includes(parsed.hostname) ||
      (parsed.hostname === "graph-video.facebook.com" &&
        (parsed.port ||
          parsed.search ||
          parsed.hash ||
          options.method !== "POST" ||
          !/^\/v\d{1,3}\.\d{1,2}\/[1-9]\d{0,24}\/videos$/.test(parsed.pathname)))
    )
      throw new SocialPlatformError("denied");
    // YouTube returns 308 without a redirect for incomplete chunk transfers.
    const youtubeTransfer =
      parsed.origin === "https://www.googleapis.com" &&
      parsed.pathname === "/upload/youtube/v3/videos" &&
      parsed.searchParams.has("upload_id") &&
      options.method === "PUT";
    let response: Response;
    try {
      response = await this.fetcher(url, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, ...options.headers },
        redirect: youtubeTransfer ? "manual" : "error",
        signal: AbortSignal.timeout(
          requestTimeout(
            options.body,
            parsed.hostname === "www.googleapis.com" &&
              parsed.pathname.startsWith("/upload/youtube/")
              ? 120_000
              : 30_000,
          ),
        ),
      });
    } catch {
      throw new SocialPlatformError("unknown");
    }
    // Google resumable YouTube video upload responses.
    if (youtubeTransfer) {
      if (response.status === 308 && !response.headers.has("location"))
        return { value: {}, headers: response.headers, youtubeIncomplete: true };
      if (response.status === 404 || response.status === 410)
        throw new SocialPlatformError("unknown", undefined, {
          reasonCode: "youtube_upload_session_expired",
        });
    }
    if (response.status === 401) throw new SocialPlatformError("expired");
    if (response.status === 403) {
      if (parsed.hostname === "www.googleapis.com") {
        const error = await response.json().catch(() => ({}));
        const reasons = (error?.error?.errors ?? []).map(
          (item: { reason?: string }) => item.reason,
        );
        if (
          reasons.some((reason: string) =>
            [
              "quotaExceeded",
              "dailyLimitExceeded",
              "rateLimitExceeded",
              "userRateLimitExceeded",
            ].includes(reason),
          )
        )
          throw new SocialPlatformError(
            "rate_limit",
            reasons.some((reason: string) =>
              ["quotaExceeded", "dailyLimitExceeded"].includes(reason),
            )
              ? this.now() + 6 * 60 * 60_000
              : retryAfter(response.headers, this.now()),
          );
        if (reasons.includes("commentsDisabled"))
          throw new SocialPlatformError("comments_disabled");
        // YouTube Live activation is an owner step in YouTube.
        if (
          parsed.pathname.startsWith("/youtube/v3/live") &&
          reasons.some((reason: string) =>
            ["liveStreamingNotEnabled", "livePermissionBlocked"].includes(reason),
          )
        )
          throw new SocialPlatformError("needs_human", undefined, {
            reasonCode: "youtube_live_not_enabled",
            url: "https://www.youtube.com/features",
          });
      }
      if (parsed.hostname === "api.pinterest.com") {
        const error = await response.json().catch(() => undefined);
        // 29: the app still has Trial access, which cannot create Pins in production.
        if (Number(error?.code) === 29)
          throw new SocialPlatformError("denied", undefined, {
            reasonCode: "pinterest.trial_access",
            reason: PINTEREST_TRIAL_ACCESS,
          });
      }
      throw new SocialPlatformError("denied");
    }
    if (response.status === 429)
      throw new SocialPlatformError("rate_limit", retryAfter(response.headers, this.now()));
    if (response.status >= 500) throw new SocialPlatformError("unknown");
    if (!response.ok) {
      if (parsed.hostname === "businessapi.snapchat.com")
        snapchatResponseError(await response.json().catch(() => undefined));
      if (
        [
          "graph.instagram.com",
          "graph.facebook.com",
          "graph-video.facebook.com",
          "graph.threads.com",
        ].includes(parsed.hostname)
      ) {
        // Meta frequently returns auth/permission errors as HTTP 400. Inspect
        // numeric codes only; never expose its error message or trace payload.
        const value = await response.json().catch(() => ({}));
        const code = Number(value?.error?.code);
        if ([102, 190].includes(code)) throw new SocialPlatformError("expired");
        // Instagram reports below-threshold Story insights with permission code 10.
        if (
          parsed.hostname === "graph.instagram.com" &&
          parsed.pathname.endsWith("/insights") &&
          code === 10 &&
          /^(?:\(#10\) )?Not enough viewers for the media to show insights\.?$/i.test(
            String(value?.error?.message),
          )
        )
          throw new SocialPlatformError("rejected");
        if (code === 10 || (code >= 200 && code <= 299)) throw new SocialPlatformError("denied");
        if (META_RATE_LIMIT_CODES.includes(code) || WHATSAPP_RATE_LIMIT_CODES.includes(code))
          throw new SocialPlatformError("rate_limit", retryAfter(response.headers, this.now()));
        if (code === WHATSAPP_WINDOW_CLOSED_CODE)
          throw new SocialPlatformError("rejected", undefined, {
            reasonCode: "whatsapp.window_closed_template_required",
          });
        if ([1, 2].includes(code)) throw new SocialPlatformError("unknown");
      }
      throw new SocialPlatformError("rejected");
    }
    let value: Record<string, any>;
    try {
      value =
        response.status === 204 ||
        response.headers.get("content-length") === "0" ||
        (parsed.hostname === "www.googleapis.com" &&
          options.method === "POST" &&
          parsed.pathname === "/upload/youtube/v3/videos" &&
          response.headers.has("location"))
          ? {}
          : ((await response.json()) as Record<string, any>);
    } catch {
      if (response.status === 201) value = {};
      else throw new SocialPlatformError("unknown");
    }
    if (parsed.hostname === "open.tiktokapis.com") {
      // TikTok body error codes. Unverified against live docs: a bad token means reconnect, a quota
      // limit means wait. Everything else keeps the generic rejection below.
      if (value?.error?.code === "access_token_invalid") throw new SocialPlatformError("expired");
      if (value?.error?.code === "rate_limit_exceeded")
        throw new SocialPlatformError("rate_limit", retryAfter(response.headers, this.now()));
    }
    if (parsed.hostname === "businessapi.snapchat.com" && value?.request_status === "ERROR")
      snapchatResponseError(value);
    // X v2 reads can partially succeed: a 200 carries `data` for the available items and
    // `errors` for the rest, and the X adapters report that as partial coverage.
    const xPartial =
      parsed.hostname === "api.x.com" &&
      (options.method ?? "GET") === "GET" &&
      value.data !== undefined &&
      value.data !== null;
    if (
      (value.error && !(parsed.hostname === "open.tiktokapis.com" && value.error.code === "ok")) ||
      (value.errors?.length && !xPartial) ||
      value.request_status === "ERROR"
    )
      throw new SocialPlatformError("rejected");
    return { value, headers: response.headers };
  }
  json(url: string, token: string, value: unknown, headers: Record<string, string> = {}) {
    return this.request(url, token, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  }
  /** One AT Protocol call to the server that holds the account, or to Bluesky's video service. */
  async atproto(
    origin: string,
    method: string,
    token: string | undefined,
    options: {
      query?: Record<string, string> | [string, string][];
      json?: unknown;
      bytes?: Uint8Array;
      mime?: string;
      post?: true;
      /** Error answers whose body still carries the wanted value. */
      accept?: (value: Record<string, any>) => boolean;
    } = {},
  ): Promise<Record<string, any>> {
    const base = blueskyServiceOrigin(origin);
    if (!base || !/^[a-z][A-Za-z0-9.-]{3,120}$/.test(method))
      throw new SocialPlatformError("denied");
    const query = new URLSearchParams(options.query).toString();
    const body =
      options.bytes !== undefined
        ? new Uint8Array(options.bytes)
        : options.json !== undefined
          ? JSON.stringify(options.json)
          : undefined;
    let response: Response;
    try {
      response = await this.publicFetcher(`${base}/xrpc/${method}${query ? `?${query}` : ""}`, {
        method: body !== undefined || options.post ? "POST" : "GET",
        headers: {
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { "Content-Type": options.mime ?? "application/json" } : {}),
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout(body)),
      });
    } catch {
      throw new SocialPlatformError("unknown");
    }
    const value = (await response.json().catch(() => undefined)) as Record<string, any> | undefined;
    if (response.ok) {
      if (!value || typeof value !== "object") throw new SocialPlatformError("unknown");
      return value;
    }
    if (value && options.accept?.(value)) return value;
    if (response.status === 429) {
      const reset = Number(response.headers.get("ratelimit-reset")) * 1000;
      throw new SocialPlatformError(
        "rate_limit",
        reset > this.now() ? reset : retryAfter(response.headers, this.now()),
      );
    }
    // Only documented error names are read; the message is never kept or shown.
    const reasonCode = BLUESKY_ERRORS[String(value?.error)];
    const refusedToken =
      reasonCode === "bluesky.token_expired" || (response.status === 401 && !!token);
    // The video service answers 401 for its own refusals (daily limit, unconfirmed e-mail) and only
    // sees a token for one upload, so its answer says nothing about the account session.
    if (refusedToken)
      throw new SocialPlatformError(base === BLUESKY_VIDEO_SERVICE ? "rejected" : "expired");
    if (response.status >= 500) throw new SocialPlatformError("unknown");
    throw new SocialPlatformError(
      reasonCode === "bluesky.account_blocked" || response.status === 403 ? "denied" : "rejected",
      undefined,
      reasonCode ? { reasonCode } : undefined,
    );
  }
  /** Pinterest gives every video its own signed form; the file goes to that fixed storage host. */
  async uploadPinterestVideo(
    uploadUrl: unknown,
    parameters: unknown,
    bytes: Uint8Array,
  ): Promise<void> {
    const parsed = typeof uploadUrl === "string" ? URL.parse(uploadUrl) : null;
    if (
      !parsed ||
      parsed.protocol !== "https:" ||
      !/^pinterest-media-upload\.s3[a-z0-9.-]*\.amazonaws\.com$/.test(parsed.hostname) ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      !parameters ||
      typeof parameters !== "object" ||
      Array.isArray(parameters) ||
      Object.keys(parameters).length > 40
    )
      throw new SocialPlatformError("denied");
    const form = new FormData();
    for (const [key, value] of Object.entries(parameters)) form.set(key, String(value));
    form.set("file", new Blob([new Uint8Array(bytes)], { type: "video/mp4" }), "video.mp4");
    let response: Response;
    try {
      response = await this.fetcher(parsed.href, {
        method: "POST",
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout(form)),
      });
    } catch {
      throw new SocialPlatformError("unknown");
    }
    await response.body?.cancel().catch(() => {});
    if (!response.ok)
      throw new SocialPlatformError(response.status >= 500 ? "unknown" : "rejected");
  }
  /** Upload URL is used only in this host-side call and never returned or checkpointed. */
  async uploadYouTubeVideo(token: string, metadata: unknown, bytes: Uint8Array) {
    if (!bytes.length || bytes.length > 64 * 1024 * 1024)
      throw new SocialPlatformError("unsupported");
    const mime =
      new TextDecoder().decode(bytes.subarray(4, 8)) === "ftyp"
        ? "video/mp4"
        : bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
          ? "video/webm"
          : undefined;
    if (!mime) throw new SocialPlatformError("unsupported");
    const start = await this.json(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      token,
      metadata,
      {
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(bytes.length),
      },
    );
    const location = start.headers.get("location");
    if (!location) throw new SocialPlatformError("unknown");
    let parsed: URL;
    try {
      parsed = new URL(location);
    } catch {
      throw new SocialPlatformError("denied");
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "www.googleapis.com" ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/upload/youtube/v3/videos" ||
      !parsed.searchParams.get("upload_id")
    )
      throw new SocialPlatformError("denied");
    return this.request(location, token, {
      method: "PUT",
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.length),
        "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
      },
      body: new Uint8Array(bytes),
    });
  }
  /** Reels transfer uses a fixed host/path, never a server-provided arbitrary upload URL. */
  async uploadFacebookReel(
    version: string,
    videoId: string,
    token: string,
    bytes: Uint8Array,
  ): Promise<void> {
    if (
      !/^v\d{1,3}\.\d{1,2}$/.test(version) ||
      !/^[1-9]\d{0,24}$/.test(videoId) ||
      bytes.length < 12 ||
      bytes.length > 64 * 1024 * 1024 ||
      new TextDecoder().decode(bytes.subarray(4, 8)) !== "ftyp"
    )
      throw new SocialPlatformError("unsupported");
    let response: Response;
    try {
      response = await this.fetcher(
        `https://rupload.facebook.com/video-upload/${version}/${videoId}`,
        {
          method: "POST",
          headers: {
            Authorization: `OAuth ${token}`,
            offset: "0",
            file_size: String(bytes.length),
            "Content-Type": "application/octet-stream",
          },
          body: new Uint8Array(bytes),
          redirect: "error",
          signal: AbortSignal.timeout(requestTimeout(bytes, 120_000)),
        },
      );
    } catch {
      throw new SocialPlatformError("unknown");
    }
    if (response.status === 401) throw new SocialPlatformError("expired");
    if (response.status === 403) throw new SocialPlatformError("denied");
    if (response.status === 429)
      throw new SocialPlatformError("rate_limit", retryAfter(response.headers, this.now()));
    if (!response.ok)
      throw new SocialPlatformError(response.status >= 500 ? "unknown" : "rejected");
    const result = await response.json().catch(() => {
      throw new SocialPlatformError("unknown");
    });
    if (result?.success !== true) throw new SocialPlatformError("unknown");
  }
  /** Returns the part ETag, which a multipart upload needs for its finalize call. */
  async uploadLinkedInImage(
    url: string,
    token: string | undefined,
    bytes: Uint8Array,
  ): Promise<{ etag?: string }> {
    const parsed = URL.parse(url);
    if (
      !parsed ||
      parsed.protocol !== "https:" ||
      parsed.hostname !== "www.linkedin.com" ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      !parsed.pathname.startsWith("/dms-uploads/")
    )
      throw new SocialPlatformError("denied");
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "PUT",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/octet-stream",
        },
        body: new Uint8Array(bytes),
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout(bytes)),
      });
    } catch {
      throw new SocialPlatformError("unknown");
    }
    if (response.status === 429)
      throw new SocialPlatformError("rate_limit", retryAfter(response.headers, this.now()));
    if (response.status === 401) throw new SocialPlatformError("expired");
    if (!response.ok)
      throw new SocialPlatformError(response.status >= 500 ? "unknown" : "rejected");
    return { etag: response.headers.get("etag") ?? undefined };
  }
}
