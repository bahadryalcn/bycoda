import { t } from "../../../shared/i18n";
import {
  clipSourceSizeProblem,
  documentSizeProblem,
  imageSizeProblem,
  videoSizeProblem,
} from "./socialUploadLimits";
import {
  INSTAGRAM_DIRECT_MEDIA_LIMITS,
  type InstagramDirectMediaKind,
} from "../../../integrations/social/adapters/instagram-direct-media";
import { bytesToBase64 } from "../../../shared/lib/base64";
import { remoteRequest } from "../../connections/model/connections";
import {
  classifyRemoteError,
  isTransientTransportError,
} from "../../connections/public/remoteFailure";
import type {
  SocialBrowserIntent,
  SocialBrowserState,
  SocialBrowserWorkflow,
  SocialRegistrationProfile,
} from "./socialBrowser";
import type {
  SocialOperation,
  SocialSnapshot,
  SocialWorkspaceQuery,
  SocialWorkspaceResponse,
} from "./social";
import type { AccountRequestApproveInput, SocialAccountRequest } from "./accountRequests";
import type { AiAction, AutonomyPolicy } from "./autonomy";
import type { CaptureRule, SocialList, SocialPerson } from "./audience";
import type { EmailAccount, Sequence, SequenceEnrollment, Suppression } from "./outreach";
import {
  SOCIAL_READ_ACTIONS,
  type AiPlan,
  type AiPlanRunResult,
  type AiReport,
  type AiSummary,
  type AutonomySetInput,
  type BrowserSettings,
  type BrowserViewRead,
  type BrowserViewInput,
  type CaptureRuleSaveInput,
  type RuleAccess,
  type CaptureRuleSetEnabledInput,
  type CollectInput,
  type CollectResult,
  type EmailAccountSaveInput,
  type EmailSendResult,
  type ImportInput,
  type ImportResult,
  type InboxReplyOptions,
  type InboxSetStatusInput,
  type InboxSetStatusResult,
  type InboxSettings,
  type InboxSettingsInput,
  type InboxTimelineResult,
  type InboxUnifiedInput,
  type InboxUnifiedResult,
  type ListMembersInput,
  type ListPage,
  type ListSaveInput,
  type NeedsHumanItem,
  type PeopleListInput,
  type PeopleListResult,
  type PeopleUpdateInput,
  type PersonDetail,
  type PersonMatchSuggestion,
  type PersonScoreResult,
  type RecipeSuggestion,
  type SequenceSaveInput,
  type SequenceStats,
  type SuppressionAddInput,
} from "./socialActions";

export type ManagedSocialUpload = {
  uploadId: string;
  managed?: { mediaId: string; uploadClaimId: string; revision: number };
};

/** Actions sent without a requestId: legacy reads plus all read-only section 3 actions. */
const NO_REQUEST_ID_ACTIONS = new Set<string>([
  "comments.destination",
  "automations.waiting",
  "rules.access",
  "jobs.forDraft",
  "thread.page",
  "contacts.history",
  "programs.list",
  "programs.status",
  "programs.features",
  "programs.media-preview",
  "programs.preview-schedule",
  ...SOCIAL_READ_ACTIONS,
]);

/** `VIDEO_DISK_FULL` in host/social/social-media.ts. */
const HOST_DISK_FULL = "The Host does not have enough free disk space for this video.";
const diskFull = () =>
  new Error(t("The Host does not have enough free disk space for this video."));

const UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** Waits before re-sending a video chunk after a dropped link; one entry per retry. */
const UPLOAD_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

/** Upper bound on pages read for one full listing, so a Host cursor that never ends cannot spin. */
const ALL_PAGES_LIMIT = 200;

/** Reads every page of a cursor-paged Host list; the Host orders pages by random id, so one page is an arbitrary subset. */
async function readAllPages<T>(
  read: (cursor?: string) => Promise<ListPage<T>>,
): Promise<{ items: T[] }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < ALL_PAGES_LIMIT; page += 1) {
    const result = await read(cursor);
    items.push(...result.items);
    if (!result.next || result.next === cursor) break;
    cursor = result.next;
  }
  return { items };
}

export function socialClient(machineId: string) {
  const request = <T>(
    action: string,
    input: Record<string, unknown> = {},
    requestId: string = crypto.randomUUID(),
  ) =>
    remoteRequest<T>(machineId, "social.request", {
      action,
      input,
      ...(NO_REQUEST_ID_ACTIONS.has(action) ? {} : { requestId }),
    });
  const uploadChunks = async (
    file: File,
    instagram?: { threadId: string; kind: InstagramDirectMediaKind },
    progress?: (percent: number) => void,
    {
      youtubeAccountId,
      clipSource,
      signal,
    }: { youtubeAccountId?: string; clipSource?: true; signal?: AbortSignal } = {},
  ) => {
    const upload = (params: Record<string, unknown>) =>
      remoteRequest<{ uploadId: string; offset?: number; window?: number }>(
        machineId,
        "social.media.upload",
        {
          ...params,
          ...(instagram
            ? {
                instagramAttachmentThreadId: instagram.threadId,
                instagramAttachmentKind: instagram.kind,
              }
            : {}),
        },
      );
    const { uploadId, window = 1 } = await upload({
      mode: "begin",
      size: file.size,
      ...(youtubeAccountId ? { youtubeAccountId } : {}),
      ...(clipSource ? { clipSource } : {}),
    }).catch((error: unknown) => {
      if (classifyRemoteError(error).message === HOST_DISK_FULL) throw diskFull();
      if (youtubeAccountId) {
        // YouTube staging can reject a connection that changed after file selection.
        const { message } = classifyRemoteError(error);
        if (message === "Videos over 64 MiB need a connected YouTube account.")
          throw new Error(t("Videos over 64 MiB need a connected YouTube account."));
        if (message === "MP4 or WebM videos for YouTube can be at most 256 GiB.")
          throw new Error(t("MP4 or WebM videos for YouTube can be at most 256 GiB."));
      }
      throw error;
    });
    // Sends one chunk. After a dropped link the Host may or may not have committed it, so
    // resume from the Host's own offset: re-send at the same offset, or accept a lost ack.
    const sendChunk = async (offset: number, base64: string, end: number): Promise<number> => {
      let verify = false;
      for (let attempt = 0; ; attempt++) {
        try {
          if (verify) {
            const { offset: committed } = await upload({ mode: "status", uploadId });
            if (committed === undefined) return -1;
            if (committed >= end) return committed;
            // Pipelined chunks may still be waiting for earlier ones; a single-chunk Host never is.
            if (committed > offset || (window === 1 && committed !== offset)) return -1;
          }
          return (await upload({ mode: "chunk", uploadId, offset, base64 })).offset ?? -1;
        } catch (error) {
          const delay = UPLOAD_RETRY_DELAYS_MS[attempt];
          if (delay === undefined || !isTransientTransportError(error)) throw error;
          verify = true;
          await new Promise<unknown>((resolve) => {
            setTimeout(resolve, delay);
            signal?.addEventListener("abort", resolve, { once: true });
          });
          signal?.throwIfAborted();
        }
      }
    };
    // Keeps `window` chunks in flight (the Host reports how many it can order; an older Host
    // reports none, so one). Tasks never reject: the first failure stops new chunks, and cancel
    // waits for the rest so the Host is not busy with them.
    const inflight = new Set<Promise<void>>();
    let failure: { error: unknown } | undefined;
    let done = 0;
    const send = async (offset: number) => {
      try {
        const bytes = new Uint8Array(
          await file.slice(offset, offset + UPLOAD_CHUNK_BYTES).arrayBuffer(),
        );
        const end = offset + bytes.length;
        const acknowledged = await sendChunk(offset, bytesToBase64(bytes), end);
        if (acknowledged < end)
          throw new Error(
            instagram
              ? t("Instagram attachment upload order could not be verified.")
              : t("Video upload order could not be verified."),
          );
        done += bytes.length;
        progress?.(Math.round((done / file.size) * 100));
      } catch (error) {
        failure ??= { error };
      }
    };
    try {
      for (let offset = 0; offset < file.size && !failure; offset += UPLOAD_CHUNK_BYTES) {
        while (inflight.size >= window) await Promise.race(inflight);
        if (failure) break;
        signal?.throwIfAborted();
        const task = send(offset).finally(() => inflight.delete(task));
        inflight.add(task);
      }
      await Promise.all(inflight);
      if (failure) throw failure.error;
      signal?.throwIfAborted();
      return await upload({ mode: "finish", uploadId });
    } catch (error) {
      await Promise.all(inflight);
      await upload({ mode: "cancel", uploadId }).catch(() => {});
      if (classifyRemoteError(error).message === HOST_DISK_FULL) throw diskFull();
      throw error;
    }
  };
  return {
    // The Host's owner-only vault endpoint returns status without the key.
    saveXLiveKey: (accountId: string, key: string, server?: string) =>
      remoteRequest<{ stored: true }>(machineId, "social.x.liveKey.store", {
        accountId,
        key,
        ...(server ? { server } : {}),
      }),
    request,
    browserInstagramLive: (
      accountId: string,
      action: import("./instagramLive").InstagramLiveAction,
      confirm?: string,
    ) =>
      remoteRequest<import("./instagramLive").InstagramLiveState>(
        machineId,
        "social.browser.instagram.live",
        { accountId, action, ...(confirm ? { confirm } : {}) },
      ),
    // Instagram owner-only browser operations.
    browserInstagramEarnings: (accountId: string) =>
      remoteRequest<import("./socialBrowser").InstagramEarnings>(
        machineId,
        "social.browser.instagram.earnings",
        { accountId },
      ),
    browserInstagramHighlights: (accountId: string) =>
      remoteRequest<import("./socialBrowser").InstagramHighlights>(
        machineId,
        "social.browser.instagram.highlights",
        { accountId },
      ),
    browserInstagramHighlightChange: (
      accountId: string,
      input: import("./socialBrowser").InstagramHighlightChange,
    ) =>
      remoteRequest<{ changed: boolean }>(machineId, "social.browser.instagram.highlight-change", {
        accountId,
        ...input,
      }),
    browserInstagramRecipient: (accountId: string, handle: string) =>
      remoteRequest<import("./socialBrowser").InstagramRecipient>(
        machineId,
        "social.browser.instagram.recipient",
        { accountId, handle },
      ),
    browserInstagramPost: (
      accountId: string,
      input: import("./socialBrowser").InstagramPostChange,
    ) =>
      remoteRequest<import("./socialBrowser").InstagramPostChangeResult>(
        machineId,
        "social.browser.instagram.post",
        { accountId, ...input },
      ),
    browserInstagramFollowers: (accountId: string, handle: string) =>
      remoteRequest<import("./socialBrowser").InstagramFollowerSample>(
        machineId,
        "social.browser.instagram.followers",
        { accountId, handle },
      ),
    browserInstagramFollow: (
      accountId: string,
      input: import("./socialBrowser").InstagramFollowChange,
    ) =>
      remoteRequest<import("./socialBrowser").InstagramFollowResult>(
        machineId,
        "social.browser.instagram.follow",
        { accountId, ...input },
      ),
    browserInstagramMentions: (accountId: string) =>
      remoteRequest<import("./socialBrowser").InstagramBrowserMentions>(
        machineId,
        "social.browser.instagram.mentions",
        { accountId },
      ),
    browserInstagramLikeComment: (
      accountId: string,
      input: import("./socialBrowser").InstagramCommentLike,
    ) =>
      remoteRequest<{ liked: true; changed: boolean }>(
        machineId,
        "social.browser.instagram.comment-like",
        { accountId, ...input },
      ),
    // Snapchat
    snapchatProfileRead: (accountId: string) =>
      request<import("../../../integrations/social/snapchat-profile").SnapchatProfileState>(
        "snapchat.profile.read",
        { accountId },
      ),
    snapchatProfileCreate: (
      accountId: string,
      patch: import("../../../integrations/social/snapchat-profile").SnapchatProfilePatch,
    ) =>
      request<import("../../../integrations/social/snapchat-profile").SnapchatProfileState>(
        "snapchat.profile.create",
        { accountId, patch, confirm: "CREATE_SNAPCHAT_PROFILE" },
      ),
    snapchatProfileUpdate: (
      accountId: string,
      patch: import("../../../integrations/social/snapchat-profile").SnapchatProfilePatch,
    ) =>
      remoteRequest<import("../../../integrations/social/snapchat-profile").SnapchatProfileState>(
        machineId,
        "social.browser.profile.update",
        { accountId, patch, confirm: "UPDATE_SNAPCHAT_PROFILE" },
      ),
    snapchatMonetization: (accountId: string) =>
      request<import("../../../integrations/social/snapchat-profile").SnapchatMonetizationStatus>(
        "snapchat.monetization.get",
        { accountId },
      ),
    snapchatStoryDelete: (accountId: string, storyId: string) =>
      request<{ id: string; target: "story" }>("snapchat.content.delete", {
        accountId,
        target: "story",
        id: storyId,
        confirmId: storyId,
      }),
    linkedInBrowserManage: <T>(accountId: string, input: Record<string, unknown>) =>
      remoteRequest<T>(machineId, "social.browser.linkedin.manage", { ...input, accountId }),
    linkedInArticlePrepare: (
      accountId: string,
      draft: { title: string; body: string },
      requestId: string,
    ) =>
      remoteRequest<{ state: "draft"; url: string }>(machineId, "social.browser.linkedin.manage", {
        accountId,
        operation: "article.prepare",
        draft,
        requestId,
        confirm: "CONFIRM_LINKEDIN_BROWSER_WRITE",
      }),
    linkedInProfileAnalytics: (accountId: string) =>
      remoteRequest<
        import("../../../integrations/social/adapters/linkedin-analytics").LinkedInAnalyticsResult
      >(machineId, "social.browser.linkedin.analytics.profile", { accountId }),
    browserProfileRead: (accountId: string) =>
      remoteRequest<import("./socialBrowser").XProfileState>(
        machineId,
        "social.browser.profile.read",
        { accountId },
      ),
    browserProfileUpdate: (
      accountId: string,
      platform: "x" | "linkedin" | "facebook" | "instagram",
      patch:
        | (import("./socialBrowser").XProfilePatch & { username?: string })
        | import("./socialBrowser").InstagramProfilePatch
        | import("./socialBrowser").FacebookBrowserProfilePatch,
    ) =>
      remoteRequest<import("./socialBrowser").XProfileState>(
        machineId,
        "social.browser.profile.update",
        {
          accountId,
          patch,
          confirm:
            platform === "linkedin"
              ? "UPDATE_LINKEDIN_PROFILE"
              : platform === "facebook"
                ? "UPDATE_FACEBOOK_PROFILE"
                : platform === "instagram"
                  ? "UPDATE_INSTAGRAM_PROFILE"
                  : "UPDATE_X_PROFILE",
        },
      ),
    // Owner-only Facebook transport. Encoder credentials are read on demand.
    facebookEncoder: (accountId: string, liveId: string) =>
      remoteRequest<{ server: string; streamKey: string }>(
        machineId,
        "social.facebook.live.encoder",
        {
          accountId,
          liveId,
        },
      ),
    facebookMonetization: (accountId: string) =>
      remoteRequest<{
        programs: {
          program: "stars" | "in_stream_ads" | "bonuses" | "content_monetization";
          status?: string;
          earnings?: string;
        }[];
      }>(machineId, "social.browser.facebook.monetization", { accountId }),
    xProfileRead: (accountId: string) =>
      remoteRequest<import("./socialBrowser").XProfileState>(
        machineId,
        "social.browser.profile.read",
        { accountId },
      ),
    xProfileUpdate: (accountId: string, patch: import("./socialBrowser").XProfilePatch) =>
      remoteRequest<import("./socialBrowser").XProfileState>(
        machineId,
        "social.browser.profile.update",
        { accountId, patch, confirm: "UPDATE_X_PROFILE" },
      ),
    xProfileFollow: (accountId: string, handle: string) =>
      remoteRequest<{ handle: string; platformId: string; following: boolean; changed: boolean }>(
        machineId,
        "social.browser.profile.follow",
        { accountId, handle, confirm: "FOLLOW_X_ACCOUNT" },
      ),
    monitoringStatus: (accountId: string) =>
      remoteRequest<import("./social").SocialMonitorStatus>(machineId, "social.monitoring.status", {
        accountId,
      }),
    tokenConnect: (accountId: string, reviewId?: string) =>
      remoteRequest(machineId, "social.token.connect", {
        accountId,
        ...(reviewId ? { reviewId } : {}),
      }),
    blueskyConnect: (
      accountId: string,
      bluesky: { handle: string; appPassword: string; service?: string },
    ) => remoteRequest(machineId, "social.token.connect", { accountId, bluesky }),
    tokenInspect: (accountId: string, target: string) =>
      remoteRequest<import("./social").SocialTelegramChannelReview>(
        machineId,
        "social.token.inspect",
        { accountId, target },
      ),
    tiktokCreator: (accountId: string) =>
      remoteRequest<import("./social").TikTokCreatorInfo>(machineId, "social.tiktok.creator", {
        accountId,
      }),
    snapshot: () => request<SocialSnapshot>("snapshot"),
    comments: {
      destination: (draftId: string) =>
        request<import("./social").SocialCommentDestination>("comments.destination", { draftId }),
    },
    // Typed section 3 wrappers. Writes take an optional requestId for safe retries.
    people: {
      list: (input: PeopleListInput = {}) => request<PeopleListResult>("people.list", input),
      get: (personId: string) => request<PersonDetail>("people.get", { personId }),
      update: (input: PeopleUpdateInput, requestId?: string) =>
        request<SocialPerson>("people.update", input, requestId),
      merge: (input: { targetId: string; sourceIds: string[] }, requestId?: string) =>
        request<SocialPerson>("people.merge", input, requestId),
      matchSuggestions: (personId?: string) =>
        request<{ suggestions: PersonMatchSuggestion[] }>(
          "people.matchSuggestions",
          personId ? { personId } : {},
        ),
      score: (personId: string, requestId?: string) =>
        request<PersonScoreResult>("people.score", { personId }, requestId),
      delete: (personId: string, requestId?: string) =>
        request<{ deleted: boolean }>(
          "people.delete",
          { personId, confirm: "DELETE_PERSON" },
          requestId,
        ),
      export: (input: { personId?: string; listId?: string } = {}) =>
        request<{ json: string }>("people.export", input),
    },
    lists: {
      list: () => request<{ items: SocialList[] }>("lists.list"),
      save: (input: ListSaveInput, requestId?: string) =>
        request<SocialList>("lists.save", input, requestId),
      delete: (listId: string, requestId?: string) =>
        request<{ deleted: boolean }>("lists.delete", { id: listId }, requestId),
      addMembers: (input: ListMembersInput, requestId?: string) =>
        request<{ added: number; skipped: number }>("lists.addMembers", input, requestId),
      removeMembers: (input: ListMembersInput, requestId?: string) =>
        request<{ removed: number }>("lists.removeMembers", input, requestId),
    },
    audience: {
      collect: (input: CollectInput, requestId?: string) =>
        request<CollectResult>("audience.collect", input, requestId),
      import: (input: ImportInput, requestId?: string) =>
        request<ImportResult>("audience.import", input, requestId),
    },
    automations: {
      waiting: (input: { dismissed?: readonly string[]; projectId?: string } = {}) =>
        request<Record<string, number>>("automations.waiting", input),
    },
    captureRules: {
      list: () =>
        readAllPages((cursor) =>
          request<ListPage<CaptureRule>>("captureRules.list", cursor ? { cursor } : {}),
        ),
      save: (input: CaptureRuleSaveInput, requestId?: string) =>
        request<CaptureRule>("captureRules.save", input, requestId),
      setEnabled: (input: CaptureRuleSetEnabledInput, requestId?: string) =>
        request<CaptureRule>("captureRules.setEnabled", input, requestId),
      delete: (ruleId: string, requestId?: string, expectedVersion?: number) =>
        request<{ deleted: boolean }>(
          "captureRules.delete",
          { id: ruleId, expectedVersion },
          requestId,
        ),
    },
    sequences: {
      list: () =>
        readAllPages((cursor) =>
          request<ListPage<Sequence>>("sequences.list", cursor ? { cursor } : {}),
        ),
      save: (input: SequenceSaveInput, requestId?: string) =>
        request<Sequence>("sequences.save", input, requestId),
      start: (
        sequenceId: string,
        requestId?: string,
        expectedVersion?: number,
        access?: readonly RuleAccess[],
      ) =>
        request<{ sequence: Sequence; enrolled: number }>(
          "sequences.start",
          { sequenceId, expectedVersion, ...(access ? { access } : {}) },
          requestId,
        ),
      resume: (
        sequenceId: string,
        requestId?: string,
        expectedVersion?: number,
        access?: readonly RuleAccess[],
      ) =>
        request<{ sequence: Sequence; enrolled: number }>(
          "sequences.resume",
          { sequenceId, expectedVersion, ...(access ? { access } : {}) },
          requestId,
        ),
      pause: (sequenceId: string, requestId?: string, expectedVersion?: number) =>
        request<Sequence>("sequences.pause", { sequenceId, expectedVersion }, requestId),
      delete: (sequenceId: string, requestId?: string, expectedVersion?: number) =>
        request<{ deleted: boolean }>(
          "sequences.delete",
          { sequenceId, expectedVersion },
          requestId,
        ),
      stats: (sequenceId?: string) =>
        request<SequenceStats>("sequences.stats", sequenceId ? { sequenceId } : {}),
    },
    enrollments: {
      continue: (input: { id: string; reviewId: string; confirm?: true }, requestId?: string) =>
        request<SequenceEnrollment>("enrollments.continue", input, requestId),
      remove: (input: { id: string; reviewId: string }, requestId?: string) =>
        request<SequenceEnrollment>("enrollments.remove", input, requestId),
      list: (input: { sequenceId: string; cursor?: string }) =>
        request<ListPage<SequenceEnrollment>>("enrollments.list", input),
    },
    email: {
      accounts: {
        list: (input?: { cursor?: string; limit?: number }) =>
          request<ListPage<EmailAccount>>("email.accounts.list", input),
        save: (input: EmailAccountSaveInput, requestId?: string) =>
          request<EmailAccount>("email.accounts.save", input, requestId),
        remove: (accountId: string, requestId?: string) =>
          request<{ removed: boolean }>("email.accounts.remove", { accountId }, requestId),
        test: (accountId: string, requestId?: string) =>
          request<{ ok: boolean; reason?: string }>(
            "email.accounts.test",
            { accountId },
            requestId,
          ),
      },
      send: (
        input: { emailAccountId: string; personId: string; subject: string; body: string },
        requestId?: string,
      ) => request<EmailSendResult>("email.send", input, requestId),
    },
    suppressions: {
      list: (input: { cursor?: string } = {}) =>
        request<ListPage<Suppression>>("suppressions.list", input),
      add: (input: SuppressionAddInput, requestId?: string) =>
        request<Suppression>("suppressions.add", input, requestId),
      remove: (suppressionId: string, requestId?: string) =>
        request<{ removed: boolean }>("suppressions.remove", { suppressionId }, requestId),
    },
    inbox: {
      unified: (input: InboxUnifiedInput = {}) =>
        request<InboxUnifiedResult>("inbox.unified", input),
      setStatus: (input: InboxSetStatusInput, requestId?: string) =>
        request<InboxSetStatusResult>("inbox.setStatus", input, requestId),
      /** The person's events across channels, one page at a time; `next` is the cursor for older events. */
      timeline: (personId: string, cursor?: string) =>
        request<InboxTimelineResult>("inbox.timeline", { personId, ...(cursor ? { cursor } : {}) }),
      replyOptions: (threadId: string) =>
        request<InboxReplyOptions>("inbox.replyOptions", { threadId }),
      settings: (input: InboxSettingsInput, requestId?: string) =>
        request<InboxSettings>("inbox.settings", input, requestId),
    },
    accountRequests: {
      list: (projectId?: string) =>
        request<{ items: SocialAccountRequest[] }>(
          "accounts.requests.list",
          projectId ? { projectId } : {},
        ),
      approve: (input: AccountRequestApproveInput, requestId?: string) =>
        request<{ request: SocialAccountRequest; accountId: string }>(
          "accounts.requests.approve",
          input,
          requestId,
        ),
      dismiss: (id: string, requestId?: string) =>
        request<SocialAccountRequest>("accounts.requests.dismiss", { id }, requestId),
    },
    autonomy: {
      get: (accountId: string) => request<AutonomyPolicy>("autonomy.get", { accountId }),
      set: (input: AutonomySetInput, requestId?: string) =>
        request<AutonomyPolicy>("autonomy.set", input, requestId),
    },
    ai: {
      command: (input: { text: string; projectId?: string }, requestId?: string) =>
        request<AiPlan>("ai.command", input, requestId),
      runPlan: (input: { planId: string; approvedStepIds?: string[] }, requestId?: string) =>
        request<AiPlanRunResult>("ai.plan.run", input, requestId),
      actions: (input: { cursor?: string; accountId?: string } = {}) =>
        request<ListPage<AiAction>>("ai.actions.list", input),
      undo: (actionId: string, requestId?: string) =>
        request<AiAction>("ai.actions.undo", { actionId }, requestId),
      stop: (requestId?: string) => request<{ aiStopped: boolean }>("ai.stop", {}, requestId),
      resume: (requestId?: string) => request<{ aiStopped: boolean }>("ai.resume", {}, requestId),
      summary: () => request<AiSummary>("ai.summary"),
      report: (period: "day" | "week") => request<AiReport>("ai.report", { period }),
    },
    browser: {
      needsHuman: {
        list: () => request<{ items: NeedsHumanItem[] }>("browser.needsHuman.list"),
        resolve: (id: string, requestId?: string) =>
          request<void>("browser.needsHuman.resolve", { id }, requestId),
        /** Base64 JPEG of the page that stopped the account; absent when none is available. */
        screenshot: (id: string) =>
          request<{ image?: string }>("browser.needsHuman.screenshot", { id }),
      },
      settings: {
        get: (accountId: string) => request<BrowserSettings>("browser.settings.get", { accountId }),
        set: (input: BrowserSettings, requestId?: string) =>
          request<BrowserSettings>("browser.settings.set", input, requestId),
      },
      recipeSuggestions: {
        list: () => request<{ items: RecipeSuggestion[] }>("browser.recipeSuggestions.list"),
        approve: (id: string, requestId?: string) =>
          request<RecipeSuggestion>("browser.recipeSuggestions.approve", { id }, requestId),
        reject: (id: string, requestId?: string) =>
          request<RecipeSuggestion>("browser.recipeSuggestions.reject", { id }, requestId),
      },
    },
    /** Live view (not social.request): one JPEG frame of the account's browser session. */
    /** Null until the first frame arrives. `after` is the `seq` already held; the same picture comes back unchanged. */
    browserViewFrame: (accountId: string, after?: number) =>
      remoteRequest<BrowserViewRead>(machineId, "social.browser.view.frame", { accountId, after }),
    browserViewInput: (accountId: string, event: BrowserViewInput) =>
      remoteRequest<void>(machineId, "social.browser.view.input", { accountId, event }),
    workspaceSnapshot: (input: SocialWorkspaceQuery = {}, fresh = false) =>
      // Reads need no idempotency receipt containing another copy of the page.
      remoteRequest<SocialWorkspaceResponse>(
        machineId,
        "social.request",
        { action: "workspace.snapshot", input },
        fresh,
      ),
    /** Independent section read (Today). It never carries or moves the workspace cursor. */
    sectionSnapshot: (input: SocialWorkspaceQuery) =>
      remoteRequest<SocialWorkspaceResponse>(machineId, "social.request", {
        action: "workspace.snapshot",
        input,
      }),
    oauthAvailability: () =>
      remoteRequest<Record<string, { configured: boolean; reason: string }>>(
        machineId,
        "social.oauth.availability",
        {},
      ),
    oauthBegin: (
      accountId: string,
      resourceId?: string,
      operations?: SocialOperation[],
      linkedinLiveComments?: true,
    ) =>
      remoteRequest<{ url: string; expiresAt: number }>(machineId, "social.oauth.begin", {
        accountId,
        resourceId,
        operations,
        ...(linkedinLiveComments ? { linkedinLiveComments } : {}),
      }),
    oauthStatus: (accountId: string) =>
      remoteRequest<{
        status: string;
        candidates: { id: string; name: string }[];
        error?: string;
      }>(machineId, "social.oauth.status", { accountId }),
    oauthSelect: (accountId: string, candidateId: string) =>
      remoteRequest(machineId, "social.oauth.select", {
        accountId,
        candidateId,
      }),
    browserAvailability: () =>
      remoteRequest<{ available: boolean; reason: string }>(
        machineId,
        "social.browser.availability",
        {},
      ),
    browserWorkflowBegin: (
      accountId: string,
      intent: SocialBrowserIntent,
      targetUrl?: string,
      registration?: SocialRegistrationProfile,
    ) =>
      remoteRequest<SocialBrowserWorkflow>(machineId, "social.browser.workflow.begin", {
        accountId,
        intent,
        targetUrl,
        acknowledgeRisk: true,
        ...(registration ? { registration } : {}),
      }),
    browserRegistrationAdvance: (
      accountId: string,
      workflowId: string,
      expectedUpdatedAt: number,
      registration: SocialRegistrationProfile,
    ) =>
      remoteRequest<SocialBrowserWorkflow>(machineId, "social.browser.registration.advance", {
        accountId,
        workflowId,
        expectedUpdatedAt,
        registration,
      }),
    browserRegistrationReview: (accountId: string, workflowId: string, expectedUpdatedAt: number) =>
      remoteRequest<import("./socialBrowser").SocialRegistrationReview>(
        machineId,
        "social.browser.registration.review",
        { accountId, workflowId, expectedUpdatedAt },
      ),
    browserRegistrationSubmit: (
      accountId: string,
      workflowId: string,
      expectedUpdatedAt: number,
      reviewId: string,
    ) =>
      remoteRequest<SocialBrowserWorkflow>(machineId, "social.browser.registration.submit", {
        accountId,
        workflowId,
        expectedUpdatedAt,
        reviewId,
        confirm: "CREATE_LINKEDIN_PAGE",
      }),
    browserRegistrationReconcile: (
      accountId: string,
      workflowId: string,
      expectedUpdatedAt: number,
      resourceId: string,
    ) =>
      remoteRequest<SocialBrowserWorkflow>(machineId, "social.browser.registration.reconcile", {
        accountId,
        workflowId,
        expectedUpdatedAt,
        resourceId,
      }),
    browserWorkflowStatus: (accountId: string) =>
      remoteRequest<SocialBrowserState>(machineId, "social.browser.workflow.status", { accountId }),
    browserWorkflowCancel: (accountId: string, workflowId?: string) =>
      remoteRequest<void>(machineId, "social.browser.workflow.cancel", {
        accountId,
        ...(workflowId !== undefined ? { workflowId } : {}),
      }),
    browserBegin: (accountId: string, resourceId?: string) =>
      remoteRequest<{ status: string; expiresAt: number }>(machineId, "social.browser.begin", {
        accountId,
        acknowledgeRisk: true,
        ...(resourceId ? { resourceId } : {}),
      }),
    browserChromeTabs: (accountId: string, acknowledgeChromeAccess: boolean) =>
      remoteRequest<{ tabs: import("./socialBrowser").SocialChromeTab[] }>(
        machineId,
        "social.browser.availability",
        {
          accountId,
          existingChrome: true,
          acknowledgeChromeAccess,
        },
      ),
    browserChromeConnect: (
      accountId: string,
      chromeTargetId: string,
      acknowledgeChromeAccess: boolean,
      resourceId?: string,
    ) =>
      remoteRequest<{ status: string; expiresAt: number; source: "existing-chrome" }>(
        machineId,
        "social.browser.begin",
        {
          accountId,
          chromeTargetId,
          existingChrome: true,
          acknowledgeRisk: true,
          acknowledgeChromeAccess,
          ...(resourceId ? { resourceId } : {}),
        },
      ),
    browserStatus: (accountId: string, loginFlow = false) =>
      remoteRequest<{ status: string; error?: string; source?: "existing-chrome" | "dedicated" }>(
        machineId,
        "social.browser.status",
        {
          accountId,
          ...(loginFlow ? { loginFlow: true } : {}),
        },
      ),
    browserCancelLogin: (accountId: string) =>
      remoteRequest<{ status: "idle" }>(machineId, "social.browser.workflow.cancel", {
        accountId,
        loginFlow: true,
      }),
    mediaInspect: (mediaId: string) =>
      remoteRequest<{ mediaId: string; managed: boolean; revision: number }>(
        machineId,
        "social.media.claim",
        { mediaId, inspect: true },
      ),
    mediaClaim: (
      action: "claim" | "transfer" | "releaseLogical",
      input: { mediaId: string; editorId: string; expectedRevision: number; requestId: string },
    ) =>
      remoteRequest<{ mediaId: string; editorId: string; revision: number }>(
        machineId,
        `social.media.${action}`,
        input,
      ),
    upload: async (file: File) => {
      const problem = imageSizeProblem(file);
      if (problem) throw new Error(problem);
      const bytes = new Uint8Array(await file.arrayBuffer());
      return remoteRequest<ManagedSocialUpload>(machineId, "social.media.upload", {
        base64: bytesToBase64(bytes),
      });
    },
    uploadDocument: async (file: File) => {
      const problem = documentSizeProblem(file);
      if (problem) throw new Error(problem);
      const bytes = new Uint8Array(await file.arrayBuffer());
      return remoteRequest<ManagedSocialUpload>(machineId, "social.media.upload", {
        kind: "document",
        base64: bytesToBase64(bytes),
      });
    },
    uploadVideo: async (
      file: File,
      progress?: (percent: number) => void,
      youtubeAccountId?: string,
    ) => {
      const problem = videoSizeProblem(file, youtubeAccountId);
      if (problem) throw new Error(problem);
      return uploadChunks(file, undefined, progress, { youtubeAccountId });
    },
    /** A long video to cut clips from. It cannot be attached to a post. Aborting deletes the sent part. */
    uploadClipSource: async (
      file: File,
      progress?: (percent: number) => void,
      signal?: AbortSignal,
    ) => {
      const problem = clipSourceSizeProblem(file);
      if (problem) throw new Error(problem);
      return uploadChunks(file, undefined, progress, { clipSource: true, signal });
    },
    // Instagram Direct uses the same owner-scoped upload transport.
    uploadInstagramAttachment: async (
      threadId: string,
      kind: InstagramDirectMediaKind,
      file: File,
    ) => {
      if (file.size < 12 || file.size > INSTAGRAM_DIRECT_MEDIA_LIMITS[kind])
        throw new Error(t("Instagram attachment exceeds the supported size."));
      return uploadChunks(file, { threadId, kind });
    },
  };
}
export type SocialClient = ReturnType<typeof socialClient>;
