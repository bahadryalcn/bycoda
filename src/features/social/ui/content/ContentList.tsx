import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Badge } from "../../../../shared/ui/Badge";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Text } from "../../../../shared/ui/Text";
import { formatDate, t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { isLate } from "./postDelivery";
import { isPastAttempt } from "./calendarModel";
import { Button } from "../../../../shared/ui/Button";
import { Copy } from "../../../../shared/ui/icons";
import { Select } from "../../../../shared/ui/Select";
import { accountName } from "../../model/socialAttention";
import type { SocialAccount, SocialCampaign, SocialJob, SocialSnapshot } from "../../model/social";
import { PlatformMark } from "../common/PlatformIcon";
import { AccountFilter } from "./AccountFilter";
import { DeliveryState } from "./DeliveryState";
import { sentCount, type ContentState } from "./ContentStatus";

export type ContentListStatus =
  | "all"
  | "draft"
  | "scheduled"
  | "sent"
  | "failed"
  | "cancelled"
  | "review";

export type ContentListProps = {
  campaigns: SocialCampaign[];
  jobs: SocialJob[];
  /** The Host's per-campaign state over every job, for posts whose jobs are not in `jobs`. */
  campaignStates?: SocialSnapshot["campaignStates"];
  accounts: SocialAccount[] | undefined;
  selectedId?: string;
  more?: boolean;
  unavailable?: boolean;
  onRepeats?: () => void;
  /** Map of project ID -> project name, passed in All-projects mode to badge each row. */
  projects?: ReadonlyMap<string, string>;
  accountFilter: string;
  statusFilter: ContentListStatus;
  onAccountFilter: (accountId: string) => void;
  onStatusFilter: (status: ContentListStatus) => void;
  onOpen: (campaignId: string) => void;
  onEdit?: (campaignId: string) => void;
  /** Opens the editor with a copy of the post. */
  onDuplicate?: (campaignId: string) => void;
};

/** The newest publish job per campaign, found in one pass; on a tie the first loaded job wins. */
export function latestPublishJobs(jobs: SocialJob[]): Map<string, SocialJob> {
  const latest = new Map<string, SocialJob>();
  for (const job of jobs) {
    const campaignId = job.campaignId;
    if (job.kind !== "publish" || job.followUp || !campaignId) continue;
    const current = latest.get(campaignId);
    if (!current || job.scheduledAt > current.scheduledAt) latest.set(campaignId, job);
  }
  return latest;
}

/**
 * The campaign's state in one word: its newest loaded job, else the Host's state over all of its
 * jobs (the loaded job pages can miss an older post's jobs), else Draft / Paused.
 */
export function campaignState(
  campaign: SocialCampaign,
  latestJobs: ReadonlyMap<string, SocialJob> | undefined,
  hostState?: NonNullable<SocialSnapshot["campaignStates"]>[string],
  accountId?: string,
): ContentState {
  const latest = latestJobs?.get(campaign.id);
  if (hostState === "partial" && !accountId) return "partial";
  if (hostState === "partial" && (!latest || isPastAttempt(campaign, latest))) return "unknown";
  if (latest) {
    if (!isPastAttempt(campaign, latest)) return latest.status;
    if (hostState === latest.status) return campaign.paused ? "paused" : "draft";
  }
  if (hostState && hostState !== "draft") return hostState;
  return campaign.paused ? "paused" : "draft";
}

function matchesStatus(state: string, filter: ContentListStatus): boolean {
  switch (filter) {
    case "all":
      return true;
    case "draft":
      return state === "draft" || state === "paused";
    case "scheduled":
      return state === "queued" || state === "running";
    case "sent":
      return state === "succeeded";
    case "failed":
      return state === "failed";
    case "cancelled":
      return state === "cancelled";
    case "review":
      return (
        state === "partial" || state === "review" || state === "needs_human" || state === "delivery"
      );
  }
}

// The selected button mounts when the list moves into the inspector pane.
function revealSelectedPost(button: HTMLButtonElement | null) {
  button?.scrollIntoView?.({ block: "nearest" });
}

/** Compact list of saved posts with account and status filters, with an explicit edit shortcut for drafts. */
export function ContentList({
  campaigns,
  jobs,
  campaignStates,
  accounts,
  selectedId,
  more,
  unavailable,
  onRepeats,
  projects,
  accountFilter,
  statusFilter,
  onAccountFilter,
  onStatusFilter,
  onOpen,
  onEdit,
  onDuplicate,
}: ContentListProps) {
  const now = useMinuteNow();
  const campaignsById = new Map(campaigns.map((c) => [c.id, c]));
  const current = new Set<string>();
  const latestByAccount = new Map<string, SocialJob[]>();
  for (const job of jobs) {
    if (job.kind !== "publish" || !job.campaignId || job.followUp) continue;
    const campaign = campaignsById.get(job.campaignId);
    if (!campaign || isPastAttempt(campaign, job)) continue;
    current.add(campaign.id);
    const key = job.accountId;
    const found = latestByAccount.get(key);
    if (found) found.push(job);
    else latestByAccount.set(key, [job]);
  }
  const accountJobs = new Map(
    [...latestByAccount].map(([id, rows]) => [id, latestPublishJobs(rows)]),
  );
  const accountsById = new Map(accounts?.map((account) => [account.id, account]));
  const rows = campaigns
    .filter(
      (campaign) =>
        !accountFilter || campaign.variants.some((variant) => variant.accountId === accountFilter),
    )
    .map((campaign) => {
      const targets = campaign.variants.filter(
        (variant) => !accountFilter || variant.accountId === accountFilter,
      );
      const outcomes = targets.map(({ accountId, scheduledAt }) => {
        const job = accountJobs.get(accountId)?.get(campaign.id);
        const host = campaignStates?.[campaign.id];
        const state: ContentState =
          !job && current.has(campaign.id)
            ? "unknown"
            : campaignState(campaign, accountJobs.get(accountId), host, accountId);
        return {
          accountId,
          name: accountName(accounts, accountId) ?? t("Unknown account"),
          state,
          late: isLate(campaign, job, now),
          at: job?.dispatchedAt ?? job?.delivery?.at ?? job?.scheduledAt ?? scheduledAt,
        };
      });
      const matching = outcomes.filter(
        ({ state, late }) =>
          matchesStatus(state, statusFilter) || (late && statusFilter === "review"),
      );
      const partial =
        !accountFilter &&
        campaignStates?.[campaign.id] === "partial" &&
        (statusFilter === "review" || statusFilter === "all");
      const attention = matching.filter(
        ({ state, late }) => late || state === "failed" || matchesStatus(state, "review"),
      );
      const upcoming = matching.filter(({ state }) => matchesStatus(state, "scheduled"));
      const draft = matching.some(({ state }) => matchesStatus(state, "draft"));
      const group =
        partial || attention.length
          ? "attention"
          : upcoming.length
            ? "upcoming"
            : draft || !outcomes.length
              ? "drafts"
              : "past";
      const times = (attention.length ? attention : upcoming.length ? upcoming : matching).map(
        ({ at }) => at ?? campaign.createdAt,
      );
      const order =
        !times.length || group === "drafts"
          ? -campaign.createdAt
          : group === "past"
            ? -Math.max(...times)
            : Math.min(...times);
      return {
        campaign,
        targets,
        outcomes,
        group,
        order,
        visible: statusFilter === "all" || matching.length > 0 || partial,
      };
    })
    .filter(({ visible }) => visible);
  const showProjects =
    projects && new Set(rows.flatMap(({ campaign }) => campaign.projectIds)).size > 1;
  const labels = {
    attention: t("Needs attention"),
    upcoming: t("Upcoming"),
    drafts: t("Drafts"),
    past: t("Past posts"),
  };
  // Campaign and job pages have independent cursors and neither is in delivery order.
  const groups = more
    ? [{ key: "loaded", label: undefined, items: rows }]
    : Object.entries(labels)
        .map(([key, label]) => ({
          key,
          label,
          items: rows.filter(({ group }) => group === key).sort((a, b) => a.order - b.order),
        }))
        .filter(({ items }) => items.length);
  return (
    <div className="content-list">
      <div className="content-list-filters">
        {accounts && accounts.length > 1 ? (
          <AccountFilter accounts={accounts} value={accountFilter} onChange={onAccountFilter} />
        ) : null}
        <div className="content-list-filter">
          <Select
            fieldVariant="compact"
            label={t("Status")}
            hideLabel
            value={statusFilter}
            options={[
              { value: "all", label: t("All statuses") },
              { value: "draft", label: t("Draft") },
              { value: "scheduled", label: t("Scheduled") },
              { value: "sent", label: t("Sent") },
              { value: "failed", label: t("Failed") },
              { value: "cancelled", label: t("Cancelled") },
              { value: "review", label: t("Needs review") },
            ]}
            onValueChange={(value) => onStatusFilter(value as ContentListStatus)}
          />
        </div>
        {accountFilter || statusFilter !== "all" ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onAccountFilter("");
              onStatusFilter("all");
            }}
          >
            {t("Clear filters")}
          </Button>
        ) : null}
        {onRepeats ? (
          <Button variant="ghost" size="sm" onClick={onRepeats}>
            {t("Repeating posts")}
          </Button>
        ) : null}
      </div>
      {rows.length ? (
        groups.map(({ key, label, items }) => (
          <div key={key} className="content-list-group">
            {label ? (
              <SectionLabel as="h3">{label}</SectionLabel>
            ) : (
              <Text size="caption" tone="secondary">
                {t("Load all posts to group them by status and date.")}
              </Text>
            )}
            <ul
              {...surfaceAttributes(
                { variant: "card", frame: "pane", edge: "all", radius: "card" },
                "content-rows",
              )}
            >
              {items.map(({ campaign, targets, outcomes }, index) => {
                const platforms = [
                  ...new Set(
                    targets
                      .map((variant) => accountsById.get(variant.accountId)?.platform)
                      .filter(
                        (platform): platform is NonNullable<typeof platform> =>
                          platform !== undefined,
                      ),
                  ),
                ];
                const count = sentCount(
                  outcomes.filter((row) => row.state === "succeeded").length,
                  outcomes.length,
                );
                const first = targets[0];
                const preview = first?.text.trim();
                const isDraft = outcomes.every(
                  ({ state }) => state === "draft" || state === "paused",
                );
                const thumbnailUrl = targets
                  .flatMap((variant) => variant.media)
                  .find((item) => item.kind === "image" && item.url)?.url;
                const projectBadges = showProjects
                  ? [
                      ...new Set(
                        campaign.projectIds
                          .map((id) => projects.get(id))
                          .filter((name): name is string => Boolean(name)),
                      ),
                    ]
                  : [];
                return (
                  <li
                    key={campaign.id}
                    {...surfaceAttributes(
                      {
                        frame: index ? "pane" : undefined,
                        edge: index ? "block-start" : undefined,
                        tone: selectedId === campaign.id ? "accent" : undefined,
                        ring: selectedId === campaign.id ? "tone-accent" : undefined,
                      },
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
                      data-action-primary=""
                      data-post-id={campaign.id}
                      ref={selectedId === campaign.id ? revealSelectedPost : undefined}
                      selected={selectedId === campaign.id}
                      aria-current={selectedId === campaign.id ? "true" : undefined}
                      onClick={() => onOpen(campaign.id)}
                    >
                      <span className="content-row-body">
                        <span className="content-row-marks">
                          {thumbnailUrl ? (
                            <span
                              {...surfaceAttributes(
                                { radius: "sm", variant: "inset" },
                                "content-row-thumb-wrap",
                              )}
                            >
                              <img
                                src={thumbnailUrl}
                                alt=""
                                className="content-row-thumb"
                                loading="lazy"
                              />
                            </span>
                          ) : null}
                          {platforms.map((platform) => (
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
                              {campaign.name}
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
                          {outcomes.map(({ accountId, name, state, late, at }) => (
                            <span key={accountId} className="content-row-outcome">
                              <OverflowTooltip label={name}>
                                <Text size="caption" tone="secondary" truncate>
                                  {name}
                                </Text>
                              </OverflowTooltip>
                              {at ? (
                                <Text size="caption" tone="secondary" className="content-row-time">
                                  {formatDate(at, {
                                    day: "numeric",
                                    month: "short",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </Text>
                              ) : null}
                              <span className="content-row-status inline-flex items-center gap-1 whitespace-nowrap">
                                <DeliveryState size="caption" state={state} late={late} />
                              </span>
                            </span>
                          ))}
                          {count ? (
                            <Text size="caption" tone="secondary">
                              {count}
                            </Text>
                          ) : campaignStates?.[campaign.id] === "partial" &&
                            !accountFilter &&
                            outcomes.some((o) => o.state === "unknown") ? (
                            <DeliveryState state="partial" size="caption" />
                          ) : null}
                        </span>
                      </span>
                    </Button>
                    <span className="content-row-actions">
                      {isDraft && onEdit ? (
                        <Button variant="ghost" size="sm" onClick={() => onEdit(campaign.id)}>
                          {t("Edit post")}
                        </Button>
                      ) : null}
                      {onDuplicate ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          label={t("Duplicate {p0}", { p0: campaign.name })}
                          onClick={() => onDuplicate(campaign.id)}
                        >
                          <Copy className="icon-xs" aria-hidden />
                        </Button>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      ) : unavailable ? null : (
        <EmptyState
          size="inline"
          kind="filtered"
          description={
            more
              ? t("No matches in the loaded posts.")
              : !campaigns.length
                ? t("No saved posts yet.")
                : t("No posts match these filters.")
          }
        />
      )}
    </div>
  );
}
