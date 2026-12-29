import { openExternal } from "../../../../platform/tauri/openExternal";
import { formatDate, t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { ExternalLink } from "../../../../shared/ui/icons";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { Surface } from "../../../../shared/ui/Surface";
import type { CampaignVariant, SocialAccount, SocialJob } from "../../model/social";
import { PlatformMark } from "../common/PlatformIcon";
import { deliveryLabel, type ContentState } from "./ContentStatus";
import { DeliveryState } from "./DeliveryState";

export type InspectorTarget = {
  key: string;
  variant: CampaignVariant;
  account?: SocialAccount;
  job?: SocialJob;
  state: ContentState;
  /** Still queued although its time has passed. */
  late: boolean;
};

const isHttpUrl = (value: string | undefined): value is string =>
  typeof value === "string" && /^https?:\/\//i.test(value.trim());

/** Every account of the post with its delivery state, and why a due post has not gone out. */
export function InspectorTargets({
  targets,
  selected,
  onSelect,
}: {
  targets: InspectorTarget[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const lateTimes = targets.flatMap((row) => (row.late && row.job ? [row.job.scheduledAt] : []));
  return (
    <Surface variant="card" padding="md" as="section" className="flex min-w-0 flex-col gap-2">
      {lateTimes.length ? (
        <InlineMessage tone="warning" live="off">
          {t(
            "This post was due {p0} and has not gone out. It goes out when the computer that sends it is on and sending is allowed.",
            {
              p0: formatDate(Math.min(...lateTimes), {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
            },
          )}
        </InlineMessage>
      ) : null}
      <div className="flex min-w-0 flex-col gap-1">
        {targets.map(({ key, variant, account, job, state, late }) => {
          const url = job?.url;
          const row = (
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {account ? <PlatformMark platform={account.platform} size="xs" /> : null}
              <OverflowTooltip label={account?.name ?? variant.accountId}>
                <Text size="inherit" tone="inherit" className="me-auto" truncate>
                  {account?.name ?? variant.accountId}
                </Text>
              </OverflowTooltip>
              <DeliveryState state={state} late={late} size="caption" />
              {job?.delivery && job.delivery.status !== "sent" ? (
                <Badge size="xs" tone={job.delivery.status === "failed" ? "danger" : "success"}>
                  {deliveryLabel(job.delivery.status)}
                </Badge>
              ) : null}
            </span>
          );
          return (
            <div key={key} className="flex min-w-0 flex-wrap items-center gap-1">
              {targets.length === 1 ? (
                row
              ) : (
                <Button
                  variant="item"
                  className="min-w-0 flex-1"
                  size="sm"
                  aria-pressed={key === selected}
                  onClick={() => onSelect(key)}
                >
                  {row}
                </Button>
              )}
              {isHttpUrl(url) ? (
                <Button
                  variant="link"
                  size="xs"
                  endIcon={<ExternalLink className="icon-xs" aria-hidden />}
                  onClick={() => void openExternal(url).catch(() => undefined)}
                >
                  {t("Open post")}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </Surface>
  );
}
