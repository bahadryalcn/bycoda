import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useState, type ComponentProps } from "react";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { Heading } from "../../../../shared/ui/Heading";
import { ArrowLeft, ExternalLink, RotateCcw } from "../../../../shared/ui/icons";
import { ImageLightbox } from "../../../../shared/ui/ImageLightbox";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { TabStrip, type TabItem } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import { Timeline } from "../../../../shared/ui/Timeline";
import { Timestamp } from "../../../../shared/ui/Timestamp";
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
import { draftFromCampaign } from "./contentDraft";
import { postHasLockingJob } from "./contentGate";
import { campaignState, latestPublishJobs } from "./ContentList";
import { ContentStateDot, contentStateLabel, type ContentState } from "./ContentStatus";
import { PlatformPreviews } from "./PlatformPreviews";

type PostTimelineEvent = ComponentProps<typeof Timeline>["events"][number];

export type PostInspectorProps = {
  client: SocialClient;
  campaign: SocialCampaign;
  jobs: SocialJob[];
  accounts: SocialAccount[];
  policies?: SocialPolicies;
  hostState?: NonNullable<SocialSnapshot["campaignStates"]>[string];
  hostLock?: boolean;
  projects?: ReadonlyMap<string, string>;
  shellState: SocialShellState;
  canEditProject: boolean;
  onBack: () => void;
  onEdit: (campaign: SocialCampaign) => void;
  onChanged: () => void;
};

const STATE_PRIORITY: Record<ContentState, number> = {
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

function buildHistoryEvents(
  campaign: SocialCampaign,
  campaignJobs: SocialJob[],
  accountsById: ReadonlyMap<string, SocialAccount>,
): PostTimelineEvent[] {
  const events: PostTimelineEvent[] = [];
  if (campaign.createdAt) {
    events.push({
      id: `${campaign.id}:created`,
      at: campaign.createdAt,
      title: t("Post created"),
      meta: campaign.name,
      tone: "neutral",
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
        title: t("Delivery status: {p0}", { p0: job.delivery.status }),
        tone: job.delivery.status === "failed" ? "danger" : "success",
      });
    }
  }
  return events;
}

/** Full-width 2-column post inspector with channel previews, delivery receipts and audit timeline. */
export function PostInspector({
  client,
  campaign,
  jobs,
  accounts,
  policies,
  hostState,
  hostLock,
  projects,
  shellState,
  canEditProject,
  onBack,
  onEdit,
  onChanged,
}: PostInspectorProps) {
  const confirmation = useConfirm();
  const [selectedKey, setSelectedKey] = useState("");
  const [lightbox, setLightbox] = useState<{ tab: string; index: number }>();
  const [busyAction, setBusyAction] = useState<"retry" | "cancel">();
  const [actionError, setActionError] = useState<{ title: string; details?: string }>();

  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const campaignJobs = jobs.filter(
    (job) => job.kind === "publish" && job.campaignId === campaign.id,
  );
  const targetRows = campaign.variants.map((variant, index) => {
    const account = accountsById.get(variant.accountId);
    const job = newestJobForAccount(campaignJobs, variant.accountId);
    const state: ContentState = job
      ? job.status === "review" && job.reviewReason === "needs_human"
        ? "needs_human"
        : job.status
      : campaignState(campaign, undefined, hostState);
    return {
      key: `${variant.accountId}:${index}`,
      variant,
      account,
      job,
      state,
    };
  });

  const activeTarget = targetRows.find((item) => item.key === selectedKey) ?? targetRows[0];
  const overallState = overallCampaignState(
    campaign,
    targetRows.map((row) => row.state),
    campaignJobs,
    hostState,
  );

  const locked = postHasLockingJob(campaign.id, campaignJobs, hostState, hostLock);
  const editDisabledReason = locked
    ? t("This post was already scheduled or sent, so it can't be edited here.")
    : !canEditProject
      ? t("Choose a project first.")
      : undefined;

  const failedJobs = campaignJobs.filter((job) => job.status === "failed");
  const queuedJobs = campaignJobs.filter((job) => job.status === "queued");
  const offline = !shellState.hostOnline || shellState.unreachable;
  const offlineReason = t("Wait until this computer is online.");

  const retryJobs = async (targets: SocialJob[]) => {
    if (!targets.length || busyAction || offline) return;
    setBusyAction("retry");
    setActionError(undefined);
    try {
      for (const job of targets) {
        await client.request("jobs.retry", { id: job.id });
      }
      onChanged();
    } catch (cause) {
      setActionError({
        title: t("Could not retry publishing."),
        details:
          cause instanceof Error && cause.message ? redactDiagnosticText(cause.message) : undefined,
      });
    } finally {
      setBusyAction(undefined);
    }
  };

  const cancelQueued = async () => {
    if (!queuedJobs.length || busyAction || offline) return;
    const confirmed = await confirmation.confirm({
      title: t("Cancel scheduled post?"),
      message: t("Queued publishing targets for this post will be cancelled."),
      confirmLabel: t("Cancel post"),
      danger: true,
    });
    if (!confirmed) return;
    setBusyAction("cancel");
    setActionError(undefined);
    try {
      for (const job of queuedJobs) {
        await client.request("jobs.cancel", { id: job.id });
      }
      onChanged();
    } catch (cause) {
      setActionError({
        title: t("Could not cancel scheduled post."),
        details:
          cause instanceof Error && cause.message ? redactDiagnosticText(cause.message) : undefined,
      });
    } finally {
      setBusyAction(undefined);
    }
  };

  const scheduledAt =
    activeTarget?.job?.scheduledAt ??
    activeTarget?.variant.scheduledAt ??
    campaign.variants[0]?.scheduledAt;

  const tabItems: TabItem<string>[] = targetRows.map((row) => ({
    value: row.key,
    label: row.account?.name ?? row.variant.accountId,
    icon: (
      <span className="content-inspector-tab-icons">
        {row.account ? <PlatformMark platform={row.account.platform} size="xs" /> : null}
        <ContentStateDot state={row.state} />
      </span>
    ),
  }));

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
    ? draftFromCampaign({ ...campaign, variants: [selectedVariant] }, accounts)
    : undefined;

  const projectLabel =
    campaign.projectIds
      .map((id) => projects?.get(id) ?? id)
      .filter(Boolean)
      .join(", ") || t("None");

  const historyEvents = buildHistoryEvents(campaign, campaignJobs, accountsById);

  return (
    <div className="content-inspector">
      <header className="content-inspector-header">
        <div className="content-inspector-header-lead">
          <Button
            variant="ghost"
            size="sm"
            startIcon={<ArrowLeft className="icon-sm" aria-hidden />}
            onClick={onBack}
          >
            {t("Back")}
          </Button>
          <div className="content-inspector-title-group">
            <Heading size="section" truncate>
              {campaign.name}
            </Heading>
            <div className="content-inspector-subtitle">
              <ContentStateDot state={overallState} />
              <Text size="caption" tone="secondary">
                {contentStateLabel(overallState)}
              </Text>
              {scheduledAt ? (
                <Timestamp value={scheduledAt} size="caption" tone="secondary" />
              ) : campaign.createdAt ? (
                <Timestamp value={campaign.createdAt} size="caption" tone="secondary" />
              ) : null}
            </div>
          </div>
        </div>
        <div className="content-inspector-actions">
          <CopyButton size="sm" label={t("Copy ID")} text={campaign.id} />
          <Button
            variant="secondary"
            size="sm"
            disabled={Boolean(editDisabledReason)}
            disabledReason={editDisabledReason}
            onClick={() => onEdit(campaign)}
          >
            {t("Edit post")}
          </Button>
          {failedJobs.length > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              startIcon={<RotateCcw className="icon-sm" aria-hidden />}
              loading={busyAction === "retry"}
              disabled={offline || busyAction !== undefined}
              disabledReason={offline ? offlineReason : t("Working…")}
              onClick={() => void retryJobs(failedJobs)}
            >
              {t("Retry")}
            </Button>
          ) : null}
          {queuedJobs.length > 0 ? (
            <Button
              variant="secondary"
              tone="danger"
              size="sm"
              loading={busyAction === "cancel"}
              disabled={offline || busyAction !== undefined}
              disabledReason={offline ? offlineReason : t("Working…")}
              onClick={() => void cancelQueued().catch(() => undefined)}
            >
              {t("Cancel")}
            </Button>
          ) : null}
        </div>
      </header>

      {actionError ? (
        // oxlint-disable-next-line bycoda/no-raw-error-text -- actionError.title is always a translated t() string; raw diagnostics are passed via details.
        <InlineError details={actionError.details}>{actionError.title}</InlineError>
      ) : null}

      <div className="content-inspector-grid">
        <div className="content-inspector-main">
          {tabItems.length > 0 && activeTarget ? (
            <TabStrip
              label={t("Channels")}
              value={activeTarget.key}
              onValueChange={(value) => {
                setSelectedKey(value);
                setLightbox(undefined);
              }}
              items={tabItems}
              scroll="wrap"
            />
          ) : null}

          {selectedJob?.error ? (
            <InlineError
              details={redactDiagnosticText(selectedJob.error)}
              retry={
                selectedJob.status === "failed" && !offline
                  ? { label: t("Retry"), onRetry: () => void retryJobs([selectedJob]) }
                  : undefined
              }
            >
              {t("Publishing failed for this channel.")}
            </InlineError>
          ) : null}

          {selectedAccount && previewDraft ? (
            <PlatformPreviews
              accounts={[selectedAccount]}
              draft={previewDraft}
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
            <Surface variant="card" padding="sm" className="content-inspector-link-card">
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

          {selectedImages.length > 0 && activeTarget ? (
            <section className="content-inspector-media" aria-label={t("Media attachments")}>
              <SectionLabel as="h3">{t("Media")}</SectionLabel>
              <div className="content-inspector-thumbs">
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
                        "content-inspector-thumb-wrap",
                      )}
                    >
                      <img
                        src={image.url}
                        alt={image.alt || image.title || ""}
                        className="content-inspector-thumb"
                      />
                    </span>
                  </Button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <aside className="content-inspector-sidebar">
          <Surface variant="card" padding="md" as="section" className="content-inspector-section">
            <SectionLabel as="h3">{t("Targets & delivery")}</SectionLabel>
            <DescriptionList size="sm">
              {targetRows.map((row) => (
                <DescriptionItem
                  key={row.key}
                  term={
                    <span className="content-inspector-target-term">
                      {row.account ? (
                        <PlatformMark platform={row.account.platform} size="xs" />
                      ) : null}
                      <span>{row.account?.name ?? row.variant.accountId}</span>
                    </span>
                  }
                >
                  <span className="content-inspector-target-value">
                    <ContentStateDot state={row.state} />
                    <Text size="secondary" tone="secondary">
                      {contentStateLabel(row.state)}
                    </Text>
                    {row.job?.delivery ? (
                      <Badge
                        size="xs"
                        tone={row.job.delivery.status === "failed" ? "danger" : "success"}
                      >
                        {row.job.delivery.status}
                      </Badge>
                    ) : null}
                    {isHttpUrl(row.job?.url) ? (
                      <Button
                        variant="link"
                        size="xs"
                        endIcon={<ExternalLink className="icon-xs" aria-hidden />}
                        onClick={() => void openExternal(row.job!.url!).catch(() => undefined)}
                      >
                        {t("Open post")}
                      </Button>
                    ) : null}
                  </span>
                </DescriptionItem>
              ))}
            </DescriptionList>
          </Surface>

          <Surface variant="card" padding="md" as="section" className="content-inspector-section">
            <SectionLabel as="h3">{t("Details")}</SectionLabel>
            <DescriptionList size="sm">
              <DescriptionItem term={t("Campaign ID")} monospace truncate>
                {campaign.id}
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
                  <Timestamp value={scheduledAt} size="secondary" />
                ) : (
                  t("Not scheduled")
                )}
              </DescriptionItem>
              {campaign.createdAt ? (
                <DescriptionItem term={t("Created")}>
                  <Timestamp value={campaign.createdAt} size="secondary" />
                </DescriptionItem>
              ) : null}
              <DescriptionItem term={t("Status")}>
                <span className="content-inspector-target-value">
                  <ContentStateDot state={overallState} />
                  <span>{contentStateLabel(overallState)}</span>
                </span>
              </DescriptionItem>
            </DescriptionList>
          </Surface>

          {historyEvents.length > 0 ? (
            <Surface variant="card" padding="md" as="section" className="content-inspector-section">
              <SectionLabel as="h3">{t("History")}</SectionLabel>
              <Timeline events={historyEvents} label={t("Post history")} headingLevel={4} />
            </Surface>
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

      {confirmation.dialog}
    </div>
  );
}
