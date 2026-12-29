import { activityTitle } from "../overview/overviewModel";
import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { InstagramInsightResult } from "../../../../integrations/social/adapters/instagram-insights";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { formatNumber, t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { BadgeList, type BadgeListItem } from "../../../../shared/ui/BadgeList";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { Heading } from "../../../../shared/ui/Heading";
import {
  ArrowLeft,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  WandSparkles,
  TriangleAlert,
  X,
} from "../../../../shared/ui/icons";
import { ImageLightbox } from "../../../../shared/ui/ImageLightbox";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timeline } from "../../../../shared/ui/Timeline";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type { AiAction } from "../../model/autonomy";
import type {
  CampaignVariant,
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialPolicies,
  SocialSnapshot,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialShellState } from "../shell/screens";
import { isPastAttempt } from "./calendarModel";
import { draftFromCampaign } from "./contentDraft";
import { postHasLockingJob } from "./contentGate";
import { campaignState, latestPublishJobs } from "./ContentList";
import { deliveryLabel, sentCount, type ContentState } from "./ContentStatus";
import { DeliveryState } from "./DeliveryState";
import { InspectorFirstComment } from "./InspectorFirstComment";
import { InspectorTargets, type InspectorTarget } from "./InspectorTargets";
import { PlatformPreviews } from "./PlatformPreviews";
import { isLate } from "./postDelivery";
import { SharePreviewDialog } from "./SharePreviewDialog";

type PostTimelineEvent = ComponentProps<typeof Timeline>["events"][number];

export type PostInspectorProps = {
  client: SocialClient;
  campaign: SocialCampaign;
  jobs: SocialJob[];
  accounts: SocialAccount[];
  accountId?: string;
  onReviewJob?: (jobId: string) => void;
  capabilities?: SocialSnapshot["capabilities"];
  policies?: SocialPolicies;
  hostState?: NonNullable<SocialSnapshot["campaignStates"]>[string];
  hostLock?: boolean;
  projects?: ReadonlyMap<string, string>;
  shellState: SocialShellState;
  canEditProject: boolean;
  onBack: () => void;
  onEdit: (campaign: SocialCampaign) => void;
  /** Opens a copy as a new post. */
  onDuplicate?: (campaign: SocialCampaign) => void;
  /** Absent when no part of the post can still move. */
  onChangeTime?: () => void;
  /** Why a post that is still waiting keeps its time. */
  fixedTimeReason?: string;
  onChanged: () => void;
};

type NormalizedMetrics = {
  views?: number;
  reach?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  engagement?: number;
};

type TargetMetrics = {
  key: string;
  account: SocialAccount;
  metrics: NormalizedMetrics;
};

const STATE_PRIORITY: Record<ContentState, number> = {
  partial: 10,
  unknown: 6,
  failed: 9,
  needs_human: 8,
  review: 7,
  delivery: 6,
  running: 5,
  queued: 4,
  succeeded: 3,
  paused: 2,
  draft: 1,
  cancelled: 0,
};

function isHttpUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function instagramMetricValue(
  metrics: InstagramInsightResult["metrics"] | undefined,
  key: string,
): number | undefined {
  const entry = metrics?.[key];
  if (!entry) return undefined;
  const direct = finiteNumber(entry.value);
  if (direct !== undefined) return direct;
  if (entry.points?.length) {
    return finiteNumber(entry.points[entry.points.length - 1]?.value);
  }
  return undefined;
}

function normalizeInstagramMetrics(result: InstagramInsightResult | undefined): NormalizedMetrics {
  const metrics = result?.metrics;
  return {
    views: instagramMetricValue(metrics, "views"),
    reach: instagramMetricValue(metrics, "reach"),
    impressions: instagramMetricValue(metrics, "impressions"),
    likes: instagramMetricValue(metrics, "likes"),
    comments: instagramMetricValue(metrics, "comments"),
    shares: instagramMetricValue(metrics, "shares"),
    engagement:
      instagramMetricValue(metrics, "total_interactions") ??
      instagramMetricValue(metrics, "engagement") ??
      instagramMetricValue(metrics, "accounts_engaged"),
  };
}

function normalizeFacebookMetrics(
  result: Record<string, Record<string, unknown>> | undefined,
  platformId: string,
): NormalizedMetrics {
  const row =
    result?.[platformId] ??
    Object.values(result ?? {}).find(
      (candidate): candidate is Record<string, unknown> =>
        Boolean(candidate) && typeof candidate === "object" && !Array.isArray(candidate),
    );
  return {
    views: finiteNumber(row?.views),
    reach: finiteNumber(row?.reach),
    impressions: finiteNumber(row?.impressions),
    likes: finiteNumber(row?.likes),
    comments: finiteNumber(row?.comments),
    shares: finiteNumber(row?.shares),
    engagement: finiteNumber(row?.engagement),
  };
}

function hasAnalyticsCapability(
  capabilities: SocialSnapshot["capabilities"] | undefined,
  accountId: string,
): boolean {
  return Boolean(
    capabilities?.[accountId]?.some(
      (item) => item.operation === "analytics" && item.status === "available",
    ),
  );
}

function supportsPostMetrics(account: SocialAccount | undefined): boolean {
  if (!account || account.connection === "browser") return false;
  if (account.platform === "instagram") return true;
  if (account.platform === "facebook" && account.accountType !== "member") return true;
  return false;
}

function matchCampaignAiActions(
  actions: readonly AiAction[],
  campaignId: string,
  jobIds: readonly string[],
): AiAction[] {
  const refs = [campaignId, ...jobIds].filter(Boolean);
  if (!refs.length) return [];
  const seen = new Set<string>();
  const matched: AiAction[] = [];
  for (const item of actions) {
    if (seen.has(item.id)) continue;
    if (refs.some((ref) => item.id.includes(ref) || item.summary.includes(ref))) {
      seen.add(item.id);
      matched.push(item);
    }
  }
  return matched;
}

const HASHTAG_RE = /(?:^|[\s([{"'])(#[\p{L}\p{N}_]+)/gu;

function extractCampaignBadges(campaign: SocialCampaign): BadgeListItem[] {
  const extra = campaign as SocialCampaign & { pillar?: unknown; tags?: unknown };
  const items: BadgeListItem[] = [];
  const seen = new Set<string>();
  const push = (idPrefix: string, raw: string, tone?: BadgeListItem["tone"]) => {
    const label = raw.trim();
    if (!label) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ id: `${idPrefix}:${key}`, label, ...(tone ? { tone } : {}) });
  };
  if (typeof extra.pillar === "string") push("pillar", extra.pillar, "accent");
  if (Array.isArray(extra.tags)) {
    for (const tag of extra.tags) {
      if (typeof tag === "string") push("tag", tag);
    }
  }
  for (const variant of campaign.variants) {
    for (const match of variant.text.matchAll(HASHTAG_RE)) {
      const hash = match[1];
      if (hash) push("hashtag", hash);
    }
  }
  return items;
}

function metricRows(metrics: NormalizedMetrics): { term: string; value: number }[] {
  const candidates: [string, number | undefined][] = [
    [t("Views"), metrics.views],
    [t("Reach"), metrics.reach],
    [t("Impressions"), metrics.impressions],
    [t("Likes"), metrics.likes],
    [t("Comments"), metrics.comments],
    [t("Shares"), metrics.shares],
    [t("Engagement"), metrics.engagement],
  ];
  return candidates
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .map(([term, value]) => ({ term, value }));
}

function newestJobForAccount(jobs: SocialJob[], accountId: string): SocialJob | undefined {
  let latest: SocialJob | undefined;
  for (const job of jobs) {
    if (job.accountId !== accountId) continue;
    if (
      !latest ||
      (job.dispatchedAt ?? job.scheduledAt) > (latest.dispatchedAt ?? latest.scheduledAt)
    ) {
      latest = job;
    }
  }
  return latest;
}

function overallCampaignState(
  campaign: SocialCampaign,
  targetStates: ContentState[],
  campaignJobs: SocialJob[],
  hostState?: NonNullable<SocialSnapshot["campaignStates"]>[string],
): ContentState {
  if (
    hostState === "partial" ||
    (targetStates.includes("succeeded") && targetStates.some((s) => s !== "succeeded"))
  )
    return "partial";
  if (targetStates.length > 0) {
    let best = targetStates[0]!;
    for (const state of targetStates) {
      if (STATE_PRIORITY[state] > STATE_PRIORITY[best]) best = state;
    }
    return best;
  }
  return campaignState(campaign, latestPublishJobs(campaignJobs), hostState);
}

function jobOutcomeEvent(job: SocialJob, actor: string): PostTimelineEvent | undefined {
  const at = job.dispatchedAt ?? job.delivery?.at ?? job.scheduledAt ?? job.createdAt;
  if (!at) return undefined;
  switch (job.status) {
    case "running":
      return {
        id: `${job.id}:running`,
        at,
        actor,
        title: t("Publishing in progress"),
        tone: "neutral",
      };
    case "succeeded":
      return {
        id: `${job.id}:succeeded`,
        at,
        actor,
        title: t("Published"),
        meta: job.url ?? job.platformId,
        tone: "success",
      };
    case "failed":
      return {
        id: `${job.id}:failed`,
        at,
        actor,
        title: t("Publishing failed"),
        meta: job.error ? redactDiagnosticText(job.error) : undefined,
        tone: "danger",
      };
    case "review":
      return {
        id: `${job.id}:review`,
        at,
        actor,
        title: t("Waiting for review"),
        meta: job.reviewReason,
        tone: "neutral",
      };
    case "cancelled":
      return {
        id: `${job.id}:cancelled`,
        at,
        actor,
        title: t("Cancelled"),
        meta: job.error ? redactDiagnosticText(job.error) : undefined,
        tone: "neutral",
      };
    case "queued":
      return undefined;
  }
}

function toneIcon(tone: PostTimelineEvent["tone"]) {
  if (tone === "success") return <Check className="icon-xs" aria-hidden />;
  if (tone === "danger") return <TriangleAlert className="icon-xs" aria-hidden />;
  return <Clock className="icon-xs" aria-hidden />;
}

function buildHistoryEvents(
  campaign: SocialCampaign,
  campaignJobs: SocialJob[],
  accountsById: ReadonlyMap<string, SocialAccount>,
  aiActions: readonly AiAction[],
): PostTimelineEvent[] {
  const events: PostTimelineEvent[] = [];
  if (campaign.createdAt) {
    events.push({
      id: `${campaign.id}:created`,
      at: campaign.createdAt,
      title: t("Post created"),
      meta: campaign.name,
      tone: "neutral",
      icon: <Plus className="icon-xs" aria-hidden />,
    });
  }
  for (const job of campaignJobs) {
    const actor = accountsById.get(job.accountId)?.name ?? job.accountId;
    if (job.status === "queued" && job.scheduledAt) {
      events.push({
        id: `${job.id}:scheduled`,
        at: job.scheduledAt,
        actor,
        title: t("Scheduled for publishing"),
        tone: "neutral",
      });
    } else if (job.createdAt) {
      events.push({
        id: `${job.id}:queued`,
        at: job.createdAt,
        actor,
        title: t("Queued for publishing"),
        tone: "neutral",
      });
    }
    const outcome = jobOutcomeEvent(job, actor);
    if (outcome) events.push(outcome);
    if (job.delivery?.at) {
      events.push({
        id: `${job.id}:delivery`,
        at: job.delivery.at,
        actor,
        title: t("Delivery status: {p0}", { p0: deliveryLabel(job.delivery.status) }),
        tone: job.delivery.status === "failed" ? "danger" : "success",
      });
    }
  }
  for (const item of aiActions) {
    const tone: PostTimelineEvent["tone"] =
      item.status === "failed" || item.status === "blocked"
        ? "danger"
        : item.status === "done"
          ? "success"
          : "neutral";
    events.push({
      id: `ai:${item.id}`,
      at: item.at,
      actor: item.actor || t("AI (name)"),
      title: activityTitle(item),
      meta: item.reason ? redactDiagnosticText(item.reason) : undefined,
      tone,
      icon: <WandSparkles className="icon-xs" aria-hidden />,
    });
  }
  return events.map((event) => ({ icon: toneIcon(event.tone), ...event }));
}

/** Move keyboard focus once when an inspector opens. */
export function focusInspectorBack(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

/** Post inspector with account previews, delivery receipts and audit timeline. */
export function PostInspector({
  client,
  campaign,
  jobs,
  accounts,
  accountId,
  onReviewJob,
  capabilities,
  policies,
  hostState,
  hostLock,
  projects,
  shellState,
  canEditProject,
  onBack,
  onEdit,
  onDuplicate,
  onChangeTime,
  fixedTimeReason,
  onChanged,
}: PostInspectorProps) {
  const [completed, setCompleted] = useState<Set<string>>(() => new Set());
  const actionLock = useRef(false);
  const now = useMinuteNow();
  const [sharing, setSharing] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState("");
  const [lightbox, setLightbox] = useState<{ tab: string; index: number }>();
  const [busyAction, setBusyAction] = useState<"retry" | "cancel">();
  const [actionError, setActionError] = useState<{ title: string; details?: string }>();
  const [aiActionState, setAiActionState] = useState<{ campaignId: string; items: AiAction[] }>();
  const [metricsState, setMetricsState] = useState<{
    loading: boolean;
    loaded: boolean;
    results: TargetMetrics[];
    errorDetails?: string;
    failed?: boolean;
  }>({ loading: false, loaded: false, results: [] });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads recent Host AI actions for the inspected post to surface author traceability and timeline history.
  useEffect(() => {
    if (typeof client.ai?.actions !== "function") return;
    let cancelled = false;
    void client.ai
      .actions()
      .then((page) => {
        if (!cancelled && Array.isArray(page?.items)) {
          setAiActionState({ campaignId: campaign.id, items: page.items });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, campaign.id]);

  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const campaignJobs = jobs.filter(
    (job) => job.kind === "publish" && !job.followUp && job.campaignId === campaign.id,
  );
  // A failed or cancelled job of an earlier revision is history: the Host no longer sends it.
  const liveJobs = campaignJobs.filter((job) => !isPastAttempt(campaign, job));
  const edited = !liveJobs.length && campaignJobs.length > 0;
  const targetRows = campaign.variants.map((variant, index): InspectorTarget => {
    const account = accountsById.get(variant.accountId);
    const job = newestJobForAccount(liveJobs, variant.accountId);
    const state: ContentState = job
      ? job.status === "review" && job.reviewReason === "needs_human"
        ? "needs_human"
        : job.status
      : hostState === "partial" || liveJobs.length
        ? "unknown"
        : campaignState(campaign, undefined, edited ? undefined : hostState);
    return {
      key: `${variant.accountId}:${index}`,
      variant,
      account,
      job,
      state,
      late: isLate(campaign, job, now),
    };
  });

  const activeTarget =
    targetRows.find((item) => item.key === selectedKey) ??
    targetRows.find((row) => row.variant.accountId === accountId) ??
    targetRows.find(
      (row) =>
        row.late || row.state === "review" || row.state === "needs_human" || row.state === "failed",
    ) ??
    targetRows[0];
  const count = sentCount(
    targetRows.filter((row) => row.state === "succeeded").length,
    targetRows.length,
  );
  const overallState = overallCampaignState(
    campaign,
    targetRows.map((row) => row.state),
    liveJobs,
    edited ? undefined : hostState,
  );
  const anyLate = targetRows.some((row) => row.late);

  const locked = postHasLockingJob(campaign.id, campaignJobs, hostState, hostLock);
  const editDisabledReason = !canEditProject ? t("Choose a project first.") : undefined;

  function attemptKey(job: SocialJob) {
    return JSON.stringify([
      job.id,
      job.status,
      job.attempts,
      job.firstAttemptAt,
      job.dispatchedAt,
      job.scheduledAt,
    ]);
  }
  const pendingJobs = targetRows.flatMap(({ job }) =>
    job && !completed.has(attemptKey(job)) ? [job] : [],
  );
  const failedJobs = pendingJobs.filter((job) => job.status === "failed");
  const retryJob = failedJobs.find((job) => job === activeTarget?.job);
  const queuedJobs = pendingJobs.filter((job) => job.status === "queued");
  const offline = !shellState.hostOnline || shellState.unreachable;
  const offlineReason = t("Wait until this computer is online.");
  const accountName = (job: SocialJob) => accountsById.get(job.accountId)?.name ?? job.accountId;

  async function updateJobs(action: "retry" | "cancel", targets: SocialJob[]) {
    if (!targets.length || actionLock.current || offline) return;
    actionLock.current = true;
    setBusyAction(action);
    setActionError(undefined);
    try {
      for (const job of targets) {
        try {
          const result = await client.request<SocialJob>(
            action === "retry" ? "jobs.retry" : "jobs.cancel",
            { id: job.id },
          );
          if (action === "cancel" && result?.status !== "cancelled") {
            setActionError({
              title:
                result?.status === "succeeded"
                  ? t("Already sent for {p0}.", { p0: accountName(job) })
                  : t("Could not cancel the scheduled post for {p0}.", { p0: accountName(job) }),
            });
            break;
          }
          setCompleted((previous) => new Set(previous).add(attemptKey(job)));
        } catch (cause) {
          setActionError({
            title:
              action === "retry"
                ? t("Could not retry publishing for {p0}.", { p0: accountName(job) })
                : t("Could not cancel the scheduled post for {p0}.", { p0: accountName(job) }),
            details:
              cause instanceof Error && cause.message
                ? redactDiagnosticText(cause.message)
                : undefined,
          });
          break;
        }
      }
    } finally {
      try {
        await onChanged();
      } finally {
        actionLock.current = false;
        setBusyAction(undefined);
      }
    }
  }

  const scheduledAt =
    activeTarget?.job?.scheduledAt ??
    activeTarget?.variant.scheduledAt ??
    campaign.variants[0]?.scheduledAt;

  const selectedVariant: CampaignVariant | undefined = activeTarget?.variant;
  const selectedAccount = activeTarget?.account;
  const selectedJob = activeTarget?.job;
  const selectedImages = (selectedVariant?.media ?? []).filter(
    (item): item is CampaignVariant["media"][number] & { url: string } =>
      item.kind === "image" && Boolean(item.url),
  );
  const activeLightboxIndex =
    lightbox && activeTarget && lightbox.tab === activeTarget.key ? lightbox.index : undefined;
  const lightboxImage =
    activeLightboxIndex !== undefined ? selectedImages[activeLightboxIndex] : undefined;

  const previewDraft = selectedVariant
    ? {
        ...draftFromCampaign({ ...campaign, variants: [selectedVariant] }, accounts),
        // The first comment has its own card with its delivery state.
        firstComment: "",
      }
    : undefined;

  const projectLabel =
    campaign.projectIds
      .map((id) => projects?.get(id) ?? id)
      .filter(Boolean)
      .join(", ") || t("None");

  const loadedAiActions = aiActionState?.campaignId === campaign.id ? aiActionState.items : [];
  const matchingAiActions = matchCampaignAiActions(
    loadedAiActions,
    campaign.id,
    campaignJobs.map((job) => job.id),
  );
  const author: "ai" | "owner" | undefined =
    matchingAiActions.some((item) => item.actor !== "owner") ||
    campaignJobs.some((job) => job.approval?.kind === "autonomy")
      ? "ai"
      : matchingAiActions.some((item) => item.actor === "owner") ||
          campaignJobs.some((job) => job.actorId === "owner")
        ? "owner"
        : undefined;

  const tagBadges = extractCampaignBadges(campaign);

  const metricsTargets = targetRows.filter(
    (
      row,
    ): row is (typeof targetRows)[number] & {
      account: SocialAccount;
      job: SocialJob & { platformId: string };
    } =>
      row.job?.status === "succeeded" &&
      Boolean(row.job.platformId) &&
      supportsPostMetrics(row.account) &&
      Boolean(row.account && hasAnalyticsCapability(capabilities, row.account.id)),
  );

  const loadMetrics = async () => {
    if (!metricsTargets.length || metricsState.loading || offline) return;
    setMetricsState((current) => ({
      ...current,
      loading: true,
      failed: false,
      errorDetails: undefined,
    }));
    try {
      const results: TargetMetrics[] = [];
      for (const target of metricsTargets) {
        if (target.account.platform === "instagram") {
          const response = await client.request<InstagramInsightResult>("instagram.insights", {
            accountId: target.account.id,
            mediaId: target.job.platformId,
          });
          results.push({
            key: target.key,
            account: target.account,
            metrics: normalizeInstagramMetrics(response),
          });
        } else {
          const response = await client.request<Record<string, Record<string, unknown>>>(
            "facebook.insights.read",
            { accountId: target.account.id, postIds: [target.job.platformId] },
          );
          results.push({
            key: target.key,
            account: target.account,
            metrics: normalizeFacebookMetrics(response, target.job.platformId),
          });
        }
      }
      setMetricsState({ loading: false, loaded: true, results });
    } catch (cause) {
      setMetricsState((current) => ({
        ...current,
        loading: false,
        failed: true,
        errorDetails:
          cause instanceof Error && cause.message ? redactDiagnosticText(cause.message) : undefined,
      }));
    }
  };

  const historyEvents = buildHistoryEvents(campaign, campaignJobs, accountsById, matchingAiActions);

  const menuItems: DropdownMenuItem[] = [
    ...(onDuplicate
      ? [
          {
            kind: "item" as const,
            id: "duplicate",
            label: t("Duplicate"),
            icon: <Copy className="icon-sm" aria-hidden />,
          },
        ]
      : []),
    {
      kind: "item",
      id: "share",
      label: t("Share preview"),
      icon: <Eye className="icon-sm" aria-hidden />,
    },
    ...(!accountId && failedJobs.length > 1
      ? [
          {
            kind: "item" as const,
            id: "retry-all",
            label: t("Retry failed posts for {p0}", { p0: failedJobs.map(accountName).join(", ") }),
            icon: <RotateCcw className="icon-sm" aria-hidden />,
            disabled: offline || busyAction !== undefined,
            disabledReason: offline ? offlineReason : t("Working…"),
          },
        ]
      : []),
    ...(queuedJobs.length > 0
      ? [
          { kind: "sep" as const },
          {
            kind: "item" as const,
            id: "cancel",
            label: t("Cancel scheduled post for {p0}", {
              p0: queuedJobs.map(accountName).join(", "),
            }),
            icon: <X className="icon-sm" aria-hidden />,
            danger: true,
            disabled: offline || busyAction !== undefined,
            disabledReason: offline ? offlineReason : t("Working…"),
          },
        ]
      : []),
  ];
  const pickMenu = (id: string) => {
    if (id === "duplicate") onDuplicate?.(campaign);
    else if (id === "share") setSharing(true);
    else if (id === "retry-all" && !accountId) void updateJobs("retry", failedJobs);
    else if (id === "cancel") void updateJobs("cancel", queuedJobs);
  };

  return (
    <div className="content-inspector">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            startIcon={<ArrowLeft className="icon-sm rtl:-scale-x-100" aria-hidden />}
            ref={focusInspectorBack}
            onClick={onBack}
          >
            {t("Back")}
          </Button>
          <div className="flex min-w-0 flex-col gap-0.5">
            <Heading size="section" truncate>
              {campaign.name}
            </Heading>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {count ? (
                <Text size="caption" tone="secondary">
                  {count}
                </Text>
              ) : (
                <DeliveryState state={overallState} late={anyLate} size="caption" />
              )}
              {author === "ai" ? (
                <Badge
                  size="xs"
                  tone="accent"
                  icon={<WandSparkles className="icon-xs" aria-hidden />}
                >
                  {t("by AI")}
                </Badge>
              ) : author === "owner" ? (
                <Badge size="xs" tone="neutral">
                  {t("by You")}
                </Badge>
              ) : null}
              {scheduledAt ? (
                <Timestamp value={scheduledAt} size="caption" tone="secondary" />
              ) : campaign.createdAt ? (
                <Timestamp value={campaign.createdAt} size="caption" tone="secondary" />
              ) : null}
            </div>
          </div>
        </div>
        <div className="ms-auto flex min-w-0 flex-wrap items-center gap-2">
          {retryJob ? (
            <Button
              variant="secondary"
              size="sm"
              startIcon={<RotateCcw className="icon-sm" aria-hidden />}
              loading={busyAction === "retry"}
              disabled={offline || busyAction !== undefined}
              disabledReason={offline ? offlineReason : t("Working…")}
              onClick={() => void updateJobs("retry", [retryJob])}
            >
              {t("Retry")}
            </Button>
          ) : null}
          {!locked ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={Boolean(editDisabledReason)}
              disabledReason={editDisabledReason}
              onClick={() => onEdit(campaign)}
            >
              {t("Edit post")}
            </Button>
          ) : null}
          {onChangeTime ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={offline}
              disabledReason={offlineReason}
              onClick={onChangeTime}
            >
              {t("Change time")}
            </Button>
          ) : null}
          <Button
            ref={menuTrigger}
            variant="ghost"
            size="sm"
            iconOnly
            label={t("More actions")}
            loading={busyAction === "cancel"}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal className="icon-sm" aria-hidden />
          </Button>
          {menuOpen ? (
            <DropdownMenu
              anchor={menuTrigger}
              label={t("More actions")}
              items={menuItems}
              returnFocusRef={menuTrigger}
              onPick={pickMenu}
              onClose={() => setMenuOpen(false)}
            />
          ) : null}
        </div>
      </header>
      {fixedTimeReason && !onChangeTime ? (
        <Text size="caption" tone="secondary">
          {fixedTimeReason}
        </Text>
      ) : null}

      {actionError ? (
        // oxlint-disable-next-line bycoda/no-raw-error-text -- actionError.title is always a translated t() string; raw diagnostics are passed via details.
        <InlineError details={actionError.details}>{actionError.title}</InlineError>
      ) : null}

      <div className="content-inspector-grid">
        <div className="flex min-w-0 flex-col gap-3">
          {activeTarget ? (
            <InspectorTargets
              targets={targetRows}
              selected={activeTarget.key}
              onSelect={(key) => {
                setSelectedKey(key);
                setLightbox(undefined);
              }}
            />
          ) : null}
          {selectedJob?.status === "review" && onReviewJob ? (
            <Button size="sm" variant="secondary" onClick={() => onReviewJob(selectedJob.id)}>
              {t("Review post")}
            </Button>
          ) : null}
          {selectedJob?.error ? (
            <InlineError details={redactDiagnosticText(selectedJob.error)}>
              {selectedJob.status === "review"
                ? t("This post needs review.")
                : t("Publishing failed for this account.")}
            </InlineError>
          ) : null}

          {selectedAccount && previewDraft ? (
            <PlatformPreviews
              accounts={[selectedAccount]}
              draft={previewDraft}
              at={selectedJob?.dispatchedAt ?? scheduledAt}
              policies={policies}
              problems={[]}
            />
          ) : selectedVariant ? (
            <Surface variant="card" padding="md">
              <Text as="p" size="body" className="content-preview-text">
                {selectedVariant.text.trim() || t("Media post")}
              </Text>
            </Surface>
          ) : null}

          {selectedVariant?.link && isHttpUrl(selectedVariant.link) ? (
            <Surface
              variant="card"
              padding="sm"
              className="flex min-w-0 items-center justify-between gap-2"
            >
              <Text size="caption" tone="secondary" truncate>
                {selectedVariant.link}
              </Text>
              <Button
                variant="link"
                size="xs"
                endIcon={<ExternalLink className="icon-xs" aria-hidden />}
                onClick={() => void openExternal(selectedVariant.link!).catch(() => undefined)}
              >
                {t("Open link")}
              </Button>
            </Surface>
          ) : null}

          {selectedVariant?.firstComment ? (
            <InspectorFirstComment
              client={client}
              text={selectedVariant.firstComment}
              parent={selectedJob}
              jobs={jobs}
              offline={offline}
              onChanged={onChanged}
            />
          ) : null}

          {selectedImages.length > 0 && activeTarget ? (
            <section className="flex min-w-0 flex-col gap-2" aria-label={t("Media attachments")}>
              <SectionLabel as="h3">{t("Media")}</SectionLabel>
              <div className="flex min-w-0 flex-wrap gap-2">
                {selectedImages.map((image, index) => (
                  <Button
                    key={`${image.url}:${index}`}
                    variant="item"
                    layout="media"
                    size="sm"
                    className="content-inspector-thumb-button"
                    aria-label={
                      image.alt || image.title || t("Inspect image {p0}", { p0: index + 1 })
                    }
                    onClick={() => setLightbox({ tab: activeTarget.key, index })}
                  >
                    <span
                      {...surfaceAttributes(
                        { radius: "control", variant: "inset" },
                        "block size-20 overflow-hidden",
                      )}
                    >
                      <img
                        src={image.url}
                        alt={image.alt || image.title || ""}
                        className="block size-full object-cover"
                      />
                    </span>
                  </Button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <aside className="flex min-w-0 flex-col gap-3">
          {metricsTargets.length > 0 ? (
            <Surface
              variant="card"
              padding="md"
              as="section"
              className="flex min-w-0 flex-col gap-2"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <SectionLabel as="h3">{t("Results")}</SectionLabel>
                <Button
                  variant="secondary"
                  size="xs"
                  startIcon={<RefreshCw className="icon-xs" aria-hidden />}
                  loading={metricsState.loading}
                  disabled={offline || metricsState.loading}
                  disabledReason={offline ? offlineReason : t("Working…")}
                  onClick={() => void loadMetrics()}
                >
                  {metricsState.loaded ? t("Refresh") : t("Load metrics")}
                </Button>
              </div>
              {metricsState.failed ? (
                <InlineError details={metricsState.errorDetails}>
                  {t("Could not load metrics.")}
                </InlineError>
              ) : null}
              {metricsState.loaded
                ? metricsState.results.map((entry) => {
                    const rows = metricRows(entry.metrics);
                    return (
                      <div key={entry.key} className="flex min-w-0 flex-col gap-1">
                        {metricsState.results.length > 1 ? (
                          <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                            <PlatformMark platform={entry.account.platform} size="xs" />
                            <Text size="caption" tone="secondary" weight="medium">
                              {entry.account.name}
                            </Text>
                          </span>
                        ) : null}
                        {rows.length > 0 ? (
                          <DescriptionList size="sm">
                            {rows.map((row) => (
                              <DescriptionItem key={row.term} term={row.term}>
                                {formatNumber(row.value)}
                              </DescriptionItem>
                            ))}
                          </DescriptionList>
                        ) : (
                          <Text size="caption" tone="muted">
                            {t("No metrics available yet.")}
                          </Text>
                        )}
                      </div>
                    );
                  })
                : null}
            </Surface>
          ) : null}

          <Disclosure variant="card" summary={t("Details")}>
            <DescriptionList size="sm">
              <DescriptionItem term={t("Post ID")} monospace truncate>
                <span className="flex min-w-0 items-center gap-1">
                  <Text size="inherit" leading="inherit" truncate>
                    {campaign.id}
                  </Text>
                  <CopyButton iconOnly size="xs" label={t("Copy ID")} text={campaign.id} />
                </span>
              </DescriptionItem>
              <DescriptionItem term={t("Project")} truncate>
                {projectLabel}
              </DescriptionItem>
              <DescriptionItem term={t("Targets")}>
                {String(campaign.variants.length)}
              </DescriptionItem>
              <DescriptionItem term={t("Revision")}>{String(campaign.revision)}</DescriptionItem>
              <DescriptionItem term={t("Scheduled")}>
                {scheduledAt ? (
                  <Timestamp value={scheduledAt} size="caption" />
                ) : (
                  t("Not scheduled")
                )}
              </DescriptionItem>
              {campaign.createdAt ? (
                <DescriptionItem term={t("Created")}>
                  <Timestamp value={campaign.createdAt} size="caption" />
                </DescriptionItem>
              ) : null}

              {tagBadges.length > 0 ? (
                <DescriptionItem term={t("Tags")}>
                  <BadgeList items={tagBadges} label={t("Tags")} size="xs" rows={2} />
                </DescriptionItem>
              ) : null}
            </DescriptionList>
          </Disclosure>

          {historyEvents.length > 0 ? (
            <Disclosure variant="card" summary={t("History")} count={historyEvents.length}>
              <Timeline events={historyEvents} label={t("Post history")} headingLevel={4} />
            </Disclosure>
          ) : null}
        </aside>
      </div>

      {lightboxImage && activeLightboxIndex !== undefined && activeTarget ? (
        <ImageLightbox
          src={lightboxImage.url}
          alt={lightboxImage.alt || lightboxImage.title || campaign.name}
          onClose={() => setLightbox(undefined)}
          navigation={
            selectedImages.length > 1
              ? {
                  index: activeLightboxIndex,
                  count: selectedImages.length,
                  onNavigate: (index) => setLightbox({ tab: activeTarget.key, index }),
                }
              : undefined
          }
        />
      ) : null}

      {sharing ? (
        <SharePreviewDialog
          client={client}
          campaign={campaign}
          offlineReason={offline ? offlineReason : undefined}
          onClose={() => setSharing(false)}
        />
      ) : null}
    </div>
  );
}
