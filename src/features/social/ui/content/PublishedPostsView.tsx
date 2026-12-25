import { openExternal } from "../../../../platform/tauri/openExternal";
import { t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { ExternalLink } from "../../../../shared/ui/icons";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialPlatform,
  SocialSnapshot,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformIcon, PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps, SocialShellState } from "../shell/screens";
import { ContentStateDot } from "./ContentStatus";
import { SnapchatContentList } from "./SnapchatContentList";

export type PublishedPostsViewProps = {
  client: SocialClient;
  snapshot: SocialSnapshot;
  projectId?: string;
  projects?: ReadonlyMap<string, string>;
  shellState: SocialShellState;
  active: boolean;
  onInspect: (campaignId: string) => void;
  onNavigate: SocialScreenProps["onNavigate"];
};

type PublishedEntry = {
  campaignId: string;
  campaign?: SocialCampaign;
  jobs: SocialJob[];
  publishedAt: number;
  platforms: SocialPlatform[];
  thumbnailUrl?: string;
  receiptUrl?: string;
  deliveryStatus?: NonNullable<SocialJob["delivery"]>["status"];
};

function isHttpUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

function buildPublishedEntries(
  snapshot: SocialSnapshot,
  accountsById: ReadonlyMap<string, SocialAccount>,
): PublishedEntry[] {
  const campaignsById = new Map(snapshot.campaigns.map((campaign) => [campaign.id, campaign]));
  const jobsByCampaign = new Map<string, SocialJob[]>();
  for (const job of snapshot.jobs) {
    if (job.kind !== "publish" || job.followUp || job.status !== "succeeded" || !job.campaignId)
      continue;
    const list = jobsByCampaign.get(job.campaignId);
    if (list) list.push(job);
    else jobsByCampaign.set(job.campaignId, [job]);
  }
  const campaignIds = new Set<string>(jobsByCampaign.keys());
  for (const campaign of snapshot.campaigns) {
    const state = snapshot.campaignStates?.[campaign.id];
    if (state === "succeeded" || state === "partial") campaignIds.add(campaign.id);
  }
  const entries: PublishedEntry[] = [];
  for (const campaignId of campaignIds) {
    const campaign = campaignsById.get(campaignId);
    const jobs = jobsByCampaign.get(campaignId) ?? [];
    const accountIds = [
      ...new Set([
        ...jobs.map((job) => job.accountId),
        ...(campaign?.variants.map((variant) => variant.accountId) ?? []),
      ]),
    ];
    const platforms = [
      ...new Set(
        accountIds
          .map((id) => accountsById.get(id)?.platform)
          .filter((platform): platform is SocialPlatform => platform !== undefined),
      ),
    ];
    const publishedAt =
      jobs.reduce(
        (latest, job) => Math.max(latest, job.dispatchedAt ?? job.delivery?.at ?? job.scheduledAt),
        0,
      ) ||
      campaign?.variants[0]?.scheduledAt ||
      campaign?.createdAt ||
      0;
    const thumbnailUrl =
      campaign?.variants
        .flatMap((variant) => variant.media)
        .find((item) => item.kind === "image" && item.url)?.url ??
      jobs
        .flatMap((job) => job.payload.media ?? [])
        .find((item) => item.kind === "image" && item.url)?.url;
    const receiptUrl = jobs.map((job) => job.url).find(isHttpUrl);
    const deliveryStatus = jobs.find((job) => job.delivery)?.delivery?.status;
    entries.push({
      campaignId,
      campaign,
      jobs,
      publishedAt,
      platforms,
      thumbnailUrl,
      receiptUrl,
      deliveryStatus,
    });
  }
  return entries.sort((a, b) => b.publishedAt - a.publishedAt);
}

/** Published posts with delivery receipts, Snapchat publications and platform content managers. */
export function PublishedPostsView({
  client,
  snapshot,
  projectId,
  projects,
  shellState,
  active,
  onInspect,
  onNavigate,
}: PublishedPostsViewProps) {
  const accounts = snapshot.accounts;
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const entries = buildPublishedEntries(snapshot, accountsById);

  const youtubeAccount = accounts.find(
    (account) =>
      account.platform === "youtube" && account.connected && account.connection !== "browser",
  );
  const facebookAccount = accounts.find(
    (account) => account.platform === "facebook" && account.connected,
  );
  const snapchatAccounts = accounts.filter(
    (account) =>
      account.platform === "snapchat" &&
      account.accountType === "public_profile" &&
      (projectId
        ? account.grants[projectId]?.includes("read")
        : Object.values(account.grants).some((grants) => grants.includes("read"))),
  );

  return (
    <div className="content-published">
      {youtubeAccount || facebookAccount ? (
        <section className="content-published-managers" aria-label={t("Platform managers")}>
          <SectionLabel as="h3">{t("Platform managers")}</SectionLabel>
          <div className="content-published-manager-links">
            {youtubeAccount ? (
              <Button
                variant="secondary"
                size="sm"
                startIcon={<PlatformIcon platform="youtube" className="icon-xs" />}
                onClick={() =>
                  onNavigate("accounts", {
                    accountId: youtubeAccount.id,
                    youtubeSection: "videos",
                  })
                }
              >
                {t("YouTube videos")}
              </Button>
            ) : null}
            {facebookAccount ? (
              <Button
                variant="secondary"
                size="sm"
                startIcon={<PlatformIcon platform="facebook" className="icon-xs" />}
                onClick={() => onNavigate("accounts", { accountId: facebookAccount.id })}
              >
                {t("Facebook posts")}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {entries.length > 0 ? (
        <ul
          {...surfaceAttributes(
            { variant: "card", frame: "pane", edge: "all", radius: "card" },
            "content-rows",
          )}
        >
          {entries.map((entry, index) => {
            const title =
              entry.campaign?.name || entry.jobs[0]?.payload.text.trim() || t("Published post");
            const preview =
              entry.campaign?.variants[0]?.text.trim() || entry.jobs[0]?.payload.text.trim() || "";
            const projectBadges =
              projects && entry.campaign
                ? [
                    ...new Set(
                      entry.campaign.projectIds
                        .map((id) => projects.get(id))
                        .filter((name): name is string => Boolean(name)),
                    ),
                  ]
                : [];
            return (
              <li
                key={entry.campaignId}
                {...surfaceAttributes(
                  index ? { frame: "pane", edge: "block-start" } : {},
                  "content-row-host",
                )}
              >
                <Button
                  variant="item"
                  layout="stacked"
                  fullWidth
                  align="start"
                  size="sm"
                  className="content-row"
                  onClick={() => onInspect(entry.campaignId)}
                >
                  <span className="content-row-body">
                    <span className="content-row-marks">
                      {entry.thumbnailUrl ? (
                        <span
                          {...surfaceAttributes(
                            { radius: "sm", variant: "inset" },
                            "content-row-thumb-wrap",
                          )}
                        >
                          <img
                            src={entry.thumbnailUrl}
                            alt=""
                            className="content-row-thumb"
                            loading="lazy"
                          />
                        </span>
                      ) : null}
                      {entry.platforms.map((platform) => (
                        <PlatformMark key={platform} platform={platform} size="sm" />
                      ))}
                    </span>
                    <span className="content-row-main">
                      <span className="content-row-title-line">
                        <Text
                          size="inherit"
                          tone="inherit"
                          weight="medium"
                          truncate
                          className="content-row-name"
                        >
                          {title}
                        </Text>
                        {projectBadges.map((projectName) => (
                          <Badge key={projectName} size="xs" tone="neutral" truncate>
                            {projectName}
                          </Badge>
                        ))}
                      </span>
                      {preview ? (
                        <ClampText
                          as="span"
                          lines={1}
                          expandable={false}
                          size="caption"
                          tone="secondary"
                          leading="inherit"
                          className="content-row-text"
                        >
                          {preview}
                        </ClampText>
                      ) : null}
                    </span>
                    <span className="content-row-meta">
                      {entry.publishedAt ? (
                        <Timestamp
                          value={entry.publishedAt}
                          size="caption"
                          tone="secondary"
                          className="content-row-time"
                        />
                      ) : null}
                      <span className="content-published-receipt">
                        {entry.deliveryStatus ? (
                          <Badge
                            size="xs"
                            tone={entry.deliveryStatus === "failed" ? "danger" : "success"}
                          >
                            {entry.deliveryStatus}
                          </Badge>
                        ) : null}
                        <ContentStateDot state="succeeded" />
                      </span>
                    </span>
                  </span>
                </Button>
                {entry.receiptUrl ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    className="content-row-inspect"
                    label={t("Open post")}
                    onClick={() => void openExternal(entry.receiptUrl!).catch(() => undefined)}
                  >
                    <ExternalLink className="icon-xs" aria-hidden />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          size="inline"
          kind="empty"
          title={t("No published posts yet")}
          description={t("Published posts and delivery receipts will appear here.")}
        />
      )}

      {snapchatAccounts.length > 0 ? (
        <SnapchatContentList
          key={`${projectId ?? "all"}:${snapchatAccounts.map((a) => a.id).join(",")}`}
          client={client}
          accounts={snapchatAccounts}
          capabilities={snapshot.capabilities}
          executorId={snapshot.executorId}
          projectId={projectId}
          disabled={!active || !shellState.hostOnline || shellState.unreachable}
        />
      ) : null}
    </div>
  );
}
