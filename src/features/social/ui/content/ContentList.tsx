import { Badge } from "../../../../shared/ui/Badge";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Text } from "../../../../shared/ui/Text";
import { formatDate, t } from "../../../../shared/i18n";
import { SocialStatusDot } from "../common/SocialStatusDot";
import { Button } from "../../../../shared/ui/Button";
import { Copy, Eye } from "../../../../shared/ui/icons";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Select } from "../../../../shared/ui/Select";
import type { SocialAccount, SocialCampaign, SocialJob, SocialSnapshot } from "../../model/social";
import type { SocialProgram } from "../../model/socialProgram";
import { PlatformMark } from "../common/PlatformIcon";
import { AccountFilter } from "./AccountFilter";
import { ContentStateDot, type ContentState } from "./ContentStatus";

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
  accounts: SocialAccount[];
  programs: SocialProgram[];
  /** Map of project ID -> project name, passed in All-projects mode to badge each row. */
  projects?: ReadonlyMap<string, string>;
  accountFilter: string;
  statusFilter: ContentListStatus;
  onAccountFilter: (accountId: string) => void;
  onStatusFilter: (status: ContentListStatus) => void;
  onOpen: (campaignId: string) => void;
  /** Opens the PostInspector for a campaign; non-draft rows use this on click when provided. */
  onInspect?: (campaignId: string) => void;
  /** Opens the editor with a copy of the post. */
  onDuplicate?: (campaignId: string) => void;
  onReviewProgram: (program: SocialProgram) => void;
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
): ContentState {
  const latest = latestJobs?.get(campaign.id);
  if (latest) return latest.status;
  if (hostState && hostState !== "draft") return hostState === "partial" ? "succeeded" : hostState;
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
      return state === "review" || state === "needs_human" || state === "delivery";
  }
}

/** Compact list of saved posts with account and status filters, then the project's repeating programs. */
export function ContentList({
  campaigns,
  jobs,
  campaignStates,
  accounts,
  programs,
  projects,
  accountFilter,
  statusFilter,
  onAccountFilter,
  onStatusFilter,
  onOpen,
  onInspect,
  onDuplicate,
  onReviewProgram,
}: ContentListProps) {
  const latestByAccount = new Map<string, SocialJob[]>();
  for (const job of jobs) {
    if (job.kind !== "publish" || !job.campaignId) continue;
    const key = job.accountId;
    const found = latestByAccount.get(key);
    if (found) found.push(job);
    else latestByAccount.set(key, [job]);
  }
  const accountJobs = new Map(
    [...latestByAccount].map(([id, rows]) => [id, latestPublishJobs(rows)]),
  );
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const rows = campaigns
    .filter(
      (campaign) =>
        !accountFilter || campaign.variants.some((variant) => variant.accountId === accountFilter),
    )
    .map((campaign) => {
      const targets = campaign.variants.filter(
        (variant) => !accountFilter || variant.accountId === accountFilter,
      );
      const states = [
        ...new Set(
          targets.map(({ accountId }) =>
            campaignState(campaign, accountJobs.get(accountId), campaignStates?.[campaign.id]),
          ),
        ),
      ];
      return { campaign, targets, states };
    })
    .filter(
      ({ states }) =>
        statusFilter === "all" || states.some((state) => matchesStatus(state, statusFilter)),
    );
  return (
    <div className="content-list">
      <div className="content-list-filters">
        <AccountFilter accounts={accounts} value={accountFilter} onChange={onAccountFilter} />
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
      </div>
      {rows.length ? (
        <ul
          {...surfaceAttributes(
            { variant: "card", frame: "pane", edge: "all", radius: "card" },
            "content-rows",
          )}
        >
          {rows.map(({ campaign, targets, states }, index) => {
            const platforms = [
              ...new Set(
                targets
                  .map((variant) => accountsById.get(variant.accountId)?.platform)
                  .filter(
                    (platform): platform is NonNullable<typeof platform> => platform !== undefined,
                  ),
              ),
            ];
            const first = targets[0];
            const at = first?.scheduledAt;
            const preview = first?.text.trim();
            const isDraft = states.every((state) => state === "draft" || state === "paused");
            const thumbnailUrl =
              targets
                .flatMap((variant) => variant.media)
                .find((item) => item.kind === "image" && item.url)?.url ??
              campaign.variants
                .flatMap((variant) => variant.media)
                .find((item) => item.kind === "image" && item.url)?.url;
            const projectBadges = projects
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
                  data-action-primary=""
                  onClick={() =>
                    !isDraft && onInspect ? onInspect(campaign.id) : onOpen(campaign.id)
                  }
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
                      {states.map((state) => (
                        <ContentStateDot key={state} state={state} />
                      ))}
                    </span>
                  </span>
                </Button>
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
                {onInspect ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    className="content-row-inspect"
                    label={t("Inspect {p0}", { p0: campaign.name })}
                    onClick={() => onInspect(campaign.id)}
                  >
                    <Eye className="icon-xs" aria-hidden />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          size="inline"
          kind="filtered"
          description={t("No posts match these filters.")}
        />
      )}
      {programs.length ? (
        <section className="content-programs" aria-label={t("Repeating programs")}>
          <SectionLabel as="h3" className="content-programs-title">
            {t("Repeating programs")}
          </SectionLabel>
          <ul
            {...surfaceAttributes(
              { variant: "card", frame: "pane", edge: "all", radius: "card" },
              "content-rows",
            )}
          >
            {programs.map((program) => {
              const status = program.cancelled
                ? t("Cancelled")
                : program.enabled
                  ? t("Active")
                  : t("Paused");
              const row = (
                <span className="content-row-body">
                  <Text size="inherit" weight="medium" truncate className="content-row-name">
                    {program.name}
                  </Text>
                  <SocialStatusDot
                    label={status}
                    tone={program.cancelled ? "neutral" : program.enabled ? "success" : "warning"}
                  />
                </span>
              );
              return (
                <li key={program.id} className="content-row-host">
                  <Button
                    variant="item"
                    layout="stacked"
                    fullWidth
                    align="start"
                    size="sm"
                    className="content-row"
                    onClick={() => onReviewProgram(program)}
                  >
                    {row}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
